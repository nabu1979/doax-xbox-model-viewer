"""Compare the Disc 2 kas00 pose with the retail MOT reader, IK, hair and CAT vertex writer."""
import argparse
from itertools import islice
import math
from pathlib import Path
import struct

from check_fighting_hair import Replay
from check_reference import Glb
from disc import Disc
from doa2u_head import primary_draws, uses_split_wrists
from doa2u_pose import pose_matrices, prepare
from doa3_neck import joint_records
from fighting_costumes import catalog_from_iso
from joints import inverse_affine, xyz
from model_format import palette_matrices, palette_operations, read_mesh
from model_pose import identity, multiply
from playback import mirror
from exporter import apply
from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDX, UC_X86_REG_ESP


class NativeActor:
    actor, pose, track_buffer = 0x1e00000, 0x1e01000, 0x1f00000
    joints, samples, targets, vertices = 0x1800000, 0x1801000, 0x1810000, 0x1820000

    def __init__(self, rig, model, cat, select=5, *, hair=None, body_objects=()):
        self.select_id = select
        self.rig, self.model, self.cat = rig, model, cat
        self.native = n = Replay(True, rig, model, cat, register_hair=(select == 5 if hair is None else hair), body_objects=body_objects)
        self.records = joint_records(cat, skip_empty_slots=True)
        offsets = rig.word(rig.pos(0x6978e0 + 4*select))
        n.write(self.actor+0x34, offsets)
        n.write(self.actor+0x7cc, self.pose)
        # Native CAT registration sets this flag when the descriptor tagged -1 is >=2.
        main, = struct.unpack_from('<I',cat,4)
        variant, tag = struct.unpack_from('<Ii',cat,main)
        assert (variant,tag) == (2,-1)
        n.write(0x85072c, int(variant >= 2))
        # Run the original wrist-mode selector with the costume's registered joint pairs.
        n.write(0x855b5c, len(self.records))
        for i, (child,parent) in enumerate(self.records):
            n.cpu.mem_write(0x854f50+32*i+12, bytes([child,parent]))
        n.cpu.reg_write(UC_X86_REG_EDX,0)
        n.call(0x63360)
        assert n.read(0x855b6c)&255 == (3 if uses_split_wrists(cat) else 0)
        n.call(0x283730)  # Initialize the game's angle table and matrix stack.
        n.call(0x2841a0)
        n.write(self.actor+0x1c, 0x3f800000)
        n.call(0xee9c0, self.actor, offsets)

    def select(self, bank, slot):
        table, = struct.unpack_from('<I',bank,slot*4)
        self.select_table(bank, table)

    def select_table(self, bank, table):
        tracks = struct.unpack_from('<44I',bank,table)
        first = min(tracks)
        assert first < table < first+0x100000
        n = self.native
        n.cpu.mem_write(self.track_buffer,bank[first:table])
        pointers = self.track_buffer+table-first
        n.write(pointers, *(self.track_buffer+v-first for v in tracks))
        n.call(0xee660,self.actor,pointers)
        self.packed_root = tracks[3] == tracks[4] == tracks[5]
        if self.packed_root:
            # The battle reader selects mode 2 for an interleaved rotation triplet.
            self.root_group = struct.unpack_from('<3B', self.rig.data, self.rig.pos(0x699c68)).index(3)
            state = self.actor+0x548+0x54*self.root_group
            n.call(0xe1580, state, pointers+12)
            assert struct.unpack('<H', n.cpu.mem_read(state, 2))[0] == 2

    def frame(self, tick):
        n, a, p = self.native, self.actor, self.pose
        frame = tick+1  # The retail stream cursor starts at frame 1.
        n.call(0xe1220,a+0xb0,frame,p)
        n.write(a+0x84,n.read(p+4))
        for i in range(3):
            reader = 0xe1600 if self.packed_root and i == self.root_group else 0xe1300
            n.call(reader,a+0x548+0x54*i,frame,p+0x3c+12*i)
        for i in range(4):
            block = a+0x138+0x110*i
            n.call(0xe1220,block,frame,p+12+12*i)
            n.call(0xe1300,block+0x54,frame,p+96+12*i)
            n.call(0xe1400,block+0xa8,frame,p+192+8*i)
        n.call(0xf1450,a)
        return list(struct.iter_unpack('<16f',n.cpu.mem_read(0x876c20,32*64)))

    def joint_vertices(self, obj, samples, targets, relative):
        n = self.native
        ptr, = struct.unpack_from('<I',self.model,40+4*obj)
        count, start = struct.unpack_from('<2I',self.model,ptr+32)
        assert len(samples) < self.targets-self.samples and len(targets) < self.vertices-self.targets
        n.cpu.mem_write(self.vertices,self.model[start:start+32*count])
        n.cpu.mem_write(self.samples,bytes(samples))
        n.cpu.mem_write(self.targets,bytes(targets))
        # Resolve the original target offsets using the retail buffer registration routine.
        n.write(self.joints+0x24,self.vertices)
        n.buffers[obj] = self.vertices
        n.cpu.reg_write(UC_X86_REG_EAX,self.joints)
        n.cpu.reg_write(UC_X86_REG_ECX,self.targets)
        n.call(0x63890)
        n.write(self.joints,self.vertices,self.targets,self.samples)
        n.cpu.mem_write(0xea6080,struct.pack('<16f',*relative))
        n.cpu.reg_write(UC_X86_REG_EAX,self.joints)
        n.call(0x63780)
        return struct.iter_unpack('<3f3f8x',n.cpu.mem_read(self.vertices,count*32))


    def check_primary_strand_draw(self, worlds, obj, draw_bone):
        """Read the normal primary draw when its bone differs from the strand's simulation bone."""
        from unicorn import UC_HOOK_CODE
        n = self.native
        ctx, cat_addr = 0x1100000, 0x1200000
        matrices, rigid, palette = 0x1290000, 0x1292000, 0x1292010
        start, end = struct.unpack_from('<2I', self.cat, 4)
        for offset in range(start, end-7, 8):
            value, kind = struct.unpack_from('<II', self.cat, offset)
            if kind == 1:
                break
            assert kind
        else:
            raise ValueError('Missing primary draw list')
        n.cpu.mem_write(cat_addr+start, self.cat[start:end])
        n.write(ctx, n.objects, n.read(self.actor+0x34), cat_addr+start+value)
        n.write(ctx+0x28, matrices)
        n.write(ctx+0x30, 0x5af30, 0x5b940)
        n.cpu.mem_write(matrices, b''.join(struct.pack('<16f', *w) for w in worlds))
        handle = n.read(n.objects+4*obj)
        captured = []
        def draw(cpu, address, size, user):
            if cpu.reg_read(UC_X86_REG_ECX) == handle:
                assert address == rigid and n.read(handle+0x24) == n.buffers[obj]
                captured.append(bytes(cpu.mem_read(0xea6080, 64)))
        hooks = []
        prev = bytes(n.cpu.mem_read(0x64c8a8, 8))
        try:
            for callback in (rigid, palette):
                n.cpu.mem_write(callback, b'\xc3')
                hooks.append(n.cpu.hook_add(UC_HOOK_CODE, draw, begin=callback, end=callback))
            n.write(0x64c8a8, rigid, palette)
            n.call(0x5aef0, ctx, 0)
        finally:
            for h in hooks:
                n.cpu.hook_del(h)
            n.cpu.mem_write(0x64c8a8, prev)
        assert captured == [struct.pack('<16f', *worlds[draw_bone])], (obj, draw_bone, captured)

    def shared_draws(self, worlds, objects):
        """Run registration, the vertex writer and both retail draw lists on shared buffers."""
        from unicorn import UC_HOOK_CODE
        n = self.native
        ctx, cat_addr, obj_base = 0x1100000, 0x1200000, 0x1280000
        matrices, inverses, rigid, palette = 0x1290000, 0x1291000, 0x1292000, 0x1292010
        buffer = 0x1300000
        main, end, _, joint_section = struct.unpack_from('<4I', self.cat, 4)
        joint_addr = cat_addr + end
        assert joint_addr+len(self.cat)-joint_section <= obj_base
        n.cpu.mem_write(cat_addr+main, bytes(self.cat[main:end]))
        n.cpu.mem_write(joint_addr, bytes(self.cat[joint_section:]))
        for pos in range(main, end-7, 8):
            value, tag = struct.unpack_from('<Ii', self.cat, pos)
            assert tag
            if tag == 1:
                break
        else:
            raise ValueError("Missing primary CAT draw list")
        object_table = 0xeb34a0
        n.write(ctx, object_table, n.read(self.actor+0x34), cat_addr+main+value)
        n.write(ctx+0x28, matrices)
        n.write(ctx+0x30, 0x5af30, 0x5b940)
        joint_bones = {a for a, _ in self.records}
        for i, matrix in enumerate(worlds):
            n.cpu.mem_write(matrices+64*i, struct.pack('<16f', *matrix))
            if i in joint_bones:
                n.cpu.mem_write(inverses+64*i, struct.pack('<16f', *inverse_affine(matrix)))
        count, = struct.unpack_from('<I', self.model, 24)
        for obj in range(count):
            n.write(object_table+4*obj, obj_base+64*obj)
        sizes = {}
        for obj, _, _ in self.records.values():
            ptr, = struct.unpack_from('<I', self.model, 40+4*obj)
            count, start = struct.unpack_from('<2I', self.model, ptr+32)
            size = count*32
            assert size and buffer+size < self.joints
            n.cpu.mem_write(buffer, self.model[start:start+size])
            n.write(obj_base+64*obj+0x24, buffer)
            n.buffers[obj], sizes[obj] = buffer, size
            buffer += size
        n.call(0x639d0, 0, joint_addr)
        assert n.read(0x855b5c) == len(self.records)
        n.call(0x63940, 0, matrices, inverses)
        captures = {}
        def draw(cpu, address, size, user):
            pointer = cpu.reg_read(UC_X86_REG_ECX)
            obj, rem = divmod(pointer-obj_base, 64)
            assert rem == 0
            if obj in objects:
                target = n.read(pointer+0x24)
                if address == palette:
                    assert cpu.reg_read(UC_X86_REG_EDX) == 1
                    ptr, = struct.unpack_from('<I', self.model, 40+4*obj)
                    assert struct.unpack_from('<I', self.model, ptr+4) == (0,)
                world = bytes(cpu.mem_read(0xea6730 if address == palette else 0xea6080, 64))
                captures.setdefault(obj, []).append((target, world, bytes(cpu.mem_read(target, sizes[obj]))))
        for callback in (rigid, palette):
            n.cpu.mem_write(callback, b'\xc3')
            n.cpu.hook_add(UC_HOOK_CODE, draw, begin=callback, end=callback)
        n.write(0x64c8a8, rigid, palette)
        n.call(0x5aef0, ctx, 0)
        assert set(captures) == objects and all(len(rows) == 1 for rows in captures.values())
        n.call(0x63840, 0, matrices, rigid)
        result = {}
        for obj, rows in captures.items():
            first, second = rows
            assert first == second, f"Retail draws differ for shared OBJ {obj}"
            _, world, vertices = first
            result[obj] = struct.unpack('<16f', world), vertices
        return result


