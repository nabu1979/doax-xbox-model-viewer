"""CAT bindings, particle surfaces and GLB vertex baking shared by the fighting games."""
from dataclasses import dataclass
from itertools import groupby
import math
import struct

from fighting_hair import bone_transform, normalized, vec32
from joints import inverse_affine
from model_skeleton import f32


def add(a, b):
    return (f32(a[0]+b[0]), f32(a[1]+b[1]), f32(a[2]+b[2]))


def subtract(a, b):
    return (f32(a[0]-b[0]), f32(a[1]-b[1]), f32(a[2]-b[2]))


def scale(a, s):
    return (f32(a[0]*s), f32(a[1]*s), f32(a[2]*s))


@dataclass
class SkirtBinding:
    levels: int
    targets: set
    copies: list
    offset_draw: bool
    tangent_offsets: bool

    @classmethod
    def read(cls, section, pos, vertex_count, stride=32):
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
        seam_vertices = {}
        for particle in range(columns * levels):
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
                    vertex, more = divmod(entry, stride)
                    if vertex >= vertex_count or more > 1:
                        raise ValueError('Unexpected cloth vertex list')
                    if vertex in targets:
                        # A joined strip can map its first and last columns onto one seam.
                        level = particle - (columns-1)*levels
                        if seam_vertices.pop(vertex, None) != level:
                            raise ValueError('Unexpected overlapping cloth vertex')
                    elif section[pos] == 1 and flags & 2 and not offset_draw and particle < levels:
                        seam_vertices[vertex] = particle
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
                if self.offset_draw and not self.tangent_offsets:
                    point = add(local, delta)
                elif any(delta):
                    point = add(local, add(scale(xaxis, delta[0]), add(scale(yaxis, delta[1]), scale(zaxis, delta[2]))))
                for v in vertices:
                    positions[v] = point
        return positions


class ClothMesh:
    """Cloth records in draw order, with independent particle positions."""
    def __init__(self, pieces):
        self.pieces = pieces
        self.obj, self.parent = pieces[0].obj, pieces[0].parent
        self.world_count = max(piece.world_count for piece in pieces)
        self.representatives = {}
        self.rest_normals = {}
        self.rest_positions = {}
        sources, targets = set(), set()
        split_joints = set()
        for piece in pieces:
            reads = set(piece.surface.sources) if piece.surface else set()
            shared = self.representatives.keys() & piece.representatives.keys()
            if (piece.parent != self.parent or piece.obj != self.obj
                    or (shared and piece.ultimate)
                    or sources & piece.binding.targets or targets & reads
                    or shared - (self.rest_normals.keys() & piece.rest_normals.keys())
                    or shared & (targets | piece.binding.targets)):
                raise ValueError('Cloth simulations on this mesh depend on each other')
            # Normal-only vertices may have two writers. Split aliases of either
            # writer before the final CAT record supplies the displayed direction.
            previous = {self.representatives[v] for v in shared}
            following = {piece.representatives[v] for v in shared}
            split_joints.update(v for v, k in self.representatives.items() if k in previous)
            split_joints.update(v for v, k in piece.representatives.items() if k in following)
            self.representatives.update(piece.representatives)
            self.rest_normals.update(piece.rest_normals)
            self.rest_positions.update(piece.rest_positions)
            targets.update(piece.binding.targets)
            sources.update(reads)
        self.representatives.update((v, v) for v in split_joints)
        self.normal_sources = frozenset(sources - targets - {None})

    def reset(self):
        for piece in self.pieces:
            piece.reset()

    def step(self, worlds):
        for piece in self.pieces:
            piece.step(worlds)

    def vertices(self, worlds, preceding=None):
        positions, normals = {}, {}
        for piece in self.pieces:
            points, directions = piece.vertices(worlds, preceding)
            positions.update(points)
            normals.update(directions)
        return positions, normals

    def bake(self, model, worlds):
        for piece in self.pieces:
            model = piece.bake(model, worlds)
        return model


