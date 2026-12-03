"""Disc 2 hair contact frames and normals on the long ponytail's two-sided strips."""
from dataclasses import dataclass
import math
import struct

from model_skeleton import f32

# Actor joints and XYZ quarter turns used by retail contact preparation at 0x4b920.
CONTACT_FRAMES = {
    130: (6, (16384, 0, 16384)), 132: (8, (0, 16384, 0)),
    134: (12, (16384, 0, -16384)), 136: (14, (0, -16384, 0)),
}


def ultimate_inverse_length(squared):
    if squared == 0.:
        return 0.
    inv = f32(1/f32(math.sqrt(squared)))
    estimate = f32(squared*inv)
    estimate = f32(estimate*inv)
    estimate = f32(estimate*inv)
    improved = f32(f32(inv*1.5)-f32(estimate*.5))
    return improved


def unit_normal(v):
    x, y, z = (f32(c*c) for c in v)
    factor = ultimate_inverse_length(f32(f32(x+y)+z))
    return [f32(c*factor) for c in v]


def contact_inverse(matrix):
    """Disc 2 0x2847f0 factors the transposed matrix with scaled partial pivoting."""
    rows = [list(matrix[i::4]) for i in range(4)]
    scales = [f32(1 / max(map(abs, row))) for row in rows]
    order = list(range(4))
    for column in range(4):
        pivot = max(range(column, 4), key=lambda i: f32(abs(rows[order[i]][column]) * scales[order[i]]))
        order[column], order[pivot] = order[pivot], order[column]
        top = rows[order[column]]
        inverse = f32(1 / top[column])
        for index in order[column+1:]:
            row = rows[index]
            factor = row[column] = f32(row[column] * inverse)
            for j in range(column+1, 4):
                row[j] = f32(row[j] - f32(factor * top[j]))
    result = []
    for column in range(4):
        solution = []
        for i, index in enumerate(order):
            value = float(index == column)
            for j in range(i):
                value = f32(value - f32(rows[index][j] * solution[j]))
            solution.append(value)
        for i in range(3, -1, -1):
            row = rows[order[i]]
            value = solution[i]
            for j in range(i+1, 4):
                value = f32(value - f32(row[j] * solution[j]))
            solution[i] = f32(value / row[i])
        result.extend(solution)
    return result


@dataclass(frozen=True)
class HairSurface:
    sources: tuple
    faces: tuple
    destinations: dict
    rest: dict

    @classmethod
    def read(cls, data, at, model, stream, vertex_count):
        count, sources, constants, strips, front, back = struct.unpack_from('<6I', data, at)
        if not 0 < count <= 256 or constants:
            raise ValueError('Unsupported hair normal source table')
        offsets = struct.unpack_from(f'<{count}I', data, sources)
        if any(not offset or offset % 32 or offset//32 >= vertex_count for offset in offsets):
            raise ValueError('Invalid hair surface position')
        ids = tuple(offset//32 for offset in offsets)
        faces = []
        while (length := struct.unpack_from('<I', data, strips)[0]):
            parity, a, b = struct.unpack_from('<3I', data, strips+4)
            if parity > 1 or length > count:
                raise ValueError('Unsupported hair surface strip')
            strips += 16
            for j in range(length):
                c, = struct.unpack_from('<I', data, strips)
                if max(a, b, c) >= count:
                    raise ValueError('Invalid hair surface triangle')
                faces.append((a, b, c, (parity+j)%2))
                a, b = b, c
                strips += 4
        dest = {}
        for sign, cursor in ((1, front), (-1, back)):
            if not cursor:
                continue
            for point in range(count):
                copies, = struct.unpack_from('<I', data, cursor)
                cursor += 4
                if copies > vertex_count:
                    raise ValueError('Invalid hair surface normal count')
                for _ in range(copies):
                    offset, = struct.unpack_from('<I', data, cursor)
                    v, component = divmod(offset, 32)
                    if component != 12 or v >= vertex_count or v in dest:
                        raise ValueError('Invalid hair surface normal destination')
                    dest[v] = (point, sign)
                    cursor += 4
        rest = {v: struct.unpack_from('<3f', model, stream+32*v) for v in set(ids) | dest.keys()}
        return cls(ids, tuple(faces), dest, rest)

    def normals(self, positions):
        points = [positions.get(i, self.rest[i]) for i in self.sources]
        accum = [[0., 0., 0.] for _ in points]
        for a, b, c, flipped in self.faces:
            u = [f32(y-x) for x,y in zip(points[a],points[b])]
            v = [f32(z-y) for y,z in zip(points[b],points[c])]
            face = [f32(f32(u[i]*v[j]) - f32(u[j]*v[i])) for i,j in ((1,2),(2,0),(0,1))]
            direction = unit_normal([-n for n in face] if flipped else face)
            for point in (a, b, c):
                accum[point] = [f32(x+y) for x,y in zip(accum[point],direction)]
        for point, normal in enumerate(accum):
            accum[point] = unit_normal(normal)
        return {v: tuple(x*sign for x in accum[p]) for v,(p,sign) in self.destinations.items()}
