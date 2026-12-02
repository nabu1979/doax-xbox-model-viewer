"""Sample the idle eye scripts in the supported DOAX executable at game ticks."""
import struct
from model_skeleton import f32


def eye_scripts(rig):
    choices = rig.pos(0x33f09c)
    directory = rig.word(rig.pos(0x33e75c))
    scripts = []
    for choice in rig.data[choices:choices+3]:
        pair = rig.word(rig.pos(directory + 4*choice))
        cursor = rig.pos(rig.word(rig.pos(pair)))
        previous = 0.
        weights = []
        active_ticks = 0
        for _ in range(32):
            shape, duration, strength = struct.unpack_from('<hhf', rig.data, cursor)
            if duration == 0:
                if weights and previous == 0.:
                    break
                raise ValueError('Incomplete idle eye script')
            if duration < 0 or shape not in (0, 1) or strength != 1.:
                raise ValueError('Unsupported idle eye command')
            # 0x64dc0 adds a float32 increment once per game tick.
            fraction = 0.
            step = f32(1. / (duration + 1))
            for _ in range(duration + 1):
                fraction = min(1., f32(fraction + step))
                weights.append(f32(previous*(1.-fraction) + shape*fraction))
            previous = float(shape)
            active_ticks += duration
            cursor += 8
        else:
            raise ValueError('Unterminated idle eye script')
        scripts.append(dict(weights=weights, activeTicks=active_ticks))
    return scripts
