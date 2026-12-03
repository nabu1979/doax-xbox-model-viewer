"""Disc 2 chest APV positions and the torso-driven 60 Hz controller."""
import struct

from chest import transformed_axis
from doa2u_pose import prepare, torso
from model_skeleton import f32


def chest_weights(coefficients, torsos):
    stiffness, damping, inertia, gravity = coefficients
    anchor = (0., f32(.2), f32(.3))
    half_gravity = f32(gravity * .5)
    displacement = velocity = 0.
    for tick, matrix in enumerate(torsos):
        point = tuple(transformed_axis(anchor, matrix[i:12:4], matrix[12+i]) for i in range(3))
        tilt = f32(matrix[13] - f32(matrix[13] + matrix[5]))
        rest = f32(f32(half_gravity * tilt) + half_gravity)
        # The first call resets the actor. The next two updates only follow the anchor.
        if tick <= 2:
            position = rest
        else:
            y = matrix[4:7]
            offset = f32(f32(f32(-matrix[13]*y[1]) + f32(-matrix[12]*y[0])) + f32(-matrix[14]*y[2]))
            current = f32(anchor[1] - transformed_axis(previous_point, y, offset))
            acceleration = f32(current - displacement)
            displacement = current
            restoring = f32(stiffness * f32(position - rest))
            velocity = f32(f32(f32(damping*velocity) - restoring) - f32(inertia*acceleration))
            position = f32(position + velocity)
            if abs(position) > 1.:
                position = 1. if position > 0. else -1.
                if position * velocity > 0.:
                    velocity = 0.
        previous_point = point
        yield position


class Disc2Chest:
    """Cache one clip's prefix for identical forward playback and arbitrary seeks."""

    def __init__(self, model, cat, rig, select):
        self.coefficients = struct.unpack_from('<4f', rig.data, rig.pos(0x64c894))
        self.offsets = prepare(rig, select)[0]
        base, end = struct.unpack_from('<II', cat, 12)
        apv = memoryview(cat)[base:end]
        if apv[:4] != b'apv\0' or not 5 <= struct.unpack_from('<I', apv, 4)[0] <= 7:
            raise ValueError('Unexpected Disc 2 chest APV directory')
        record, = struct.unpack_from('<I', apv, 8+4*4)
        count, self.obj, vertices, normals, table, destinations, _ = struct.unpack_from('<7I', apv, record)
        if any(struct.unpack_from('<I', apv, 8+4*i)[0] for i in range(5, struct.unpack_from('<I', apv, 4)[0])):
            raise ValueError('Unexpected secondary chest set')
        if count != 3 or self.obj > 255 or vertices == 0 or normals:
            raise ValueError('Unsupported Disc 2 chest shape')
        obj, = struct.unpack_from('<I', model, 40+4*self.obj)
        total, self.start = struct.unpack_from('<II', model, obj+32)
        if struct.unpack_from('<II', model, obj+4) != (0, 4):
            raise ValueError('Unsupported Disc 2 chest stream')
        forms = struct.unpack_from('<6I', apv, table)[::2]
        self.shapes = {}
        for i, (offset,) in enumerate(struct.iter_unpack('<I', apv[destinations:destinations+4*vertices])):
            vertex, remainder = divmod(offset, 32)
            if remainder or vertex >= total or vertex in self.shapes:
                raise ValueError('Invalid APV position offset')
            values = tuple(struct.unpack_from('<3f', apv, form+12*i) for form in forms)
            if struct.unpack_from('<3f', model, self.start+offset) != values[0]:
                raise ValueError('APV neutral disagrees with model')
            self.shapes[vertex] = values
        self.clip = None

    def weight(self, clip, tick):
        if not 0 <= tick < clip.count:
            raise ValueError('Frame outside motion')
        if self.clip is not clip:
            self.clip = clip
            self.history = []
            matrices = (torso(clip.sample(i), self.offsets)[1] for i in range(clip.count))
            self.steps = chest_weights(self.coefficients, matrices)
        while len(self.history) <= tick:
            self.history.append(next(self.steps))
        return self.history[tick]

    def bake(self, model, weight):
        magnitude = abs(weight)
        neutral = f32(1. - magnitude)
        side = 1 if weight >= 0. else 2
        out = bytearray(model)
        for vertex, forms in self.shapes.items():
            point = [f32(f32(b*magnitude) + f32(a*neutral)) for a,b in zip(forms[0], forms[side])]
            struct.pack_into('<3f', out, self.start+32*vertex, *point)
        return out
