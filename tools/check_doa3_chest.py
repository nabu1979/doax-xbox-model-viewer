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

    def __init__(self, session):
        model, cat = bytes(session.model), bytes(session.cat)
        n = self.native = Replay(False, session.rig, model, cat, register_hair=False)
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
        n.install_buffer(model, self.obj)
        n.write(0x59c670+4*self.obj, n.read(n.objects+4*self.obj))
        n.write(self.actor+0x1c, lnk+n.read(lnk+16))
        n.write(self.actor+0xb4, lnk+n.read(lnk+20))
        n.cpu.mem_write(self.actor+0xb1, bytes([1]))
        n.write(0xa49264, 0x1960000)
        n.cpu.mem_write(0x5a0cd4, bytes([1]))
        self.steps = 0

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


def check(iso, fighter, costume):
    with iso.open('rb') as f:
        session = open_session(f.fileno(), fighter, -1, costume, fighter)
    assert not session.ultimate and session.chest is not None
    port = session.chest
    offsets = upper_offsets(False, session.rig, 17, session.select)
    for slot in (0, 1, 12, 60, 61):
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
    args = parser.parse_args()
    check(args.iso, args.character, args.costume)