def retail_accessories(native, worlds):
    """Run the Disc 2 attachment registration and both normal-view draw paths."""
    from unicorn import UC_HOOK_CODE

    replay = native.native
    start, end = struct.unpack_from('<2I', native.cat, 8)
    section = native.cat[start:end]
    records = []
    for at in range(0, len(section)-7, 8):
        kind, pos = struct.unpack_from('<II', section, at)
        if kind == 255:
            break
        if kind == 3 and section[pos+2] in (1, 2):
            records.append(section[pos:pos+28])
    if not records:
        return []
    replay.write(replay.game.worlds, replay.worlds)
    replay.write(replay.game.objects, replay.objects)
    for bone, world in enumerate(worlds):
        replay.cpu.mem_write(replay.worlds + 64*bone, struct.pack('<16f', *world))
    draws = []
    def capture(cpu, address, size, user):
        if address == 0x288e40:
            assert cpu.reg_read(UC_X86_REG_EDX) == 0x100
            assert replay.read(cpu.reg_read(UC_X86_REG_ESP)+4) == 0x3f800000
        draws.append((address, cpu.reg_read(UC_X86_REG_ECX),
                      struct.unpack('<16f', cpu.mem_read(0xea6080, 64))))

    hooks = []
    for routine, ret in ((0x288aa0, b'\xc3'), (0x288e40, b'\xc2\x04\x00')):
        replay.cpu.mem_write(routine, ret)
        hooks.append(replay.cpu.hook_add(UC_HOOK_CODE, capture, begin=routine, end=routine))
    result = []
    try:
        for record in records:
            obj, mode = struct.unpack_from('<HB', record)
            if obj in replay.vertex_counts:
                # Read the same buffer the original hair solver just wrote.
                handle = replay.read(replay.objects+4*obj)
                buffer, vertices = replay.buffers[obj], replay.vertex_counts[obj]
            else:
                handle, buffer = 0x1200000, 0x1210000
                pointer, = struct.unpack_from('<I', native.model, 40+4*obj)
                vertices, source = struct.unpack_from('<2I', native.model, pointer+32)
                assert 0 < vertices*32 <= 0x40000
                replay.write(replay.objects+4*obj, handle)
                replay.write(handle+0x24, buffer)
                replay.cpu.mem_write(buffer, native.model[source:source+32*vertices])
            replay.cpu.mem_write(0x1100000, record)
            replay.call(0x4e0f0, 0x1101000, 0x1100000)
            draws.clear()
            replay.write(0x8504ec, 0)
            replay.call(0x56750, 0x1101000)
            (entry, actual_handle, matrix), = draws
            assert entry == (0x288aa0 if mode == 1 else 0x288e40) and actual_handle == handle
            for mask in ((0x8000,) if mode == 1 else (0x8000, 0x0800)):
                replay.write(0x8504ec, mask)
                replay.call(0x56750, 0x1101000)
                assert len(draws) == 1
            result.append((obj, matrix, replay.cpu.mem_read(buffer, 32*vertices)))
    finally:
        for hook in hooks:
            replay.cpu.hook_del(hook)
        replay.write(0x8504ec, 0)
    return result


