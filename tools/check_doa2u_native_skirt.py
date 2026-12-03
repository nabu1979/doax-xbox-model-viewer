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
from joints import inverse_affine
from viewer_session import open_session


def skirt_record(section):
    candidates = []
    for offset in range(0, len(section) - 7, 8):
        kind, pos = struct.unpack_from('<II', section, offset)
        if kind == 255:
            break
        if kind == 2 and section[pos:pos + 4] == bytes((0, 1, 2, 0)):
            candidates.append(pos)
    else:
        raise ValueError('Unterminated secondary directory')
    if len(candidates) != 1:
        raise ValueError('Expected one closed skirt attached to the pelvis')
    return candidates[0]


class Disc2Cloth:
    """Use slot zero of the game's secondary-update context, on a flat floor."""
    worlds, inverses = 0x875c20, 0x87afa0

    def __init__(self, session, *, check_normals=False, check_particles=False):
        model, cat = bytes(session.model), bytes(session.cat)
        self.actor = NativeActor(session.rig, model, cat, session.select, hair=False)
        n = self.actor.native
        n.write(n.game.worlds, self.worlds)
        n.write(n.game.inverses, self.inverses)
        start, end = struct.unpack_from('<II', cat, 8)
        section = cat[start:end]
        assert len(section) <= n.records - n.section
        pos = skirt_record(section)
        self.obj, columns, levels = section[pos + 4:pos + 7]
        self.levels = levels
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
        self.surface = None
        self.normal_samples = 0
        self.max_normal_error = 0.
        if check_normals:
            if not relations:
                raise ValueError('This skirt has no normal relation to check')
            header, = struct.unpack_from('<I', model, 40+4*self.obj)
            size, stream = struct.unpack_from('<II', model, header+32)
            self.surface = SecondarySurface.read(section, relations, model, stream, size)
        if relations:
            for field in range(4, 24, 4):
                relocate(relations + field)

        dest, = struct.unpack_from('<I', section, pos + 0x44)
        self.targets = set()
        self.copies = []
        for _ in range(columns * levels):
            copies = []
            while True:
                entry, = struct.unpack_from('<I', section, dest)
                dest += 4
                vertex, more = divmod(entry, 32)
                if vertex >= n.vertex_counts[self.obj] or vertex in self.targets or more > 1:
                    raise ValueError('Unexpected cloth vertex list')
                self.targets.add(vertex)
                copies.append(vertex)
                if not more:
                    break
            self.copies.append(copies)
        contact, = struct.unpack_from('<I', section, pos + 0x48)
        self.contact_bones = set()
        while section[contact + 1] != 255:
            self.contact_bones.add(section[contact])
            contact += 28
        self.bases = {2} | {b for b in self.contact_bones if b < 128}
        cursor = 0x1a00000
        n.write(cursor, n.states)
        n.call(0x4cad0, n.records, n.section + pos, cursor)
        assert n.states < n.read(cursor) <= n.stop

    def compare_particles(self, raw, tick):
        n = self.actor.native
        state = n.read(n.records + 0x48)
        particles = n.read(state + 0x14)
        inverse = struct.unpack('<16f', n.cpu.mem_read(self.inverses + 64*2, 64))
        for i, copies in enumerate(self.copies):
            column, level = divmod(i, self.levels)
            # Each column starts with an anchored root which has no output vertex.
            offset = 64 * (column*(self.levels+1) + level + 1)
            point = struct.unpack('<3f', n.cpu.mem_read(particles + offset, 12))
            local = bone_transform(inverse, point, True, True)
            for v in copies:
                diff = math.dist(local, struct.unpack_from('<3f', raw, 32*v))
                assert math.isfinite(diff) and diff < 1e-5, (tick, column, level, v, diff)
                self.max_position_error = max(self.max_position_error, diff)
            self.position_samples += len(copies)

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
        n.writes[self.obj].clear()
        if tick == 0:
            n.call(0x51110, n.records)
        else:
            n.call(0x51f20, n.records, 1)
        writes = n.writes[self.obj]
        vertices = {i // 32 for i in writes}
        positions = {i // 32 for i in writes if i % 32 < 12}
        if positions != self.targets or any(i % 32 >= 24 for i in writes):
            raise ValueError(f'Unexpected cloth vertex writes at frame {tick}')
        raw = bytes(n.cpu.mem_read(n.buffers[self.obj], 32*n.vertex_counts[self.obj]))
        if self.check_particles:
            self.compare_particles(raw, tick)
        if any(v >= len(raw)//32 or not all(math.isfinite(c) for c in struct.unpack_from('<6f', raw, 32*v))
               for v in vertices):
            raise ValueError('Invalid cloth vertex output')
        if self.surface and tick > 0:
            portable = self.surface.normals({v: struct.unpack_from('<3f', raw, 32*v) for v in positions})
            normal_bytes = {32*v+i for v in portable for i in range(12, 24)}
            assert normal_bytes == {i for i in writes if 12 <= i % 32 < 24}
            diff = max(math.dist(normal, struct.unpack_from('<3f', raw, 32*v+12)) for v,normal in portable.items())
            assert math.isfinite(diff) and diff < 1e-5, (tick, diff)
            self.normal_samples += len(portable)
            self.max_normal_error = max(self.max_normal_error, diff)
        return raw, len(vertices)


def replay(iso, character, costume, motion, tick, output=None, candidate=None, check_normals=False, check_particles=False):
    with iso.open('rb') as f:
        session = open_session(f.fileno(), character, -1, costume, character)
    if not session.ultimate:
        raise ValueError('Expected DOA2 Ultimate Disc 2')
    clip = session.clips[motion]
    if not 0 <= tick < clip.count:
        raise ValueError(f'Frame must be in 0..{clip.count-1}')
    cloth = Disc2Cloth(session, check_normals=check_normals, check_particles=check_particles)
    for step, worlds in enumerate(retail_pose_frames(iso, session, cloth.actor, motion, tick+1)):
        raw, touched = cloth.step(step, worlds)
    print(session.stem, 'motion', motion, 'tick', tick, 'object', cloth.obj,
          'position vertices', len(cloth.targets), 'total written vertices', touched,
          'contact selectors', sorted(cloth.contact_bones))
    if check_normals:
        print('Skirt normal samples', cloth.normal_samples, 'maximum distance', cloth.max_normal_error)
    if check_particles:
        print('Skirt position samples', cloth.position_samples, 'maximum distance', cloth.max_position_error)
    if output or candidate:
        model = bytearray(session.model)
        obj, = struct.unpack_from('<I', model, 40 + 4*cloth.obj)
        count, start = struct.unpack_from('<2I', model, obj+32)
        assert len(raw) == 32*count and start+len(raw) <= len(model)
        model[start:start+len(raw)] = raw
        blob = posed_body_glb(model, session.cat, session.rig, clip, tick, hair=session.has_hair,
                              stem=session.stem, select=session.select)
        if output:
            output.write_bytes(blob)
        if candidate:
            print('Saved GLB maximum errors', compare(Glb(candidate.read_bytes()), Glb(blob)))
    return raw


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('iso', type=Path)
    cli.add_argument('--character', default='hitomi')
    cli.add_argument('--costume', type=int, default=3)
    cli.add_argument('--motion', type=int, default=12)
    cli.add_argument('--tick', type=int, default=16)
    cli.add_argument('--output', type=Path)
    cli.add_argument('--check-normals', action='store_true')
    cli.add_argument('--check-particles', action='store_true', help='Compare world particles with all written OBJ positions')
    cli.add_argument('--compare-glb', type=Path, help='Compare a saved frame with the retail cloth')
    args = cli.parse_args()
    replay(args.iso, args.character, args.costume, args.motion, args.tick, args.output, args.compare_glb,
           args.check_normals, args.check_particles)
