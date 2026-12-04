"""Simulate verified Disc 2 cloth records in the retail order and precision."""
import struct

from doa2u_hair_normals import CONTACT_FRAMES, SecondarySurface, contact_inverse, ultimate_inverse_length
from doa2u_pose import rotate, sine_cosine, strand_angle
from fighting_cloth import PelvisCloth, SkirtBinding, add, subtract, scale
from fighting_hair import bone_transform, constrain_contact, normalized, ultimate_length, vec32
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
    if kind == 8:
        return a, b, False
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
    elif kind == 3:
        radius = args[3]
        origin = subtract(a, args[:3])
        t = closest_on_edge(origin, delta)
        if t is None:
            return a, b, False
        outward = add(origin, scale(delta, t))
        order = outward
        radii = (1., 1., 1.)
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
        # The original edge solver tests the upper cap first. Some costumes
        # store it below the lower cap, so sorting or clamping changes the result.
        cap = high if height > high else max(low, height)
        outward[k] = f32(height-cap)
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


def column_angle(angle, root):
    return strand_angle(root[2], root[0]) if angle == -1 else angle + 16384


class ColumnLimit:
    """Angular and radial limits around the shin, measured in the parent's frame."""

    def __init__(self, section, pos, levels):
        axis, cx, cz, self.angle_limit, inner, outer = struct.unpack_from('<Iffi2f', section, pos)
        twist_start, _, self.advance = struct.unpack_from('<3f', section, pos+0x20)
        if axis != 1 or abs(f32(levels*self.advance)) > twist_start:
            raise ValueError('Unsupported rotating cloth constraint')
        self.radius = f32(outer-inner)
        self.center = cx, cz
        self.inner = inner

    def column(self, angle, root):
        angle = column_angle(angle, root)
        sn, cs = sine_cosine(angle)
        return angle, f32(self.center[0] + cs*self.inner), f32(self.center[1] + sn*self.inner)

    def direction(self, column, root, direction, height):
        x, dy, z = direction
        end_height = f32(height+dy)
        bound = f32(height+self.advance)
        if (self.advance > 0 and end_height < bound) or (self.advance < 0 and end_height > bound):
            dy = f32(f32(bound-end_height)+dy)
            end_height = bound

        angle, cx, cz = column
        rx, rz = f32(x+root[0]-cx), f32(z+root[2]-cz)
        delta = (strand_angle(rz, rx)-angle) & 0xffff
        if delta > 32768:
            delta -= 65536
        correction = max(-self.angle_limit, min(self.angle_limit, delta))-delta
        if correction:
            sn, cs = sine_cosine(correction)
            rx, rz = f32(f32(cs*rx)-sn*rz), f32(f32(sn*rx)+cs*rz)
        distance = ultimate_length((rx, 0., rz))
        if distance > self.radius:
            factor = f32(self.radius/distance)
            rx, rz = f32(rx*factor), f32(rz*factor)
        if correction or distance > self.radius:
            x, z = f32(f32(rx-root[0])+cx), f32(f32(rz-root[2])+cz)
        return (x, dy, z), end_height


class Disc2ClothAnchors:
    """Cloth columns that read the torso buffer before this frame's APV write."""

    def __init__(self, cloths, chest, model, cat):
        self.chest = chest
        self.columns = []
        if not chest or chest.obj not in cloths:
            return
        cloth = cloths[chest.obj]
        start, end = struct.unpack_from('<2I', cat, 8)
        section = memoryview(cat)[start:end]
        for piece in getattr(cloth, 'pieces', (cloth,)):
            if not piece.flags & 8:
                continue
            table, = struct.unpack_from('<I', section, piece.record_offset + 0x50)
            offsets = struct.unpack_from(f'<{len(piece.roots)}I', section, table)
            for column, offset in enumerate(offsets):
                if offset == 0xffffffff:
                    continue  # This column uses the CAT root.
                vertex, remainder = divmod(offset, 32)
                if remainder:
                    raise ValueError('Unaligned Disc 2 cloth anchor')
                forms = chest.shapes.get(vertex)
                if forms is not None:
                    rest = struct.unpack_from('<3f', model, piece.stream + offset)
                    self.columns.append((piece.particle_roots, column, rest, forms))

    def update(self, clip, frame):
        if not self.columns:
            return
        # Reset reads XPR. Later steps see the previous APV, including after a seek.
        weight = self.chest.weight(clip, frame - 1) if frame else None
        for roots, column, rest, forms in self.columns:
            roots[column] = rest if weight is None else self.chest.position(forms, weight)


