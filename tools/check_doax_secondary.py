"""Compare DOAX CAT chains with the checked US Xbox executable (optional dependency: unicorn)."""
import argparse
from collections import Counter
from tempfile import TemporaryDirectory
import json
from pathlib import Path
import struct

from check_reference import roster
from disc import Disc
from exporter import read_character
from joints import inverse_affine
from model_animation import parse_clip
from model_format import companion_header, companion_draws, read_mesh
from rig import Rig
from playback import HEAD_HAIR_SLOTS, Playback, clip_catalog, mirror
from check_motion import Glb, compare_pose, rows
from secondary import HIP_TIE_CHAINS, WIDE_HIP_TIES, MIXED_TIE_OUTFITS, Chain, tie_objects, add, read_strands, local_frames, transform, verified_tie_layout
from wardrobe import suits


def directory(cat):
    _, _, start, end, _ = companion_header(cat)
    data = cat[start:end]
    entries = []
    for kind, offset in struct.iter_unpack('<II', data[:len(data)//8*8]):
        if kind & 255 == 255:
            break
        entries.append((kind & 255, offset))
    return data, entries


def outfit_hashes():
    path = Path(__file__).resolve().parents[1] / 'app/src/main/python/characters/outfit_hashes.json'
    return json.loads(path.read_text())


def costume_cat(disc, hashes, ordinal):
    size, digest = hashes[str(ordinal)]
    return disc.member(b'datahdd.afs', ordinal, dict(bytes=size, sha256=digest, name=str(ordinal)))


def inventory(fd):
    disc = Disc(fd)
    exe = disc.executable()
    hashes = outfit_hashes()
    seen, kinds = set(), Counter()
    populated = 0
    for char in roster().values():
        for suit in suits(exe,char['cid']).values():
            index = suit['cat']
            if index in seen:
                continue
            seen.add(index)
            cat = costume_cat(disc, hashes, index)
            _, entries = directory(cat)
            populated += bool(entries)
            kinds.update({kind for kind, _ in entries})
    print('Costume CATs', len(seen), 'with entries', populated, 'per kind', dict(kinds), flush=True)
    assert (len(seen), populated, kinds[1]) == (1654, 976, 904)


class RetailAnchor:
    """Expose a second private vertex buffer to the XBE's wardrobe anchor reader."""
    def __init__(self, cpu, exe, char, model, cat, motion):
        from chest import bindings
        self.cpu, self.rig, self.motion = cpu, Rig(exe), motion
        self.prepared = self.rig.prepare(char)
        data, entries = directory(cat)
        pos, = (p for k,p in entries if k == 0xf8)
        resource, copies = (struct.unpack_from('<I', data, pos+i)[0] for i in (76,84))
        selector, obj = struct.unpack_from('<2H', data, resource)
        assert selector == 0xfff8
        (_, start, stride, count), = read_mesh(model, obj).streams
        offset, = struct.unpack_from('<I', data, copies)
        self.buffer = 0x1150000
        self.point = self.buffer + (offset & ~1)
        self.shapes = bindings(model,cat)[obj][start+(offset & ~1)]
        self.shift = struct.unpack_from('<3f',data,pos+20)
        self.timelines = {}
        section = 0x1180000
        cpu.mem_write(section,data)
        cpu.mem_write(self.buffer,model[start:start+count*stride])
        for adr,value in ((0x499a18,section+pos),(section+pos+76,section+resource),
                          (section+pos+84,section+copies),(0x1090000+4*obj,0x10c0000),(0x10c0024,0x10d0000)):
            cpu.mem_write(adr,struct.pack('<I',value))
        # D3D lock(buffer,flags): route the source and destination to distinct storage.
        cpu.mem_write(0x1e4d00,bytes.fromhex('81 7c 24 04 00 00 0d 01 75 08')+
                      b'\xb8'+struct.pack('<I',self.buffer)+bytes.fromhex('c2 08 00 b8')+
                      struct.pack('<I',0x1100000)+bytes.fromhex('c2 08 00'))

    def sample(self, slot, tick):
        from chest import ChestTimeline, posed_positions
        if slot not in self.timelines:
            self.timelines[slot] = ChestTimeline(self.rig,self.prepared,parse_clip(self.motion,slot))
        weight = self.timelines[slot].at(tick)
        point, = posed_positions([self.shapes[0]],[(0,self.shapes)],weight)
        self.cpu.mem_write(self.point,struct.pack('<3f',*point))
        return add(point,self.shift)


def trace(fd, key, outfit, ordinal, slots, pose_cache=None, *, full_motion=False):
    from unicorn import Uc, UC_ARCH_X86, UC_MODE_32, UC_HOOK_MEM_WRITE
    from unicorn.x86_const import (UC_X86_REG_CR4, UC_X86_REG_EDI, UC_X86_REG_EIP,
                                    UC_X86_REG_ESI, UC_X86_REG_ESP)

    exe, char, (body, body_cat, suit, suit_cat, motion) = read_character(fd,key,outfit)
    rig = Rig(exe)
    prepared = rig.prepare(char)
    hair = outfit == -1
    section, entries = directory(body_cat if hair else suit_cat)
    ordinals = (ordinal,) if isinstance(ordinal, int) else tuple(ordinal)
    assert ordinals and list(ordinals) == sorted(set(ordinals))
    assert all(entries[i][0] == 1 for i in ordinals)
    offsets = [entries[i][1] for i in ordinals]
    selector, obj = struct.unpack_from('<2H', section, struct.unpack_from('<I', section, offsets[0]+76)[0])
    parent = section[offsets[0]+1]
    assert parent in ((1,) if hair else (0, 2, 239))
    strands = read_strands(body if hair else suit, body_cat if hair else suit_cat,
                           ordinals, selector, obj, parent)
    attachment = selector == 0xfff8
    stride = read_mesh(body if hair else suit, obj).streams[0][2]
    cpu = Uc(UC_ARCH_X86,UC_MODE_32)
    cpu.mem_map(0x10000,0x1200000)
    for _, address, _, at, size in rig.sections:
        if size:
            cpu.mem_write(address,exe[at:at+size])

    def write(address, value):
        cpu.mem_write(address,struct.pack('<I',value))

    def read(address):
        return struct.unpack('<I',cpu.mem_read(address,4))[0]

    stack = 0xfc0004
    section_base, record, state, buffer = 0x1010000, 0x1070000, 0x1080000, 0x1100000

    cpu.reg_write(UC_X86_REG_CR4, cpu.reg_read(UC_X86_REG_CR4) | 0x200)
    cpu.mem_write(0xfc0100,bytes.fromhex('db e3'))
    cpu.emu_start(0xfc0100,0xfc0102)
    # Flat isolated stage. The original record's own body-contact dispatch remains active.
    cpu.mem_write(0x121490, bytes.fromhex('d9 ee c3'))
    for ip in (0x61970,0x5fe60):
        cpu.mem_write(ip,bytes.fromhex('31 c0 c3'))
    # Replace only GPU lock and unlock with access to a private vertex buffer.
    cpu.mem_write(0x1e4d00,b'\xb8'+struct.pack('<I',buffer)+bytes.fromhex('c2 08 00'))
    cpu.mem_write(0x1e4dd0,bytes.fromhex('c2 04 00'))
    cpu.mem_write(section_base,section)
    context = record - 0x1c
    write(0x4c56c0, context)
    cpu.mem_write(context+2, bytes((len(strands),)))
    for index, (strand, offset) in enumerate(zip(strands, offsets, strict=True)):
        at = record + index*0x68
        cpu.mem_write(at, section[offset:offset+100])
        for field in range(0x48, 0x64, 4):
            relative = read(at+field)
            if relative:
                write(at+field, section_base+relative)
        sibling = read(at+0x60)
        if sibling and hair:
            assert struct.unpack_from('<2H', section, read(sibling)) == (0xfffe, 0)
        write(at+0x60, 0)  # Measure only the primary buffer.
        write(at+0x64, state)
        state += 64*len(strand.nodes)
    assert state < 0x1090000
    assert (selector,obj) in (((0xfffe,2),) if hair else ((0xfff8,0),(0xfff8,1),(0xfff8,2),(0xfff8,3),(0xfff8,4),(0xfff8,5),(0xfff8,7),(0xfff8,8),(0xfff9,1),(0xfff9,0)))
    for a,v in [(0xa241d4,0xf20000),(0x499b48,0x4d3650),(0x4256ec,0x4d72f0),
                (0x4256f4 if hair else 0x493170,0x1090000),(0x1090000+4*obj,0x10a0000),
                (0x10a0024,0x10b0000)]:
        write(a,v)
    anchor = RetailAnchor(cpu,exe,char,suit,suit_cat,motion) if parent == 239 else None
    if anchor:
        for strand in strands:
            strand.bone = 0
    written = set()
    def remember(cpu, access, address, size, value, _):
        written.add(address)
    model = body if hair else suit
    mesh, = struct.unpack_from('<I', model, 40+4*obj)
    vertices, = struct.unpack_from('<I', model, mesh+32)
    assert 0 < vertices*stride < 0x100000
    cpu.hook_add(UC_HOOK_MEM_WRITE, remember, begin=buffer, end=buffer+vertices*stride-1)
    samples = {}
    destinations = {v for strand in strands for row in (strand.fixed, *strand.nodes) for v in row}
    expected = {buffer + stride*v + axis for v in destinations for axis in (0,4,8)}
    for slot in slots:
        clip = parse_clip(motion,slot)
        count = clip.count if full_motion or hair or key == "hitomi" else min(121, clip.count)
        chains = [Chain(s) for s in strands]
        worst = 0.
        for tick in range(count):
            frame = slot, tick
            if pose_cache is None or frame not in pose_cache:
                world = rig.evaluate(prepared,clip,tick)
                inverses = [inverse_affine(m) for m in world]
                if pose_cache is not None:
                    pose_cache[frame] = world, inverses
            else:
                world, inverses = pose_cache[frame]
            for address,bank in [(0x4d3650,world),(0x4d72f0,inverses)]:
                cpu.mem_write(address,b''.join(struct.pack('<16f',*m) for m in bank))
            anchor_point = anchor.sample(slot,tick) if anchor else None
            written.clear()
            # Run the original reset/update loop on contiguous CAT records. Its
            # writes share the same buffer even when two strands touch one vertex.
            cpu.mem_write(context, bytes((int(tick == 0),)))
            cpu.reg_write(UC_X86_REG_ESI, context)
            cpu.reg_write(UC_X86_REG_EDI, record)
            cpu.reg_write(UC_X86_REG_ESP, stack)
            cpu.emu_start(0x56fcd, 0x57037, count=500000*len(chains))
            assert cpu.reg_read(UC_X86_REG_EIP) == 0x57037
            points = {}
            for strand, chain in zip(strands, chains):
                directions = chain.step(world, inverses)
                points.update((v, add(anchor_point or strand.root,p)) for v,p in strand.fixed.items())
                frames = local_frames(strand, directions, inverses[strand.bone])
                for matrix, row in zip(frames, strand.nodes, strict=True):
                    if anchor:
                        matrix[12:15] = add(anchor_point,tuple(a-b for a,b in zip(matrix[12:15],strand.root)))
                    points.update((v, transform(matrix,p)) for v,p in row.items())
            for v, point in points.items():
                native = struct.unpack('<3f', cpu.mem_read(buffer+stride*v,12))
                worst = max(worst, *(abs(a-b) for a,b in zip(point,native)))
            if tick in ((0,count//2,count-1) if hair or full_motion else (0,count-1)):
                samples[slot,tick] = {v: struct.unpack('<3f',cpu.mem_read(buffer+stride*v,12))
                                      for v in destinations}
            assert written == expected
            if not hair:
                if outfit == 18 and ordinal == 0 and key == 'hitomi' and slot == 61:
                    values = [struct.unpack('<f',cpu.mem_read(a,4))[0] for a in sorted(written)]
                    if tick == 0:
                        initial = values
                    if tick == 120:
                        assert len(written) == 45 and max(abs(a-b) for a,b in zip(initial,values)) > .01
        assert worst < 1e-5, (key, ordinal, slot, worst)
        print(key, outfit, ordinal, slot, count, 'native vertex max error',worst,flush=True)
    return obj, samples


def attachment_worlds(fd, key, outfit, poses):
    """Observe the matrix and selected mesh at the two native object-draw calls."""
    from unicorn import Uc, UC_ARCH_X86, UC_MODE_32, UC_HOOK_CODE
    from unicorn.x86_const import (UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDX,
                                    UC_X86_REG_ESI, UC_X86_REG_ESP, UC_X86_REG_EIP)
    exe, char, assets = read_character(fd, key, outfit)
    data, entries = directory(assets[3])
    rig = Rig(exe)
    cpu = Uc(UC_ARCH_X86,UC_MODE_32)
    cpu.mem_map(0x10000,0x1200000)
    for _,address,_,at,size in rig.sections:
        if size:
            cpu.mem_write(address,exe[at:at+size])
    def word(address,value):
        cpu.mem_write(address,struct.pack('<I',value))
    stack, stop, state, record = 0xfc0004,0xfc8000,0x1070000,0x1080000
    def call(ip):
        word(stack,stop)
        word(stack+4,0)
        cpu.reg_write(UC_X86_REG_ESP,stack)
        cpu.emu_start(ip,stop,count=500000)
        assert cpu.reg_read(UC_X86_REG_EIP)==stop
    submitted = []
    def observe(cpu,ip,size,user):
        submitted.append((cpu.reg_read(UC_X86_REG_ECX),struct.unpack('<16f',cpu.mem_read(0xa24190,64))))
    for ip in (0x17d520,0x17d670):
        cpu.hook_add(UC_HOOK_CODE,observe,begin=ip,end=ip)
        cpu.mem_write(ip,bytes([0xc3]))
    word(0x499b48,0x4d3650)
    word(0x493170,0x1090000)
    cpu.mem_write(0xfc0100,bytes.fromhex('db e3'))
    cpu.emu_start(0xfc0100,0xfc0102)
    result = {}
    anchor = RetailAnchor(cpu,exe,char,assets[2],assets[3],assets[4]) if any(k==0xf8 for k,_ in entries) else None
    # The retail draw loop numbers attachments in its type-0 array.
    for i, p in enumerate(p for kind,p in entries if kind == 0):
        oid = data[p+5]
        address = 0x10a0000+0x1000*oid
        word(0x1090000+4*oid,address)
        cpu.mem_write(record,data[p:p+68])
        for (slot,tick),world in sorted(poses.items()):
            if anchor:
                anchor.sample(slot,tick)
            if tick == 0:
                cpu.mem_write(state,bytes(128))
                cpu.reg_write(UC_X86_REG_EAX,record)
                cpu.reg_write(UC_X86_REG_EDX,state)
                call(0x58b20)
            cpu.mem_write(0x4d3650,b''.join(struct.pack('<16f',*m) for m in world))
            cpu.reg_write(UC_X86_REG_ECX,i)
            cpu.reg_write(UC_X86_REG_EDX,0)
            cpu.reg_write(UC_X86_REG_ESI,state)
            submitted.clear()
            call(0x58ba0 if tick==0 else 0x58cd0)
            (mesh,matrix), = submitted
            assert mesh == address
            result[slot,tick,oid] = matrix
    return result


def tie_vertex_count(outfit, oid, wearer=None):
    if 81 <= outfit <= 83:
        return 185 if oid == 2 else 187
    if 125 <= outfit <= 129:
        return 170 if oid in (4, 5) else 185
    if 134 <= outfit <= 137 or 167 <= outfit <= 169 or (wearer, outfit) == ('hitomi', 204):
        return 336
    if (wearer, outfit) == ('ayane', 173):
        return 336 if oid == 3 else 130
    if (wearer, outfit) == ('tina', 17):
        return 336 if oid == 3 else 130
    if (wearer, outfit) == ('tina', 10):
        return 137
    if 33 <= outfit <= 38:
        return 90 if oid == 6 else 170
    if 63 <= outfit <= 68 or (wearer == 'hitomi' and outfit in (218, 245)):
        return 185
    if wearer == 'kasumi' and outfit == 48:
        return 170
    if outfit in (109, 110, 111):
        return 130 if oid == (1 if wearer == 'christie' else 2) else 170
    if outfit in MIXED_TIE_OUTFITS:
        if oid in (2, 3):
            return 130
        return 170 if 205 <= outfit <= 213 or 288 <= outfit <= 290 else 336
    if outfit in WIDE_HIP_TIES:
        return 170 if len(WIDE_HIP_TIES[outfit]) == 2 else 336
    if HIP_TIE_CHAINS.get(outfit) == 3:
        return 187
    return {18: 214, 19: 214, 20: 140}.get(outfit, 130)


def verify_costume(fd, key, outfit, native, worlds, path):
    session = Playback(fd, key, outfit)
    live = Glb(session.preview(session.char['slot'], session.char['tick']))
    assert all(len(skin['joints']) <= 256 for skin in live.doc['skins'])
    for (slot,tick), objects in native.items():
        session.save(slot,tick,path)
        baked = Glb(path.read_bytes())
        worst = 0.
        for oid, vertices in objects.items():
            label = session.char['title'] + '_obj_' + str(oid)
            node = next(n for n in baked.doc['nodes'] if n.get('name') == label)
            attrs = baked.doc['meshes'][node['mesh']]['primitives'][0]['attributes']
            positions = rows(baked, attrs['POSITION'], '3f')
            assert len(vertices) == tie_vertex_count(outfit, oid, key)
            matrix = worlds[slot,tick,oid]
            for v, local in vertices.items():
                expected = mirror(transform(matrix,local))
                worst = max(worst, *(abs(a-b) for a,b in zip(positions[v],expected)))
        assert worst < 1e-5, (key,outfit,slot,tick,worst)
        matrices = list(struct.iter_unpack('<16f', session.matrices(slot,tick)))
        compare_pose(live, matrices, baked, session.chest_weight(slot,tick))
        print(key,outfit,slot,tick,'native vs frozen',worst,flush=True)


def check_head_hair(fd, path, character):
    """Compare head chains with the original writer, backwards seeks and frozen GLBs."""
    cache = {}
    records = range(6) if character == 'leifang' else HEAD_HAIR_SLOTS[character]
    motion = read_character(fd, character, -1)[2][-1]
    slots = [slot for slot in clip_catalog(motion) if 61 <= slot <= 63][:2]
    assert len(slots) == 2
    _, results = trace(fd, character, -1, records, slots, cache)
    for outfit in (-1, 18):
        session = Playback(fd, character, outfit)
        live = Glb(session.preview(slots[0], 0))
        body, cat, *_ = session.assets
        head = read_mesh(body, 2)
        start = next(i for i, address, _, _ in head.streams if address == session.hair.buffer)
        draws, _ = companion_draws(cat)
        from playback import joint_meshes
        assert 0 not in {d['object'] for d in draws} | {r[0] for r in joint_meshes(cat)}
        corrected = set()
        if character == 'helena':
            # The ponytail and bow have an additional body-clearance pass in the
            # viewer. Compare the other strands directly to the retail draw.
            corrected = {v for strand in session.hair.strands[8:] for row in strand.nodes for v in row}
            assert len(corrected) == 412 and len(session.hair.vertices) == 570
        for (slot, tick), vertices in sorted(results.items(), reverse=True):
            assert vertices.keys() == session.hair.vertices.keys()
            if character == 'leifang':
                assert len(vertices) == 792
            session.save(slot, tick, path)
            frozen = Glb(path.read_bytes())
            label = session.char['stem'] + '_obj_2'
            node = next(n for n in frozen.doc['nodes'] if n.get('name') == label)
            attrs = frozen.doc['meshes'][node['mesh']]['primitives'][0]['attributes']
            positions = rows(frozen, attrs['POSITION'], '3f')
            head_matrix = cache[slot, tick][0][1]
            error = max(abs(a-b) for v, p in vertices.items() if v not in corrected for a,b in
                        zip(positions[start+v], mirror(transform(head_matrix, p)), strict=True))
            assert error < 1e-5, (outfit, slot, tick, error)
            matrices = list(struct.iter_unpack('<16f', session.matrices(slot, tick)))
            compare_pose(live, matrices, frozen, session.chest_weight(slot,tick))
            print(character,outfit,slot,tick,'head GLB maximum error',error,flush=True)


def check_leifang_hair(fd, path):
    check_head_hair(fd, path, 'leifang')


def tie_families(fd, key, count=2):
    """Find every registered layout with four chains per identity attachment."""
    disc = Disc(fd)
    catalog = suits(disc.executable(), roster()[key]['cid'])
    hashes = outfit_hashes()
    families = {}
    for outfit, entry in catalog.items():
        cat = costume_cat(disc, hashes, entry['cat'])
        section, entries = directory(cat)
        if sorted(kind for kind, _ in entries) != [0]*count + [1]*(4*count):
            continue
        attachments = [p for kind, p in entries if kind == 0]
        objects = {section[p+5] for p in attachments}
        if len(objects) != count:
            continue
        attachments_match = all(
            section[p:p+12] == bytes((0,0,0,0,0xfd,section[p+5],0,0,0,0,0,0))
            and struct.unpack_from('<3f', section, p+36) == (1.,1.,1.)
            and struct.unpack_from('<3f', section, p+52) == (0.,0.,0.)
            for p in attachments)
        if not attachments_match:
            continue
        bindings = []
        for kind, p in entries:
            if kind == 1:
                resource, = struct.unpack_from('<I', section, p+76)
                bindings.append((section[p+1], *struct.unpack_from('<2H', section, resource)))
        if Counter(bindings) != {(0,0xfff8,obj): 4 for obj in objects}:
            continue
        draws, skipped = companion_draws(cat)
        if skipped or not objects.isdisjoint(draw['object'] for draw in draws):
            continue
        _, _, assets = read_character(fd, key, outfit)
        streams = [read_mesh(assets[2], oid).streams for oid in objects]
        if all(len(rows) == 1 and rows[0][2:] == (32,130) for rows in streams):
            assert objects == set(tie_objects(outfit, key))
            families.setdefault(section, []).append(outfit)
    expected = {n for n in catalog if len(tie_objects(n, key)) == count}
    assert {n for group in families.values() for n in group} == expected
    return families.values()


def check_family(fd,key,outfit,path,variants=()):
    _, _, assets = read_character(fd,key,outfit)
    slots = [slot for slot in clip_catalog(assets[-1]) if 61 <= slot <= 63][:2]
    assert len(slots) == 2
    native, cache = {}, {}
    if variants:
        section, entries = directory(assets[3])
        attachments = [p for kind,p in entries if kind == 0]
        objects = {section[p+5] for p in attachments}
        is_hip = outfit in HIP_TIE_CHAINS or outfit in WIDE_HIP_TIES
        expected = WIDE_HIP_TIES.get(outfit, (2, 3)) if is_hip else tie_objects(outfit, key)
        if 33 <= outfit <= 38:
            layout = {6: (0, 0), 7: (2, 5), 8: (2, 5)}
        elif outfit in (109, 110, 111):
            layout = ({1: (0, 4), 2: (2, 5), 3: (2, 5)} if key == 'christie'
                      else {2: (0, 4), 3: (2, 5), 4: (2, 5)})
        elif 63 <= outfit <= 68:
            layout = {3 if key == 'tina' else 2: (0, 3)}
        elif key == 'hitomi' and outfit in (218, 245):
            layout = {4 if outfit == 218 else 3: (0, 3)}
        elif key == 'kasumi' and outfit == 48:
            layout = {4: (2, 5), 5: (2, 5)}
        elif outfit in MIXED_TIE_OUTFITS:
            layout = {2: (0, 4), 3: (0, 4), 4: (2, 5), 5: (2, 5)}
        elif (key, outfit) == ('tina', 10):
            layout = {2: (0, 4)}
        elif verified_tie_layout(outfit, key):
            layout = verified_tie_layout(outfit, key)
        else:
            count = 5 if outfit in WIDE_HIP_TIES else HIP_TIE_CHAINS.get(outfit, 4)
            layout = dict.fromkeys(expected, (2 if is_hip else 0, count))
        assert objects == set(layout)
        assert all(section[p+1] == layout[section[p+5]][0] for p in attachments)
        for target in sorted(objects):
            selected = [i for i, (kind, p) in enumerate(entries) if kind == 1
                        and struct.unpack_from('<2H', section, struct.unpack_from('<I', section, p+76)[0])
                        == (0xfff8, target)]
            assert len(selected) == layout[target][1]
            if not selected:
                continue
            oid, samples = trace(fd, key, outfit, selected, slots, cache, full_motion=True)
            assert oid == target and len(samples) == 6
            for pose, vertices in samples.items():
                native.setdefault(pose, {})[oid] = vertices
    else:
        for entry in range(14):
            oid, samples = trace(fd, key, outfit, entry, slots, cache)
            for pose, vertices in samples.items():
                native.setdefault(pose, {}).setdefault(oid,{}).update(vertices)
    poses = {pose:cache[pose][0] for pose in native}
    if variants:
        worlds = attachment_worlds(fd,key,outfit,poses)
        # Every colour variant must have the identical short records and copy lists.
        # Check its own mesh, materials and frozen/live GLBs as well.
        section = directory(assets[3])[0]
        for variant in variants:
            _,_,other = read_character(fd,key,variant)
            assert directory(other[3])[0] == section and other[-1] == assets[-1]
            draws, skipped = companion_draws(other[3])
            assert not skipped and objects.isdisjoint(draw['object'] for draw in draws)
            for oid in objects:
                (stream,) = read_mesh(other[2], oid).streams
                assert stream[2:] == (32, tie_vertex_count(variant, oid, key)), (key, variant, oid, stream)
            if 33 <= variant <= 38:
                rigid = dict(enumerate(read_mesh(other[2], 6).positions))
                for draws_at_pose in native.values():
                    draws_at_pose[6] = rigid
            verify_costume(fd,key,variant,dict(reversed(list(native.items()))),worlds,path)
    else:
        verify_costume(fd,key,outfit,native,{(*pose,1):w[0] for pose,w in poses.items()},path)


def check_single_ties(fd, key, path):
    for variants in tie_families(fd, key, count=1):
        check_family(fd, key, variants[0], path, variants)



if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--leifang-hair', action='store_true', help='Verify the two motions and both wardrobe selections')
    parser.add_argument('--head-hair', choices=['leifang', *HEAD_HAIR_SLOTS], help='Check a registered head against its own two motion timelines')
    parser.add_argument('--attachment-outfit', type=int, help='Compare every FFF8 draw on this wardrobe model')
    parser.add_argument('--mixed-ties', action='store_true', help='Check upper and hip attachments drawn together')
    parser.add_argument('--hip-ties', action='store_true', help='Compare the hip attachments in each verified costume')
    parser.add_argument('--single-ties', action='store_true', help='Check every registered single attachment for this wearer')
    parser.add_argument('--character', choices=list(roster()))
    parser.add_argument('--outfit', type=int, choices=(1,18,19,20))
    args = parser.parse_args()
    with args.iso.open('rb') as iso, TemporaryDirectory() as tmp:
        if args.attachment_outfit is not None:
            if not args.character:
                parser.error('--attachment-outfit requires --character')
            check_family(iso.fileno(), args.character, args.attachment_outfit, Path(tmp)/'frozen.glb', (args.attachment_outfit,))
            raise SystemExit(0)
        if args.leifang_hair or args.head_hair:
            check_head_hair(iso.fileno(), Path(tmp)/'frozen.glb', args.head_hair or 'leifang')
            raise SystemExit(0)
        if args.hip_ties or args.mixed_ties:
            for key in ([args.character] if args.character else roster()):
                groups = {}
                outfits = (*HIP_TIE_CHAINS, *WIDE_HIP_TIES)
                if args.mixed_ties:
                    outfits = [n for n in range(328) if verified_tie_layout(n, key)]
                for outfit in outfits:
                    cat = read_character(iso.fileno(), key, outfit)[2][3]
                    section, entries = directory(cat)
                    # A colour variant may have the same chain table but a different APV anchor.
                    group = (section, outfit if any(kind == 248 for kind, _ in entries) else None)
                    groups.setdefault(group, []).append(outfit)
                for variants in groups.values():
                    check_family(iso.fileno(), key, variants[0], Path(tmp)/'frozen.glb', variants)
            raise SystemExit(0)
        if args.single_ties:
            for key in ([args.character] if args.character else roster()):
                check_single_ties(iso.fileno(), key, Path(tmp)/'frozen.glb')
            raise SystemExit(0)
        if args.outfit is None:
            inventory(iso.fileno())
            for entry in (8,9,10):
                trace(iso.fileno(),'helena',-1,entry,(61,62))
        for key in ([args.character] if args.character else roster()):
            for outfit in ([args.outfit] if args.outfit else (1,18,19,20)):
                path = Path(tmp)/'frozen.glb'
                if outfit == 1:
                    for variants in tie_families(iso.fileno(),key):
                        check_family(iso.fileno(),key,variants[0],path,variants)
                else:
                    check_family(iso.fileno(),key,outfit,path)
