"""Compare the Disc 2 controller and the original APV vertex writes for a registered outfit."""
import argparse
from pathlib import Path
import struct

from check_fighting_hair import Replay
from unicorn.x86_const import UC_X86_REG_EDI


class NativeChest:
    def __init__(self, session, replay=None):
        n = self.native = replay or Replay(True, session.rig, bytes(session.model), bytes(session.cat), register_hair=False)
        n.call(0x283730)
        n.call(0x2841a0)
        begin, end = struct.unpack_from('<2I', session.cat, 12)
        apv = 0x1350000
        n.cpu.mem_write(apv, bytes(session.cat[begin:end]))
        descriptor = apv + n.read(apv+8+4*4)
        self.obj = n.read(descriptor+4) & 255
        if self.obj not in n.buffers:
            n.install_buffer(bytes(session.model), self.obj)
        n.write(0xeb34a0+4*self.obj, n.read(n.objects+4*self.obj))
        n.call(0x60360, 0, apv, apv)
        self.state = 0x852d18
        assert n.read(self.state) == n.read(apv+8+4*4)
        assert not n.read(self.state+0x24) and not n.read(self.state+0x48)
        n.cpu.mem_write(self.state+0x86, bytes([1]))
        n.cpu.mem_write(0x852f38, bytes([0x10]))

    def step(self, worlds):
        n = self.native
        n.cpu.mem_write(0x875c20, struct.pack('<16f', *worlds[0]))
        n.cpu.reg_write(UC_X86_REG_EDI, 0)
        n.call(0x5d610)
        weight, = struct.unpack('<f', n.cpu.mem_read(self.state+0x7c, 4))
        assert n.read(self.state+8) == n.read(self.state+12)+(8 if weight >= 0 else 16)
        n.call(0x5db80, self.state)
        return weight

    def stream(self):
        n = self.native
        return bytes(n.cpu.mem_read(n.buffers[self.obj], 32*n.vertex_counts[self.obj]))


def check(iso, character='kasumi', outfit=0, motions=(0, 1, 12, 60, 61)):
    from check_doa2u_body import NativeActor, retail_pose_frames
    from doa2u_chest import Disc2Chest
    from viewer_session import open_session
    with iso.open('rb') as f:
        session = open_session(f.fileno(), character, -1, outfit, character)
    assert session.ultimate
    port = Disc2Chest(session.model, session.cat, session.rig, session.select)
    for slot in motions:
        clip = session.clips[slot]
        actor = NativeActor(session.rig, bytes(session.model), bytes(session.cat), session.select, hair=False)
        original = NativeChest(session)
        size = 32*original.native.vertex_counts[port.obj]
        weights = []
        for tick, worlds in enumerate(retail_pose_frames(iso, session, actor, slot, clip.count)):
            weight = original.step(worlds)
            assert port.weight(clip, tick) == weight, (slot, tick)
            baked = port.bake(session.model, weight)
            assert baked[port.start:port.start+size] == original.stream(), (slot, tick)
            weights.append(weight)
        assert [port.weight(clip, i) for i in reversed(range(clip.count))] == weights[::-1]
        print(slot, len(weights), 'weights and full vertex stream identical', min(weights), max(weights), flush=True)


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