class Disc2Skirt(PelvisCloth):
    ultimate = True
    vertex_header = 32
    contact_frames = CONTACT_FRAMES
    surface_type = SecondarySurface
    opaque_primary_panels = {"kor02": ((19, 2, 3),)}
    separate_panels = {
        "aya07": ((16, 0, 60), (17, 0, 61)),
        "hel13": ((10, 2, 27),),
    }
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
    collapsed_normal_panels = {
        "aya11": (16,),
        "kas09": (23,),
        "kas10": (23,),
        "kas29": (18,),
        "kas30": (18,),
        "kas49": (17,),
        "kas50": (17,),
        "kas69": (16,),
        "kas70": (16,),
        "kor06": (17,),
    }
    open_panels = {
        "aya11": ((16, 2, 1),),
        "kas09": ((23, 2, 2),),
        "kas10": ((23, 2, 3),),
        "kas29": ((18, 2, 5),),
        "kas30": ((18, 2, 6),),
        "kas49": ((17, 2, 5),),
        "kas50": ((17, 2, 6),),
        "kas69": ((16, 2, 5),),
        "kas70": ((16, 2, 6),),
        "kor06": ((17, 2, 3),),
        "aya00": ((0, 2, 1),),
        "aya01": ((0, 2, 1),),
        "aya04": ((17, 0, 0),),
        "aya05": ((16, 2, 1), (17, 2, 1)),
        "aya18": ((0, 1, 1), (1, 1, 1)),
        "bas00": ((0, 0, 0), (1, 1, 2), (2, 1, 2)),
        "bas01": ((0, 1, 2), (1, 1, 2)),
        "bas02": ((0, 1, 1), (1, 1, 1)),
        "bas03": ((0, 1, 4), (1, 1, 4)),
        "bas04": ((0, 1, 1), (1, 1, 1)),
        "bas06": ((0, 1, 1), (1, 1, 1)),
        "bas07": ((0, 1, 1), (1, 1, 1), (5, 0, 0)),
        "bay00": ((6, 0, 0),),
        "bay02": ((6, 0, 0),),
        "ein00": ((12, 0, 1),),
        "ein01": ((12, 0, 4),),
        "ein04": ((13, 2, 5), (14, 2, 5), (15, 2, 5)),
        "ein05": ((12, 0, 4),),
        "ein06": ((12, 0, 4),),
        "gen00": ((3, 2, 2), (4, 2, 2)),
        "gen01": ((3, 2, 2), (4, 2, 2)),
        "gen02": ((1, 2, 3), (2, 2, 3)),
        "gen03": ((1, 2, 3),),
        "gen04": ((3, 2, 2), (4, 2, 2)),
        "gen05": ((1, 2, 2), (2, 2, 2), (3, 2, 2)),
        "gen06": ((1, 2, 2), (2, 2, 2), (3, 2, 2)),
        "hel00": ((10, 2, 1), (11, 2, 1), (12, 2, 1), (19, 0, 0), (20, 0, 0)),
        "hel01": ((9, 2, 1), (10, 2, 1), (17, 0, 0), (18, 0, 0)),
        "hel02": ((16, 0, 0), (17, 0, 0)),
        "hel03": ((9, 2, 1), (10, 2, 1), (17, 0, 0), (18, 0, 0)),
        "hel06": ((10, 0, 0),),
        "hel08": ((9, 2, 1), (10, 2, 1)),
        "hel12": ((10, 2, 1), (11, 2, 1), (12, 0, 0)),
        "jan00": ((0, 0, 0), (1, 0, 0)),
        "jan01": ((0, 0, 0), (1, 0, 0)),
        "jan02": ((2, 0, 0), (3, 0, 0)),
        "jan04": ((0, 0, 0),),
        "jan07": ((1, 0, 0),),
        "kas00": ((40, 2, 4), (41, 2, 4)),
        "kas01": ((31, 2, 4), (32, 2, 4)),
        "kas07": ((32, 2, 4),),
        "kas20": ((35, 2, 5), (36, 2, 5)),
        "kas21": ((35, 2, 5), (36, 2, 5)),
        "kas27": ((27, 2, 5),),
        "kas40": ((33, 2, 5), (34, 2, 5)),
        "kas41": ((34, 2, 5), (35, 2, 5)),
        "kas47": ((26, 2, 5),),
        "kas60": ((24, 2, 5), (25, 2, 5)),
        "kas61": ((33, 2, 5), (34, 2, 5)),
        "kas67": ((25, 2, 5),),
        "kor00": ((16, 0, 0),),
        "kor02": ((17, 2, 3), (18, 2, 3)),
        "lei00": ((2, 1, 35), (3, 1, 35), (11, 2, 1), (13, 2, 1)),
        "lei01": ((2, 1, 35), (3, 1, 35), (11, 2, 1), (13, 2, 1)),
        "lei02": ((2, 1, 31), (3, 1, 31), (5, 0, 0)),
        "lei04": ((2, 1, 31), (3, 1, 31), (4, 2, 1), (5, 2, 1)),
        "lei07": ((0, 2, 1), (2, 2, 1), (5, 1, 37), (6, 1, 37)),
        "lei08": ((2, 1, 31), (3, 1, 31)),
        "lei09": ((2, 1, 29), (3, 1, 29)),
        "lei11": ((2, 1, 31), (3, 1, 31), (5, 0, 0)),
        "lei12": ((2, 1, 31), (3, 1, 31)),
        "lei13": ((2, 1, 33), (3, 1, 33)),
        "lei14": ((2, 1, 30), (3, 1, 30), (5, 2, 1)),
        "lei15": ((2, 1, 29), (3, 1, 29)),
        "lei16": ((2, 1, 29), (3, 1, 29)),
        "lei17": ((2, 1, 35), (3, 1, 35), (11, 2, 1), (13, 2, 1)),
        "lei18": ((2, 1, 35), (3, 1, 35), (11, 2, 1), (13, 2, 1)),
        "lei19": ((2, 1, 35), (3, 1, 35), (11, 2, 1), (13, 2, 1)),
        "lei20": ((16, 2, 1), (18, 2, 1)),
        "lei21": ((16, 2, 1), (18, 2, 1)),
        "lei22": ((10, 0, 0),),
        "lei23": ((2, 1, 33), (3, 1, 33)),
        "lei24": ((10, 2, 1), (11, 2, 1)),
        "lei25": ((2, 1, 31), (3, 1, 31)),
        "lei26": ((2, 1, 31), (3, 1, 31)),
        "lei27": ((0, 2, 1), (2, 2, 1)),
        "lei30": ((2, 1, 31), (3, 1, 31)),
        "lei31": ((10, 0, 0),),
        "lei34": ((10, 2, 1),),
        "lei37": ((16, 2, 1), (18, 2, 1)),
        "lei38": ((16, 2, 1), (18, 2, 1)),
        "lei39": ((16, 2, 1), (18, 2, 1)),
        "leo00": ((0, 0, 0), (2, 1, 1)),
        "leo01": ((0, 0, 0), (1, 1, 1)),
        "leo02": ((0, 0, 0),),
        "ryu04": ((0, 1, 4), (1, 1, 4), (2, 0, 3)),
        "ryu05": ((0, 1, 4), (1, 0, 3)),
        "ryu07": ((0, 1, 1),),
        "tin00": ((31, 7, 13), (32, 13, 26)),
        "tin01": ((13, 0, 2),),
        "tin06": ((13, 0, 9),),
        "tin07": ((13, 0, 10),),
        "tin09": ((13, 0, 2),),
        "tin16": ((13, 2, 3),),
        "zac07": ((0, 0, 0),),
    }
    # Additional cloth records drawn in an existing rigid mesh (parent, OBJ).
    panels = {
        "aya19": ((7, 15), (13, 30)),
        "kas04": ((0, 4),),
        "kas05": ((0, 4),),
        "kas11": ((0, 3),),
        "kas24": ((0, 5),),
        "kas25": ((0, 5),),
        "kas31": ((0, 5),),
        "kas44": ((0, 5),),
        "kas45": ((0, 5),),
        "kas51": ((0, 5),),
        "kas64": ((0, 5),),
        "kas65": ((0, 5),),
        "kas71": ((0, 5),),
        "kor07": ((0, 2),),
        "lei04": ((7, 12), (13, 26)),
        "lei05": ((7, 11), (13, 24)),
        "lei06": ((7, 13), (13, 26)),
        "lei10": ((7, 11), (13, 24)),
        "lei24": ((7, 12), (13, 26)),
        "lei25": ((7, 11), (13, 24)),
        "lei26": ((7, 13), (13, 26)),
        "lei30": ((7, 11), (13, 24)),
        "lei45": ((7, 11), (13, 24)),
        "lei46": ((7, 13), (13, 26)),
        "lei50": ((7, 11), (13, 24)),
        "lei65": ((7, 11), (13, 24)),
        "lei66": ((7, 13), (13, 26)),
        "lei70": ((7, 11), (13, 24)),
    }

    def __init__(self, model, section, pos):
        super().__init__(model, section, pos)
        self.particle_roots = self.roots.copy()
        offset, = struct.unpack_from('<I', section, pos+0x54)
        self.limit_columns = None
        if offset:
            self.column_limit = ColumnLimit(section, offset, len(self.rings))
            start, = struct.unpack_from('<I', section, pos+0x3c)
            angles = struct.unpack_from(f'<{len(self.roots)}i', section, start) if start else [-1]*len(self.roots)
            self.limit_columns = [self.column_limit.column(angle, root) for angle, root in zip(angles, self.roots, strict=True)]

    @staticmethod
    def column_bias(angle, root, radial, vertical):
        sine, cosine = sine_cosine(column_angle(angle, root))
        return f32(cosine*radial), -vertical, f32(sine*radial)

    def apply_contacts(self, ends, worlds, inverses, open_level):
        # Open strips omit the edge connecting the last column to the first.
        # Adjacent edges share a point, so each projection sees the previous correction.
        for bone, kind, args in self.contacts:
            local = [bone_transform(inverses[bone], p, True, True) for p in ends]
            for i in range(int(open_level), len(local)):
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

        root = [bone_transform(worlds[self.parent], p, True, True) for p in self.particle_roots]
        bias = [bone_transform(worlds[self.parent], p, False, True) for p in self.bias]
        heights = None
        if self.limit_columns and not self.initial:
            heights = [r[1] for r in self.roots]
            inverse_parent = vec32(inverse_affine(worlds[self.parent]))
        updated = []
        floor = f32(.002)
        for level, rest_width in enumerate(self.rings):
            joined = level < self.joined_levels
            open_level = self.open_strip and not joined
            edges = self.joined_edges if joined else self.edges
            if joined:
                root = root[:-1]
            ring, velocities, shifts = [], [], []
            for i, length in enumerate(self.lengths[:len(root)]):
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

            for i, j in edges:
                delta = subtract(add(root[i], ring[i]), add(root[j], ring[j]))
                distance = ultimate_length(delta)
                if self.flags & 0x10 or distance > rest_width:
                    divisor = distance if distance else 1.
                    amount = f32(f32(f32(divisor-rest_width)*.5)/divisor)
                    correction = scale(delta, amount)
                    ring[i] = subtract(ring[i], correction)
                    ring[j] = add(ring[j], correction)
            if heights is not None:
                for i, column in enumerate(self.limit_columns[:len(root)]):
                    local = bone_transform(inverse_parent, root[i], True, True)
                    direction = bone_transform(inverse_parent, ring[i], False, True)
                    direction, heights[i] = self.column_limit.direction(column, local, direction, heights[i])
                    root[i] = bone_transform(worlds[self.parent], local, True, True)
                    ring[i] = bone_transform(worlds[self.parent], direction, False, True)
            if open_level and self.flags & 4 and self.point_contacts:
                for i in (0, len(ring)-1):
                    ring[i] = constrain_contact(self.point_contacts, root[i], ring[i], self.lengths[i],
                                                poses, inverse, True)
            ends = self.apply_contacts([add(a, d) for a, d in zip(root, ring)], poses, inverse, open_level)
            ring = [subtract(p, a) for p, a in zip(ends, root)]
            root, bias = self.store_level(updated, root, ring, velocities, shifts, bias, joined)
            if not self.initial:
                floor = f32(floor-f32(.001))
        self.history = updated
        self.hem = root
