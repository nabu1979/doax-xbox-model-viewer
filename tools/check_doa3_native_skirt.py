"""Compare a DOA3 pelvis cloth's rendered vertices with the original Japanese 3.1 update."""
import argparse
import math
from pathlib import Path
import struct

from check_doa2u_native_skirt import skirt_record
from check_fighting_hair import Replay
from doa3_cloth import Disc3Binding, Disc3Skirt, Disc3Surface
from doa3_motion import pose_matrices
from fighting_hair import bone_transform, upper_offsets
from joints import inverse_affine
from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_EDX, UC_X86_REG_ESI
from viewer_session import open_session
from check_reference import Glb


def guide_points(native, worlds):
    # The pose loop at 90e8c stores the body joint centers for the current actor.
    # 455b0 computes the four additional guide points using the retail XBE table.
    for i, world in enumerate(worlds[:15]):
        native.cpu.mem_write(0x5985a0+16*i, struct.pack('<4f', *world[12:16]))
    native.cpu.reg_write(UC_X86_REG_EDX, 0)
    native.call(0x455b0)


class Disc3Cloth:
    """Original cloth registration, particle buffers and render writes on a flat stage."""
    def __init__(self, session, *, parent=2, obj=None, entry=None):
        if session.edition != 'DOA3 Japan 3.1':
            raise ValueError('Expected DOA3 Japan 3.1')
        model, cat = bytes(session.model), bytes(session.cat)
        n = self.native = Replay(False, session.rig, model, cat, register_hair=False)
        start, end = struct.unpack_from('<II', cat, 8)
        data = cat[start:end]
        assert len(data) <= n.records - n.section
        if entry is None:
            at = skirt_record(data, parent, obj)
        else:
            kind, at = struct.unpack_from('<2I', data, entry*8)
            assert kind == 2 and tuple(data[at:at+2]) in ((1, 1), (0, 2), (1, 2))
            separate = (entry, parent, obj) in Disc3Skirt.opaque_primary_panels.get(session.stem, ())
            assert data[at+2:at+5] == bytes((parent, int(separate), obj))
        self.guided = data[at+1] == 2 and bool(struct.unpack_from('<I', data, at+0x54)[0])
        self.separate = bool(data[at+3])
        self.draw_matrix = None
        if self.separate:
            from doa3_object import rigid_draws
            from unicorn import UC_HOOK_CODE
            assert rigid_draws(cat).count((parent, obj)) == 1

            def submitted(cpu, ip, size, user):
                assert self.draw_matrix is None and cpu.reg_read(UC_X86_REG_EAX) == n.read(n.objects+4*obj)
                self.draw_matrix = struct.unpack('<16f', cpu.mem_read(0xa49220, 64))
            n.cpu.hook_add(UC_HOOK_CODE, submitted, begin=0x17d900, end=0x17d900)
            n.cpu.mem_write(0x17d900, bytes((0xc3,)))
        self.record_offset = at
        self.parent, _, self.obj, self.columns, self.levels = data[at+2:at+7]
        header, = struct.unpack_from('<I', model, 40 + 4*self.obj)
        count, self.stream = struct.unpack_from('<2I', model, header+16)
        n.cpu.mem_write(n.section, data)

        def relocate(field):
            offset, = struct.unpack_from('<I', data, field)
            if offset:
                assert offset < len(data)
                n.write(n.section+field, n.section+offset)
            return offset

        for field in range(0x34, 0x5c, 4):
            relocate(at+field)
        normals, = struct.unpack_from('<I', data, at+0x4c)
        self.surface = None
        if normals:
            for field in range(4, 24, 4):
                relocate(normals+field)
            count_particles = self.columns*self.levels if data[at+1] == 2 else 0
            self.surface = Disc3Surface.read(data, normals, model, self.stream, count, particle_count=count_particles)
        self.work_indices = ({i for face in self.surface.faces for i in face[:3] if self.surface.sources[i] is None}
                             if self.surface else set())
        self.normal_work = None
        if self.work_indices:
            from unicorn import UC_HOOK_CODE

            def capture_normal_work(cpu, ip, size, user):
                self.normal_work = list(struct.iter_unpack('<3f4x', cpu.mem_read(0x568be8, 16*self.columns*self.levels)))

            n.cpu.hook_add(UC_HOOK_CODE, capture_normal_work, begin=0x3cf50, end=0x3cf50)
        self.binding = Disc3Binding.read(data, at, count)
        self.shared_normals = set()
        self.directory_slot = None
        # Sibling positions must be independent. A second writer for the same
        # fixed vertex normal needs the shared-buffer replay below.
        for offset in range(0, len(data)-7, 8):
            kind, other = struct.unpack_from('<II', data, offset)
            if kind == 255:
                break
            if kind == 2 and other == at:
                self.directory_slot = offset // 8
            if kind != 2 or other == at or data[other+2:other+5] != data[at+2:at+5]:
                continue
            sibling = Disc3Binding.read(data, other, count)
            assert self.binding.targets.isdisjoint(sibling.targets)
            if self.surface:
                assert sibling.targets.isdisjoint(self.surface.sources)
            related, = struct.unpack_from('<I', data, other+0x4c)
            if related:
                count_particles = data[other+5]*data[other+6] if data[other+1] == 2 else 0
                sibling_surface = Disc3Surface.read(data, related, model, self.stream, count,
                                                    particle_count=count_particles)
                assert self.binding.targets.isdisjoint(sibling_surface.sources)
                if self.surface:
                    shared = self.surface.destinations.keys() & sibling_surface.destinations.keys()
                    assert shared.isdisjoint(self.binding.targets | sibling.targets)
                    self.shared_normals.update(shared)
        assert self.directory_slot is not None
        n.install_buffer(model, self.obj)
        n.cpu.reg_write(UC_X86_REG_EAX, n.section+at)
        n.cpu.reg_write(UC_X86_REG_ESI, n.records)
        n.call(0x3e1f0, n.states)
        assert n.cpu.reg_read(UC_X86_REG_EAX) == self.columns*(self.levels+1)
        for col in range(self.columns):
            assert n.read(n.records + 0x58 + 0x1c*col) == n.states + 64*col*(self.levels+1)

    def step(self, tick, worlds):
        n = self.native
        self.normal_work = None
        for slot, world in enumerate(worlds):
            n.cpu.mem_write(n.worlds+64*slot, struct.pack('<16f', *world))
            n.cpu.mem_write(n.inverses+64*slot, struct.pack('<16f', *inverse_affine(world)))
        if self.guided:
            guide_points(n, worlds)
        self.draw_matrix = None
        n.writes[self.obj].clear()
        if tick == 0:
            n.cpu.reg_write(UC_X86_REG_EAX, n.records)
            n.call(0x3e520)
        else:
            n.call(0x3ec90, n.records, 1)
        if self.separate:
            assert self.draw_matrix is not None
            assert max(abs(x-y) for x,y in zip(self.draw_matrix,worlds[self.parent])) < 1e-5
        return bytes(n.cpu.mem_read(n.buffers[self.obj], 32*n.vertex_counts[self.obj]))

    @classmethod
    def for_mesh(cls, session, parent, obj):
        opened = [entry for entry, bone, oid in Disc3Skirt.open_panels.get(session.stem, ()) + Disc3Skirt.axis_panels.get(session.stem, ()) + Disc3Skirt.opaque_primary_panels.get(session.stem, ())
                  if (bone, oid) == (parent, obj)]
        pieces = []
        has_closed = (parent, obj) in Disc3Skirt.panels.get(session.stem, ())
        if opened and parent == 2 and session.stem in Disc3Skirt.stems:
            has_closed |= Disc3Skirt.for_costume(session.model, session.cat, session.stem).obj == obj
        if not opened or has_closed:
            pieces.append(cls(session, parent=parent, obj=obj))
        pieces.extend(cls(session, parent=parent, obj=obj, entry=entry) for entry in opened)
        return sorted(pieces, key=lambda p: p.directory_slot)

    def check_strand_writes(self, strands):
        obj = self.obj
        parent = 1 if obj == strands.head else strands.embedded_parents[obj]
        assert parent == self.parent
        assert strands.writes[obj].isdisjoint(self.native.writes[obj])
        assert self.binding.targets.isdisjoint(strands.normal_sources.get(obj, ()))
        assert self.binding.targets.isdisjoint(strands.anchor_sources.get(obj, ()))
        if self.surface:
            assert strands.targets[obj].isdisjoint(self.surface.sources)

    def check_surface(self, tick, raw, preceding=None):
        n = self.native
        inverse = struct.unpack('<16f', n.cpu.mem_read(n.inverses + 64*self.parent, 64))
        points = []
        for col in range(self.columns):
            root = n.read(n.records + 0x58 + 0x1c*col)
            for level in range(1, self.levels+1):
                world = struct.unpack('<3f', n.cpu.mem_read(root+64*level, 12))
                points.append(bone_transform(inverse, world, True, False))
        positions = self.binding.positions(points)
        if tick and self.work_indices:
            assert self.normal_work is not None
            assert all(math.dist(points[i], self.normal_work[i]) < 1e-5 for i in self.work_indices)
        inputs = preceding | positions if preceding else positions
        normals = self.surface.normals(inputs, self.normal_work or ()) if self.surface and tick else {}
        writes = n.writes[self.obj]
        expected = {32*v+i for v in positions for i in range(12)}
        expected.update(32*v+i for v in normals for i in range(12,24))
        assert writes == expected, (tick, len(writes), len(expected))
        errors = []
        for values, component in ((positions, 0), (normals, 12)):
            worst = 0.
            for vertex, vector in values.items():
                error = math.dist(vector, struct.unpack_from('<3f', raw, 32*vertex+component))
                assert math.isfinite(error) and error < 1e-5, (tick, vertex, component, error)
                worst = max(worst, error)
            errors.append(worst)
        return errors


