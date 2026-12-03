"""Disc 2 pelvis-attached cloth simulation and object-space surface reconstruction."""
from dataclasses import dataclass
import math
import struct

from doa2u_hair_normals import CONTACT_FRAMES, SecondarySurface, contact_inverse, ultimate_inverse_length
from doa2u_pose import rotate, sine_cosine
from fighting_hair import bone_transform, normalized, ultimate_length, vec32
from joints import inverse_affine
from model_skeleton import f32


@dataclass
class SkirtBinding:
    levels: int
    targets: set
    copies: list
    offset_draw: bool
    tangent_offsets: bool

    @classmethod
    def read(cls, section, pos, vertex_count):
        columns, levels = section[pos+5:pos+7]
        if not columns or not levels:
            raise ValueError('Empty cloth particle grid')
        dest, = struct.unpack_from('<I', section, pos + 0x44)
        flags, = struct.unpack_from('<I', section, pos+8)
        offsets, = struct.unpack_from('<I', section, pos+0x58)
        offset_draw = bool(flags & 0x180 and offsets)
        tangent_offsets = offset_draw and bool(flags & 0x100)
        targets = set()
        copies_by_point = []
        for _ in range(columns * levels):
            displacements = []
            if offset_draw:
                while True:
                    xyz = struct.unpack_from('<3f', section, offsets)
                    offsets += 16
                    if xyz[0] == 999.:
                        break
                    if not all(math.isfinite(x) for x in xyz):
                        raise ValueError('Invalid cloth vertex offset')
                    displacements.append(xyz)
            else:
                displacements.append((0., 0., 0.))
            copies = []
            for delta in displacements:
                vertices = []
                while True:
                    entry, = struct.unpack_from('<I', section, dest)
                    if entry == 0xffffffff:
                        break
                    dest += 4
                    vertex, more = divmod(entry, 32)
                    if vertex >= vertex_count or vertex in targets or more > 1:
                        raise ValueError('Unexpected cloth vertex list')
                    targets.add(vertex)
                    vertices.append(vertex)
                    if not more:
                        break
                if vertices:
                    copies.append((delta, vertices))
            copies_by_point.append(copies)
        if tangent_offsets and levels < 2:
            raise ValueError('Tangent-based skirt requires at least two levels')
        return cls(levels, targets, copies_by_point, offset_draw, tangent_offsets)

    def positions(self, points):
        if len(points) != len(self.copies):
            raise ValueError('Incorrect cloth particle count')
        if self.offset_draw and not self.tangent_offsets:
            raise ValueError('Unsupported cloth offset orientation')
        positions = {}
        for i, copies in enumerate(self.copies):
            local = points[i]
            if self.tangent_offsets:
                level = i % self.levels
                # Intermediate levels accumulate the forward differences from
                # the first free point. The hem takes the final segment alone.
                if level < self.levels-1:
                    segment = subtract(points[i+1], local)
                    tangent = add(tangent, segment) if level else segment
                else:
                    tangent = segment
                yaxis = normalized(tuple(-v for v in tangent), 1., True)
                zaxis = normalized((0., tangent[2], -tangent[1]), 1., True)
                xaxis = (f32(f32(yaxis[1]*zaxis[2])-f32(yaxis[2]*zaxis[1])),
                         f32(-yaxis[0]*zaxis[2]), f32(yaxis[0]*zaxis[1]))
            for delta, vertices in copies:
                point = local
                if any(delta):
                    point = add(local, add(scale(xaxis, delta[0]), add(scale(yaxis, delta[1]), scale(zaxis, delta[2]))))
                for v in vertices:
                    positions[v] = point
        return positions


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


def add(a, b):
    return (f32(a[0]+b[0]), f32(a[1]+b[1]), f32(a[2]+b[2]))


def subtract(a, b):
    return (f32(a[0]-b[0]), f32(a[1]-b[1]), f32(a[2]-b[2]))


def scale(a, s):
    return (f32(a[0]*s), f32(a[1]*s), f32(a[2]*s))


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


