"""Sample the idle eye scripts in the supported DOAX and DOA2U executables at game ticks."""
import struct
from model_skeleton import f32


def eye_scripts(rig, *, ultimate=False):
    choices = rig.pos(0x6546d8 if ultimate else 0x33f09c)
    directory = rig.word(rig.pos(0x64cb74 if ultimate else 0x33e75c))
    step_scale = struct.unpack_from('<f', rig.data, rig.pos(0x3c3b30))[0] if ultimate else 1.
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
            # The Disc 2 updater at 0x5d8dc divides its own scale by duration+1.
            fraction = 0.
            step = f32(step_scale / (duration + 1))
            for _ in range(duration + 1):
                fraction = min(1., f32(fraction + step))
                weights.append(f32(previous*(1.-fraction) + shape*fraction))
            previous = float(shape)
            # Disc 2 also holds the idle countdown on transition ticks with a closed shape.
            active_ticks += duration + int(ultimate and shape != 0)
            cursor += 8
        else:
            raise ValueError('Unterminated idle eye script')
        scripts.append(dict(weights=weights, activeTicks=active_ticks))
    return scripts
