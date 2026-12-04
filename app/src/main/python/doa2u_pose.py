"""Disc 2 skeleton for a stationary fighter on flat terrain, using the personal MOT."""
from dataclasses import dataclass
import math
import struct

from doa3_motion import Disc2PackedAngle
from fighting_hair import bone_transform, ultimate_inverse_length, ultimate_length, normalized
from model_skeleton import HALF_PI, blend, f32, identity, multiply, swing
from model_skeleton import sine_cosine as polynomial_sine_cosine

ANGLE_UNITS = f32(65536 / math.tau)
RADIANS_PER_UNIT = f32(math.tau / 65536)


def motion_angle(radians):
    if isinstance(radians, Disc2PackedAngle):
        return radians.units
    return int(f32(f32(radians) * ANGLE_UNITS))


def sine_cosine(units):
    # The game fills four quadrants from a single quarter of x87 sin/cos values.
    quadrant, index = divmod(units & 0xffff, 16384)
    a = index * RADIANS_PER_UNIT
    s, c = f32(math.sin(a)), f32(math.cos(a))
    return ((s,c), (c,-s), (-s,-c), (-c,s))[quadrant]


def rotate(matrix, axis, units, *, costume_axes=False):
    # Costume quarter turns use the float polynomial, including for zero radians.
    s,c = polynomial_sine_cosine(units*HALF_PI) if costume_axes else sine_cosine(units)
    a, b = ((axis+1)%3)*4, ((axis+2)%3)*4
    result = matrix.copy()
    for i in range(3):
        x,y = matrix[a+i], matrix[b+i]
        result[a+i] = f32(f32(c*x) + f32(s*y))
        result[b+i] = f32(f32(c*y) - f32(s*x))
    return result


def orient(matrix, angles, *, costume_axes=False):
    for axis in (2,1,0):
        matrix = rotate(matrix, axis, angles[axis], costume_axes=costume_axes)
    return matrix


def move(matrix, xyz):
    result = matrix.copy()
    for i in range(3):
        x,y,z = (f32(xyz[j]*matrix[4*j+i]) for j in range(3))
        result[12+i] = f32(f32(f32(x+y)+z)+matrix[12+i])
    return result


def atan_radians(y, x):
    # Disc 2 0x2836c0 rounds the rational atan approximation at each SSE operation.
    if x == 0. and y == 0.:
        return 0
    ratio = f32(y / x) if x else math.copysign(math.inf, y * math.copysign(1., x))
    t = ratio if abs(ratio) <= 1. else f32(1./ratio)
    square = f32(t*t)
    divisor = f32(square + 1.2797564268112183)
    for numerator, offset in ((-0.09164611995220184, 2.1972169876098633),
                              (-1.395694613456726, 6.819306373596191),
                              (-94.39392852783203, 28.2052059173584)):
        divisor = f32(f32(f32(1./divisor)*numerator) + f32(square+offset))
    angle = f32(f32(t*12.888382911682129)*f32(1./divisor))
    if abs(ratio) > 1.:
        angle = f32(math.copysign(f32(math.pi/2), ratio) - angle)
    if math.copysign(1., x) < 0:
        angle = f32(angle + math.copysign(f32(math.pi), y))
    return angle


def strand_angle(y, x):
    return int(f32(atan_radians(y, x)*ANGLE_UNITS))


def rigid_strand_matrices(head, inverse, strand, links):
    position = move(head, strand.root)[12:15]
    for _, direction, _, _ in links:
        x, y, z = bone_transform(inverse, direction, False, True)
        if strand.mode == 3:
            # The shin ornaments use the Y and Z rotations in the Disc 2 mode-3 draw.
            matrix = rotate(head, 1, strand_angle(x, z) - 16384)
            matrix = rotate(matrix, 2, strand_angle(y, ultimate_length((x, 0., z))) + 16384)
        else:
            matrix = rotate(head, 0, 32768 + strand_angle(z, y))
            matrix = rotate(matrix, 2, strand_angle(x, ultimate_length((0., y, z))))
        matrix[12:15] = position
        yield matrix
        position = move(matrix, (0., -strand.length, 0.))[12:15]


@dataclass(frozen=True)
class Limb:
    end: int
    upper: int
    lower: int
    parent: int
    negate_bend: bool
    quarters: tuple
    target: int
    rotation: int
    pole: int
    proximal: float
    distal: float
    squared_difference: float


