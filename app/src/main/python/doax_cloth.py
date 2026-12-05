"""Pelvis cloth from the DOAX US wardrobe. Store original local-space XYZ per clip."""
from array import array
import math
import struct

from doa3_cloth import Disc3Skirt, project_capsule, project_ellipsoid
from fighting_cloth import SkirtBinding
from fighting_hair import bone_transform
from joints import inverse_affine
from model_format import companion_header
from model_skeleton import f32, sine_cosine

CLOTH_OUTFITS = frozenset((63, 65, 67, 72, 73, 74, 144, 146, 148, 150, 219, 220, 221, 222))


class BeachCloth(Disc3Skirt):
    binding_type = SkirtBinding
    vertex_header = 32
    projections = {3: project_capsule, 5: project_ellipsoid}

    def __init__(self, model, cat):
        _, _, start, end, _ = companion_header(cat)
        section = memoryview(cat)[start:end]
        kind, pos, next_kind = struct.unpack_from('<3I', section)
        mode, space, parent, separate, target, columns, levels, pivot, flags = struct.unpack_from('<8BI', section, pos)
        offset_table, = struct.unpack_from('<I', section, pos+0x58)
        if ((kind, mode, space, parent, separate, pivot) != (2,0,1,2,0,255)
                or any(struct.unpack_from('<3I', section, pos+0x4c))):
            raise ValueError('Unexpected DOAX wardrobe cloth record')
        if next_kind == 255:
            valid = (flags == 0 and not offset_table and target in (0x80, 0x83)
                     and (columns, levels) in ((14,4), (16,3)))
        else:
            kinds = struct.unpack_from('<11I', section)[::2]
            valid = (kinds == (2,0,1,1,1,255) and flags == 0xc0 and offset_table
                     and target in (0x80, 0x82) and (columns, levels) == (14,4))
        if not valid:
            raise ValueError('Unexpected DOAX cloth layout')
        header, = struct.unpack_from('<I', model, 40 + 4*(target & 127))
        weight_count, = struct.unpack_from('<I', model, header+4)
        if weight_count not in (0, 1):
            raise ValueError('Unexpected DOAX cloth vertex weights')
        self.stride = 32 + 4*weight_count
        super().__init__(model, section, pos, object_mask=127, stride=self.stride)
        self.vertex_particles = {v: (particle, delta) for particle, groups in enumerate(self.binding.copies)
                                 for delta, copies in groups for v in copies}

    def column_bias(self, angle, root, radial, vertical):
        # The XBE quantizes the heading to a 16-bit turn before its sin/cos approximation.
        if angle == -1:
            angle = int(math.atan2(root[2], root[0])*f32(65536/math.tau))
        else:
            angle += 16384
        sn, cs = sine_cosine(f32(angle*f32(math.tau/65536)))
        return f32(cs*radial), -vertical, f32(sn*radial)

    def reset(self):
        super().reset()
        self.samples = []

    def at(self, tick, world_at, current):
        while len(self.samples) <= tick:
            frame = len(self.samples)
            world = current if frame == tick else world_at(frame)
            self.step(world)
            inverse = tuple(map(f32, inverse_affine(world[self.parent])))
            sample = array('f')
            for column, hem in enumerate(self.hem):
                for ring in self.history[1:]:
                    sample.extend(bone_transform(inverse, ring[column][0], True, True))
                sample.extend(bone_transform(inverse, hem, True, True))
            self.samples.append(sample)
        return list(struct.iter_unpack('=3f', self.samples[tick]))

    def bake_frame(self, model, points):
        result = bytearray(model)
        for vertex, position in self.binding.positions(points).items():
            struct.pack_into('<3f', result, self.stream+self.stride*vertex, *position)
        return result