class SharedClothBuffer:
    """Replay all records against one native vertex buffer, in CAT registration order."""
    def __init__(self, session, pieces):
        prototype = pieces[0]
        n = self.native = Replay(False, session.rig, bytes(session.model), bytes(session.cat), register_hair=False)
        self.obj = prototype.obj
        self.count = len(pieces)
        self.guided = any(piece.guided for piece in pieces)
        self.parent = prototype.parent
        self.separate = any(piece.separate for piece in pieces)
        self.submits = []
        if self.separate:
            from unicorn import UC_HOOK_CODE
            assert sum(piece.separate for piece in pieces) == 1

            def submit(cpu, ip, size, user):
                assert cpu.reg_read(UC_X86_REG_EAX) == n.read(n.objects+4*self.obj)
                matrix = struct.unpack('<16f', cpu.mem_read(0xa49220, 64))
                raw = bytes(cpu.mem_read(n.buffers[self.obj], 32*n.vertex_counts[self.obj]))
                self.submits.append((matrix, raw))

            n.cpu.hook_add(UC_HOOK_CODE, submit, begin=0x17d900, end=0x17d900)
            n.cpu.mem_write(0x17d900, bytes((0xc3,)))
        n.install_buffer(bytes(session.model), self.obj)
        start, end = struct.unpack_from('<II', session.cat, 8)
        data = session.cat[start:end]
        n.cpu.mem_write(n.section, bytes(data))
        state = n.states
        for index, piece in enumerate(pieces):
            assert piece.obj == self.obj and piece.parent == prototype.parent
            # Each isolated replay already relocated this CAT record and its normal tables.
            source = piece.native.cpu
            at = piece.record_offset
            n.cpu.mem_write(n.section+at+0x34, bytes(source.mem_read(n.section+at+0x34, 0x28)))
            table, = struct.unpack_from('<I', data, at+0x4c)
            if table:
                n.cpu.mem_write(n.section+table+4, bytes(source.mem_read(n.section+table+4, 20)))
            n.cpu.reg_write(UC_X86_REG_EAX, n.section+at)
            n.cpu.reg_write(UC_X86_REG_ESI, n.records+index*0x280)
            n.call(0x3e1f0, state)
            count = n.cpu.reg_read(UC_X86_REG_EAX)
            assert count == piece.columns*(piece.levels+1)
            state += 64*count
        assert state < n.stop

    def step(self, tick, worlds, frames, strands=None):
        n = self.native
        self.submits.clear()
        # The actor updates strands at 3ba06 before submitting the cloth at 3ba5f.
        if self.separate and strands:
            base = n.buffers[self.obj]
            size = 32*n.vertex_counts[self.obj]
            data = bytearray(n.cpu.mem_read(base, size))
            preceding = strands.cpu.mem_read(strands.buffers[self.obj], size)
            for byte in strands.writes[self.obj]:
                data[byte] = preceding[byte]
            n.cpu.mem_write(base, bytes(data))
        for bone, world in enumerate(worlds):
            n.cpu.mem_write(n.worlds+bone*64, struct.pack('<16f', *world))
            n.cpu.mem_write(n.inverses+bone*64, struct.pack('<16f', *inverse_affine(world)))
        if self.guided:
            guide_points(n, worlds)
        n.writes[self.obj].clear()
        if tick:
            n.call(0x3ec90, n.records, self.count)
        else:
            for index in range(self.count):
                n.cpu.reg_write(UC_X86_REG_EAX, n.records+index*0x280)
                n.call(0x3e520)
        assert n.writes[self.obj] == set().union(*(piece.native.writes[self.obj] for piece, _ in frames))
        raw = bytes(n.cpu.mem_read(n.buffers[self.obj], 32*n.vertex_counts[self.obj]))
        if self.separate:
            (matrix, submitted), = self.submits
            assert submitted == raw
            assert max(abs(a-b) for a,b in zip(matrix,worlds[self.parent])) < 1e-5
            assert combined_buffer(frames, strands) == raw
            # Existing callers compare the cloth-only writes before merging strands.
            if strands:
                restored = bytearray(raw)
                for byte in strands.writes[self.obj]:
                    restored[byte] = frames[0][1][byte]
                raw = bytes(restored)
        combined_buffer(frames, shared_raw=raw)
        return raw


