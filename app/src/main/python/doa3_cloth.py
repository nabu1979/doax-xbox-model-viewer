"""DOA3 pelvis cloth and normal reconstruction using the Japanese 3.1 arithmetic."""
import math

from doa2u_hair_normals import SecondarySurface
from fighting_cloth import PelvisCloth, add, subtract, scale
from fighting_hair import bone_transform, capsule_profile, constrain_contact, normalized, vec32
from joints import inverse_affine
from model_skeleton import f32


class Disc3Surface(SecondarySurface):
    def normals(self, positions):
        # A null source preserves the original working vector. A solo Ryu 00
        # starts with zero there and never writes it on subsequent frames.
        points = [positions.get(i, self.rest[i]) if i is not None else (0., 0., 0.) for i in self.sources]
        accum = [self.seeds.get(i, (0., 0., 0.)) for i in range(len(points))]
        for a, b, c, flipped in self.faces:
            u = tuple(f32(y-x) for x, y in zip(points[a], points[b]))
            v = tuple(f32(y-x) for x, y in zip(points[b], points[c]))
            if flipped:
                u, v = v, u
            x = u[1]*v[2] - u[2]*v[1]
            y = u[2]*v[0] - u[0]*v[2]
            z = u[0]*v[1] - u[1]*v[0]
            # The original x87 loop stores Z between the cross product and normalization.
            length = math.sqrt(x*x + y*y + z*f32(z))
            inv = 1./length if length else 0.
            face = x*inv, y*inv, f32(f32(z)*inv)
            for point in (a, b, c):
                accum[point] = tuple(f32(old+delta) for old, delta in zip(accum[point], face))
        for point, vector in enumerate(accum):
            length = math.hypot(*vector)
            if length:
                accum[point] = tuple(f32(component/length) for component in vector)
        return {v: tuple(x*sign for x in accum[p]) for v, (p, sign) in self.destinations.items()}


def closest_parameter(origin, edge):
    square = sum(v*v for v in edge)
    if square == 0.:
        return None
    return min(1., max(0., -sum(o*d for o, d in zip(origin, edge))/square))


def project_tapered_capsule(args, a, b):
    return project_capsule(args, a, b, tapered=True)


def project_capsule(args, a, b, *, tapered=False):
    if tapered:
        ci, cj, bottom, top, low, high = args
        i, j, k = 0, 1, 2
    else:
        axis, ci, cj, bottom, low, high = args
        top = bottom
        i, j, k = ((2, 1, 0), (0, 2, 1), (0, 1, 2))[int(axis)]
    origin = f32(a[i]-ci), f32(a[j]-cj)
    edge = f32(b[i]-a[i]), f32(b[j]-a[j])
    t = closest_parameter(origin, edge)
    if t is None:
        return a, b
    oi, oj = (f32(o+t*d) for o, d in zip(origin, edge))
    height = a[k]+t*(b[k]-a[k])
    axial, radius = capsule_profile(height, low, high, bottom, top)
    distance = math.sqrt(oi*oi + oj*oj + axial*axial)
    if distance >= radius:
        return a, b
    size = f32(distance)
    factor = f32((radius-size)/size) if size else 1.
    correction = [0., 0., 0.]
    correction[i], correction[j], correction[k] = oi*factor, oj*factor, axial*factor
    first = add(a, correction)
    correction[i] = f32(correction[i])
    return first, add(b, correction)


def project_sphere(args, a, b):
    # The original stores X and Y, and keeps Z on the x87 stack through the projection.
    origin = [v-c for v, c in zip(a, args[:3])]
    edge = [v-u for u, v in zip(a, b)]
    origin[:2] = map(f32, origin[:2])
    edge[:2] = map(f32, edge[:2])
    t = closest_parameter(origin, edge)
    if t is None:
        return a, b
    x, y, z = (u+t*v for u, v in zip(origin, edge))
    x, y = f32(x), f32(y)
    dist = math.sqrt(x*x+y*y+z*z)
    if dist >= args[3]:
        return a, b
    size = f32(dist)
    factor = (args[3]-size)/size if size else 1.
    correction = x*factor, y*factor, z*factor
    return add(a, correction), add(b, correction)


def project_ellipsoid(args, a, b):
    center, radii = args[:3], args[3:]
    origin = [f32((x-c)/r) for x, c, r in zip(a, center, radii)]
    edge = [f32((y-x)/r) for x, y, r in zip(a, b, radii)]
    t = closest_parameter(origin, edge)
    if t is None:
        return a, b
    x, y, z = (o+t*d for o, d in zip(origin, edge))
    x, y = f32(x), f32(y)
    distance = math.sqrt(x*x + y*y + z*f32(z))
    if distance >= 1.:
        return a, b
    size = f32(distance)
    factor = (1.-size)/size if size else 1.
    correction = [v*factor*r for v, r in zip((x, y, f32(z)), radii)]
    return add(a, correction), add(b, correction)


