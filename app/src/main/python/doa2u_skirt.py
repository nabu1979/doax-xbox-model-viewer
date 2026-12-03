"""Disc 2 pelvis-attached garment rendering from simulated points in object space."""
from dataclasses import dataclass
import math
import struct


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
                a, b = (i-1, i) if level == self.levels-1 else (i-level, i+1)
                dx, dy, dz = (v-u for u, v in zip(points[a], points[b]))
                size = math.hypot(dx, dy, dz)
                yz = math.hypot(dy, dz)
                yaxis = (-dx/size, -dy/size, -dz/size) if size else (0., 0., 0.)
                zaxis = (0., dz/yz, -dy/yz) if yz else (0., 0., 0.)
                xaxis = (yaxis[1]*zaxis[2] - yaxis[2]*zaxis[1], -yaxis[0]*zaxis[2], yaxis[0]*zaxis[1])
            for delta, vertices in copies:
                point = local
                if any(delta):
                    point = tuple(local[k] + delta[0]*xaxis[k] + delta[1]*yaxis[k] + delta[2]*zaxis[k] for k in range(3))
                for v in vertices:
                    positions[v] = point
        return positions