def combined_buffer(frames, strands=None, *, shared_raw=None):
    """Merge the retail writes and check shared normals against the original batch."""
    first, base = frames[0]
    obj = first.obj
    merged = bytearray(base)
    written = set(first.native.writes[obj])
    for piece, raw in frames[1:]:
        assert (piece.parent, piece.obj, len(raw)) == (first.parent, obj, len(base))
        touched = piece.native.writes[obj]
        overlaps = written & touched
        if overlaps:
            assert shared_raw is not None
            assert all(12 <= byte % 32 < 24 and byte//32 in piece.shared_normals for byte in overlaps)
        for offset in touched:
            merged[offset] = raw[offset]
        written.update(touched)
    if shared_raw is not None:
        assert bytes(merged) == shared_raw
    if strands:
        for piece, _ in frames:
            piece.check_strand_writes(strands)
        original = strands.cpu.mem_read(strands.buffers[obj], len(base))
        for offset in strands.writes[obj]:
            merged[offset] = original[offset]
    return merged


def compare_state(cloth, portable, raw, worlds, preceding=None):
    n = cloth.native
    states = bytes(n.cpu.mem_read(n.states, 64*cloth.columns*(cloth.levels+1)))
    worst = 0.
    for col, hem in enumerate(portable.hem):
        root = 64*col*(cloth.levels+1)
        # Each particle stores position, direction, velocity and the preceding displacement.
        for level, ring in enumerate(portable.history):
            for index, value in enumerate(ring[col]):
                expected = struct.unpack_from('<3f', states, root+64*level+16*index)
                error = math.dist(value, expected)
                assert math.isfinite(error) and error < 1e-5, (col, level, index, error)
                worst = max(worst, error)
        error = math.dist(hem, struct.unpack_from('<3f', states, root+64*cloth.levels))
        assert math.isfinite(error) and error < 1e-5, (col, 'hem', error)
        worst = max(worst, error)
    for values, offset in zip(portable.vertices(worlds, preceding), (0, 12)):
        for vertex, value in values.items():
            error = math.dist(value, struct.unpack_from('<3f', raw, 32*vertex+offset))
            assert math.isfinite(error) and error < 1e-5, (vertex, offset, error)
            worst = max(worst, error)
    return worst


def compare_saved(glb, stem, cloth, raw):
    node, = (n for n in glb.doc['nodes'] if n.get('name') == f'{stem}_obj_{cloth.obj}')
    primitives = glb.doc['meshes'][node['mesh']]['primitives']
    if cloth.separate:
        from playback import gl_matrix
        assert max(abs(x-y) for x,y in zip(node['matrix'], gl_matrix(cloth.draw_matrix))) < 1e-5
        assert all(glb.doc['materials'][pr['material']].get('alphaMode', 'OPAQUE') == 'OPAQUE' for pr in primitives)
    errors = []
    for key, component in (('POSITION', 0), ('NORMAL', 12)):
        index, = {p['attributes'][key] for p in primitives}
        accessor = glb.doc['accessors'][index]
        assert accessor['count'] == len(raw)//32 and accessor['type'] == 'VEC3'
        worst = 0.
        points = (glb.static_normals(glb.doc['meshes'][node['mesh']], primitives[0]) if key == 'NORMAL'
                  else struct.iter_unpack('<3f', glb.view(accessor['bufferView'])))
        for vertex, point in enumerate(points):
            x, y, z = struct.unpack_from('<3f', raw, 32*vertex+component)
            error = math.dist(point, (x, y, -z))
            assert math.isfinite(error) and error < 1e-5, (key, vertex, error)
            worst = max(worst, error)
        errors.append(worst)
    return errors


def check(iso, character, costume, motion, tick, *, simulation=False, candidate=None, parent=2, obj=None):
    with iso.open('rb') as source:
        session = open_session(source.fileno(), character, -1, costume, character)
    pieces = Disc3Cloth.for_mesh(session, parent, obj)
    cloth = pieces[0]
    shared = SharedClothBuffer(session, pieces) if any(p.shared_normals or p.separate for p in pieces) else None
    strands = None
    if candidate and session.has_hair and (cloth.parent == 1 or (cloth.parent, cloth.obj) in session.body_strands):
        replay = Replay(False, session.rig, bytes(session.model), bytes(session.cat), body_objects=session.body_strands)
        if cloth.obj == replay.head or cloth.obj in replay.embedded_parents:
            strands = replay
    offsets = upper_offsets(False, session.rig, 17, session.select)
    clip = session.clips[motion]
    if not 0 <= tick < clip.count:
        raise ValueError(f'Frame must be in 0..{clip.count-1}')
    simulations = {}
    if simulation:
        mesh = Disc3Skirt.for_actor(session.model, session.cat, session.stem).get(cloth.obj)
        if mesh is None:
            raise ValueError('This costume has no portable DOA3 cloth simulation')
        simulations = {c.record_offset: c for c in getattr(mesh, 'pieces', (mesh,))}
        assert simulations.keys() == {piece.record_offset for piece in pieces}
    from check_doa3_chest import NativeChest
    chests = [chest for n in [*(piece.native for piece in pieces), strands, shared.native if shared else None]
              if (chest := NativeChest.on_mesh(session, n)) is not None]
    source_vertices = {}
    if session.chest and session.chest.obj == cloth.obj:
        for piece in pieces:
            if piece.surface:
                source_vertices[piece] = session.chest.shapes.keys() & set(piece.surface.sources) - piece.binding.targets
    maxima = (0., 0.)
    state_error = 0.
    for frame in range(tick+1):
        worlds = pose_matrices(session.rig, offsets, clip.sample(frame))
        for chest in chests:
            assert chest.step(worlds[0]) == session.chest.weight(clip, frame)
        # Capture only authored LNK inputs, after its real writer and before the
        # cloth writer. All other fixed inputs retain the original XPR values.
        prior = {p: {v: struct.unpack('<3f', p.native.cpu.mem_read(p.native.buffers[p.obj]+32*v, 12))
                     for v in vertices} for p, vertices in source_vertices.items()}
        frames = [(piece, piece.step(frame, worlds)) for piece in pieces]
        if strands:
            strands.frame(frame, worlds)
        shared_raw = shared.step(frame, worlds, frames, strands) if shared else None
        for piece, raw in frames:
            if simulations:
                portable = simulations[piece.record_offset]
                portable.step(worlds)
                preceding = (session.chest.surface_positions(portable.normal_sources, session.chest.weight(clip, frame))
                             if session.chest and session.chest.obj == cloth.obj else None)
                state_error = max(state_error, compare_state(piece, portable, raw, worlds, preceding))
            maxima = tuple(map(max, maxima, piece.check_surface(frame, raw, prior.get(piece))))
    if simulations:
        print('Maximum particle state and rendered vertex distance', state_error)
    if candidate:
        raw = combined_buffer(frames, strands, shared_raw=shared_raw)
        submitted = next((piece for piece in pieces if piece.separate), cloth)
        print('Saved GLB position / normal distances', compare_saved(Glb(candidate.read_bytes()), session.stem, submitted, raw))
    print(session.stem, motion, tick+1, 'frames, maximum position / normal distances', *maxima)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--character', default='ayane')
    parser.add_argument('--costume', type=int, default=3)
    parser.add_argument('--motion', type=int, default=12)
    parser.add_argument('--tick', type=int, default=34)
    parser.add_argument('--parent', type=int, default=2)
    parser.add_argument('--object', type=int)
    parser.add_argument('--check-simulation', action='store_true')
    parser.add_argument('--compare-glb', type=Path)
    args = parser.parse_args()
    check(args.iso, args.character, args.costume, args.motion, args.tick, simulation=args.check_simulation, candidate=args.compare_glb, parent=args.parent, obj=args.object)
