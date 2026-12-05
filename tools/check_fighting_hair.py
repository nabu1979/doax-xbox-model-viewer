"""Replay the two verified kas00 hair updates from a user-supplied ISO (requires Unicorn)."""
import argparse
from dataclasses import dataclass
import math
from pathlib import Path
import struct

from check_fighting_shapes import kasumi_assets
from check_reference import Glb, compare
from fighting_head_strands import copy_vertices, head_strands
from doa2u_head import head_glb
from doa3_object import body_glb
from joints import inverse_affine, xyz
from fighting_hair import KasumiHair, disc2_contact_frame, doa3_hair_worlds, upper_offsets, upper_pose
from playback import mirror
from model_pose import identity
from unicorn import UC_ARCH_X86, UC_HOOK_CODE, UC_HOOK_MEM_WRITE, UC_MODE_32, Uc
from unicorn.x86_const import UC_X86_REG_CR4, UC_X86_REG_EAX, UC_X86_REG_ECX
from unicorn.x86_const import UC_X86_REG_EBP, UC_X86_REG_EDX, UC_X86_REG_EIP, UC_X86_REG_ESI, UC_X86_REG_ESP


@dataclass(frozen=True)
class Addresses:
    register: int
    reset: int
    advance: int
    worlds: int
    inverses: int
    objects: int
    lock: int
    stage_height: int


DOA2U = Addresses(0x4bed0, 0x58d30, 0x591a0, 0x850504, 0x80b7a0, 0x80b7a4, 0x346190, 0x146920)
DOA3 = Addresses(0x3bce0, 0x3bdd0, 0x3c080, 0x56cd9c, 0x4e0750, 0x4e0754, 0x1dddc0, 0xdbff0)


