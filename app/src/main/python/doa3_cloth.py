"""DOA3 pelvis cloth and normal reconstruction using the Japanese 3.1 arithmetic."""
import math
import struct

from doa2u_hair_normals import SecondarySurface
from fighting_cloth import PelvisCloth, SkirtBinding, add, subtract, scale
from fighting_hair import bone_transform, capsule_profile, constrain_contact, normalized, vec32
from joints import inverse_affine
from model_skeleton import f32


class Disc3Binding(SkirtBinding):
    @classmethod
    def read(cls, section, pos, count, stride=32):
        binding = super().read(section, pos, count, stride)
        binding.turn_columns = None
        if section[pos+1] == 2 and binding.offset_draw and struct.unpack_from('<I', section, pos+0x54)[0]:
            start, = struct.unpack_from('<I', section, pos+0x40)
            xs = [struct.unpack_from('<f', section, start+16*i)[0] for i in range(section[pos+5])]
            binding.turn_columns = xs.index(min(xs)), xs.index(max(xs))
        return binding

    def positions(self, points):
        if self.turn_columns is None:
            return super().positions(points)
        left, right = (i*self.levels for i in self.turn_columns)
        turns = []
        for level in range(self.levels):
            a, b = points[left+level], points[right+level]
            phase = int(math.atan2(b[0]-a[0], b[2]-a[2])*f32(-65536/math.tau))
            theta = (-16384-phase)*f32(math.tau/65536)
            turns.append((f32(math.sin(theta)), f32(math.cos(theta))))
        positions = {}
        cursor = 0
        for point, groups in zip(points, self.copies, strict=True):
            for (x, y, z), vertices in groups:
                sn, cs = turns[cursor]
                cursor = (cursor+1) % self.levels
                displacement = (x*cs+z*sn, y, z*cs-x*sn)
                current = add(point, displacement)
                positions.update((v, current) for v in vertices)
        return positions


class Disc3Surface(SecondarySurface):
    def normals(self, positions, particles=()):
        # Disc 3 cloth leaves its local particles in the normal writer's work area.
        # The verified solo Ryu 00 hair path starts with zero at its unused source.
        points = [positions.get(v, self.rest[v]) if v is not None else
                  particles[i] if i < len(particles) else (0., 0., 0.) for i,v in enumerate(self.sources)]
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