class Disc2Skirt:
    """Simulate a ring at a time, from waistband to hem, in retail evaluation order."""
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
    parent = 2

    @classmethod
    def for_costume(cls, model, cat, stem):
        if stem.lower() not in cls.stems:
            return None
        start, end = struct.unpack_from('<2I', cat, 8)
        section = memoryview(cat)[start:end]
        records = []
        for at in range(0, len(section)-7, 8):
            kind, pos = struct.unpack_from('<2I', section, at)
            if kind == 255:
                break
            if kind == 2 and section[pos:pos+4] == bytes((0, 1, 2, 0)):
                records.append(pos)
        else:
            raise ValueError('Unterminated Disc 2 cloth directory')
        if len(records) != 1:
            raise ValueError('Expected one pelvis-attached skirt')
        return cls(model, section, records[0])

    def __init__(self, model, section, pos):
        self.obj, columns, levels = section[pos+4:pos+7]
        self.flags, = struct.unpack_from('<I', section, pos+8)
        default, gravity, self.follow, self.damping, radial, vertical, self.decay, self.bend, _, self.limit = struct.unpack_from('<10f', section, pos+12)
        self.gravity = f32(gravity*.5)
        horizontal, lengths, angles, roots, _, contacts, normals = struct.unpack_from('<7I', section, pos+0x34)
        self.rings = struct.unpack_from(f'<{levels}f', section, horizontal) if horizontal else (default,)*levels
        self.lengths = list(struct.unpack_from(f'<{columns}f', section, lengths)) if lengths else [default]*columns
        self.roots = [struct.unpack_from('<3f', section, roots+16*i) for i in range(columns)]
        self.bias = []
        for i in range(columns):
            angle, = struct.unpack_from('<i', section, angles+4*i)
            if angle == -1:
                raise ValueError('Unsupported implicit cloth direction')
            sine, cosine = sine_cosine(angle+16384)
            self.bias.append((f32(cosine*radial), -vertical, f32(sine*radial)))
        self.contacts = []
        while section[contacts+1] != 255:
            bone, kind, *args = struct.unpack_from('<BBxx6f', section, contacts)
            self.contacts.append((bone, kind, args))
            contacts += 28
        self.bones = {bone for bone, _, _ in self.contacts}
        self.extended = {bone: CONTACT_FRAMES[bone] for bone in self.bones if bone >= 128}
        ordinary = {bone for bone in self.bones if bone < 128}
        parents = {parent for parent, _ in self.extended.values()}
        self.world_count = max(ordinary | parents | {self.parent}) + 1
        header, = struct.unpack_from('<I', model, 40+4*self.obj)
        count, self.stream = struct.unpack_from('<II', model, header+32)
        self.binding = SkirtBinding.read(section, pos, count)
        self.surface = SecondarySurface.read(section, normals, model, self.stream, count) if normals else None
        self.rest_normals = ({v: struct.unpack_from('<3f', model, self.stream+32*v+12)
                              for v in self.surface.destinations} if self.surface else {})
        # Position copies can share a skin joint. Split it when rest or animated
        # normals differ across a seam, including destinations with fixed positions.
        keys = {v: (i, delta) for i, groups in enumerate(self.binding.copies)
                for delta, copies in groups for v in copies}
        self.representatives = {}
        seen = {}
        for v in sorted(keys.keys() | self.rest_normals.keys()):
            origin = keys[v] if v in keys else self.surface.rest[v]
            normal = (self.surface.destinations[v], self.rest_normals[v]) if v in self.rest_normals else None
            self.representatives[v] = seen.setdefault((origin, normal), v)
        self.history = None
        self.hem = None
        self.initial = True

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

    def vertices(self, worlds):
        inverse = vec32(inverse_affine(worlds[self.parent]))
        points = []
        for i, hem in enumerate(self.hem):
            for ring in self.history[1:]:
                points.append(bone_transform(inverse, ring[i][0], True, True))
            points.append(bone_transform(inverse, hem, True, True))
        positions = self.binding.positions(points)
        normals = self.surface.normals(positions) if self.surface and not self.initial else self.rest_normals
        return positions, normals

    def bake(self, model, worlds):
        positions, normals = self.vertices(worlds)
        result = bytearray(model)
        for v, point in positions.items():
            struct.pack_into('<3f', result, self.stream+32*v, *point)
        for v, normal in normals.items():
            struct.pack_into('<3f', result, self.stream+32*v+12, *normal)
        return result