class Replay:
    """Isolate one actor's hair, with a flat stage and host-backed vertex buffers."""
    worlds, inverses, objects = 0x1a04000, 0x1a06000, 0x1a08000
    section, records, states = 0x1c00000, 0x1c10000, 0x1c20000
    stop, stack = 0x1d22000, 0x1d30004

    def __init__(self, ultimate, rig, model, cat, *, chest_contacts=True, register_hair=True, body_objects=()):
        self.ultimate = ultimate
        self.game = DOA2U if ultimate else DOA3
        self.head = None
        self.cpu = cpu = Uc(UC_ARCH_X86, UC_MODE_32)
        cpu.mem_map(0x10000, 0x2100000)
        for _, address, _, offset, size in rig.sections:
            if size:
                cpu.mem_write(address, rig.data[offset:offset+size])
        cpu.reg_write(UC_X86_REG_CR4, cpu.reg_read(UC_X86_REG_CR4) | 0x200)
        cpu.mem_write(self.stop, bytes.fromhex('db e3'))  # FNINIT
        cpu.emu_start(self.stop, self.stop+2)
        cpu.mem_write(self.game.stage_height, bytes.fromhex('d9 ee c3'))  # return 0.0 in ST(0)
        self.write(self.game.worlds, self.worlds)
        self.write(self.game.inverses, self.inverses)
        self.write(self.game.objects, self.objects)
        self.buffers, self.targets, self.writes = {}, {}, {}
        self.next_buffer = 0x3000000
        self.direct_draws = []
        self.rigid_objects = set()
        self.anchor_sources = {}
        self.normal_sources = {}
        self.embedded_parents = {}
        self.normal_targets = {}
        self.vertex_counts = {}
        self.pose_bones = {0, 1}
        self.prop = None
        cpu.hook_add(UC_HOOK_CODE, self.lock, begin=self.game.lock, end=self.game.lock)
        cpu.mem_write(self.game.lock, bytes((0xc2, 8 if ultimate else 20, 0)))
        if not register_hair:
            return
        start, end = struct.unpack_from('<2I', cat, 8)
        data = cat[start:end]
        assert len(data) <= self.records-self.section
        cpu.mem_write(self.section, data)
        self.chains = []
        if ultimate:
            # Observe the rigid-link and direct-buffer draws at their call sites.
            # Later type-3 submissions can reuse the same object and renderer.
            def capture_layer(machine, address, size, user):
                obj, remainder = divmod(machine.reg_read(UC_X86_REG_ECX)-0x1b00000, 256)
                assert remainder == 0 and obj in self.buffers
                self.direct_draws.append((obj, struct.unpack('<16f', machine.mem_read(0xea6080, 64))))
            cpu.mem_write(0x288aa0, bytes((0xc3,)))
            for site in (0x50362, 0x504cc, 0x50925, 0x53670, 0x5404b):
                cpu.hook_add(UC_HOOK_CODE, capture_layer, begin=site, end=site)
        else:
            def capture_draw(machine, address, size, user):
                obj = (machine.reg_read(UC_X86_REG_EAX)-0x1b00000)//256
                assert obj in self.buffers
                self.direct_draws.append((obj, struct.unpack('<16f', machine.mem_read(0xa49220,64))))
            cpu.mem_write(0x17d900, b'\xc3')
            cpu.hook_add(UC_HOOK_CODE, capture_draw, begin=0x17d900, end=0x17d900)
        for at in range(0, len(data), 8):
            kind, src = struct.unpack_from('<2I', data, at)
            if kind == 255:
                break
            if kind == 1:
                bone = data[src+1]
                if bone != 1:
                    target, = struct.unpack_from('<I', data, src+0x4c)
                    selector, obj = struct.unpack_from('<2H', data, target)
                    key = (bone, obj) if selector == 0xfffe else obj if selector in (0xfffd, 0xffff) else selector
                    if key not in body_objects:
                        continue
                self.pose_bones.add(bone)
                self.register(data, src, chest_contacts, model)
        else:
            raise ValueError('Missing end of secondary directory')
        prop_slot = 128 if ultimate else 255
        if prop_slot in self.pose_bones:
            props = []
            for at in range(0, len(data)-7, 8):
                kind, src = struct.unpack_from('<2I', data, at)
                if kind == 255:
                    break
                if kind == 0 and data[src+2]:
                    props.append(src)
            if len(props) == 1:
                src, = props
                self.prop = 0x1980000
                oid, = struct.unpack_from('<H', data, src+50)
                self.install_buffer(model, oid)
                self.pose_bones.add(data[src+1])
                if ultimate:
                    self.call(0x4db40, self.prop, self.section+src)
                else:
                    self.write(0xa49264, 0x1960000)
                    cpu.reg_write(UC_X86_REG_EDX, self.section+src)
                    cpu.reg_write(UC_X86_REG_ECX, self.prop)
                    self.call(0x40bf0)
        read_only = self.anchor_sources.keys() - self.buffers.keys()
        for obj in read_only:
            self.install_buffer(model, obj)
            del self.targets[obj]
        if self.ultimate and (self.rigid_objects or any(b >= 128 for b in self.pose_bones)):
            self.call(0x283730)
            self.call(0x2841a0)
        self.expected = {oid: {32*v+i for v in targets for i in range(12)}
                         for oid, targets in self.targets.items()}
        self.expected.update({obj: set() for obj in read_only})
        for oid, vertices in self.normal_targets.items():
            self.expected[oid].update(32*v+i for v in vertices for i in range(12, 24))

    def write(self, address, *values):
        self.cpu.mem_write(address, struct.pack(f'<{len(values)}I', *values))

    def read(self, address):
        return struct.unpack('<I', self.cpu.mem_read(address, 4))[0]

    def call(self, routine, *args):
        self.write(self.stack, self.stop, *args)
        self.cpu.reg_write(UC_X86_REG_ESP, self.stack)
        self.cpu.emu_start(routine, self.stop, count=5000000)
        if self.cpu.reg_read(UC_X86_REG_EIP) != self.stop:
            raise RuntimeError(f'Native call {routine:#x} failed to return')

    def install_buffer(self, model, oid):
        obj, = struct.unpack_from('<I', model, 40+4*oid)
        count, start = struct.unpack_from('<2I', model, obj+(32 if self.ultimate else 16))
        assert count > 0 and start+32*count <= len(model)
        actor_obj, buffer = 0x1b00000+256*oid, self.next_buffer
        # Keep the original guard region for small meshes. Lei Fang's 8,877
        # head vertices also need their last page covered by the write trace.
        span = max(0x40000, (32*count + 0x1fff) & ~0xfff)
        self.next_buffer = buffer + span
        self.cpu.mem_map(buffer, span)
        self.write(self.objects+4*oid, actor_obj)
        self.write(actor_obj+(36 if self.ultimate else 20), buffer)
        self.cpu.mem_write(buffer, model[start:start+32*count])
        self.buffers[oid], self.vertex_counts[oid] = buffer, count
        self.targets[oid], self.writes[oid] = set(), set()

        def observe(cpu, access, address, size, value, user):
            self.writes[oid].update(range(address-buffer, address-buffer+size))

        self.cpu.hook_add(UC_HOOK_MEM_WRITE, observe, begin=buffer, end=buffer+span-1)

    def lock(self, cpu, ip, size, user):
        stack = cpu.reg_read(UC_X86_REG_ESP)
        buffer = self.read(stack+4)
        assert buffer in self.buffers.values()
        if self.ultimate:
            cpu.reg_write(UC_X86_REG_EAX, buffer)
        else:
            self.write(self.read(stack+16), buffer)

    def register(self, data, src, chest_contacts, model):
        index = len(self.chains)
        anchor, = struct.unpack_from('<I', data, src+0x44)
        if self.ultimate and anchor:
            assert anchor % 32 == 0
            self.anchor_sources.setdefault(data[src+2], set()).add(anchor//32)
        record, state = self.records+0x68*index, self.states+0x1000*index
        contact, = struct.unpack_from('<I', data, src+0x48)
        while contact and data[contact+1] != 255:
            self.pose_bones.add(data[contact])
            contact += 28
        sibling, = struct.unpack_from('<I', data, src+0x60)
        for block in (src+0x4c, sibling):
            if not block:
                continue
            target, points, copies = struct.unpack_from('<3I', data, block)
            selector, oid = struct.unpack_from('<2H', data, target)
            publishes_frame = not self.ultimate and selector == 0xfffd
            rigid = ((selector < 0x1000 or publishes_frame) and not (anchor or sibling)
                     and (self.ultimate or not (points or copies)))
            if rigid:
                if publishes_frame:
                    self.write(0xa49264, 0x1960000)
                start = target + 2*publishes_frame
                for oid, in struct.iter_unpack('<H', data[start:start+2*data[src]]):
                    assert oid < struct.unpack_from('<I', model, 24)[0]
                    self.rigid_objects.add(oid)
                    if oid not in self.buffers:
                        self.install_buffer(model, oid)
                continue
            assert selector == 0xfffe or (selector == 0xffff and (self.ultimate or not sibling))
            if selector == 0xfffe and data[src+1] != 1:
                self.embedded_parents[oid] = data[src+1]
            if block == src+0x4c and selector == 0xfffe and data[src+1] == 1:
                if self.head is not None:
                    assert oid == self.head
                self.head = oid
            if oid not in self.buffers:
                self.install_buffer(model, oid)
            self.targets[oid].update(copy_vertices(data, points, copies, data[src], self.vertex_counts[oid]))
        secondary_fields = range(sibling, sibling+20, 4) if sibling else ()
        for at in (*range(src+0x48, src+0x64, 4), *secondary_fields):
            offset, = struct.unpack_from('<I', data, at)
            if offset:
                assert offset < len(data)
                self.write(self.section+at, self.section+offset)
        for block in (src+0x4c, sibling):
            if block:
                normals, = struct.unpack_from('<I', data, block+0x10)
                if normals:
                    resource, = struct.unpack_from('<I', data, block)
                    _, oid = struct.unpack_from('<2H', data, resource)
                    count, start = struct.unpack_from('<2I', data, normals)
                    sources = struct.unpack_from(f'<{count}I', data, start)
                    self.normal_sources.setdefault(oid, set()).update(v//32 for v in sources if v)
                    destinations = self.normal_targets.setdefault(oid, set())
                    for side in (16, 20):
                        cursor, = struct.unpack_from('<I', data, normals+side)
                        if not cursor:
                            continue
                        for _ in range(count):
                            copies, = struct.unpack_from('<I', data, cursor)
                            assert copies <= self.vertex_counts[oid]
                            cursor += 4
                            for offset, in struct.iter_unpack('<I', data[cursor:cursor+4*copies]):
                                vertex, component = divmod(offset, 32)
                                assert component == 12 and vertex < self.vertex_counts[oid]
                                destinations.add(vertex)
                            cursor += 4*copies
                    for field in (4, 8, 12, 16, 20):
                        rel, = struct.unpack_from('<I', data, normals+field)
                        if rel:
                            assert rel < len(data)
                            self.write(self.section+normals+field, self.section+rel)
        if not chest_contacts and struct.unpack_from('<I', data, src+0x48)[0]:
            # Counterfactual: only omit bone 0. Preserve the head contacts and their order.
            pos, = struct.unpack_from('<I', data, src+0x48)
            filtered = bytearray()
            while data[pos+1] != 255:
                assert data[pos] in (0, 1)
                if data[pos] == 1:
                    filtered.extend(data[pos:pos+28])
                pos += 28
            temporary = self.states+0x40000+0x800*index
            assert len(filtered)+4 <= 0x800
            self.cpu.mem_write(temporary, bytes(filtered)+data[pos:pos+4])
            self.write(self.section+src+0x48, temporary)
        if self.ultimate:
            pointer = 0x1a00000
            self.write(pointer, state)
            self.call(self.game.register, record, self.section+src, pointer)
        else:
            self.cpu.reg_write(UC_X86_REG_EAX, record)
            self.cpu.reg_write(UC_X86_REG_ECX, self.section+src)
            self.call(self.game.register, state)
        self.chains.append(record)

    def frame(self, tick, worlds):
        if self.ultimate and any(b >= 128 for b in self.pose_bones):
            # Use the retail builder, including its original bone remapping and rotations.
            self.cpu.mem_write(0x875c20, b''.join(struct.pack('<16f', *m) for m in worlds))
            self.call(0x4b920, 0)
        if not self.ultimate and self.pose_bones.intersection((19, 20)):
            # Run the Japanese 3.1 wrist follow-up on all seventeen supplied body matrices.
            self.cpu.mem_write(self.worlds, b''.join(struct.pack('<16f', *m) for m in worlds[:17]))
            bp = self.stack + 256
            self.write(bp+12, self.worlds)
            self.write(bp-12, 0)
            self.cpu.reg_write(UC_X86_REG_ESP, self.stack)
            self.cpu.reg_write(UC_X86_REG_EBP, bp)
            self.cpu.emu_start(0x9f385, 0x9f532, count=10000)
            assert self.cpu.reg_read(UC_X86_REG_EIP) == 0x9f532
            worlds = list(worlds)
            for bone in (19, 20):
                actual = struct.unpack('<16f', self.cpu.mem_read(self.worlds+64*bone, 64))
                assert max(abs(x-y) for x,y in zip(actual,worlds[bone],strict=True)) < 1e-5
                worlds[bone] = actual
        for bone in self.pose_bones:
            if (self.ultimate and bone >= 128) or (self.prop and bone == 255):
                continue
            matrix = worlds[bone]
            self.cpu.mem_write(self.worlds+64*bone, struct.pack('<16f', *matrix))
            self.cpu.mem_write(self.inverses+64*bone, struct.pack('<16f', *inverse_affine(matrix)))
        self.direct_draws.clear()
        for writes in self.writes.values():
            writes.clear()
        if self.prop:
            if self.ultimate:
                if tick:
                    self.call(0x53680, 0, 0, self.prop, 0)
                else:
                    self.call(0x535b0, self.prop)
            else:
                self.cpu.reg_write(UC_X86_REG_ESI, self.prop)
                self.cpu.reg_write(UC_X86_REG_EAX, 0)
                if tick:
                    self.call(0x40e80, 0, 0)
                else:
                    self.call(0x40d10)
        if tick == 0:
            for record in self.chains:
                if self.ultimate:
                    self.call(self.game.reset, record)
                else:
                    self.cpu.reg_write(UC_X86_REG_ESI, record)
                    self.call(self.game.reset)
        elif self.ultimate:
            self.call(self.game.advance, self.records, len(self.chains))
        else:
            self.cpu.reg_write(UC_X86_REG_EAX, len(self.chains))
            self.cpu.reg_write(UC_X86_REG_ECX, self.records)
            self.call(self.game.advance)
        assert self.writes == self.expected, f'Unexpected native vertex writes on frame {tick}'
        positions = {}
        for oid, targets in self.targets.items():
            raw = self.cpu.mem_read(self.buffers[oid], self.vertex_counts[oid]*32)
            positions[oid] = [struct.unpack_from('<3f', raw, 32*v) for v in sorted(targets)]
            assert all(math.isfinite(x) for xyz in positions[oid] for x in xyz)
        return positions


def controlled_pose(tick, moving):
    chest, head = identity(), identity()
    chest[13] = head[13] = 1.
    if moving:
        head[12] = .04*math.sin(.15*tick)
    return chest, head


def main(iso):
    edition, ultimate, rig, model, cat, _ = kasumi_assets(iso)
    sizes, _ = head_strands(model, cat, ultimate, ())
    results = {}
    for moving, chest in ((True, True), (False, True), (True, False)):
        replay = Replay(ultimate, rig, model, cat, chest_contacts=chest)
        assert (len(replay.chains), len(replay.targets[replay.head]), len(replay.targets[0])) == (sizes[0], *sizes[2:])
        for tick in range(31):
            final = replay.frame(tick, controlled_pose(tick, moving))
        results[moving, chest] = final
    # Lower the same actor until even its roots can start below a flat floor.
    for height in (.15, .04, .0, -.03, -.15):
        actor = KasumiHair(model, cat, ultimate=ultimate)
        replay = Replay(ultimate, rig, model, cat)
        errors = [0., 0.]
        for tick in range(16):
            worlds = controlled_pose(tick, True)
            for matrix in worlds:
                matrix[13] = height
            native = replay.frame(tick, worlds)
            portable = actor.step(worlds)
            errors = list(map(max, errors, compare_frame(replay, actor, native, portable)))
        print(edition, 'actor height', height, 'max vertex/state error', *errors)
    baseline = results[True, True]
    for oid in baseline:
        for label, control in (('stationary head', (False, True)), ('omit chest contacts', (True, False))):
            changes = [math.dist(a,b) for a,b in zip(baseline[oid], results[control][oid])]
            affected = sum(d > 1e-5 for d in changes)
            assert affected > 0 and max(changes) > 1e-3
            print(edition, 'OBJ', oid, label, 'changed', affected, '/', len(changes), 'max', max(changes))


def compare_frame(replay, actor, native, actual):
    vertex_error = state_error = 0.
    for oid, rows in native.items():
        assert actual[oid].keys() == replay.targets[oid]
        for vertex, expected in zip(sorted(replay.targets[oid]), rows, strict=True):
            vertex_error = max(vertex_error, math.dist(actual[oid][vertex], expected))
    for obj, surface in actor.surfaces.items():
        normals = surface.normals(actual[obj])
        assert normals.keys() == replay.normal_targets[obj]
        buffer = replay.cpu.mem_read(replay.buffers[obj], 32*replay.vertex_counts[obj])
        normal_error = max(math.dist(n, struct.unpack_from('<3f', buffer, 32*v+12)) for v,n in normals.items())
        assert normal_error < 1e-5, ('hair normal', obj, normal_error)
    for chain, links in enumerate(actor.links):
        raw = replay.cpu.mem_read(replay.states+0x1000*chain, 64*len(links))
        for i, states in enumerate(links):
            for j, xyz in enumerate(states):
                expected = struct.unpack_from('<3f', raw, 64*i+16*j)
                state_error = max(state_error, math.dist(xyz, expected))
    assert max(vertex_error, state_error) < 1e-5, (vertex_error, state_error)
    return vertex_error, state_error


def motion_frame(iso, motion, tick, output, candidate=None):
    """Replay from clip start. Both experiments receive exactly the same sampled pose."""
    edition, ultimate, rig, model, cat, clip = kasumi_assets(iso, motion=motion)
    if not 0 <= tick < clip.count:
        raise ValueError(f'Frame must be in 0..{clip.count-1}')
    head_strands(model, cat, ultimate, ())
    native = Replay(ultimate, rig, model, cat)
    control = Replay(ultimate, rig, model, cat, chest_contacts=False)
    offsets = upper_offsets(ultimate, rig)
    actor = KasumiHair(model, cat, ultimate=ultimate)
    max_difference = vertex_error = state_error = 0.
    for frame in range(tick+1):
        pose = clip.sample(frame)
        chest, head = upper_pose(ultimate, offsets, pose)
        positions = native.frame(frame, (chest, head))
        errors = compare_frame(native, actor, positions, actor.step((chest, head)))
        vertex_error, state_error = max(vertex_error, errors[0]), max(state_error, errors[1])
        primary = positions[native.head]
        other = control.frame(frame, (chest, head))[control.head]
        delta = [math.dist(a, b) for a,b in zip(primary, other, strict=True)]
        max_difference = max(max_difference, max(delta))
    print(edition, 'motion', motion, 'tick', tick, 'of', clip.count,
          'different hair vertices at selected tick', sum(d > 1e-5 for d in delta),
          '/', len(delta), 'max at tick', max(delta), 'max through tick', max_difference,
          'portable max vertex/state error', vertex_error, state_error)
    if output is not None or candidate is not None:
        hair_objects = {obj: dict(zip(sorted(native.targets[obj]), map(mirror, points), strict=True))
                        for obj, points in positions.items()}
        if ultimate:
            blob = head_glb(model, cat, rig, torso=True, angles=pose[9:12],
                            chest_angles=pose[6:9], hair_positions=hair_objects[native.head])
        else:
            blob = body_glb(model, 'kas00', cat, rig, 5, pose, hair_objects=hair_objects)
        if output is not None:
            output.write_bytes(blob)
        if candidate is not None:
            errors = compare(Glb(candidate.read_bytes()), Glb(blob))
            print(edition, candidate.name, "saved GLB maximum errors", errors)


def check_garment_seams(session, native):
    """Check whether the original joint seam commands read any updated garment vertex."""
    if not native.embedded_parents:
        return
    from doa3_neck import joint_records
    seams = {}
    joint_records(session.cat, skip_empty_slots=session.ultimate, seam_sources=seams)
    for records in seams.values():
        for _, obj, stream in records:
            if obj not in native.embedded_parents:
                continue
            words = iter(v for v, in struct.iter_unpack('<I', stream))
            for src in words:
                if src == 0xffffffff:
                    break
                vertex, keep_normal = divmod(src, 32)
                assert vertex not in native.targets[obj], ('seam reads moving position', obj, vertex)
                assert keep_normal or vertex not in native.normal_targets.get(obj, ()), ('seam reads moving normal', obj, vertex)
                for dest in words:
                    if dest == 0xffffffff:
                        break


def check_costume_motion(iso, character, costume, motion, last=None):
    """Verify every simulated point, normal and direct draw through the selected frame."""
    from viewer_session import open_session
    with iso.open('rb') as f:
        session = open_session(f.fileno(), character, -1, costume, character)
    if not session.has_hair:
        raise ValueError('This costume has no registered strand simulation')
    clip = session.clips[motion]
    if last is None:
        last = clip.count-1
    if not 0 <= last < clip.count:
        raise ValueError(f'Frame must be in 0..{clip.count-1}')
    ultimate = session.ultimate
    native = Replay(ultimate, session.rig, bytes(session.model), bytes(session.cat), body_objects=session.body_strands)
    actor = KasumiHair(session.model, session.cat, ultimate=ultimate, body_objects=session.body_strands)
    check_garment_seams(session, native)
    if ultimate:
        from doa2u_pose import pose_matrices, prepare
        prepared = prepare(session.rig, session.select)
    else:
        offsets = upper_offsets(False, session.rig, 17, session.select)
    worst = [0., 0., 0.]
    for tick in range(last+1):
        pose = clip.sample(tick)
        worlds = (pose_matrices(prepared, pose, wrist_strand=actor.wrist_strand) if ultimate else
                  doa3_hair_worlds(session.rig, offsets, pose, max(17, actor.world_count)))
        original = native.frame(tick, worlds)
        vertex, state = compare_frame(native, actor, original, actor.step(worlds))
        for contact, (parent, angles) in actor.extended.items():
            frame = disc2_contact_frame(worlds[parent], angles)
            for address, matrix in zip((0x84a0c0, 0x849e40), frame, strict=True):
                original_matrix = native.cpu.mem_read(address + 64*(contact-128), 64)
                assert tuple(matrix) == struct.unpack('<16f', original_matrix), (motion, tick, contact)
        matrices = actor.rigid_matrices(worlds)
        assert tuple(obj for obj, _ in native.direct_draws) == actor.direct_objects
        matrix_error = 0.
        if actor.prop:
            from doa2u_hair_normals import contact_inverse
            m = actor.prop.matrix(worlds, ultimate)
            for address, frame in zip((0x84a0c0, 0x849e40) if ultimate else (0x566360, 0x566320),
                                      (m, contact_inverse(m, x87=not ultimate)), strict=True):
                source = struct.unpack('<16f', native.cpu.mem_read(address, 64))
                assert tuple(frame) == source, (character, motion, tick, hex(address))
        for index, (obj, source) in enumerate(native.direct_draws):
            if index in matrices:
                matrix = matrices[index]
            else:
                matrix = worlds[actor.target_bones[obj]].copy()
                matrix[12:15] = xyz(matrix, actor.draw_offsets[obj], True)
            matrix_error = max(matrix_error, max(abs(a-b) for a,b in zip(matrix, source, strict=True)))
        assert matrix_error < 1e-5, (character, costume, motion, tick, matrix_error)
        worst = [max(a, b) for a,b in zip(worst, (vertex, state, matrix_error))]
    print(session.edition, character, costume, motion, last+1, 'frames; max vertex/state/matrix errors', worst)
    return last+1, worst


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--motion', type=int, help='Motion slot')
    parser.add_argument('--costume', type=int, help='Check the full costume strand simulation')
    parser.add_argument('--character', default='kasumi')
    parser.add_argument('--tick', type=int, help='Zero-based frame within the clip')
    parser.add_argument('--output', type=Path, help='Save the sampled pose with the native hair positions as GLB')
    parser.add_argument('--compare-glb', type=Path, help='Compare a saved GLB to this pose with native hair')
    args = parser.parse_args()
    if args.character != 'kasumi' and args.costume is None:
        parser.error('--character requires --costume')
    if args.costume is not None:
        if args.motion is None or args.output or args.compare_glb:
            parser.error('--costume requires --motion and checks the original simulation in memory')
        check_costume_motion(args.iso, args.character, args.costume, args.motion, args.tick)
    elif args.motion is None:
        if args.tick is not None or args.output is not None or args.compare_glb is not None:
            parser.error('--tick, --output and --compare-glb require --motion')
        main(args.iso)
    else:
        motion_frame(args.iso, args.motion, args.tick or 0, args.output, args.compare_glb)
