"""Export Hitomi in Aries with the US game's isolated chest-state update."""
import argparse
import math
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app/src/main/python'))
from exporter import convert, read_character
from model_animation import parse_clip
from model_skeleton import f32
from rig import Rig


def transformed_axis(point, axis, translation):
    # 0x17b3f0 groups the four terms into two SSE float sums.
    xy = f32(f32(point[0] * axis[0]) + f32(point[1] * axis[1]))
    zt = f32(f32(point[2] * axis[2]) + translation)
    return f32(xy + zt)


def chest_weights(rig, character, clip, last_tick):
    """Isolated actor, default scene coefficients, initialized at clip frame zero."""
    if not 0 <= last_tick < clip.count:
        raise ValueError("Frame outside clip")
    prepared = rig.prepare(character)
    stiffness, damping, inertia, gravity = struct.unpack_from('<4f', rig.data, rig.pos(0x33fb90))
    anchor = (0., f32(0.2), f32(0.3))
    previous_point = anchor
    previous_displacement = velocity = position = 0.
    for tick in range(last_tick + 1):
        torso = rig.evaluate(prepared, clip, tick)[0]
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


def apply_chest(model, cat, indices, weight):
    """Apply the measured three-shape position records of Hitomi and Aries."""
    section, end = struct.unpack_from('<II', cat, 12)
    if not 20 <= section < end <= len(cat) or cat[section:section+4] != b'apv\0':
        raise ValueError("Missing APV section")
    part = memoryview(cat)[section:end]
    def word(pos):
        return struct.unpack_from('<I', part, pos)[0]
    if not math.isfinite(weight) or abs(weight) > 1:
        raise ValueError("Chest weight outside the signed unit interval")
    result = bytearray(model)
    for index, expected_object in indices:
        if index >= word(4):
            raise ValueError("Missing APV set")
        record = word(8 + index*4)
        count, obj, vertices, normals, shapes, targets, _ = struct.unpack_from('<7I', part, record)
        if obj != expected_object or (count, normals) != (3, 0):
            raise ValueError("Unexpected APV record")
        obj_pos, = struct.unpack_from('<I', model, 40 + (obj & 0x7fffffff)*4)
        weights, blocks = struct.unpack_from('<2I', model, obj_pos+4)
        total, base = struct.unpack_from('<2I', model, obj_pos+32)
        stride = 32 + weights*4
        if weights > 3 or blocks != 4 or base + total*stride > len(model):
            raise ValueError("Invalid chest vertex stream")
        neutral = word(shapes)
        target = word(shapes + (8 if weight >= 0 else 16))
        for i in range(vertices):
            dest = word(targets + 4*i)
            if dest % stride or dest >= total * stride:
                raise ValueError("Misaligned or missing chest vertex")
            a = struct.unpack_from('<3f', part, neutral + i*12)
            b = struct.unpack_from('<3f', part, target + i*12)
            sign = -1 if obj >> 31 else 1
            if struct.unpack_from('<3f', model, base + dest) != (sign*a[0], a[1], a[2]):
                raise ValueError("APV shape zero differs from the target mesh")
            delta = abs(weight)
            x, y, z = (f32((1-delta)*v + delta*w) for v, w in zip(a, b))
            struct.pack_into('<3f', result, base + dest, sign*x, y, z)
    return result


def export(iso, destination, slot, tick):
    with iso.open('rb') as stream:
        exe, character, assets = read_character(stream.fileno(), 'hitomi')
    if character['title'] != 'Aries':
        raise ValueError("Expected Hitomi's registered Aries costume")
    body, companion, suit, suit_cat, bank = assets
    clip = parse_clip(bank, slot)
    weight = list(chest_weights(Rig(exe), character, clip, tick))[-1]
    body = apply_chest(body, companion, ((4, 1), (5, 24), (6, 0x80000006)), weight)
    suit = apply_chest(suit, suit_cat, ((0, 1),), weight)
    destination.write_bytes(convert(exe, dict(character, slot=slot, tick=tick),
                                    body, companion, suit, suit_cat, bank))
    return weight


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--slot', type=int, required=True)
    parser.add_argument('--tick', type=int, required=True)
    args = parser.parse_args()
    print(f'Chest weight {export(args.iso, args.output, args.slot, args.tick):.9g}')
