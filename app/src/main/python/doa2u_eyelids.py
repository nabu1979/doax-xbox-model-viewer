"""Resolve the Disc 2 idle eye script's open and closed shapes for a costume."""
import struct

from model_skeleton import f32


class Disc2Eyelids:
    def __init__(self, model, cat):
        main_start, main_end, start, end = struct.unpack_from('<4I', cat, 4)
        main = memoryview(cat)[main_start:main_end]
        apv = memoryview(cat)[start:end]
        for at in range(4, len(main)-7, 8):
            kind, rel = struct.unpack_from('<2I', main, at)
            if kind in (0, 5):
                break
        else:
            raise ValueError('Missing Disc 2 face mapping')
        if kind != 5 or main[rel:rel+4] != b'apa\0' or apv[:4] != b'apv\0':
            raise ValueError('Missing Disc 2 face data')
        descriptor, = struct.unpack_from('<I', main, rel+12)
        pairs, offset = struct.unpack_from('<2I', main, descriptor)
        mapping = dict(struct.iter_unpack('<bb', main[offset:offset+pairs*2]))
        record, = struct.unpack_from('<I', apv, 16)
        count, self.obj, vertices, normals, table, dest, _ = struct.unpack_from('<7I', apv, record)
        forms = [mapping.get(i, -1) for i in (0, 1)]
        if not vertices or normals or any(not 0 <= form < count for form in forms):
            raise ValueError('Unexpected Disc 2 eyelid binding')
        obj, = struct.unpack_from('<I', model, 40+4*self.obj)
        if struct.unpack_from('<II', model, obj+4) != (0, 4):
            raise ValueError('Unsupported Disc 2 eyelid stream')
        total, self.start = struct.unpack_from('<2I', model, obj+32)
        sources = [struct.unpack_from('<I', apv, table+8*form)[0] for form in forms]
        self.shapes = {}
        for i in range(vertices):
            offset, = struct.unpack_from('<I', apv, dest+4*i)
            vertex, remainder = divmod(offset, 32)
            if remainder or vertex >= total or vertex in self.shapes:
                raise ValueError('Invalid Disc 2 eyelid vertex')
            self.shapes[vertex] = tuple(struct.unpack_from('<3f', apv, base+12*i) for base in sources)

    def bake(self, model, weight):
        out = bytearray(model)
        remaining = f32(1.-weight)
        for vertex, (opened, closed) in self.shapes.items():
            xyz = (f32(f32(a*remaining) + f32(b*weight)) for a,b in zip(opened, closed))
            struct.pack_into('<3f', out, self.start+32*vertex, *xyz)
        return out
