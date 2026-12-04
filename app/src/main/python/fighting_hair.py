"""Verified hair and garment chains on a flat, still stage in DOA2U and DOA3."""
from dataclasses import dataclass
from itertools import groupby
import math
import struct

from doa2u_hair_normals import CONTACT_FRAMES, SecondarySurface, contact_inverse, ultimate_inverse_length
from joints import inverse_affine, xyz
from model_pose import euler, identity, multiply
from model_skeleton import f32, joint
from secondary import add, sub, scale, transform


def ultimate_length(delta):
    # Disc 2's 0x282ef0 refines the reciprocal square root before multiplying by the sum.
    x, y, z = (f32(component*component) for component in delta)
    squared = f32(f32(z+y)+x)
    return f32(squared*ultimate_inverse_length(squared))


def capsule_profile(height, low, high, bottom, top):
    if height > high:
        return height-high, top
    if height <= low:
        return height-low, bottom
    return 0., f32(bottom+(height-low)/(high-low)*(top-bottom))


def project_contact(kind, args, point, *, ultimate):
    """Project a hair endpoint in bone space. Return the native contact flag too."""
    if kind == 6 and not ultimate:
        # DOA3 0x3cce0 confines the endpoint inside the specified capsule.
        axis = int(args[0])
        side, up = ((2,1), (0,2), (0,1))[axis]
        delta = list(point)
        delta[side] = f32(point[side]-args[1])
        delta[up] = point[up]-args[2]
        delta[axis] = f32(point[axis]-max(args[4], min(args[5], point[axis])))
        size = f32(math.hypot(*delta))
        if size <= args[3]:
            return point, False
        factor = (args[3]-size)/size
        return tuple(f32(a+b*factor) for a,b in zip(point, delta)), True
    if ultimate and kind == 8:
        # The Disc 2 dispatch table maps this entry to a no-contact return.
        return point, False
    if kind == 0:
        distances = [d for value, low, high in zip(point, args[::2], args[1::2], strict=True)
                     for d in (f32(value-low), f32(high-value))]
        face = min(range(6), key=distances.__getitem__)
        distance = distances[face]
        if distance < 0:
            return point, False
        axis = face//2
        projected = list(point)
        projected[axis] = f32(point[axis] + (distance if face%2 else -distance))
        return tuple(projected), True
    if kind == 5:
        # Each coordinate is independently clamped to its stored lower/upper limits.
        clamped = tuple(max(lo, min(hi, value)) for value, lo, hi in
                        zip(point, args[::2], args[1::2], strict=True))
        return clamped, any(value != original for value, original in zip(clamped, point))
    if kind == 1:
        if any(not args[2*i] < v < args[2*i+1] for i,v in enumerate(point)):
            return point, False
        radius = f32((args[5]-args[4])*.5)
        # The game tests the high end first. One chest volume has overlapping end caps.
        center = []
        for value, low, high in zip(point[:2], args[:4:2], args[1:4:2]):
            hi, lo = high-radius, low+radius
            if ultimate:
                hi, lo = f32(hi), f32(lo)
            center.append(hi if value > hi else max(value, lo))
        center_z = args[4]+radius
        center.append(f32(center_z) if ultimate else center_z)
    elif kind == 2:
        if args[0] == 1.:
            center = [args[1], max(args[4], min(args[5], point[1])), args[2]]
        elif args[0] == 0.:
            # The X-axis capsule stores its fixed coordinates in Z, Y order.
            center = [max(args[4], min(args[5], point[0])), args[2], args[1]]
        elif args[0] == 2.:
            center = [args[1], args[2], max(args[4], min(args[5], point[2]))]
        else:
            raise ValueError('Unsupported hair capsule axis')
        radius = args[3]
    elif kind == 7 and not ultimate:
        cx, cy, bottom, top, low, high = args
        axial, radius = capsule_profile(point[2], low, high, bottom, top)
        delta = f32(point[0]-cx), point[1]-cy, axial
        distance = math.hypot(*delta)
        if distance >= radius:
            return point, False
        size = f32(distance)
        factor = f32((radius-size)/size) if size else 1.
        return tuple(f32(value+d*factor) for value, d in zip(point, delta)), True
    elif ultimate and kind == 7:
        cx, cy, bottom, top, low, high = args
        height = point[2]
        center = cx, cy, max(low, min(height, high))
        if height < low:
            radius = bottom
        elif height > high:
            radius = top
        else:
            fraction = f32(f32(height-low)/f32(high-low))
            radius = f32(bottom+f32(fraction*f32(top-bottom)))
    elif kind == 3:
        center, radius = args[:3], args[3]
    elif kind == 4:
        radii = args[3:6]
        if not ultimate:
            # The x87 handler keeps normalized Z on its stack; X and Y are stored floats.
            local = [(v-c)/r for v,c,r in zip(point, args[:3], radii)]
            local[:2] = map(f32, local[:2])
            distance = math.hypot(*local)
            if distance >= 1.:
                return point, False
            distance = f32(distance)
            scale = (1.-distance)/distance if distance else 1.
            return tuple(f32(v+d*scale*r) for v,d,r in zip(point,local,radii)), True
        local = [f32(f32(v-c)/r) for v,c,r in zip(point, args[:3], radii)]
        distance = ultimate_length(local)
        if distance >= 1.:
            return point, False
        scale = f32(f32(1.-distance)/distance) if distance else 1.
        return tuple(f32(v+f32(f32(d*scale)*r)) for v,d,r in zip(point,local,radii)), True
    else:
        raise ValueError('Unsupported fighting-game hair contact')
    delta = [v-c for v,c in zip(point,center)]
    if ultimate:
        delta = [f32(v) for v in delta]
        # The X-axis branch accumulates squared components in X, Y, Z order.
        distance = ultimate_length(delta[::-1] if kind == 2 and args[0] == 0. else delta)
        if distance >= radius:
            return point, False
        scale = f32(f32(radius-distance)/distance) if distance else 1.
        return tuple(f32(v+f32(d*scale)) for v,d in zip(point,delta)), True
    # The x87 handler keeps its second fixed coordinate on the FPU stack.
    retained = 1 if kind == 2 and args[0] in (0., 2.) else 2
    delta = [value if axis == retained else f32(value) for axis, value in enumerate(delta)]
    length = math.hypot(*delta)
    distance = f32(length)
    if (length if kind == 3 else distance) >= radius:
        return point, False
    if distance == 0.:
        return point, True
    scale = (radius-distance)/distance
    return tuple(v+d*scale for v,d in zip(point,delta)), True