def constrain_ring(root, ring, width, both, edges):
    # Neighboring edges share updated particles, so traversal order matters.
    for i, j in edges:
        x, y, z = ((p+d)-(q+e) for p, d, q, e in zip(root[i], ring[i], root[j], ring[j]))
        x = f32(x)
        distance = math.sqrt(x*x + y*y + z*f32(z))
        if both or distance > width:
            size = distance or 1.
            factor = (size-width)*.5/size
            correction = x*factor, f32(y*factor), f32(f32(z)*factor)
            ring[i] = subtract(ring[i], correction)
            ring[j] = add(ring[j], correction)


class Disc3Skirt(PelvisCloth):
    ultimate = False
    vertex_header = 16
    surface_type = Disc3Surface
    stems = {'aya03', 'aya04', 'lei05', 'gok03', 'gok04'}
    panels = {
        "kas11": ((0, 1),),
        "kas12": ((0, 1),),
        "kas13": ((0, 1),),
        "kas14": ((0, 1),),
        "kas15": ((0, 1),),
        "kas16": ((0, 1),),
    }

    axis_panels = {
        "gok03": ((17, 0, 0),),
        "gok04": ((18, 0, 0),),
        "sam00": ((6, 0, 0),),
        "sui00": ((25, 7, 19), (26, 13, 38)),
        "tin00": ((33, 0, 1), (36, 7, 14), (37, 13, 28)),
    }
    open_panels = {
        "aya00": ((0, 2, 3),),
        "aya01": ((0, 2, 3),),
        "aya02": ((15, 0, 1), (16, 0, 1), (17, 0, 1)),
        "aya03": ((16, 0, 1),),
        "aya04": ((16, 0, 1),),
        "bas00": ((0, 1, 2), (1, 1, 2)),
        "bas02": ((2, 0, 0), (3, 1, 2), (4, 1, 2)),
        "bas03": ((2, 1, 2), (3, 1, 2)),
        "bas04": ((0, 1, 1), (1, 1, 1), (2, 2, 2), (3, 2, 2)),
        "bay01": ((0, 2, 2), (1, 1, 1)),
        "bay04": ((0, 2, 2), (1, 2, 2)),
        "bay05": ((0, 2, 2), (1, 2, 2)),
        "gen00": ((3, 2, 2), (4, 2, 2)),
        "gen01": ((12, 2, 7), (13, 2, 7), (14, 2, 7)),
        "gen02": ((3, 2, 2), (4, 2, 2)),
        "gen03": ((1, 2, 2), (2, 2, 2)),
        "gok01": ((12, 0, 0),),
        "gok02": ((12, 0, 0),),
        "hik00": ((10, 2, 4), (11, 2, 4)),
        "hik02": ((10, 2, 3), (11, 2, 3)),
        "kas00": ((34, 2, 6), (35, 2, 6)),
        "kas01": ((34, 2, 6), (35, 2, 6)),
        "kas02": ((27, 2, 6), (28, 2, 6)),
        "kas03": ((30, 2, 6), (31, 2, 6)),
        "kas04": ((27, 2, 6), (28, 2, 6)),
        "kas05": ((30, 2, 6), (31, 2, 6)),
        "kas11": ((21, 0, 1),),
        "kas12": ((15, 0, 1),),
        "kas13": ((14, 0, 1),),
        "kas14": ((21, 0, 1),),
        "kas15": ((15, 0, 1),),
        "kas16": ((14, 0, 1),),
        "kor02": ((15, 2, 3), (16, 2, 3)),
        "kor05": ((16, 0, 1),),
        "kte00": ((13, 2, 3),),
        "kte01": ((13, 2, 3), (14, 2, 3), (15, 2, 3)),
        "lei00": ((2, 1, 1), (3, 1, 1), (14, 2, 2), (15, 2, 2)),
        "lei01": ((2, 1, 1), (3, 1, 1), (14, 2, 2), (15, 2, 2)),
        "lei02": ((2, 1, 1), (3, 1, 1), (14, 2, 2), (15, 2, 2)),
        "lei03": ((2, 1, 1), (3, 1, 1), (14, 2, 2), (15, 2, 2)),
        "lei06": ((6, 1, 1), (7, 1, 1), (8, 2, 2), (9, 2, 2)),
        "nin00": ((14, 2, 6), (15, 2, 6)),
        "nin01": ((17, 2, 6), (18, 2, 6), (19, 2, 6)),
        "ryu01": ((0, 2, 2), (1, 2, 2), (2, 2, 2), (3, 1, 1)),
        "ryu02": ((0, 2, 3), (1, 2, 3), (2, 2, 3), (3, 1, 1)),
        "sui00": ((23, 2, 2), (24, 2, 2)),
        "sui01": ((13, 2, 9),),
        "sui02": ((13, 2, 9),),
        "sui03": ((13, 2, 2), (14, 2, 2)),
        "sui04": ((13, 2, 2), (14, 2, 2)),
        "zac01": ((0, 0, 0),),
    }

    @classmethod
    def panel_meshes(cls, stem):
        records = cls.open_panels.get(stem, ()) + cls.axis_panels.get(stem, ())
        return set(cls.panels.get(stem, ())) | {(parent, obj) for _, parent, obj in records}

    def column_bias(self, angle, root, radial, vertical):
        if angle == -1:
            angle = int(math.atan2(root[self.radial_axis], root[0])*f32(65536/math.tau))
        else:
            angle += 16384
        theta = angle*f32(math.tau/65536)
        x, lateral = f32(math.cos(theta)*radial), f32(math.sin(theta)*radial)
        return (x, lateral, -vertical) if self.radial_axis == 1 else (x, -vertical, lateral)

    def __init__(self, model, section, pos):
        # CAT axis 2 spreads the cloth in XY and applies its axial bias along Z.
        self.radial_axis = 1 if section[pos+1] == 2 else 2
        super().__init__(model, section, pos)
        project = {2: project_capsule, 3: project_sphere, 4: project_ellipsoid, 7: project_tapered_capsule}
        self.volumes = [(bone, project[kind], args) for bone, kind, args in self.contacts]

    def advance_particle(self, level, i, root, bias, updated):
        # Keep the original x87 stores. Reordering these float conversions can
        # accumulate at the hem and reverse a later contact decision.
        previous, direction, old_velocity, old_shift = self.history[level][i]
        shift = subtract(previous, root)
        vx, vy, vz = scale(subtract(add(old_velocity, shift), old_shift), self.damping)
        velocity = vx, f32(vy-self.gravity), vz
        x = f32(shift[0]*self.follow + velocity[0] + bias[0])
        y = f32(shift[1]*self.follow) + velocity[1] + bias[1]
        z = f32(f32(shift[2]*self.follow)+velocity[2]) + bias[2]
        a, b, c = updated[-1][i][1] if level else scale(bias, self.decay)
        dx, dy, dz = direction
        x = f32(x + f32((a-dx)*self.bend))
        y = f32(y + (b-dy)*self.bend)
        z = f32(z + f32(c-dz)*self.bend)
        size = math.sqrt(x*x + y*y + z*z)
        if size > self.limit:
            f = self.limit/size
            x, y, z = x*f, y*f, f32(z*f)
        return add(direction, (x, y, z)), velocity, shift

    def step(self, worlds):
        self.initial = self.history is None
        poses = {b: vec32(worlds[b]) for b in self.bones | {self.parent}}
        inverses = {b: vec32(inverse_affine(worlds[b])) for b in self.bones}
        root = [bone_transform(poses[self.parent], p, True, False) for p in self.roots]
        bias = [bone_transform(poses[self.parent], p, False, False) for p in self.bias]
        updated = []
        floor = f32(.002)
        for level, width in enumerate(self.rings):
            joined = level < self.joined_levels
            open_level = self.open_strip and not joined
            edges = self.joined_edges if joined else self.edges
            if joined:
                root = root[:-1]
            ring, velocities, shifts = [], [], []
            for i, length in enumerate(self.lengths[:len(root)]):
                if self.initial:
                    vy = -self.gravity/(1.-self.damping) if 0. <= self.damping < 1. else -self.gravity
                    velocity, shift = (0., f32(vy), 0.), (0., 0., 0.)
                    x, y, z = add(bias[i], velocity)
                    a, b, c = updated[-1][i][1] if level else bias[i]
                    candidate = (f32(x+f32((a-x)*self.bend)), f32(y+(b-y)*self.bend),
                                 f32(z+f32(c-z)*self.bend))
                else:
                    candidate, velocity, shift = self.advance_particle(level, i, root[i], bias[i], updated)
                x, y, z = normalized(candidate, length, False)
                if root[i][1]+y < floor:
                    y = f32(min(floor-root[i][1], length))
                    horizontal = f32(math.sqrt(max(0., length*length-y*y)))
                    x, _, z = normalized((x if x or z else 1., 0., z), horizontal, False)
                ring.append((x, y, z))
                velocities.append(velocity)
                shifts.append(shift)
            constrain_ring(root, ring, width, self.flags & 0x10, edges)
            if open_level and self.flags & 4 and self.point_contacts:
                # Both endpoint calls reuse the final column's segment length in DOA3.
                contact_length = self.lengths[-1]
                for i in (0, len(ring)-1):
                    ring[i] = constrain_contact(self.point_contacts, root[i], ring[i], contact_length,
                                                poses, inverses, False)
            ends = [add(a, d) for a, d in zip(root, ring)]
            for bone, project, args in self.volumes:
                local = [bone_transform(inverses[bone], p, True, False) for p in ends]
                for i in range(int(open_level), len(local)):
                    local[i-1], local[i] = project(args, local[i-1], local[i])
                ends = [bone_transform(poses[bone], p, True, False) for p in local]
            ring = [subtract(p, a) for p, a in zip(ends, root)]
            root, bias = self.store_level(updated, root, ring, velocities, shifts, bias, joined)
            if not self.initial:
                floor = f32(floor - f32(.001))
        self.history, self.hem = updated, root