def squared_length(vector):
    x,y,z = (f32(v*v) for v in vector)
    return f32(f32(z+y)+x)


def limb_length(offset):
    # Use the same refined reciprocal square root as the original IK setup.
    squared = squared_length(offset)
    return f32(squared*ultimate_inverse_length(squared))


def prepare(rig, select=5):
    table = rig.word(rig.pos(0x6978e0+4*select))
    offsets = [struct.unpack_from('<3f', rig.data, rig.pos(table+16*i)) for i in range(24)]
    limbs = []
    for i in range(4):
        end, upper, lower, parent, negate, *quarters = struct.unpack_from(
            '<5B6b', rig.data, rig.pos(0x699c20+11*i))
        target, rotation, pole = struct.unpack_from('<3B', rig.data, rig.pos(0x699c50+3*i))
        if max(end, upper, lower, parent) >= len(offsets) or max(target+3, rotation+3, pole+2) > 44:
            raise ValueError("Unsupported DOA2U limb descriptor")
        a, b = limb_length(offsets[lower]), limb_length(offsets[end])
        if not (a > 0 and b > 0) or negate not in (0, 1):
            raise ValueError("Invalid DOA2U limb lengths or bend direction")
        limbs.append(Limb(end, upper, lower, parent, bool(negate), tuple(quarters),
                          target, rotation, pole, a, b, f32(a*a-b*b)))
    return offsets, limbs


def torso(pose, offsets):
    pelvis = identity()
    # The standalone actor stays in place horizontally. The root still follows MOT height.
    pelvis[13] = f32(pose[1])
    pelvis = orient(pelvis, [motion_angle(a) for a in pose[3:6]])
    chest = orient(move(pelvis, offsets[0]), [motion_angle(a) for a in pose[6:9]])
    head = orient(move(chest, offsets[1]), [motion_angle(a) for a in pose[9:12]])
    return pelvis, chest, head


def place_limb(limb, offsets, pose, bones):
    origin = move(bones[limb.parent], offsets[limb.upper])[12:15]
    delta = [f32(f32(v)-p) for v,p in zip(pose[limb.target:limb.target+3],origin)]
    forward = normalized(delta, 1., True)
    sx,cx = sine_cosine(motion_angle(pose[limb.pole]))
    sy,cy = sine_cosine(motion_angle(pose[limb.pole+1]))
    bend = [f32(cx*sy), -sx, f32(cx*cy)]
    products = [f32(x*y) for x,y in zip(bend,forward)]
    projection = f32(f32(products[2]+products[1])+products[0])
    up = normalized([f32(x-f32(y*projection)) for x,y in zip(bend,forward)],1.,True)
    right = []
    for i,j in ((1,2), (2,0), (0,1)):
        right.append(f32(f32(up[i]*forward[j]) - f32(up[j]*forward[i])))
    basis = [*right,0.,*up,0.,*forward,0.,*origin,1.]
    squared = squared_length(delta)
    distance = f32(squared*ultimate_inverse_length(squared))
    if not distance:
        raise ValueError("Degenerate DOA2U limb target")

    def angle(side, correction):
        cosine = f32(f32(squared+correction) / f32(f32(2*distance)*side))
        units = int(math.acos(min(1.,max(-1.,cosine)))*ANGLE_UNITS)
        return -units if limb.negate_bend else units

    alpha = angle(limb.proximal, limb.squared_difference)
    beta = angle(limb.distal, -limb.squared_difference)
    basis = rotate(basis,1,alpha)
    bones[limb.upper] = orient(basis,limb.quarters[:3],costume_axes=True)
    basis = rotate(move(basis,(0., 0., limb.proximal)),1,32768-alpha-beta)
    bones[limb.lower] = orient(basis,limb.quarters[3:],costume_axes=True)
    tip = identity()
    tip[12:15] = move(basis,(0., 0., -limb.distal))[12:15]
    bones[limb.end] = orient(tip,[motion_angle(v) for v in pose[limb.rotation:limb.rotation+3]])


def wrist_product(left, right):
    # The four SSE products and each addition in the retail matrix multiply round to float32.
    result = []
    for row in range(4):
        for column in range(4):
            x, y, z, w = (f32(left[4*row+k]*right[4*k+column]) for k in range(4))
            result.append(f32(f32(f32(x+y)+z)+w))
    return result


