"""Disc 2 contact frames and strip normals for hair and garments."""
from dataclasses import dataclass
import math
import struct

from model_skeleton import f32

# Actor joints and XYZ quarter turns used by retail contact preparation at 0x4b920.
CONTACT_FRAMES = {
    130: (6, (16384, 0, 16384)), 131: (7, (16384, -32768, -16384)),
    132: (8, (0, 16384, 0)), 133: (4, (0, -16384, 0)),
    134: (12, (16384, 0, -16384)), 135: (13, (16384, -32768, 16384)),
    136: (14, (0, -16384, 0)), 137: (10, (0, 16384, 0)),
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


def contact_inverse(matrix, *, x87=False):
    """Scaled LU in Disc 2 SSE (0x2847f0) or DOA3 x87 (0x17c700)."""
    intermediate = float if x87 else f32
    rows = [list(matrix[i::4]) for i in range(4)]
    scales = [f32(1 / max(map(abs, row))) for row in rows]
    order = list(range(4))
    for column in range(4):
        pivot = max(range(column, 4), key=lambda i: f32(abs(rows[order[i]][column]) * scales[order[i]]))
        order[column], order[pivot] = order[pivot], order[column]
        top = rows[order[column]]
        inverse = intermediate(1 / top[column])
        for index in order[column+1:]:
            row = rows[index]
            factor = row[column] = f32(row[column] * inverse)
            for j in range(column+1, 4):
                row[j] = f32(row[j] - intermediate(factor * top[j]))
    result = []
    for column in range(4):
        solution = []
        for i, index in enumerate(order):
            value = float(index == column)
            for j in range(i):
                value = intermediate(value - intermediate(rows[index][j] * solution[j]))
            solution.append(f32(value))
        for i in range(3, -1, -1):
            row = rows[order[i]]
            value = solution[i]
            for j in range(i+1, 4):
                value = intermediate(value - intermediate(row[j] * solution[j]))
            solution[i] = f32(value / row[i])
        result.extend(solution)
    return result


@dataclass(frozen=True)
class SecondarySurface:
    sources: tuple
    faces: tuple
    destinations: dict
    rest: dict
    seeds: dict

    @classmethod
    def read(cls, data, at, model, stream, vertex_count, *, solo_scratch=False, particle_count=0):
        count, sources, constants, strips, front, back = struct.unpack_from('<6I', data, at)
        if not sources or not 0 < count <= (len(data) - sources) // 4:
            raise ValueError('Unsupported secondary normal source table')
        offsets = struct.unpack_from(f'<{count}I', data, sources)
        if any(offset % 32 or offset//32 >= vertex_count for offset in offsets):
            raise ValueError('Invalid secondary surface position')
        ids = tuple(offset//32 if offset else None for offset in offsets)
        seeds = {}
        if constants:
            while (point := struct.unpack_from('<H', data, constants)[0]) != 0xffff:
                if point >= count or point in seeds:
                    raise ValueError('Invalid initial secondary normal')
                seeds[point] = struct.unpack_from('<3f', data, constants+4)
                constants += 20
        faces = []
        previous = None
        while (length := struct.unpack_from('<I', data, strips)[0]):
            parity, = struct.unpack_from('<I', data, strips+4)
            strips += 8
            if parity == 0xffffffff and previous is not None:
                # The restart repeats the preceding penultimate point. Its first face has zero area.
                a, parity = previous
                b = a
            elif parity in (0, 1):
                a, b = struct.unpack_from('<2I', data, strips)
                strips += 8
            else:
                raise ValueError('Invalid secondary strip restart')
            if length > count:
                raise ValueError('Invalid secondary strip length')
            for j in range(length):
                c, = struct.unpack_from('<I', data, strips)
                if max(a, b, c) >= count or (not solo_scratch and any(ids[i] is None and i >= particle_count for i in (a, b, c))):
                    raise ValueError('Invalid secondary surface triangle')
                faces.append((a, b, c, (parity+j)%2))
                a, b = b, c
                strips += 4
            previous = a, (parity + length + 1) % 2
        dest = {}
        for sign, cursor in ((1, front), (-1, back)):
            if not cursor:
                continue
            for point in range(count):
                copies, = struct.unpack_from('<I', data, cursor)
                cursor += 4
                if copies > vertex_count:
                    raise ValueError('Invalid secondary surface normal count')
                for _ in range(copies):
                    offset, = struct.unpack_from('<I', data, cursor)
                    v, component = divmod(offset, 32)
                    if component != 12 or v >= vertex_count or v in dest:
                        raise ValueError('Invalid secondary surface normal destination')
                    dest[v] = (point, sign)
                    cursor += 4
        rest = {v: struct.unpack_from('<3f', model, stream+32*v) for v in (set(ids) - {None}) | dest.keys()}
        return cls(ids, tuple(faces), dest, rest, seeds)

    def normals(self, positions, particles=()):
        # In the Disc 2 cloth writer, an empty source retains the corresponding
        # parent-local particle left in the same working vector by the position pass.
        points = [positions.get(v, self.rest[v]) if v is not None else
                  particles[i] if i < len(particles) else None for i, v in enumerate(self.sources)]
        accum = [self.seeds.get(i, (0., 0., 0.)) for i in range(len(points))]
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
