"""Replay a Disc 2 CAT skirt on its retail actor and optionally export the frozen mesh."""
import argparse
import math
from pathlib import Path
import struct

from check_doa2u_body import NativeActor, retail_pose_frames
from check_reference import Glb, compare
from doa2u_head import posed_body_glb
from doa2u_hair_normals import SecondarySurface
from fighting_hair import bone_transform
from doa2u_skirt import Disc2Skirt, SkirtBinding
from joints import inverse_affine
from viewer_session import open_session


def skirt_record(section, parent=2, obj=None):
    candidates = []
    for offset in range(0, len(section) - 7, 8):
        kind, pos = struct.unpack_from('<II', section, offset)
        if kind == 255:
            break
        if (kind == 2 and section[pos:pos + 4] == bytes((0, 1, parent, 0))
                and (obj is None or section[pos+4] == obj)):
            candidates.append(pos)
    else:
        raise ValueError('Unterminated secondary directory')
    if len(candidates) != 1:
        raise ValueError(f'Expected one closed cloth record for bone {parent} and object {obj}')
    return candidates[0]


class Disc2Cloth:
    """Use slot zero of the game's secondary-update context, on a flat floor."""
    worlds, inverses = 0x875c20, 0x87afa0

    def __init__(self, session, *, check_normals=False, check_particles=False, parent=2, obj=None, entry=None):
        model, cat = bytes(session.model), bytes(session.cat)
        self.actor = NativeActor(session.rig, model, cat, session.select, hair=False)
        n = self.actor.native
        n.write(n.game.worlds, self.worlds)
        n.write(n.game.inverses, self.inverses)
        start, end = struct.unpack_from('<II', cat, 8)
        section = cat[start:end]
        assert len(section) <= n.records - n.section
        self.draw_matrix = None
        self.normal_work = None
        if entry is None:
            pos = skirt_record(section, parent, obj)
        else:
            kind, pos = struct.unpack_from('<2I', section, 8*entry)
            separate = (entry, parent, obj) in (Disc2Skirt.separate_panels.get(session.stem, ())
                                                   + Disc2Skirt.opaque_primary_panels.get(session.stem, ()))
            assert kind == 2 and section[pos:pos+5] == bytes((1, 1, parent, int(separate), obj))
            if separate:
                from unicorn import UC_HOOK_CODE
                from unicorn.x86_const import UC_X86_REG_ECX

                def submitted(cpu, ip, size, user):
                    assert self.draw_matrix is None
                    assert cpu.reg_read(UC_X86_REG_ECX) == n.read(n.objects + 4*obj)
                    self.draw_matrix = struct.unpack('<16f', cpu.mem_read(0xea6080, 64))

                n.cpu.hook_add(UC_HOOK_CODE, submitted, begin=0x288aa0, end=0x288aa0)
                n.cpu.mem_write(0x288aa0, bytes((0xc3,)))
        self.separate = bool(section[pos+3])
        self.record_offset = pos
        self.parent = parent
        self.obj = section[pos+4]
        self.check_particles = check_particles
        self.position_samples = 0
        self.max_position_error = 0.
        n.install_buffer(model, self.obj)
        n.cpu.mem_write(n.section, section)

        def relocate(at):
            offset, = struct.unpack_from('<I', section, at)
            if offset:
                if offset >= len(section):
                    raise ValueError('Cloth pointer outside CAT section')
                n.write(n.section + at, n.section + offset)
            return offset

        for field in range(0x34, 0x5c, 4):
            relocate(pos + field)
        relations, = struct.unpack_from('<I', section, pos + 0x4c)
        self.has_relations = bool(relations)
        self.surface = None
        self.normal_samples = 0
        self.max_normal_error = 0.
        if check_normals and not relations:
            raise ValueError('This skirt has no normal relation to check')
        self.check_normals = check_normals
        if check_normals:
            header, = struct.unpack_from('<I', model, 40+4*self.obj)
            size, stream = struct.unpack_from('<II', model, header+32)
            particle_count = 0
            if self.separate and not (struct.unpack_from('<I', section, pos+8)[0] & 0x180):
                from unicorn import UC_HOOK_CODE
                cols, levels = section[pos+5:pos+7]
                particle_count = cols*levels

                def capture_work(cpu, ip, instruction_size, user):
                    self.normal_work = list(struct.iter_unpack('<3f4x', cpu.mem_read(0x84a348, 16*particle_count)))

                n.cpu.hook_add(UC_HOOK_CODE, capture_work, begin=0x4fd00, end=0x4fd00)
            self.surface = SecondarySurface.read(section, relations, model, stream, size, particle_count=particle_count)
        self.normal_sources = set()
        if relations:
            count, start = struct.unpack_from('<2I', section, relations)
            self.normal_sources = {v//32 for v in struct.unpack_from(f'<{count}I', section, start) if v}
            for field in range(4, 24, 4):
                relocate(relations + field)

        self.binding = SkirtBinding.read(section, pos, n.vertex_counts[self.obj])
        self.targets = self.binding.targets
        contact, = struct.unpack_from('<I', section, pos + 0x48)
        self.contact_bones = set()
        while contact and section[contact + 1] != 255:
            self.contact_bones.add(section[contact])
            contact += 28
        self.bases = {parent} | {b for b in self.contact_bones if b < 128}
        cursor = 0x1a00000
        n.write(cursor, n.states)
        n.call(0x4cad0, n.records, n.section + pos, cursor)
        assert n.states < n.read(cursor) <= n.stop

    def compare_particles(self, raw, tick):
        n = self.actor.native
        state = n.read(n.records + 0x48)
        particles = n.read(state + 0x14)
        inverse = struct.unpack('<16f', n.cpu.mem_read(self.inverses + 64*self.parent, 64))
        points = []
        for i in range(len(self.binding.copies)):
            column, level = divmod(i, self.binding.levels)
            # Each column starts with an anchored root which has no output vertex.
            offset = 64 * (column*(self.binding.levels+1) + level + 1)
            point = struct.unpack('<3f', n.cpu.mem_read(particles + offset, 12))
            points.append(bone_transform(inverse, point, True, True))
        if self.normal_work is not None:
            assert len(points) == len(self.normal_work)
            assert max(math.dist(a, b) for a, b in zip(points, self.normal_work)) < 1e-5
        for v, expected in self.binding.positions(points).items():
            observed = struct.unpack_from('<3f', raw, 32*v)
            diff = math.dist(expected, observed)
            assert math.isfinite(diff) and diff < 1e-5, (tick, v, diff)
            self.max_position_error = max(self.max_position_error, diff)
            self.position_samples += 1

    def compare_simulation(self, portable, worlds, raw):
        n = self.actor.native
        particles = n.read(n.read(n.records + 0x48) + 0x14)
        levels = self.binding.levels
        worst = 0.
        for level, ring in enumerate(portable.history):
            for column, state in enumerate(ring):
                at = particles + 64*(column*(levels+1)+level)
                for component, vector in enumerate(state):
                    native = struct.unpack('<3f', n.cpu.mem_read(at+16*component, 12))
                    error = math.dist(native, vector)
                    assert math.isfinite(error) and error < 1e-5, (column, level, component, error)
                    worst = max(worst, error)
        for column, point in enumerate(portable.hem):
            at = particles + 64*(column*(levels+1)+levels)
            error = math.dist(point, struct.unpack('<3f', n.cpu.mem_read(at, 12)))
            assert math.isfinite(error) and error < 1e-5, (column, 'hem', error)
            worst = max(worst, error)
        positions, normals = portable.vertices(worlds)
        for values, offset in ((positions, 0), (normals, 12)):
            for v, value in values.items():
                error = math.dist(value, struct.unpack_from('<3f', raw, 32*v+offset))
                if not math.isfinite(error) or error >= 1e-5:
                    raise ValueError(f'Cloth vertex {v} component {offset} differs by {error}')
                worst = max(worst, error)
        assert math.isfinite(worst) and worst < 1e-5, worst
        return worst

    def step(self, tick, worlds=None):
        n = self.actor.native
        if worlds is None:
            worlds = self.actor.frame(tick)
        n.cpu.mem_write(self.worlds, b''.join(struct.pack('<16f', *m) for m in worlds))
        for bone in self.bases:
            n.cpu.mem_write(self.inverses + 64 * bone, struct.pack('<16f', *inverse_affine(worlds[bone])))
        # The game constructs an extra set of collision-space matrices before
        # the cloth step. 0x82 and 0x86 use rotated thigh bones 6 and 12.
        n.call(0x4b920, 0)
        n.call(0x4e450, 0)
        self.draw_matrix = self.normal_work = None
        n.writes[self.obj].clear()
        if tick == 0:
            n.call(0x51110, n.records)
        else:
            n.call(0x51f20, n.records, 1)
        if self.separate:
            assert self.draw_matrix is not None
            assert max(abs(x-y) for x,y in zip(self.draw_matrix, worlds[self.parent])) < 1e-5
        writes = n.writes[self.obj]
        vertices = {i // 32 for i in writes}
        positions = {i // 32 for i in writes if i % 32 < 12}
        if positions != self.targets or any(i % 32 >= 24 for i in writes):
            raise ValueError(f'Unexpected cloth vertex writes at frame {tick}')
        if not self.has_relations:
            assert all(i % 32 < 12 for i in writes), 'Unexpected normal update without a cloth surface'
        raw = bytes(n.cpu.mem_read(n.buffers[self.obj], 32*n.vertex_counts[self.obj]))
        if self.check_particles:
            self.compare_particles(raw, tick)
        if any(v >= len(raw)//32 or not all(math.isfinite(c) for c in struct.unpack_from('<6f', raw, 32*v))
               for v in vertices):
            raise ValueError('Invalid cloth vertex output')
        if self.check_normals and tick > 0:
            portable = self.surface.normals({v: struct.unpack_from('<3f', raw, 32*v) for v in positions},
                                            self.normal_work or ())
            normal_bytes = {32*v+i for v in portable for i in range(12, 24)}
            assert normal_bytes == {i for i in writes if 12 <= i % 32 < 24}
            diff = max(math.dist(normal, struct.unpack_from('<3f', raw, 32*v+12)) for v,normal in portable.items())
            assert math.isfinite(diff) and diff < 1e-5, (tick, diff)
            self.normal_samples += len(portable)
            self.max_normal_error = max(self.max_normal_error, diff)
        return raw, len(vertices)


class Disc2ClothSubmission:
    """Replay the CAT cloth list on the original strand-updated vertex buffer."""
    def __init__(self, session, obj, garments):
        from unicorn import UC_HOOK_CODE
        from unicorn.x86_const import UC_X86_REG_ECX

        by_offset = {g.record_offset: g for g in garments if g.obj == obj}
        self.obj = obj
        self.matrix_address = Disc2Cloth.worlds
        self.inverse_address = Disc2Cloth.inverses
        n = self.native = NativeActor(session.rig, bytes(session.model), bytes(session.cat), session.select, hair=False).native
        n.write(n.game.worlds, self.matrix_address)
        n.write(n.game.inverses, self.inverse_address)
        n.install_buffer(bytes(session.model), obj)
        self.vertex_bytes = 32*n.vertex_counts[obj]
        a,b = struct.unpack_from('<2I', session.cat, 8)
        section = bytes(session.cat[a:b])
        ordered = []
        for at in range(0, len(section)-7, 8):
            kind, offset = struct.unpack_from('<2I', section, at)
            if kind == 255:
                break
            if kind == 2 and section[offset+4] == obj:
                ordered.append(by_offset.pop(offset))
        assert not by_offset
        n.cpu.mem_write(n.section, section)
        cursor = 0x1a00000
        n.write(cursor, n.states)
        self.bases = set()
        self.count = len(ordered)
        assert self.count and sum(g.separate for g in ordered) == 1
        for i, g in enumerate(ordered):
            at = g.record_offset
            src = g.actor.native.cpu
            n.cpu.mem_write(n.section+at+0x34, bytes(src.mem_read(n.section+at+0x34, 40)))
            table, = struct.unpack_from('<I', section, at+0x4c)
            if table:
                n.cpu.mem_write(n.section+table+4, bytes(src.mem_read(n.section+table+4, 20)))
            n.call(0x4cad0, n.records+i*0x7c, n.section+at, cursor)
            self.bases.update(g.bases)
        assert n.states < n.read(cursor) < n.stop
        self.draws = []

        def capture(cpu, ip, size, user):
            assert cpu.reg_read(UC_X86_REG_ECX) == n.read(n.objects+4*obj)
            matrix = struct.unpack('<16f', cpu.mem_read(0xea6080, 64))
            self.draws.append((obj, matrix, bytes(cpu.mem_read(n.buffers[obj], self.vertex_bytes))))

        n.cpu.hook_add(UC_HOOK_CODE, capture, begin=0x288aa0, end=0x288aa0)
        n.cpu.mem_write(0x288aa0, bytes((0xc3,)))

    def step(self, tick, worlds, strands):
        n, obj = self.native, self.obj
        n.cpu.mem_write(self.matrix_address, b''.join(struct.pack('<16f', *w) for w in worlds))
        for bone in self.bases:
            n.cpu.mem_write(self.inverse_address+64*bone, struct.pack('<16f', *inverse_affine(worlds[bone])))
        n.call(0x4b920, 0)
        n.call(0x4e450, 0)
        # The retail actor updates strands at 5a8cb before running the cloth list at 5a927.
        if obj in strands.buffers:
            base = n.buffers[obj]
            copied = bytearray(n.cpu.mem_read(base, self.vertex_bytes))
            strand_buffer = strands.cpu.mem_read(strands.buffers[obj], self.vertex_bytes)
            for offset in strands.writes[obj]:
                copied[offset] = strand_buffer[offset]
            n.cpu.mem_write(base, bytes(copied))
        self.draws.clear()
        if tick == 0:
            for i in range(self.count):
                n.call(0x51110, n.records+0x7c*i)
        else:
            n.call(0x51f20, n.records, self.count)
        draw, = self.draws
        assert draw[2] == bytes(n.cpu.mem_read(n.buffers[obj], self.vertex_bytes))
        return draw


def garment_bindings(session):
    stem = session.stem.lower()
    bindings = [(2, None, None)] if stem in Disc2Skirt.stems else []
    bindings.extend((parent, obj, None) for parent, obj in Disc2Skirt.panels.get(stem, ()))
    bindings.extend((parent, obj, entry) for entry, parent, obj in Disc2Skirt.open_panels.get(stem, ()))
    bindings.extend((parent, obj, entry) for entry, parent, obj in Disc2Skirt.separate_panels.get(stem, ()))
    bindings.extend((parent, obj, entry) for entry, parent, obj in Disc2Skirt.opaque_primary_panels.get(stem, ()))
    return bindings


def mesh_buffers(frames):
    """Combine the disjoint actual writes made by retail cloth records on the same mesh."""
    result = {}
    for piece, raw in frames:
        oid = piece.obj
        writes = piece.actor.native.writes[oid]
        if oid not in result:
            result[oid] = (piece.parent, bytearray(raw), set(writes))
            continue
        parent, buffer, seen = result[oid]
        assert parent == piece.parent and len(buffer) == len(raw) and seen.isdisjoint(writes)
        for offset in writes:
            buffer[offset] = raw[offset]
        seen.update(writes)
    return result


def replay(iso, character, costume, motion, tick, output=None, candidate=None, check_normals=False,
           check_particles=False, check_simulation=False, parent=2, obj=None):
    with iso.open('rb') as f:
        session = open_session(f.fileno(), character, -1, costume, character)
    if not session.ultimate:
        raise ValueError('Expected DOA2 Ultimate Disc 2')
    clip = session.clips[motion]
    if not 0 <= tick < clip.count:
        raise ValueError(f'Frame must be in 0..{clip.count-1}')
    bindings = garment_bindings(session)
    registered = Disc2Skirt.for_actor(session.model, session.cat, session.stem)
    if obj is None and parent == 2 and session.stem.lower() in Disc2Skirt.stems:
        obj = Disc2Skirt.for_costume(session.model, session.cat, session.stem).obj
    selected, others = [], []
    for bone, oid, entry in bindings:
        # The base pelvis registry identifies its unique closed record by the parent alone.
        if oid is None:
            oid = Disc2Skirt.for_costume(session.model, session.cat, session.stem).obj
        if bone == parent and (obj is None or oid == obj):
            selected.append(Disc2Cloth(session, parent=bone, obj=oid, entry=entry,
                                       check_normals=check_normals, check_particles=check_particles))
        elif output or candidate:
            others.append(Disc2Cloth(session, parent=bone, obj=oid, entry=entry))
    if not selected:
        selected.append(Disc2Cloth(session, parent=parent, obj=obj,
                                   check_normals=check_normals, check_particles=check_particles))
    if len({piece.obj for piece in selected}) != 1:
        raise ValueError('Specify the mesh number when several meshes share a parent')
    cloth = selected[0]
    simulations = {}
    if check_simulation:
        mesh = registered.get(cloth.obj)
        if mesh is None:
            raise ValueError('This skirt has no portable solver')
        simulations = {c.record_offset: c for c in getattr(mesh, 'pieces', (mesh,))}
        assert simulations.keys() == {piece.record_offset for piece in selected}
    worst = 0.
    pieces = selected + others
    for step, worlds in enumerate(retail_pose_frames(iso, session, cloth.actor, motion, tick+1)):
        frames = []
        for piece in pieces:
            raw, _ = piece.step(step, worlds)
            frames.append((piece, raw))
            if portable := simulations.get(piece.record_offset):
                portable.step(worlds)
                worst = max(worst, piece.compare_simulation(portable, worlds, raw))
    if simulations:
        print('Portable cloth frames', tick+1, 'maximum state/vertex distance', worst)
    buffers = mesh_buffers(frames)
    selected_raw = bytes(buffers[cloth.obj][1])
    for piece in selected:
        print(session.stem, 'motion', motion, 'tick', tick, 'object', piece.obj,
              'position vertices', len(piece.targets), 'total written vertices',
              len({offset//32 for offset in piece.actor.native.writes[piece.obj]}),
              'contact selectors', sorted(piece.contact_bones))
        if check_normals:
            print('Skirt normal samples', piece.normal_samples, 'maximum distance', piece.max_normal_error)
        if check_particles:
            print('Skirt position samples', piece.position_samples, 'maximum distance', piece.max_position_error)
    if output or candidate:
        model = bytearray(session.model)
        for oid, (_, buffer, _) in buffers.items():
            header, = struct.unpack_from('<I', model, 40 + 4*oid)
            count, start = struct.unpack_from('<2I', model, header+32)
            assert len(buffer) == 32*count and start+len(buffer) <= len(model)
            model[start:start+len(buffer)] = buffer
        blob = posed_body_glb(model, session.cat, session.rig, clip, tick, hair=session.has_hair,
                              stem=session.stem, select=session.select, skirt=False, body_objects=session.body_strands)
        if output:
            output.write_bytes(blob)
        if candidate:
            print('Saved GLB maximum errors', compare(Glb(candidate.read_bytes()), Glb(blob)))
    return selected_raw


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('iso', type=Path)
    cli.add_argument('--character', default='hitomi')
    cli.add_argument('--costume', type=int, default=3)
    cli.add_argument('--motion', type=int, default=12)
    cli.add_argument('--parent', type=int, default=2, help='CAT parent bone (2 for the pelvis)')
    cli.add_argument('--object', type=int, help='Drawn mesh number if several cloth records share a parent')
    cli.add_argument('--tick', type=int, default=16)
    cli.add_argument('--output', type=Path)
    cli.add_argument('--check-simulation', action='store_true', help='Check all particles, positions and normals every frame')
    cli.add_argument('--check-normals', action='store_true')
    cli.add_argument('--check-particles', action='store_true', help='Compare world particles with all written OBJ positions')
    cli.add_argument('--compare-glb', type=Path, help='Compare a saved frame with the retail cloth')
    args = cli.parse_args()
    replay(args.iso, args.character, args.costume, args.motion, args.tick, args.output, args.compare_glb,
           args.check_normals, args.check_particles, args.check_simulation, args.parent, args.object)