def wrist_axis_rotation(axis, sine, cosine, factor, *, symmetric=False):
    matrix = identity()
    for row in range(3):
        for column in range(3):
            first, second = row, column
            if symmetric and row < column:
                first, second = column, row
            product = f32(f32(factor*axis[first])*axis[second])
            matrix[4*row+column] = f32(product+cosine) if row == column else product
    for i in range(3):
        a, b = (i+1)%3, (i+2)%3
        component = f32(sine*axis[i])
        matrix[4*a+b] = f32(matrix[4*a+b]+component)
        matrix[4*b+a] = f32(matrix[4*b+a]-component)
    return matrix


def wrist_swing(hand, forearm):
    # 0x285840 sums the x, z, y products and reuses each off-diagonal product.
    products = [f32(hand[i]*forearm[i]) for i in range(3)]
    cosine = f32(f32(products[0]+products[2])+products[1])
    denominator = f32(1+cosine)
    if denominator <= f32(1e-15):
        return identity()
    axis = [f32(f32(hand[a]*forearm[b])-f32(hand[b]*forearm[a]))
            for a, b in ((1, 2), (2, 0), (0, 1))]
    return wrist_axis_rotation(axis, 1., cosine, f32(1/denominator), symmetric=True)


def wrist_blend(first, second, weight):
    # The interpolation at 0x285b40 uses the Disc 2 reciprocal-length and atan routines.
    transposed = identity()
    for row in range(3):
        for column in range(3):
            transposed[4*row+column] = first[4*column+row]
    relative = wrist_product(second, transposed)
    axis = [f32(relative[i]-relative[j]) for i, j in ((6, 9), (8, 2), (1, 4))]
    x, y, z = (f32(v*v) for v in axis)
    squared = f32(f32(x+y)+z)
    length = 0.
    if squared:
        inverse = ultimate_inverse_length(squared)
        length = f32(1/inverse)
        axis = [f32(v*inverse) for v in axis]
    trace_cosine = f32((relative[10]+relative[5]+relative[0]-1)*.5)
    angle = atan_radians(f32(.5*length), trace_cosine)
    sine, cosine = polynomial_sine_cosine(f32(angle*weight))
    rotation = wrist_axis_rotation(axis, sine, cosine, f32(1-cosine))
    result = wrist_product(rotation, first)
    result[12:15] = [f32(first[i]+f32(weight*f32(second[i]-first[i]))) for i in range(12,15)]
    return result


def pose_matrices(prepared, pose, *, split_wrists=True, body_objects=(), wrist_strand=False):
    offsets, limbs = prepared
    bones = [identity() for _ in range(32)]
    bones[2], bones[0], bones[1] = torso(pose,offsets)
    for i in (16,20):
        bones[i] = move(bones[0], offsets[i])
    for i in (17,21):
        bones[i] = move(bones[1], offsets[i])

    for limb in limbs:
        place_limb(limb, offsets, pose, bones)

    # The CAT uses both wrist frames. Preserve the initial alignment at the
    # hand before the game interpolates the forearm and the secondary frame.
    product, align, interpolate = multiply, swing, blend
    if wrist_strand or any(isinstance(binding, tuple) and binding[0] in (4, 10) for binding in body_objects):
        product, align, interpolate = wrist_product, wrist_swing, wrist_blend
    for forearm,hand,inner,wrist in ((4,5,24,28),(10,11,25,29)):
        aligned = product(bones[hand], align(bones[hand], bones[forearm]))
        aligned[12:15] = bones[forearm][12:15]
        bones[wrist] = aligned.copy()
        bones[wrist][12:15] = bones[hand][12:15]
        bones[forearm] = interpolate(bones[forearm],aligned,.5)
        bones[inner] = interpolate(bones[forearm],aligned,.5) if split_wrists else bones[forearm].copy()
    return bones


def hair_worlds(prepared, pose, world_count, *, body_objects=(), wrist_strand=False):
    if world_count <= 2:
        return torso(pose, prepared[0])[1:]
    return pose_matrices(prepared, pose, body_objects=body_objects, wrist_strand=wrist_strand)[:world_count]