class Disc3ColumnLimit:
    """Limit a column in the XY plane while the limb bends and twists along Z."""

    # The Japanese 3.1 XBE builds these four points from table 0x322bf8.
    guides = ((5, (.2, 0., 0.)), (11, (-.2, 0., 0.)),
              (3, (0., 0., .2)), (9, (0., 0., .2)))

    def __init__(self, section, pos, roots, angles):
        axis, self.cx, self.cy, self.arc, self.inner, self.outer = struct.unpack_from('<Iffi2f', section, pos)
        self.first, self.last = struct.unpack_from('<2B', section, pos+0x18)
        self.twist_start, self.twist_end, self.advance = struct.unpack_from('<3f', section, pos+0x20)
        self.flex, = struct.unpack_from('<f', section, pos+0x30)
        if axis != 2 or any(i >= 19 and i != 255 for i in (self.first, self.last)):
            raise ValueError('Unsupported cloth guide')
        self.columns = [int(math.atan2(y, x)*f32(65536/math.tau)) if angle == -1 else angle+16384
                        for (x, y, _), angle in zip(roots, angles, strict=True)]

    @staticmethod
    def signed(angle):
        angle &= 65535
        return angle-65536 if angle > 32768 else angle

    def guide_point(self, worlds, index):
        if index == 255:
            return (0., 0., 0.)
        if index < 15:
            return worlds[index][12:15]
        bone, offset = self.guides[index-15]
        return bone_transform(worlds[bone], vec32(offset), True, False)

    def set_frame(self, worlds, inverse, roots, bend):
        first = self.guide_point(worlds, self.first)
        last = self.guide_point(worlds, self.last)
        x, _, z = bone_transform(inverse, subtract(last, first), False, False)
        rotation = int(math.atan2(x, z)*f32(65536/math.tau))
        reverse = 32768 if self.advance < 0. else 0
        self.turn = self.signed(rotation-reverse)
        angle = self.signed(self.turn-reverse)
        tilt = math.tan(max(-10922, min(10922, angle))*f32(math.tau/65536)) * self.flex
        self.bends = [f32(bend-tilt*x) if (angle >= 0 and x > 0.) or (angle < 0 and x < 0.) else bend
                      for x, _, _ in roots]

    @staticmethod
    def rotate(root, vector, pivot, sn, cs):
        x, y, z = root
        dx, dy, dz = vector
        return ((f32(x*cs-(z-pivot)*sn), y, f32(x*sn+(z-pivot)*cs+pivot)),
                (f32(dx*cs-dz*sn), dy, f32(dx*sn+dz*cs)))

    def constrain(self, column, root, vector, heights):
        height = heights[column]
        twist = 0
        if abs(height) > self.twist_start:
            pivot = min(abs(height), self.twist_end)
            if self.advance < 0.:
                pivot = -pivot
            twist = self.turn
            if abs(height) < self.twist_end:
                twist = int((abs(height)-self.twist_start)/(self.twist_end-self.twist_start)*twist)
            theta = twist*f32(math.tau/65536)
            root, vector = self.rotate(root, vector, pivot, f32(math.sin(theta)), f32(math.cos(theta)))
        x, y, z = vector
        bound = height+self.advance
        end = f32(height+z)
        if (self.advance > 0 and end < bound) or (self.advance < 0 and end > bound):
            z = f32(bound-end+z)
            end = f32(bound)
        heights[column] = end

        rx, ry = root[0]+x-self.cx, f32(root[1]+y-self.cy)
        angle = int(math.atan2(ry, rx)*f32(-65536/math.tau))
        delta = self.signed(-self.columns[column]-angle)
        correction = max(-self.arc, min(self.arc, delta))-delta
        if correction:
            theta = correction*f32(math.tau/65536)
            sn, cs = math.sin(theta), f32(math.cos(theta))
            rx, ry = rx*cs-ry*sn, f32(rx*sn+ry*cs)
        radius = f32(math.sqrt(rx*rx+ry*ry))
        clamped = max(self.inner, min(self.outer, radius))
        if radius and clamped != radius:
            factor = clamped/radius
            rx, ry = rx*factor, f32(ry*factor)
        if correction or (radius and clamped != radius):
            x, y = f32(rx-root[0]+self.cx), f32(ry-root[1]+self.cy)
        if twist:
            theta = -twist*f32(math.tau/65536)
            return self.rotate(root, (x, y, z), pivot, math.sin(theta), f32(math.cos(theta)))
        return root, (x, y, z)


