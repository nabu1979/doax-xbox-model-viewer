"""Simulate verified Disc 2 cloth records in the retail order and precision."""
import struct

from doa2u_hair_normals import CONTACT_FRAMES, SecondarySurface, contact_inverse, ultimate_inverse_length
from doa2u_pose import rotate, sine_cosine
from fighting_cloth import PelvisCloth, SkirtBinding, add, subtract, scale
from fighting_hair import bone_transform, normalized, ultimate_length, vec32
from joints import inverse_affine
from model_skeleton import f32


def dot_reversed(a, b):
    total = f32(a[-1]*b[-1])
    for i in range(len(a)-2, -1, -1):
        total = f32(total + f32(a[i]*b[i]))
    return total


def closest_on_edge(origin, edge):
    """Closest segment parameter to the origin in the volume's working coordinates."""
    squared = dot_reversed(edge, edge)
    if not squared:
        return None
    return max(0., min(1., f32(-dot_reversed(origin, edge)/squared)))


def project_edge(kind, args, a, b):
    """Apply the original collision response to both ends of one cloth-ring edge."""
    delta = [f32(y-x) for x, y in zip(a, b)]
    if kind == 4:
        center, radii = args[:3], args[3:]
        inv = [f32(1./r) for r in radii]
        origin = [f32(f32(x-c)*k) for x,c,k in zip(a,center,inv)]
        edge = [f32(d*k) for d,k in zip(delta,inv)]
        t = closest_on_edge(origin, edge)
        if t is None:
            return a, b, False
        outward = [f32(x + f32(t*d)) for x,d in zip(origin,edge)]
        radius = 1.
        order = outward
    elif kind in (2, 7):
        if kind == 7:
            i, j, k = 0, 1, 2
            center_i, center_j, bottom, top, low, high = args
        else:
            axis, center_i, center_j, radius, low, high = args
            i, j, k = ((2, 1, 0), (0, 2, 1), (0, 1, 2))[int(axis)]
            bottom = top = radius
        origin = (f32(a[i]-center_i), f32(a[j]-center_j))
        t = closest_on_edge(origin, (delta[i], delta[j]))
        if t is None:
            return a, b, False
        height = f32(a[k]+f32(t*delta[k]))
        outward = [0., 0., 0.]
        outward[i] = f32(origin[0]+f32(t*delta[i]))
        outward[j] = f32(origin[1]+f32(t*delta[j]))
        outward[k] = f32(height-max(low,min(height,high)))
        if kind == 7 and low <= height <= high:
            fraction = f32(f32(height-low)/f32(high-low))
            radius = f32(bottom+f32(fraction*f32(top-bottom)))
        else:
            radius = top if height > high else bottom
        order = outward[i], outward[j], outward[k]
        radii = (1., 1., 1.)
    else:
        raise ValueError(f'Unsupported Disc 2 skirt contact {kind}')
    distance = ultimate_length(order)
    if distance >= radius:
        return a, b, False
    factor = f32(f32(radius-distance)/distance) if distance else 1.
    correction = [f32(f32(d*factor)*r) for d,r in zip(outward,radii)]
    return (tuple(f32(x+d) for x,d in zip(a,correction)),
            tuple(f32(x+d) for x,d in zip(b,correction)), True)


def limit_floor(direction, anchor_y, length, floor):
    x, y, z = direction
    y = max(-length, min(length, y))
    if f32(anchor_y+y) < floor:
        y = min(f32(floor-anchor_y), length)
        if y == length:
            return 0., y, 0.
        squared = abs(f32(f32(length*length)-f32(y*y)))
        horizontal = f32(squared*ultimate_inverse_length(squared))
        x, _, z = normalized((x if x or z else 1., 0., z), horizontal, True)
    return x, y, z