class PelvisCloth:
    binding_type = SkirtBinding
    """Read the particle grid and mesh bindings of one CAT cloth record."""
    collapsed_normal_panels = {}
    contact_frames = {}
    parent = 2
    panels = {}
    open_panels = {}
    axis_panels = {}
    separate_panels = {}
    # The cloth also submits these OBJ buffers at their primary draw's bone.
    opaque_primary_panels = {}

    @classmethod
    def for_actor(cls, model, cat, stem):
        skirt = cls.for_costume(model, cat, stem)
        result = {skirt.obj: skirt} if skirt else {}
        required = set(cls.panels.get(stem.lower(), ()))
        # Open strips can share their parent and object; the CAT directory slot distinguishes them.
        opened = set(cls.open_panels.get(stem.lower(), ()))
        axis_panels = set(cls.axis_panels.get(stem.lower(), ()))
        separate_panels = set(cls.separate_panels.get(stem.lower(), ()))
        separate_panels.update(cls.opaque_primary_panels.get(stem.lower(), ()))
        if not (required or opened or axis_panels or separate_panels):
            return result
        start, end = struct.unpack_from('<2I', cat, 8)
        section = memoryview(cat)[start:end]
        matched = set()
        parts = {obj: [piece] for obj, piece in result.items()}
        for at in range(0, len(section) - 7, 8):
            kind, pos = struct.unpack_from('<2I', section, at)
            if kind == 255:
                break
            if kind != 2:
                continue
            mode, space, parent, separate, obj = section[pos:pos+5]
            if (mode, space, separate) == (0, 1, 0) and (parent, obj) in required:
                if (parent, obj) in matched or obj in result:
                    raise ValueError('Unexpected duplicate closed garment record')
                matched.add((parent, obj))
            elif (mode, space, separate) == (1, 1, 0) and (at//8, parent, obj) in opened:
                opened.remove((at//8, parent, obj))
            elif (mode, space, separate) == (1, 1, 1) and (at//8, parent, obj) in separate_panels:
                separate_panels.remove((at//8, parent, obj))
            elif space == 2 and mode in (0, 1) and not separate and (at//8, parent, obj) in axis_panels:
                axis_panels.remove((at//8, parent, obj))
            else:
                continue
            piece = cls(model, section, pos)
            if at//8 in cls.collapsed_normal_panels.get(stem.lower(), ()):
                piece.keep_collapsed_normals(model)
            parts.setdefault(obj, []).append(piece)
        else:
            raise ValueError('Unterminated secondary directory')
        if required != matched or opened or axis_panels or separate_panels:
            raise ValueError('Missing garment record')
        return {obj: pieces[0] if len(pieces) == 1 else ClothMesh(pieces) for obj, pieces in parts.items()}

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
            raise ValueError('Unterminated cloth directory')
        if len(records) != 1:
            raise ValueError('Expected one pelvis-attached skirt')
        return cls(model, section, records[0])

    def __init__(self, model, section, pos, *, object_mask=255, stride=32):
        self.parent = section[pos+2]
        self.obj, columns, levels = section[pos+4:pos+7]
        self.obj &= object_mask
        self.open_strip = section[pos] == 1
        if self.open_strip:
            pivot = section[pos+7]
            pivot = columns//2 if pivot == 255 else pivot
            if pivot >= columns:
                raise ValueError('Invalid open cloth center column')
            self.edges = [(i, i+1) for i in range(pivot)]
            self.edges.extend((i, i-1) for i in range(columns-1, pivot, -1))
        else:
            self.edges = [(i, i-1) for i in range(columns)]
        self.flags, = struct.unpack_from('<I', section, pos+8)
        # The two titles stitch different numbers of rows before the fabric splits.
        self.joined_levels = 0
        self.joined_edges = []
        if self.open_strip and self.flags & 2:
            self.joined_levels = 1 + (self.flags >> 28 if self.ultimate else 0)
            if columns < 3 or self.joined_levels >= levels:
                raise ValueError('Invalid joined cloth dimensions')
            self.joined_edges = [(i, i-1) for i in range(columns-1)]
        default, gravity, self.follow, self.damping, radial, vertical, self.decay, self.bend, _, self.limit = struct.unpack_from('<10f', section, pos+12)
        self.gravity = f32(gravity*.5)
        horizontal, lengths, angles, roots, _, contacts, normals = struct.unpack_from('<7I', section, pos+0x34)
        self.rings = struct.unpack_from(f'<{levels}f', section, horizontal) if horizontal else (default,)*levels
        self.lengths = list(struct.unpack_from(f'<{columns}f', section, lengths)) if lengths else [default]*columns
        self.roots = [struct.unpack_from('<3f', section, roots+16*i) for i in range(columns)]
        self.lengths = [default if length == 99. else length for length in self.lengths]
        self.bias = []
        for i, root in enumerate(self.roots):
            angle = struct.unpack_from('<i', section, angles+4*i)[0] if angles else -1
            self.bias.append(self.column_bias(angle, root, radial, vertical))
        self.contacts = []
        while contacts and section[contacts+1] != 255:
            bone, kind, *args = struct.unpack_from('<BBxx6f', section, contacts)
            self.contacts.append((bone, kind, args))
            contacts += 28
        self.point_contacts = [(bone, list(group)) for bone, group in groupby(self.contacts, key=lambda v: v[0])]
        self.bones = {bone for bone, _, _ in self.contacts}
        self.extended = {bone: self.contact_frames[bone] for bone in self.bones if bone >= 128}
        ordinary = {bone for bone in self.bones if bone < 128}
        parents = {parent for parent, _ in self.extended.values()}
        self.world_count = max(ordinary | parents | {self.parent}) + 1
        header, = struct.unpack_from('<I', model, 40+4*self.obj)
        count, self.stream = struct.unpack_from('<II', model, header+self.vertex_header)
        self.record_offset = pos
        self.binding = self.binding_type.read(section, pos, count, stride)
        self.particle_normals = (bool(section[pos+3]) and not (self.flags & 0x180) if self.ultimate
                                 else section[pos+1] == 2)
        if normals and self.particle_normals:
            self.surface = self.surface_type.read(section, normals, model, self.stream, count,
                                                  particle_count=len(self.binding.copies))
        else:
            self.surface = self.surface_type.read(section, normals, model, self.stream, count) if normals else None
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
        self.rest_positions = self.surface.rest if self.surface else {}
        self.normal_sources = (frozenset(self.surface.sources) - self.binding.targets - {None}
                               if self.surface else frozenset())
        self.reset()

    def keep_collapsed_normals(self, model):
        # These garment strips include seams which collapse to a line. Position-only
        # writes leave the original zero normals at some of their vertices intact.
        self.fixed_zero_normals = {}
        for v in self.binding.targets - self.rest_normals.keys():
            normal = struct.unpack_from('<3f', model, self.stream + 32*v + 12)
            if normal == (0., 0., 0.):
                self.fixed_zero_normals[v] = normal
                self.rest_normals[v] = normal
                self.representatives[v] = v

    def reset(self):
        self.history = None
        self.hem = None
        self.initial = True

    def store_level(self, updated, root, ring, velocities, shifts, bias, joined):
        next_bias = [scale(p, self.decay) for p in bias[:len(ring)]]
        if joined:
            # The duplicate inherits only position and direction. Its velocity and
            # displacement stay zero, and its bias is first used where the strip opens.
            root.append(root[0])
            ring.append(ring[0])
            velocities.append((0., 0., 0.))
            shifts.append((0., 0., 0.))
            next_bias.append(bias[-1])
        updated.append(list(zip(root, ring, velocities, shifts)))
        return [add(a, d) for a, d in zip(root, ring)], next_bias

    def vertices(self, worlds, preceding=None):
        inverse = vec32(inverse_affine(worlds[self.parent]))
        points = []
        for i, hem in enumerate(self.hem):
            for ring in self.history[1:]:
                points.append(bone_transform(inverse, ring[i][0], True, self.ultimate))
            points.append(bone_transform(inverse, hem, True, self.ultimate))
        positions = self.binding.positions(points)
        normals = self.rest_normals
        if self.surface and not self.initial:
            inputs = preceding | positions if preceding else positions
            normals = self.surface.normals(inputs, points) if self.particle_normals else self.surface.normals(inputs)
        if getattr(self, 'fixed_zero_normals', None):
            normals = self.fixed_zero_normals | normals
        return positions, normals

    def bake(self, model, worlds):
        positions, normals = self.vertices(worlds)
        result = bytearray(model)
        for v, point in positions.items():
            struct.pack_into('<3f', result, self.stream+32*v, *point)
        for v, normal in normals.items():
            struct.pack_into('<3f', result, self.stream+32*v+12, *normal)
        return result
