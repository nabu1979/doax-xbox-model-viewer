"""DOA3 Japan 3.1 torso spring and costume-authored LNK position groups."""
import math
import struct

from fighting_hair import upper_offsets, upper_pose
from model_skeleton import f32


def weights(coefficients, torsos):
    """Free-standing viewer actor, normal battle update and no paired action."""
    stiffness, damping, inertia, gravity = coefficients
    anchor = (0., f32(.2), f32(.3))
    displacement = velocity = 0.

    def project(point, axis, offset):
        return f32(sum(a * b for a, b in zip(point, axis)) + offset)

    for tick, matrix in enumerate(torsos):
        point = tuple(project(anchor, matrix[i:12:4], matrix[12+i]) for i in range(3))
        tilt = f32(matrix[13] - f32(matrix[13] + matrix[5]))
        rest = gravity*.5*(1. + tilt)
        acceleration = 0.
        if tick < 2:
            position = f32(rest)
        else:
            axis = matrix[4:7]
            offset = f32(-sum(a*b for a,b in zip(axis, matrix[12:15])))
            current = f32(anchor[1] - project(previous_point, axis, offset))
            acceleration = .5*f32(current - displacement)
            displacement = current
        # The retail x87 path keeps the unrounded velocity when moving the position.
        advance = velocity*damping - (position-rest)*stiffness - acceleration*inertia
        velocity, position = f32(advance), f32(position + advance)
        if abs(position) > 1.:
            position = math.copysign(1., position)
            if velocity * position > 0.:
                velocity = 0.
        previous_point = point
        yield position


class Disc3Chest:
    def __init__(self, model, cat, rig, select):
        self.offsets = upper_offsets(False, rig, 2, select)
        base, end = struct.unpack_from('<II', cat, 12)
        data = memoryview(cat)[base:end]
        if data[:8] != b'LNK\x000100' or struct.unpack_from('<I', data, 8)[0] < 2:
            raise ValueError('Missing costume LNK tables')

        def word(pos):
            return struct.unpack_from('<I', data, pos)[0]

        table, parameters = struct.unpack_from('<II', data, 16)
        record = table + word(table+16)
        if word(table) < 4 or word(record) != 2:
            raise ValueError('Missing signed LNK chest shapes')
        self.coefficients = struct.unpack_from('<4f', data, parameters+word(parameters+20))
        self.scale = struct.unpack_from('<f', rig.data, rig.pos(0x25160c))[0]
        # Selector FE starts the costume's primary object list used by 0x49410.
        main, = struct.unpack_from('<I', cat, 4)
        kind, relative = struct.unpack_from('<II', cat, main+4)
        if kind != 1 or cat[main+relative] != 0xfe:
            raise ValueError('Missing primary chest object')
        self.obj = cat[main+relative+1]
        obj, = struct.unpack_from('<I', model, 40+4*self.obj)
        total, self.start = struct.unpack_from('<II', model, obj+16)
        groups, neutral, positive, negative = struct.unpack_from('<4I', data, record+4)
        stride = positive - neutral
        if stride <= 0 or stride % 6 or negative-positive != stride or record+negative+stride > len(data):
            raise ValueError('Invalid LNK chest position spans')
        cursor = record + groups
        self.shapes, self.groups = {}, []
        for i in range(stride//6):
            count, = struct.unpack_from('<H', data, cursor)
            if not count or cursor+2*(1+count) > record+neutral:
                raise ValueError('Invalid LNK chest vertex group')
            vertices = struct.unpack_from(f'<{count}H', data, cursor+2)
            cursor += 2*(1+count)
            raw = [struct.unpack_from('<3h', data, record+at+6*i) for at in (neutral, positive, negative)]
            rest = tuple(n*self.scale for n in raw[0])
            forms = (rest, *(tuple((n+d)*self.scale for n,d in zip(raw[0], delta)) for delta in raw[1:]))
            for v in vertices:
                if v >= total or v in self.shapes:
                    raise ValueError('Invalid LNK chest vertex index')
                self.shapes[v] = forms
            self.groups.append((vertices, raw))
        if cursor+4 != record+neutral or word(cursor) != 0:
            raise ValueError('Invalid LNK chest group terminator')
        self.clip = None

    def weight(self, clip, tick):
        if not 0 <= tick < clip.count:
            raise ValueError('Frame outside motion')
        if self.clip is not clip:
            self.clip = clip
            self.history = []
            torsos = (upper_pose(False, self.offsets, clip.sample(i))[0] for i in range(clip.count))
            self.steps = weights(self.coefficients, torsos)
        while len(self.history) <= tick:
            self.history.append(next(self.steps))
        return self.history[tick]

    def surface_positions(self, vertices, weight):
        """Positions written by LNK before the garment reads its normal sources."""
        result = {}
        for vertex in vertices & self.shapes.keys():
            rest, plus, minus = self.shapes[vertex]
            side = plus if weight >= 0. else minus
            result[vertex] = tuple(f32(a + abs(weight)*(b-a)) for a, b in zip(rest, side))
        return result

    def bake(self, model, weight):
        side, amount = (1 if weight >= 0. else 2), abs(weight)
        out = bytearray(model)
        for vertices, shapes in self.groups:
            point = struct.pack('<3f', *((n+amount*d)*self.scale for n,d in zip(shapes[0], shapes[side])))
            for v in vertices:
                start = self.start+32*v
                out[start:start+12] = point
        return out
