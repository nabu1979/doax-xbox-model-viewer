"""DOAX rigid accessory links. The Xbox quantizes draw angles to 16-bit turns."""
import math

from doa2u_hair_normals import ultimate_inverse_length
from model_skeleton import f32
from secondary import Chain, add, clamp, scale, sub


def vector(values):
    return tuple(map(f32, values))


def bone_vector(matrix, v, point=False):
    result = []
    for col in range(3):
        a, b, c = (f32(v[i] * matrix[4*i + col]) for i in range(3))
        result.append(f32(f32(a+b) + (f32(c+matrix[12+col]) if point else c)))
    return tuple(result)


def xbox_length(v):
    squared = f32(sum(x*x for x in v))
    return f32(squared * ultimate_inverse_length(squared))


def with_length(v, size):
    norm = xbox_length(v)
    return vector(scale(v, size/norm)) if norm else v


def contact(p, kind, args):
    if kind == 4:
        center, radius = args[:3], args[3]
    elif kind == 3:
        axis = int(args[0])
        side, up = ((2, 1), (0, 2), (0, 1))[axis]
        center = list(p)
        center[axis] = clamp(p[axis], args[4], args[5])
        center[side], center[up], radius = args[1:4]
    else:
        from secondary import project
        moved = project(p, kind, args)
        return vector(moved), moved is not p
    delta = vector(sub(p, center))
    if kind == 4:
        # The last subtraction remains extended in ST(0) for the first square.
        squared = f32(delta[0]**2 + delta[1]**2 + (p[2]-center[2])*delta[2])
        size = f32(squared * ultimate_inverse_length(squared))
    else:
        size = xbox_length(delta)
    if size > radius:
        return p, False
    factor = (radius-size)/size if size else 1.
    return vector(add(p, scale(delta, factor))), True


def constrained(anchor, direction, strand, worlds, inverses):
    end = vector(add(anchor, direction))
    changed = False
    for bone, kind, args in strand.contacts:
        local = bone_vector(tuple(map(f32, inverses[bone])), end, True)
        local, hit = contact(local, kind, args)
        end = bone_vector(worlds[bone], local, True)
        changed |= hit
    if changed:
        direction = with_length(vector(sub(end, anchor)), strand.length)
    if anchor[1]+direction[1] < f32(.003):
        y = clamp(f32(f32(.003)-anchor[1]), -strand.length, strand.length)
        x, _, z = with_length((direction[0], 0., direction[2]), math.sqrt(max(0., strand.length**2-y*y)))
        direction = (x, y, z)
    return direction


class RigidChain(Chain):
    """Keep the native float stores through integration and the two contact tests."""
    def step(self, worlds, inverses):
        strand = self.strand
        matrix = worlds[strand.bone]
        anchor = bone_vector(matrix, strand.root, True)
        bias = bone_vector(matrix, strand.bias)
        gravity = f32(strand.gravity*.5)
        directions, updated = [], []
        for i in range(len(strand.nodes)):
            if self.previous:
                old_anchor, old_dir, old_velocity, old_shift = self.previous[i]
                shift = vector(sub(old_anchor, anchor))
                velocity = vector(add(old_velocity, shift))
                velocity = vector(scale(vector(sub(velocity, old_shift)), strand.damping))
                velocity = (velocity[0], f32(velocity[1]-gravity), velocity[2])
                delta = vector(add(vector(scale(shift, strand.follow)), velocity))
                candidate = vector(add(old_dir, vector(add(delta, bias))))
            else:
                shift = (0., 0., 0.)
                vy = -gravity/(1.-strand.damping) if 0. <= strand.damping < 1. else -gravity
                velocity = (0., f32(vy), 0.)
                initial = add(bias, velocity)
                before = directions[-1] if directions else bias
                candidate = vector(add(initial, vector(scale(sub(before, initial), strand.rest_blend))))
            direction = constrained(anchor, with_length(candidate, strand.length), strand, worlds, inverses)
            updated.append((anchor, direction, velocity, shift))
            directions.append(direction)
            anchor = vector(add(anchor, direction))
            bias = vector(scale(bias, strand.decay))
        self.previous = updated
        return directions
