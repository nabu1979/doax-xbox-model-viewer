"""Read the checked US executable's pose tables without executing game code."""
import math
import struct
from model_skeleton import f32, solve_skeleton
from model_animation import parse_clip


class Rig:
    def __init__(self, exe):
        self.data = exe
        base = self.word(0x104)
        table = self.word(0x120) - base
        self.sections = [struct.unpack_from("<5I", exe, table+i*56)
                         for i in range(self.word(0x11c))]

    def word(self, pos):
        return struct.unpack_from("<I", self.data, pos)[0]

    def pos(self, va):
        for _, address, size, offset, disk_size in self.sections:
            if address <= va < address + min(size, disk_size):
                return offset + va - address
        raise ValueError("XBEのアドレスが不正です。")

    def offsets(self, table_va):
        p = self.pos(self.word(self.pos(table_va)))
        return [struct.unpack_from("<3f", self.data, p+i*16) for i in range(24)]

    def prepare(self, character):
        primary = self.offsets(0x2d0c18+4*character["cid"])
        alternate = self.offsets(0x2d0c98)
        start = self.pos(0x2cfa70)
        limbs = [self.data[start+23*i:start+23*i+24] for i in range(4)]
        lengths = []
        for row in limbs:
            values = {}
            for prefix, offsets in (("", primary), ("alternate_", alternate)):
                a, b = [f32(math.sqrt(sum(x*x for x in offsets[row[k]]))) for k in (3, 0)]
                values.update({prefix+"proximal": a, prefix+"distal": b,
                               prefix+"squared_difference": f32(a*a-b*b)})
            lengths.append(values)
        state = dict(lengths=lengths, position=[0]*3, heading=0, ground_height=0,
                     hip_height=0, neck_height=0, limb_height=[0]*4, terrain_disabled=1,
                     look_weight=0, look_target=[0]*3, eyes=[0]*4, upper_morph=0,
                     lower_morph=0, derived_blend=0, minimum_bend=0, target_mask=0,
                     target_weight=0, target_offset=[0]*3)
        return dict(offsets=primary, alternate_offsets=alternate, limbs=limbs), state

    @staticmethod
    def evaluate(prepared, clip, tick):
        tables, state = prepared
        pose = clip.sample(tick)
        if None in pose[:56]:
            raise ValueError("全身モーションのチャンネルが不足しています。")
        pose = [v or 0. for v in pose]
        return solve_skeleton(tables, pose, dict(state, eyes=pose[56:]))

    def solve(self, character, motion):
        prepared = self.prepare(character)
        return prepared[0]['offsets'], self.evaluate(prepared, parse_clip(motion, character['slot']), character['tick'])
