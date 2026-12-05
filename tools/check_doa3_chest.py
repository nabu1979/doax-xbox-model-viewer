"""Re-run Japan 3.1's costume binding, chest update and LNK vertex writer."""
import argparse
from pathlib import Path
import struct

from check_fighting_hair import Replay
from doa3_motion import pose_matrices
from fighting_hair import upper_offsets
from unicorn.x86_const import UC_X86_REG_EDX
from viewer_session import open_session


class NativeChest:
    actor = 0x1e00000

    def __init__(self, session, replay=None):
        model, cat = bytes(session.model), bytes(session.cat)
        n = self.native = replay or Replay(False, session.rig, model, cat, register_hair=False)
        main, strands, begin, end = struct.unpack_from('<4I', cat, 4)
        registry, lnk = 0x1e01000, 0x1e30000
        assert cat[begin:begin+8] == b'LNK\x000100'
        first = main+struct.unpack_from('<I', cat, main+8)[0]
        n.cpu.mem_write(registry, cat[first:strands])
        n.cpu.mem_write(lnk, cat[begin:end])
        n.call(0x49380, 0)
        n.cpu.reg_write(UC_X86_REG_EDX, registry)
        n.call(0x49410, 0)
        self.obj = n.cpu.mem_read(0x58428c, 1)[0]
        if self.obj not in n.buffers:
            n.install_buffer(model, self.obj)
        n.write(0x59c670+4*self.obj, n.read(n.objects+4*self.obj))
        n.write(self.actor+0x1c, lnk+n.read(lnk+16))
        n.write(self.actor+0xb4, lnk+n.read(lnk+20))
        n.cpu.mem_write(self.actor+0xb1, bytes([1]))
        n.write(0xa49264, 0x1960000)
        n.cpu.mem_write(0x5a0cd4, bytes([1]))
        self.steps = 0

    @classmethod
    def on_mesh(cls, session, replay):
        if session.chest and replay and session.chest.obj in replay.buffers:
            return cls(session, replay)
        return None

    def step(self, torso):
        n = self.native
        matrix = struct.pack('<16f', *torso)
        n.cpu.mem_write(0x590850, matrix)
        if self.steps == 0:
            n.cpu.mem_write(0x583f90, matrix)
            n.call(0x48ba0, 0, self.actor)
        self.steps += 1
        n.call(0x4d920, 0)
        n.call(0x4d940, self.actor)
        return struct.unpack('<f', n.cpu.mem_read(0x584408, 4))[0]

    def stream(self):
        n = self.native
        return bytes(n.cpu.mem_read(n.buffers[self.obj], 32*n.vertex_counts[self.obj]))


def rendered_stream(session, slot, tick):
    """Replay LNK, attached strands and fabric in their 3.1 draw order."""
    from check_doa3_native_skirt import Disc3Cloth, SharedClothBuffer, combined_buffer
    from doa3_cloth import Disc3Skirt

    chest = NativeChest(session)
    obj = chest.obj
    strands = None
    if session.has_hair:
        replay = Replay(False, session.rig, bytes(session.model), bytes(session.cat), body_objects=session.body_strands)
        if obj in replay.embedded_parents or obj in replay.anchor_sources:
            strands = replay
    garments = [piece for parent, mesh in Disc3Skirt.panel_meshes(session.stem) if mesh == obj
                for piece in Disc3Cloth.for_mesh(session, parent, mesh)]
    shared = None
    if any(piece.shared_normals or piece.separate for piece in garments):
        shared = SharedClothBuffer(session, garments)
    engines = [strands, *(piece.native for piece in garments), shared.native if shared else None]
    writers = [chest, *(writer for engine in engines if (writer := NativeChest.on_mesh(session, engine)))]
    clip = session.clips[slot]
    offsets = upper_offsets(False, session.rig, 17, session.select)
    wrists = bool(strands and strands.pose_bones & {19, 20})
    for frame in range(tick + 1):
        worlds = pose_matrices(session.rig, offsets, clip.sample(frame), wrists=wrists)
        for writer in writers:
            assert writer.step(worlds[0]) == session.chest.weight(clip, frame)
        if strands:
            strands.frame(frame, worlds)
        frames = [(piece, piece.step(frame, worlds)) for piece in garments]
        shared_raw = shared.step(frame, worlds, frames, strands) if shared else None

    raw = chest.stream()
    later = set().union(*(piece.native.writes[obj] for piece in garments))
    if strands:
        later.update(strands.writes[obj])
        raw = bytes(strands.cpu.mem_read(strands.buffers[obj], len(raw)))
    if frames:
        embedded = strands if strands and obj in strands.embedded_parents else None
        raw = bytes(combined_buffer(frames, embedded, shared_raw=shared_raw))
    vertices = {offset // 32 for offset in chest.native.writes[obj]}
    return obj, raw, vertices, later


def check(iso, fighter, costume, motions=(0, 1, 12, 60, 61)):
    with iso.open('rb') as f:
        session = open_session(f.fileno(), fighter, -1, costume, fighter)
    assert not session.ultimate and session.chest is not None
    port = session.chest
    offsets = upper_offsets(False, session.rig, 17, session.select)
    for slot in motions:
        clip = session.clips[slot]
        native = NativeChest(session)
        assert port.obj == native.obj
        verified = []
        for tick in range(clip.count):
            world = pose_matrices(session.rig, offsets, clip.sample(tick))[0]
            weight = native.step(world)
            assert weight == port.weight(clip, tick), (slot, tick, weight)
            stream = native.stream()
            baked = port.bake(session.model, weight)
            assert baked[port.start:port.start+len(stream)] == stream, (slot, tick, weight)
            verified.append(weight)
        assert [port.weight(clip, i) for i in reversed(range(clip.count))] == verified[::-1]
        print(slot, clip.count, 'retail coefficients and vertex buffers identical', min(verified), max(verified), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--character', default='kasumi')
    parser.add_argument('--costume', type=int, default=0)
    parser.add_argument('--motion-key', action='append', type=lambda value: int(value, 0),
                        help='Personal, common, or linked viewer motion key; repeat to select several')
    args = parser.parse_args()
    if args.motion_key:
        check(args.iso, args.character, args.costume, args.motion_key)
    else:
        check(args.iso, args.character, args.costume)