def strand_vertices(data, points, copies, links, vertex_count):
    rings = []
    for _ in range(links):
        ring = {}
        while True:
            point = struct.unpack_from('<3f', data, points)
            points += 16
            if point[0] == 999.:
                break
            if not all(map(math.isfinite, point)):
                raise ValueError('Non-finite hair coordinate')
            while True:
                dest, = struct.unpack_from('<I', data, copies)
                copies += 4
                if dest == 0xffffffff:
                    break
                vertex, remainder = divmod(dest & ~1, 32)
                if remainder or vertex >= vertex_count:
                    raise ValueError('Hair vertex outside its rigid stream')
                ring[vertex] = point
                if not dest & 1:
                    break
        rings.append(ring)
    return rings


@dataclass
class Strand:
    length: float
    gravity: float
    follow: float
    damping: float
    root: tuple
    bias: tuple
    decay: float
    bend: float
    limit: float
    contacts: list
    head: int
    copies: dict
    separate_draw: bool
    rigid_objects: tuple
    surfaces: dict
    parent: int
    mode: int = 1
    anchor_source: tuple | None = None

    @property
    def draw_objects(self):
        if self.rigid_objects:
            return self.rigid_objects
        return tuple(self.copies) if self.separate_draw else ()


def garment_binding(selector, obj, parent):
    """An in-place vertex update is identified by its parent bone and mesh."""
    if selector == 0xfffe:
        return parent, obj
    return obj if selector in (0xfffd, 0xffff) else selector