class Disc2Skirt(PelvisCloth):
    ultimate = True
    vertex_header = 32
    contact_frames = CONTACT_FRAMES
    surface_type = SecondarySurface
    stems = {
        'aya03', 'aya04', 'aya06', 'aya09',
        'bas05',
        'kas04', 'kas05', 'kas11', 'kas12', 'kas15', 'kas24', 'kas25', 'kas31',
        'kas35', 'kas44', 'kas45', 'kas51', 'kas52', 'kas55', 'kas64', 'kas65',
        'kas71', 'kas72', 'kas75',
        'kor03', 'kor07', 'kor14', 'kor15',
        'lei09', 'lei15', 'lei29', 'lei35',
        'tin06',
    }
    # Additional cloth records drawn in an existing rigid mesh (parent, OBJ).
    panels = {
        "kas04": ((0, 4),),
        "kas05": ((0, 4),),
        "kor07": ((0, 2),),
    }

    @classmethod
    def for_actor(cls, model, cat, stem):
        skirt = cls.for_costume(model, cat, stem)
        result = {skirt.obj: skirt} if skirt else {}
        required = set(cls.panels.get(stem.lower(), ()))
        if not required:
            return result
        start, end = struct.unpack_from('<2I', cat, 8)
        section = memoryview(cat)[start:end]
        for at in range(0, len(section) - 7, 8):
            kind, pos = struct.unpack_from('<2I', section, at)
            if kind == 255:
                break
            if kind != 2:
                continue
            mode, space, parent, separate, obj = section[pos:pos+5]
            if (parent, obj) in required:
                if (mode, space, separate) != (0, 1, 0) or obj in result:
                    raise ValueError('Unexpected Disc 2 garment binding')
                result[obj] = cls(model, section, pos)
        else:
            raise ValueError('Unterminated Disc 2 secondary directory')
        if any(obj not in result for _, obj in required):
            raise ValueError('Missing Disc 2 garment record')
        return result

    @staticmethod
    def column_bias(angle, root, radial, vertical):
        if angle == -1:
            raise ValueError('Unsupported implicit Disc 2 cloth direction')
        sine, cosine = sine_cosine(angle+16384)
        return f32(cosine*radial), -vertical, f32(sine*radial)

    def apply_contacts(self, ends, worlds, inverses):
        # Project every edge in the bone's frame, including the edge closing the ring.
        # Adjacent edges share a point, so each projection sees the previous correction.
        for bone, kind, args in self.contacts:
            local = [bone_transform(inverses[bone], p, True, True) for p in ends]
            for i in range(len(local)):
                local[i-1], local[i], _ = project_edge(kind, args, local[i-1], local[i])
            ends = [bone_transform(worlds[bone], p, True, True) for p in local]
        return ends

    def step(self, worlds):
        self.initial = self.history is None
        poses = {bone: worlds[bone] for bone in self.bones if bone < 128}
        inverse = {bone: vec32(inverse_affine(m)) for bone, m in poses.items()}
        for slot, (parent, angles) in self.extended.items():
            m = list(worlds[parent])
            for axis, angle in enumerate(angles):
                if angle:
                    m = rotate(m, axis, angle)
            poses[slot] = m
            inverse[slot] = contact_inverse(m)

        root = [bone_transform(worlds[self.parent], p, True, True) for p in self.roots]
        bias = [bone_transform(worlds[self.parent], p, False, True) for p in self.bias]
        updated = []
        floor = f32(.002)
        for level, rest_width in enumerate(self.rings):
            ring, velocities, shifts = [], [], []
            for i, length in enumerate(self.lengths):
                if self.initial:
                    shift = (0., 0., 0.)
                    vy = -self.gravity/f32(1.-self.damping) if 0. <= self.damping < 1. else -self.gravity
                    velocity = (0., f32(vy), 0.)
                    candidate = add(bias[i], velocity)
                    prior = updated[-1][i][1] if level else bias[i]
                    candidate = add(candidate, scale(subtract(prior, candidate), self.bend))
                else:
                    old, direction, previous_velocity, previous_shift = self.history[level][i]
                    shift = subtract(old, root[i])
                    vx, vy, vz = scale(subtract(add(previous_velocity, shift), previous_shift), self.damping)
                    velocity = (vx, f32(vy-self.gravity), vz)
                    accel = add(add(velocity, scale(shift, self.follow)), bias[i])
                    if self.bend:
                        prior = updated[-1][i][1] if level else scale(bias[i], self.decay)
                        accel = add(accel, scale(subtract(prior, direction), self.bend))
                    size = ultimate_length(accel[::-1])
                    if size > self.limit:
                        accel = scale(accel, f32(self.limit/size))
                    candidate = add(direction, accel)
                d = normalized(candidate, length, True)
                ring.append(limit_floor(d, root[i][1], length, floor))
                velocities.append(velocity)
                shifts.append(shift)

            for i in range(len(ring)):
                delta = subtract(add(root[i], ring[i]), add(root[i-1], ring[i-1]))
                distance = ultimate_length(delta)
                if self.flags & 0x10 or distance > rest_width:
                    divisor = distance if distance else 1.
                    amount = f32(f32(f32(divisor-rest_width)*.5)/divisor)
                    correction = scale(delta, amount)
                    ring[i] = subtract(ring[i], correction)
                    ring[i-1] = add(ring[i-1], correction)
            ends = self.apply_contacts([add(a, d) for a, d in zip(root, ring)], poses, inverse)
            ring = [subtract(p, a) for p, a in zip(ends, root)]
            updated.append(list(zip(root, ring, velocities, shifts)))
            root = [add(a, d) for a, d in zip(root, ring)]
            bias = [scale(p, self.decay) for p in bias]
            if not self.initial:
                floor = f32(floor-f32(.001))
        self.history = updated
        self.hem = root