def compare_meshes(native, worlds, head, blob, stem="kas00", cloth_frames=None, cloth_draws=(), chest=None):
    model, cat, rig = native.model, native.cat, native.rig
    actual = Glb(blob)
    expected = {}
    offsets, _ = prepare(rig, native.select_id)
    def rigid(v,n,matrix):
        return mirror(xyz(matrix,v,True)), mirror(xyz(matrix,n))
    for op,sel,obj in primary_draws(cat):
        mesh = read_mesh(model, obj, ultimate=True)
        if op == 1:
            points = list(mesh.positions)
            normals = list(mesh.normals)
            if sel >= 128:
                sel = native.native.cpu.mem_read(0x64c930 + sel, 1)[0]
            if head is not None and obj == native.native.head:
                assert sel == 1
                for i,v in zip(sorted(native.native.targets[obj]),head,strict=True):
                    points[i] = v
                replay = native.native
                for v in replay.normal_targets.get(obj, ()):
                    normals[v] = struct.unpack('<3f', replay.cpu.mem_read(replay.buffers[obj]+32*v+12, 12))
            if obj in native.native.embedded_parents:
                if sel != native.native.embedded_parents[obj]:
                    native.check_primary_strand_draw(worlds, obj, sel)
                replay = native.native
                raw = replay.cpu.mem_read(replay.buffers[obj], 32*replay.vertex_counts[obj])
                points, normals = zip(*((row[:3], row[3:]) for row in struct.iter_unpack('<6f8x', raw)))
            if cloth_frames and obj in cloth_frames:
                parent, raw, writes = cloth_frames[obj]
                assert sel == parent and len(raw) == 32*len(points)
                if obj == native.native.head or obj in native.native.embedded_parents:
                    assert not writes.intersection(native.native.writes[obj]), 'Overlapping garment writes'
                    points, normals = list(points), list(normals)
                    for v in {i//32 for i in writes if i%32 < 12}:
                        points[v] = struct.unpack_from('<3f', raw, 32*v)
                    for v in {i//32 for i in writes if 12 <= i%32 < 24}:
                        normals[v] = struct.unpack_from('<3f', raw, 32*v+12)
                else:
                    points, normals = zip(*((r[:3], r[3:]) for r in struct.iter_unpack('<6f8x', raw)))
            if chest and obj == chest.obj:
                changed = {offset // 32 for offset in chest.native.writes[obj]}
                raw = chest.stream()
                points = list(points)
                for vertex in changed:
                    points[vertex] = struct.unpack_from('<3f', raw, 32*vertex)
            expected[obj] = [rigid(v,n,worlds[sel]) for v,n in zip(points,normals,strict=True)]
        else:
            at = rig.pos(0x64c8b0+16*sel)
            matrices = palette_matrices(palette_operations(rig.data[at:at+16]), offsets,worlds)
            expected[obj] = [(apply(matrices,w,v,True),apply(matrices,w,n,False))
                             for w,v,n in zip(mesh.weights,mesh.positions,mesh.normals,strict=True)]
    replay = native.native
    strand_draws = [(obj, matrix, bytes(replay.cpu.mem_read(replay.buffers[obj], 32*replay.vertex_counts[obj])))
                    for obj, matrix in replay.direct_draws]
    accessories = retail_accessories(native, worlds)
    for (a,b),(obj,samples,targets) in native.records.items():
        relative = multiply(worlds[b],inverse_affine(worlds[a]))
        rows = native.joint_vertices(obj,samples,targets,relative)
        expected[obj] = [rigid(row[:3],row[3:],worlds[a]) for row in rows]
    overlaps = {o for _, _, o in primary_draws(cat)} & {o for o, _, _ in native.records.values()}
    if overlaps:
        for obj, (world, data) in native.shared_draws(worlds, overlaps).items():
            expected[obj] = [rigid(row[:3], row[3:], world) for row in struct.iter_unpack('<3f3f8x', data)]
    if native.select_id == 5:
        assert len(expected) == 31  # Original primary and joint meshes.
    # Keep each submission. Lei Fang 24 queues the same translucent OBJ twice.
    by_object = {obj: [rows] for obj, rows in expected.items()}
    opaque_cloth = set()
    for obj, matrix, raw in cloth_draws:
        if obj in expected:
            assert obj not in opaque_cloth
            assert len(expected[obj]) == len(raw)//32
            for row, (pos, norm) in zip(struct.iter_unpack('<6f8x', raw), expected[obj], strict=True):
                source_pos, source_norm = rigid(row[:3], row[3:], matrix)
                assert math.dist(pos, source_pos) < 1e-5 and math.dist(norm, source_norm) < 1e-5
            opaque_cloth.add(obj)
        else:
            by_object.setdefault(obj, []).append([rigid(row[:3], row[3:], matrix)
                                                 for row in struct.iter_unpack('<6f8x', raw)])
    for obj, matrix, raw in [*strand_draws, *accessories]:
        assert obj not in expected
        by_object.setdefault(obj, []).append([rigid(row[:3], row[3:], matrix)
                                             for row in struct.iter_unpack('<6f8x', raw)])
    nodes = [node for node in actual.doc['nodes'] if 'mesh' in node]
    assert sum(map(len, by_object.values())) == len(nodes)
    pos_error = normal_error = 0.
    for node in nodes:
        obj = int(node['name'].removeprefix(stem+'_obj_'))
        matrix = node.get('matrix',identity())
        primitives = actual.doc['meshes'][node['mesh']]['primitives']
        if obj in overlaps or obj in opaque_cloth:
            assert all(actual.doc['materials'][p['material']].get('alphaMode', 'OPAQUE') == 'OPAQUE'
                       for p in primitives)
        attrs = primitives[0]['attributes']
        def vectors(name):
            if name == 'NORMAL' and 'targets' in primitives[0]:
                return actual.static_normals(actual.doc['meshes'][node['mesh']], primitives[0])
            accessor = actual.doc['accessors'][attrs[name]]
            return struct.iter_unpack('<3f',actual.view(accessor['bufferView']))
        for (pos,normal),v,n in zip(by_object[obj].pop(0),vectors('POSITION'),vectors('NORMAL'),strict=True):
            pos_error = max(pos_error,math.dist(pos,xyz(matrix,v,True)))
            normal_error = max(normal_error,math.dist(normal,xyz(matrix,n)))
    assert not any(by_object.values())
    return pos_error, normal_error


def retail_pose_frames(iso, session, actor, slot, count):
    from check_fighting_action_chains import action_sources
    from viewer_session import action_bank

    motions = session.clips
    if slot >= motions.TAG_BASE:
        partner, source = divmod(slot - motions.TAG_BASE, motions.TAG_SLOTS)
        bank = motions.tags[partner]
        actor.select_table(bank.data, bank.tables[source])
        for tick in range(count):
            yield actor.frame(tick)
        return
    if slot >= motions.ACTION_BASE:
        _, _, archives = catalog_from_iso(iso)
        filename = action_bank(session.fighter)
        entry, = (e for e in archives['doa2/datahdd.afs'].values() if e['name'].lower() == filename)
        with iso.open('rb') as disc:
            commands = Disc(disc.fileno()).read(entry['offset'], entry['size'])
        sources = action_sources(session, commands, slot - motions.ACTION_BASE)
        bank = motions.personal.data
    else:
        bank = motions.common.data if slot >= motions.COMMON_BASE else motions.personal.data
        source = slot - motions.COMMON_BASE if slot >= motions.COMMON_BASE else slot
        sources = ((source, tick) for tick in range(count))

    previous_slot, previous_tick = None, -1
    for source, tick in islice(sources, count):
        if source != previous_slot or tick <= previous_tick:
            actor.select(bank, source)
        yield actor.frame(tick)
        previous_slot, previous_tick = source, tick


def check(iso, slot, tick=None, candidate=None, costume=0, character="kasumi"):
    from viewer_session import open_session
    with iso.open('rb') as f:
        session = open_session(f.fileno(), character, -1, costume, character)
    if not session.ultimate:
        raise ValueError('Expected DOA2 Ultimate Disc 2')
    rig, model, cat, stem = session.rig, bytes(session.model), bytes(session.cat), session.stem
    clip = session.clips[slot]
    if tick is not None and not 0 <= tick < clip.count:
        raise ValueError('Tick outside clip')
    prepared = prepare(rig,session.select)
    native = NativeActor(rig,model,cat,session.select,hair=session.has_hair, body_objects=session.body_strands)
    used = {s for op,s,_ in primary_draws(cat) if op == 1} | {v for pair in native.records for v in pair}
    used = {native.native.cpu.mem_read(0x64c930+i, 1)[0] if i >= 128 else i for i in used}
    head = None
    from check_doa2u_native_skirt import Disc2Cloth, Disc2ClothSubmission, garment_bindings, mesh_buffers
    garments = [Disc2Cloth(session, parent=parent, obj=obj, entry=entry)
                for parent, obj, entry in garment_bindings(session)] if tick is not None else []
    from doa2u_skirt import Disc2Skirt
    shared = {obj: Disc2ClothSubmission(session, obj, garments)
              for _, _, obj in Disc2Skirt.opaque_primary_panels.get(stem, ())} if garments else {}
    for piece in garments:
        actor = native.native
        assert piece.targets.isdisjoint(actor.anchor_sources.get(piece.obj, ()))
        assert piece.targets.isdisjoint(actor.normal_sources.get(piece.obj, ()))
        assert piece.normal_sources.isdisjoint(actor.targets.get(piece.obj, ()))
    chest = None
    if session.chest and tick is not None:
        from check_doa2u_chest import NativeChest
        chest = NativeChest(session)
    shared_writers = []
    if chest:
        engines = [native.native, *(p.actor.native for p in garments), *(submit.native for submit in shared.values())]
        shared_writers = [NativeChest(session, engine) for engine in engines if chest.obj in engine.buffers]
    cloth_frames = {}
    matrix_error = center_error = 0.
    count = clip.count if tick is None else tick+1
    for frame, worlds in enumerate(retail_pose_frames(iso, session, native, slot, count)):
        pose = clip.sample(frame)
        if chest:
            assert chest.step(worlds) == session.chest.weight(clip, frame)
        if native.packed_root:
            raw = native.native.cpu.mem_read(native.pose+0x3c+12*native.root_group, 12)
            assert struct.unpack('<3I', raw) == tuple(angle.units for angle in pose[3:6])
        actual = pose_matrices(prepared,pose, split_wrists=uses_split_wrists(cat), body_objects=session.body_strands)
        for i in used:
            matrix_error = max(matrix_error, max(abs(a-b) for a,b in zip(actual[i],worlds[i])))
            center_error = max(center_error, math.dist(actual[i][12:15],worlds[i][12:15]))
        frames = [(garment, garment.step(frame, worlds)[0]) for garment in garments]
        if frame == tick:
            cloth_frames = mesh_buffers(frames)
        if tick is not None and session.has_hair:
            head = native.native.frame(frame,worlds).get(native.native.head)
        shared_draws = {obj: submit.step(frame, worlds, native.native) for obj, submit in shared.items()}
        # Preserve each preceding writer's trace, then use the real APV writer on the
        # same GPU buffer, including the data seen when the next frame starts.
        for writer in shared_writers:
            n = writer.native
            trace = n.writes[writer.obj].copy()
            n.writes[writer.obj].clear()
            assert writer.step(worlds) == session.chest.weight(clip, frame)
            assert n.writes[writer.obj] == chest.native.writes[chest.obj]
            n.writes[writer.obj] = trace

    print('slot',slot,'frames',frame+1,'max matrix component',matrix_error,'max joint center distance',center_error)
    assert matrix_error < 1e-5 and center_error < 1e-6
    if tick is not None:
        blob = candidate.read_bytes() if candidate else session.preview(slot, tick)
        cloth_draws = [shared_draws.get(piece.obj, (piece.obj, piece.draw_matrix, raw))
                       for piece, raw in frames if piece.separate]
        errors = compare_meshes(native,worlds,head,blob,stem,cloth_frames,cloth_draws,chest)
        print('All meshes, max world position / transformed normal distance', errors)
        assert max(errors) < 1e-5, errors


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--character', default='kasumi')
    parser.add_argument('--costume', type=int, default=0)
    parser.add_argument('--motion', type=int, required=True)
    parser.add_argument('--tick', type=int, help='Also compare all mesh vertices at this zero-based frame')
    parser.add_argument('--compare-glb', type=Path, help='A full-body GLB saved on Android at that frame')
    args = parser.parse_args()
    if args.compare_glb and args.tick is None:
        parser.error('--compare-glb requires --tick')
    check(args.iso,args.motion,args.tick,args.compare_glb,args.costume,args.character)