class Disc3Skirt(PelvisCloth):
    opaque_primary_panels = {"kor02": ((17, 2, 3),), "nin00": ((16, 2, 6),)}
    binding_type = Disc3Binding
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

    collapsed_normal_panels = {"kor05": (18, 19)}
    axis_panels = {
        "aya00": ((20, 4, 9), (21, 10, 24)),
        "aya01": ((20, 4, 9), (21, 10, 24)),
        "gen00": ((5, 4, 8), (6, 10, 28)),
        "gen02": ((5, 4, 8), (6, 10, 28)),
        "gok01": ((14, 7, 14), (15, 13, 28)),
        "gok02": ((14, 7, 14), (15, 13, 28)),
        "gok03": ((17, 0, 0),),
        "gok04": ((18, 0, 0),),
        "hik01": ((11, 4, 9), (12, 10, 25)),
        "jan00": ((0, 7, 14), (1, 13, 29)),
        "jan02": ((0, 7, 14), (1, 13, 29)),
        "kor02": ((20, 4, 9), (21, 10, 24), (22, 7, 15), (23, 13, 30)),
        "kor05": ((18, 4, 8), (19, 10, 22)),
        "kte00": ((17, 4, 10), (18, 10, 26)),
        "kte01": ((16, 7, 15), (17, 13, 30)),
        "nin01": ((15, 8, 19), (16, 14, 36)),
        "sam00": ((6, 0, 0),),
        "sui00": ((25, 7, 19), (26, 13, 38)),
        "sui03": ((15, 7, 15), (16, 13, 30), (19, 4, 9), (20, 10, 24)),
        "sui04": ((15, 7, 15), (16, 13, 30), (19, 4, 9), (20, 10, 24)),
        "tin00": ((33, 0, 1), (36, 7, 14), (37, 13, 28)),
        "tin01": ((13, 7, 15), (14, 13, 30)),
        "tin02": ((13, 7, 14), (14, 13, 28)),
        "zac00": ((0, 6, 11), (1, 12, 26)),
        "zac03": ((0, 7, 14), (1, 13, 29), (2, 4, 7), (3, 10, 22)),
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
        records = cls.open_panels.get(stem, ()) + cls.axis_panels.get(stem, ()) + cls.opaque_primary_panels.get(stem, ())
        return set(cls.panels.get(stem, ())) | {(parent, obj) for _, parent, obj in records}

    def column_bias(self, angle, root, radial, vertical):
        if angle == -1:
            angle = int(math.atan2(root[self.radial_axis], root[0])*f32(65536/math.tau))
        else:
            angle += 16384
        theta = angle*f32(math.tau/65536)
        x, lateral = f32(math.cos(theta)*radial), f32(math.sin(theta)*radial)
        return (x, lateral, -vertical) if self.radial_axis == 1 else (x, -vertical, lateral)

    projections = {2: project_capsule, 3: project_sphere, 4: project_ellipsoid, 7: project_tapered_capsule}

    def __init__(self, model, section, pos, *, object_mask=255, stride=32):
        # CAT axis 2 spreads the cloth in XY and applies its axial bias along Z.
        self.radial_axis = 1 if section[pos+1] == 2 else 2
        super().__init__(model, section, pos, object_mask=object_mask, stride=stride)
        self.column_limit = None
        offset, = struct.unpack_from('<I', section, pos+0x54)
        if offset and self.radial_axis == 1:
            at, = struct.unpack_from('<I', section, pos+0x3c)
            count = len(self.roots)
            angles = struct.unpack_from(f'<{count}i', section, at) if at else [-1]*count
            self.column_limit = Disc3ColumnLimit(section, offset, self.roots, angles)
            self.world_count = max(15, self.world_count)
        self.has_contact_table = bool(struct.unpack_from('<I', section, pos+0x48)[0])
        self.volumes = [(bone, self.projections[kind], args) for bone, kind, args in self.contacts]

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
        bend = self.column_limit.bends[i] if self.column_limit else self.bend
        x = f32(x + f32((a-dx)*bend))
        y = f32(y + (b-dy)*bend)
        z = f32(z + f32(c-dz)*bend)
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
        heights = [p[2] for p in self.roots] if self.column_limit and not self.initial else None
        if heights is not None:
            local_parent = vec32(inverse_affine(worlds[self.parent]))
            self.column_limit.set_frame(worlds, local_parent, self.roots, self.bend)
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
            if heights is not None:
                for i in range(len(root)):
                    local = bone_transform(local_parent, root[i], True, False)
                    direction = bone_transform(local_parent, ring[i], False, False)
                    local, direction = self.column_limit.constrain(i, local, direction, heights)
                    root[i] = bone_transform(poses[self.parent], local, True, False)
                    ring[i] = bone_transform(poses[self.parent], direction, False, False)
            if open_level and self.flags & 4 and self.point_contacts:
                # Both endpoint calls reuse the final column's segment length in DOA3.
                contact_length = self.lengths[-1]
                for i in (0, len(ring)-1):
                    ring[i] = constrain_contact(self.point_contacts, root[i], ring[i], contact_length,
                                                poses, inverses, False)
            # The original keeps the direction when the contact table is absent.
            # Adding it to the root and subtracting again loses precision.
            if self.has_contact_table:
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