@dataclass(frozen=True)
class HeadAttachment:
    parent: int
    obj: int
    offset: tuple

    @classmethod
    def read(cls, cat):
        start, end = struct.unpack_from('<2I', cat, 8)
        data = memoryview(cat)[start:end]
        props = []
        for index in range(0, len(data)-7, 8):
            kind, pos = struct.unpack_from('<2I', data, index)
            if kind == 255:
                break
            if kind == 0 and data[pos+2]:
                mode, parent, publish = data[pos:pos+3]
                if (mode, parent, publish) != (1, 1, 1) or any(struct.unpack_from('<3H', data, pos+44)):
                    raise ValueError('Unsupported accessory parent transform')
                props.append(cls(parent, struct.unpack_from('<H', data, pos+50)[0],
                                 struct.unpack_from('<3f', data, pos+28)))
        if len(props) != 1:
            raise ValueError('Missing unique accessory parent')
        return props[0]

    def matrix(self, worlds, ultimate):
        parent = list(worlds[self.parent])
        if ultimate:
            from doa2u_pose import move
            return move(parent, self.offset)
        matrix = parent.copy()
        matrix[12:15] = vec32(xyz(parent, self.offset, True))
        return matrix


def read_head_strands(model, cat, ultimate, body_objects=()):
    start, end = struct.unpack_from('<2I', cat, 8)
    if not 0 < start < end <= len(cat):
        raise ValueError('Invalid secondary section')
    data = memoryview(cat)[start:end]
    bones = (*range(17), *CONTACT_FRAMES) if ultimate else (*range(17), 19, 20)
    shapes_supported = range(6 if ultimate else 7)
    for offset in range(0, len(data), 8):
        kind, p = struct.unpack_from('<2I', data, offset)
        if kind == 255:
            return
        if kind != 1:
            continue
        count, parent, source, mode = struct.unpack_from('<4B', data, p)
        if parent != 1:
            if not body_objects:
                continue
            target, = struct.unpack_from('<I', data, p+76)
            selector, obj = struct.unpack_from('<2H', data, target)
            selected = garment_binding(selector, obj, parent)
            if selected not in body_objects:
                continue
        anchor_offset, = struct.unpack_from('<I', data, p+68)
        # The source OBJ is dereferenced only when the anchor byte offset is nonzero.
        fixed_root = not anchor_offset
        anchor = None
        if anchor_offset and ultimate and parent != 1:
            if source >= struct.unpack_from('<I', model, 24)[0] or anchor_offset % 32:
                raise ValueError('Invalid strand anchor')
            mesh, = struct.unpack_from('<I', model, 40+4*source)
            if model[mesh:mesh+8] != b'OBJ\0\0\0\0\0':
                raise ValueError('Unsupported strand anchor mesh')
            vertices, stream = struct.unpack_from('<2I', model, mesh+32)
            if anchor_offset//32 >= vertices or stream+32*vertices > len(model):
                raise ValueError('Invalid strand anchor vertex')
            anchor = struct.unpack_from('<3f', model, stream+anchor_offset)
        # DOA3's mode 0 submits the mesh at its authored rotation. These zero-angle
        # single-link ornaments use the translated parent matrix on every frame.
        fixed_draw = (not ultimate and mode == 0 and count == 1 and fixed_root
                      and struct.unpack_from('<f', data, p+4)[0] == 0.
                      and struct.unpack_from('<3f', data, p+36) == (0., 0., 0.))
        if not 1 <= count <= 16 or (parent >= 17 and parent != (128 if ultimate else 255)) or (mode not in (1, 3) and not fixed_draw) or (not fixed_root and anchor is None):
            raise ValueError('Unsupported strand binding')
        contact, = struct.unpack_from('<I', data, p+72)
        shapes = []
        while contact and data[contact+1] != 255:
            bone, typ, *args = struct.unpack_from('<BBxx6f', data, contact)
            if bone not in bones or typ not in shapes_supported:
                raise ValueError('Unsupported head-chain contact')
            shapes.append((bone, typ, args))
            contact += 28
        # Consecutive contacts on the same bone share one local-space point.
        groups = [(bone, list(rows)) for bone, rows in groupby(shapes, lambda v:v[0])]
        sibling, = struct.unpack_from('<I', data, p+96)
        copies = {}
        surfaces = {}
        rigid_objects = ()
        for block in (p+76, sibling):
            if not block:
                continue
            resource, positions, destinations = struct.unpack_from('<3I', data, block)
            selector, oid = struct.unpack_from('<2H', data, resource)
            publishes_frame = not ultimate and selector == 0xfffd
            rigid_draw = (selector < 0x1000 or publishes_frame) and fixed_root and not sibling
            if not ultimate:
                rigid_draw = rigid_draw and not (positions or destinations)
            if rigid_draw:
                rigid_objects = struct.unpack_from(f'<{count}H', data, resource + 2*publishes_frame)
                for obj in dict.fromkeys(rigid_objects):
                    if obj >= struct.unpack_from('<I', model, 24)[0]:
                        raise ValueError('Invalid rigid chain object')
                    mesh, = struct.unpack_from('<I', model, 40+4*obj)
                    if model[mesh:mesh+8] != b'OBJ\0\0\0\0\0':
                        raise ValueError('Expected a rigid chain object')
                    copies[obj] = ({},)*count
                head, separate_draw = rigid_objects[0], True
                continue
            direct = selector == 0xffff and (ultimate or (block == p+76 and not sibling))
            if block == sibling and direct != separate_draw:
                raise ValueError("Mixed coordinate spaces in a paired strand")
            if ((selector != 0xfffe and not direct) or oid >= struct.unpack_from('<I', model, 24)[0]
                    or oid in copies):
                raise ValueError('Unexpected hair mesh selector')
            if block == p+76:
                head = oid
                separate_draw = direct
            obj, = struct.unpack_from('<I', model, 40+4*oid)
            if model[obj:obj+8] != b'OBJ\0\0\0\0\0':
                raise ValueError('Expected a rigid hair mesh')
            size, stream = struct.unpack_from('<2I', model, obj+(32 if ultimate else 16))
            if size > 65536 or stream+32*size > len(model):
                raise ValueError('Invalid hair vertex stream')
            relation, = struct.unpack_from('<I', data, block+16)
            if relation:
                if ultimate:
                    surfaces[oid] = SecondarySurface.read(data, relation, model, stream, size)
                else:
                    from doa3_cloth import Disc3Surface
                    surfaces[oid] = Disc3Surface.read(data, relation, model, stream, size, solo_scratch=True)
            copies[oid] = strand_vertices(data, positions, destinations, count, size)
        a = struct.unpack_from('<16f', data, p+4)
        yield Strand(*a[:4], anchor if anchor is not None else a[4:7], a[8:11], a[12], a[13], a[15], groups, head, copies, separate_draw, rigid_objects, surfaces, parent, mode, (source, anchor_offset//32) if anchor is not None else None)
    raise ValueError('Missing end of secondary directory')


def vec32(xyz):
    return tuple(map(f32, xyz))


def bone_transform(matrix, xyz, point, ultimate):
    if not ultimate:
        return vec32(transform(matrix, xyz, point))
    # Disc 2 groups the SSE additions differently for points and directions.
    x, y, z = xyz
    result = []
    for i in range(3):
        a, b, c = f32(x*matrix[i]), f32(y*matrix[4+i]), f32(z*matrix[8+i])
        value = f32(a+b) + f32(c+matrix[12+i]) if point else a + f32(b+c)
        result.append(f32(value))
    return tuple(result)


def normalized(v, length, ultimate):
    if ultimate:
        x, y, z = (f32(d*d) for d in v)
        squared = f32(f32(x+y)+z)
        factor = length*ultimate_inverse_length(squared)
    else:
        size = math.hypot(*v)
        factor = length/size if size else 0.
    return vec32(scale(v, factor))


def constrain_contact(contacts, anchor, direction, length, worlds, inverses, ultimate):
    end = vec32(add(anchor, direction))
    for i, (bone, shapes) in enumerate(contacts):
        local = bone_transform(inverses[bone], end, True, ultimate)
        changed = False
        for _, typ, args in shapes:
            local, hit = project_contact(typ, args, local, ultimate=ultimate)
            local = vec32(local)
            changed |= hit
        if changed or i == len(contacts)-1:
            end = bone_transform(worlds[bone], local, True, ultimate)
    if contacts:
        direction = vec32(sub(end, anchor))
        if not ultimate:
            direction = normalized(direction, length, False)
    return direction


def constrain(strand, anchor, direction, worlds, inverses, ultimate):
    length = strand.length
    direction = constrain_contact(strand.contacts, anchor, direction, length, worlds, inverses, ultimate)
    x, y, z = direction
    if ultimate:
        y = max(-length, min(length, y))
    floor = f32(.003)
    endpoint_y = f32(anchor[1]+y) if ultimate else anchor[1]+y
    if endpoint_y < floor:
        y = min(f32(floor-anchor[1]), length)
        if ultimate:
            squared = abs(f32(f32(length*length)-f32(y*y)))
            radius = f32(squared*ultimate_inverse_length(squared))
        else:
            radius = f32(math.sqrt(max(0., length*length-y*y)))
        x, _, z = normalized((x if x or z else 1., 0., z), radius, ultimate)
    return x, y, z


def next_links(strand, last, worlds, inverses, ultimate):
    if strand.mode == 0 and last and not ultimate:
        return last
    anchor = bone_transform(worlds[strand.parent], strand.root, True, ultimate)
    bias = bone_transform(worlds[strand.parent], strand.bias, False, ultimate)
    gravity = strand.gravity*.5
    updated = []
    for i in range(len(strand.copies[strand.head])):
        next_bias = vec32(scale(bias, strand.decay))
        if not last:
            shift = (0., 0., 0.)
            denom = f32(1.-strand.damping) if ultimate else 1.-strand.damping
            vy = -gravity/denom if 0. <= strand.damping < 1. else -gravity
            velocity = (0., f32(vy), 0.)
            initial = add(bias, velocity)
            prior = updated[-1][1] if i else bias
            if ultimate:
                initial = vec32(initial)
                bend = vec32(scale(vec32(sub(prior, initial)), strand.bend))
            else:
                # DOA3 reset (0x3beac) keeps the vertical sum and its bend
                # product on the x87 stack until it stores the candidate.
                dx, dy, dz = sub(prior, initial)
                bend = (f32(dx*strand.bend), dy*strand.bend, f32(f32(dz)*strand.bend))
            candidate = vec32(add(initial, bend))
        else:
            old_anchor, old_dir, old_velocity, old_shift = last[i]
            shift = vec32(sub(old_anchor, anchor))
            velocity = vec32(scale(vec32(sub(vec32(add(old_velocity, shift)), old_shift)), strand.damping))
            velocity = (velocity[0], f32(velocity[1]-gravity), velocity[2])
            prior = updated[-1][1] if i else next_bias
            if ultimate:
                accel = vec32(add(velocity, vec32(scale(shift, strand.follow))))
                accel = vec32(add(bias, accel))
                bend = vec32(scale(vec32(sub(prior, old_dir)), strand.bend))
                accel = vec32(add(accel, bend))
                # Here the SSE instruction sequence accumulates X, then Y, then Z.
                size = ultimate_length(accel[::-1])
                if size > strand.limit:
                    accel = vec32(scale(accel, f32(strand.limit/size)))
            else:
                # The x87 update keeps X's follow product and Y's partial sum in registers.
                sx, sy, sz = scale(shift, strand.follow)
                bx, by, bz = sub(prior, old_dir)
                x = f32(bias[0]+(sx+velocity[0]))
                y = bias[1]+(f32(sy)+velocity[1])
                z = bias[2]+f32(f32(sz)+velocity[2])
                accel = vec32((x+f32(bx*strand.bend), y+by*strand.bend, z+f32(f32(bz)*strand.bend)))
                size = math.hypot(*accel)
                if size > strand.limit:
                    x, y, z = scale(accel, strand.limit/size)
                    accel = (x, y, f32(z))
            candidate = vec32(add(old_dir, accel))
        direction = normalized(candidate, strand.length, ultimate)
        direction = constrain(strand, anchor, direction, worlds, inverses, ultimate)
        updated.append((anchor, direction, velocity, shift))
        anchor = vec32(add(anchor, direction))
        bias = next_bias
    return updated


def disc3_strand_axes(direction):
    # DOA3 truncates two atan2 angles to 16-bit turns before rotating each ring.
    tx, ty, tz = direction
    units, radians = f32(65536/math.tau), f32(math.tau/65536)
    pitch = (32768-int(-units*math.atan2(tz, ty)))*radians
    roll = int(units*math.atan2(tx, math.hypot(ty, tz)))*radians
    sx, cx, sz, cz = map(f32, (math.sin(pitch), math.cos(pitch), math.sin(roll), math.cos(roll)))
    return (cz, f32(sz*cx), f32(sz*sx)), (-sz, f32(cz*cx), f32(cz*sx)), (0., -sx, cx)


def vertex_frames(root, links, inverse, ultimate):
    directions = [bone_transform(inverse, state[1], False, ultimate) for state in links]
    origin = root
    for i, direction in enumerate(directions):
        origin = vec32(add(origin, direction))
        tangent = vec32(add(direction, directions[i+1])) if i+1 < len(links) else direction
        if ultimate:
            y = normalized(tangent, -1., True)
            z = normalized((0., -y[2], y[1]), 1., True)
            x = (f32(f32(y[1]*z[2])-f32(y[2]*z[1])), f32(-y[0]*z[2]), f32(y[0]*z[1]))
        else:
            x, y, z = disc3_strand_axes(tangent)
        yield (*x, 0., *y, 0., *z, 0., *origin, 1.)


def disc2_contact_frame(parent, angles):
    from doa2u_pose import rotate
    matrix = list(vec32(parent))
    for axis, angle in enumerate(angles):
        if angle:
            matrix = rotate(matrix, axis, angle)
    return matrix, contact_inverse(matrix)


def disc3_rigid_matrices(parent, inverse, strand, links):
    position = xyz(parent, strand.root, True)
    if strand.mode == 0:
        matrix = parent.copy()
        matrix[12:15] = position
        yield matrix
        return
    for _, direction, _, _ in links:
        x, y, z = disc3_strand_axes(bone_transform(inverse, direction, False, False))
        local = (*x, 0., *y, 0., *z, 0., 0., 0., 0., 1.)
        matrix = multiply(local, parent)
        matrix[12:15] = position
        yield matrix
        position = xyz(matrix, (0., -strand.length, 0.), True)


class StrandSurfaces:
    """Normal tables from multiple CAT strands writing the same mesh in order."""
    def __init__(self, tables):
        self.tables = tables
        self.rest = {v: point for table in tables for v, point in table.rest.items()}
        self.destinations = {v for table in tables for v in table.destinations}

    def normals(self, positions):
        return {v: normal for table in self.tables for v, normal in table.normals(positions).items()}


class KasumiHair:
    """One independent history per actor and clip; the first step initializes all chains."""
    def __init__(self, model, cat, *, ultimate, body_objects=()):
        self.ultimate = ultimate
        self.strands = list(read_head_strands(model, cat, ultimate, body_objects))
        if not self.strands:
            raise ValueError('Missing head chain')
        self.wrist_strand = any(s.parent in (4, 10) for s in self.strands)
        self.head = next((s.head for s in self.strands if s.parent == 1 and not s.separate_draw), self.strands[0].head)
        if any(s.head != self.head for s in self.strands if s.parent == 1 and not s.separate_draw):
            raise ValueError('Inconsistent primary hair target')
        self.prop_slot = 128 if ultimate else 255
        self.prop = (HeadAttachment.read(cat) if any(s.parent == self.prop_slot for s in self.strands) else None)
        self.direct_parts = [(self.prop.parent, self.prop.obj, self.prop.offset)] if self.prop else []
        self.rigid_indices = {0} if self.prop else set()
        for strand in self.strands:
            for obj in strand.draw_objects:
                if strand.rigid_objects:
                    self.rigid_indices.add(len(self.direct_parts))
                parent, root = strand.parent, strand.root
                if parent == self.prop_slot:
                    parent = self.prop.parent
                    root = tuple(a+b for a,b in zip(self.prop.offset, root))
                self.direct_parts.append((parent, obj, root))
        self.direct_objects = tuple(obj for _, obj, _ in self.direct_parts)
        vertex_strands = [s for s in self.strands if not s.rigid_objects]
        self.target_bones = {obj: s.parent for s in vertex_strands for obj in s.copies}
        self.draw_offsets = {obj: s.root for s in vertex_strands if s.separate_draw for obj in s.copies}
        self.targets = {obj for s in self.strands for obj in s.copies}
        if self.prop:
            self.targets.add(self.prop.obj)
        if any(self.target_bones[obj] != s.parent for s in vertex_strands for obj in s.copies):
            raise ValueError('Conflicting vertex update coordinate spaces')
        if self.prop:
            for parent, obj, offset in self.direct_parts:
                if self.target_bones.get(obj) == self.prop_slot:
                    self.target_bones[obj] = parent
                    self.draw_offsets[obj] = offset
        embedded = {(s.parent, s.head) for s in self.strands if not s.separate_draw}
        if not set(body_objects) <= set(self.direct_objects) | embedded:
            raise ValueError('Missing garment strand target')
        contact_bones = {bone for strand in self.strands for bone, _ in strand.contacts}
        self.extended = {k: CONTACT_FRAMES[k] for k in contact_bones if k >= 128}
        parents = {parent for parent, _ in self.extended.values()}
        self.world_count = 1 + max({self.prop.parent if s.parent == self.prop_slot else s.parent for s in self.strands} | {k for k in contact_bones if k < 128} | parents)
        tables = {}
        for strand in self.strands:
            for obj, surface in strand.surfaces.items():
                tables.setdefault(obj, []).append(surface)
        self.surfaces = {obj: group[0] if len(group) == 1 else StrandSurfaces(group)
                         for obj, group in tables.items()}
        self.links = [None]*len(self.strands)
        self.attached = [(s, s.root) for s in self.strands if s.anchor_source is not None]

    def update_anchors(self, chest, clip, tick):
        if not chest:
            return
        for strand, rest in self.attached:
            obj, vertex = strand.anchor_source
            if obj != chest.obj or vertex not in chest.shapes:
                continue
            # Disc 2 simulates strands before writing this frame's APV.
            strand.root = chest.position(chest.shapes[vertex], chest.weight(clip, tick-1)) if tick else rest
            if strand.separate_draw:
                for oid in strand.draw_objects:
                    self.draw_offsets[oid] = strand.root


    def step(self, worlds, *, emit_vertices=True):
        worlds = worlds[:self.world_count]
        inverses = [vec32(inverse_affine(m)) for m in worlds]
        worlds = [vec32(m) for m in worlds]
        if self.extended or self.prop:
            worlds, inverses = dict(enumerate(worlds)), dict(enumerate(inverses))
            if self.prop:
                matrix = self.prop.matrix(worlds, self.ultimate)
                worlds[self.prop_slot] = matrix
                inverses[self.prop_slot] = contact_inverse(matrix, x87=not self.ultimate)
            for slot, (parent, angles) in self.extended.items():
                worlds[slot], inverses[slot] = disc2_contact_frame(worlds[parent], angles)
        self.links = [next_links(s, prev, worlds, inverses, self.ultimate)
                      for s,prev in zip(self.strands, self.links)]
        if not emit_vertices:
            return
        positions = {oid: {} for oid in self.targets}
        for strand, links in zip(self.strands, self.links):
            if strand.rigid_objects:
                continue
            origin = (0., 0., 0.) if strand.separate_draw else strand.root
            for i, matrix in enumerate(vertex_frames(origin, links, inverses[strand.parent], self.ultimate)):
                for oid, rings in strand.copies.items():
                    for vertex, point in rings[i].items():
                        positions[oid][vertex] = bone_transform(matrix, point, True, self.ultimate)
        return positions

    def rigid_matrices(self, worlds):
        if not self.rigid_indices:
            return {}
        result = {}
        prop_matrix = self.prop.matrix(worlds, self.ultimate) if self.prop else None
        if self.prop:
            result[0] = prop_matrix
        draw_index = int(self.prop is not None)
        for strand, links in zip(self.strands, self.links):
            if strand.rigid_objects:
                parent = prop_matrix if strand.parent == self.prop_slot else worlds[strand.parent]
                inverse = (contact_inverse(parent, x87=not self.ultimate) if strand.parent == self.prop_slot
                           else vec32(inverse_affine(parent)))
                if self.ultimate:
                    from doa2u_pose import rigid_strand_matrices
                    matrices = rigid_strand_matrices(parent, inverse, strand, links)
                else:
                    matrices = disc3_rigid_matrices(parent, inverse, strand, links)
                for index, matrix in enumerate(matrices, draw_index):
                    result[index] = matrix
            draw_index += len(strand.draw_objects)
        return result


def upper_offsets(ultimate, rig, count=2, select=5):
    table = rig.word(rig.pos((0x6978e0 if ultimate else 0x2dc578) + select*4))
    return [struct.unpack_from('<3f', rig.data, rig.pos(table+16*b)) for b in range(count)]


def upper_pose(ultimate, offsets, pose):
    if ultimate:
        # The Disc 2 torso export anchors the pelvis. Lift the test actor off the stage.
        pelvis = identity()
        pelvis[13] = 1.
        chest_local, head_local = euler(pose[6:9]), euler(pose[9:12])
        chest_local[12:15], head_local[12:15] = offsets
        chest = multiply(chest_local, pelvis)
        head = multiply(head_local, chest)
    else:
        pelvis = joint(identity(), pose[:3], pose[3:6])
        chest = joint(pelvis, offsets[0], pose[6:9])
        head = joint(chest, offsets[1], pose[9:12])
    return chest, head


def doa3_hair_worlds(rig, offsets, pose, world_count):
    if world_count <= 2:
        return upper_pose(False, offsets, pose)
    from doa3_motion import pose_matrices
    return pose_matrices(rig, offsets, pose, wrists=world_count > 17)


def sample_hair_pose(model, cat, rig, clip, tick, *, ultimate, all_objects=False, select=5, normals_out=None, body_objects=()):
    """Replay through tick and return the primary head or every target object in glTF space."""
    if not 0 <= tick < clip.count:
        raise ValueError(f'Frame must be in 0..{clip.count-1}')
    actor = KasumiHair(model, cat, ultimate=ultimate, body_objects=body_objects)
    if ultimate:
        from doa2u_pose import hair_worlds, prepare
        prepared = prepare(rig, select)
    else:
        offsets = upper_offsets(False, rig, 17 if actor.world_count > 2 else 2, select)
    for frame in range(tick+1):
        pose = clip.sample(frame)
        worlds = hair_worlds(prepared, pose, actor.world_count, wrist_strand=actor.wrist_strand) if ultimate else doa3_hair_worlds(rig, offsets, pose, actor.world_count)
        positions = actor.step(worlds, emit_vertices=frame == tick)
    reflected = {oid: {vertex: (x, y, -z) for vertex, (x,y,z) in rows.items()}
                 for oid, rows in positions.items() if all_objects or oid == actor.head}
    if normals_out is not None:
        for obj, surface in actor.surfaces.items():
            normals_out[obj] = {v: (x, y, -z) for v, (x, y, z) in surface.normals(positions[obj]).items()}
    return (reflected if all_objects else reflected[actor.head]), actor.rigid_matrices(worlds)


def sample_hair(model, cat, rig, clip, tick, *, ultimate, all_objects=False, select=5):
    positions, _ = sample_hair_pose(model, cat, rig, clip, tick, ultimate=ultimate,
                                    all_objects=all_objects, select=select)
    return positions
