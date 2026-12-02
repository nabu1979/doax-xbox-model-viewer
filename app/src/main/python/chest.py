"""Isolated DOAX chest controller and its body/costume APV bindings."""
import math
import struct
from model_format import companion_header
from model_skeleton import f32, identity, rotate, torso_chain, translate


def transformed_axis(point, axis, translation):
    # 0x17b3f0 groups the four terms into two SSE float sums.
    xy = f32(f32(point[0] * axis[0]) + f32(point[1] * axis[1]))
    zt = f32(f32(point[2] * axis[2]) + translation)
    return f32(xy + zt)


def simulate(coefficients, torsos):
    """Signed shape weights for successive original 60 Hz actor updates."""
    stiffness, damping, inertia, gravity = coefficients
    anchor = (0., f32(0.2), f32(0.3))
    previous_point = anchor
    previous_displacement = velocity = position = 0.
    for tick, torso in enumerate(torsos):
        point = [transformed_axis(anchor, torso[i:12:4], torso[12+i]) for i in range(3)]
        up_y = f32(torso[5] + torso[13])
        rest = gravity * 0.5 * (1.0 + f32(torso[13] - up_y))
        # The native reset sets the counter to two. Those two updates still
        # track the anchor and rest position before enabling inertial forcing.
        if tick <= 2:
            position, velocity, displacement = f32(rest), 0., 0.
        else:
            y_axis = torso[4:7]
            offset = f32(-sum(a*b for a, b in zip(y_axis, torso[12:15])))
            displacement = f32(anchor[1] - transformed_axis(previous_point, y_axis, offset))
            acceleration = f32(displacement - previous_displacement)
            advance = damping * velocity - stiffness * (position - rest) - inertia * acceleration
            velocity = f32(advance)
            position = f32(position + advance)
            if abs(position) > 1.0:
                position = math.copysign(1.0, position)
                if velocity * position > 0:
                    velocity = 0.
        previous_point, previous_displacement = point, displacement
        magnitude = abs(position)
        yield math.copysign(0.3 * math.sqrt(magnitude) + 0.7 * magnitude, position)


class ChestTimeline:
    """Keep a prefix of one clip, so seeking and skipped display frames are deterministic."""
    def __init__(self, rig, prepared, clip):
        tables, state = prepared
        root = rotate(translate(identity(), state['position']), 1, state['heading'])
        channels = (1, 3, 4, 5, 6, 7, 8, 44, 45, 46)
        def torsos():
            pose = [0.] * 60
            for tick in range(clip.count):
                for channel in channels:
                    pose[channel] = f32(clip.sample_track(clip.tracks[channel], tick))
                yield torso_chain(root, tables['offsets'], pose)[2]
        coefficients = struct.unpack_from('<4f', rig.data, rig.pos(0x33fb90))
        self.steps = simulate(coefficients, torsos())
        self.count = clip.count
        self.weights = []

    def at(self, tick):
        if not isinstance(tick, int) or not 0 <= tick < self.count:
            raise ValueError('Frame outside clip')
        while len(self.weights) <= tick:
            self.weights.append(next(self.steps))
        return self.weights[tick]


def bindings(model, cat, body=False):
    return shape_bindings(model, cat, range(4, 7) if body else range(4), chest=True)


def eyelid_bindings(model, cat):
    return shape_bindings(model, cat, (2,), chest=False)


def shape_bindings(model, cat, indices_to_read, chest):
    """Resolve CAT kind 4 bindings to XPR addresses and read only the authored shapes in use."""
    _, base, _, section, end = companion_header(cat)
    cursor = base
    while True:
        kind, relative = struct.unpack_from('<II', cat, cursor)
        if kind == 4:
            table = base + relative
            break
        if not kind:
            raise ValueError('Missing CAT shape bindings')
        cursor += 8
    apv = memoryview(cat)[section:end]
    def word(pos):
        return struct.unpack_from('<I', apv, pos)[0]
    if not 20 <= section < end <= len(cat) or apv[:4] != b'apv\0':
        raise ValueError('Missing APV section')
    result = {}
    for index in range(min(word(4), max(indices_to_read)+1)):
        oid = cat[table + index]
        if oid >= 0xf0:
            break
        record = word(8 + 4*index)
        if not record or index not in indices_to_read:
            continue
        count, descriptor, vertices, normals, shapes, indices, _ = struct.unpack_from('<7I', apv, record)
        slot = (descriptor >> 16) & 15
        supported = count == 3 if chest else count >= 2
        if not supported or normals or slot not in (0, 2) or oid >= struct.unpack_from('<I', model, 24)[0]:
            raise ValueError('Unsupported APV vertex binding')
        obj, = struct.unpack_from('<I', model, 40 + 4*oid)
        weights, blocks = struct.unpack_from('<2I', model, obj + 4)
        total, start = struct.unpack_from('<2I', model, obj + 32 + 16*slot)
        stride = 32 + 4*(weights + slot)
        if weights > 3 or blocks != 4 or start + total*stride > len(model):
            raise ValueError('Invalid APV vertex stream')
        offsets = [word(shapes + 8*i) for i in range(3 if chest else 2)]
        target = result.setdefault(oid, {})
        for i in range(vertices):
            address = word(indices + 4*i)
            if address % stride or address >= total*stride:
                raise ValueError('Invalid APV vertex offset')
            values = [struct.unpack_from('<3f', apv, offset + 12*i) for offset in offsets]
            if index == 6:
                values = [(-x, y, z) for x,y,z in values]
            target[start + address] = values
    return result


def vertex_shapes(mesh, bound):
    for first, start, stride, count in mesh.streams:
        for i in range(count):
            shapes = bound.get(start + i*stride)
            if shapes is not None:
                yield first+i, shapes


def posed_positions(positions, shapes, weight):
    if not shapes:
        return positions
    out = list(positions)
    magnitude = abs(weight)
    for i, values in shapes:
        target = values[1 if weight >= 0 else 2]
        out[i] = tuple(f32((1-magnitude)*a + magnitude*b) for a,b in zip(values[0], target))
    return out
