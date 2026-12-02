"""Inspect the type-1 head chains in the two verified kas00 companions."""
import math
import struct

from doa3_object import read_object
from model_format import read_mesh
from model_skeleton import f32


def copy_vertices(section, position, copies, links, vertex_count):
    vertices = set()
    for _ in range(links):
        while True:
            point = struct.unpack_from('<3f', section, position)
            position += 16
            if point[0] == 999.:
                break
            if not all(map(math.isfinite, point)):
                raise ValueError('Non-finite strand coordinate')
            while True:
                dest, = struct.unpack_from('<I', section, copies)
                copies += 4
                if dest == 0xffffffff:
                    break
                vertex, remainder = divmod(dest & ~1, 32)
                if remainder or vertex >= vertex_count:
                    raise ValueError('Strand copy outside the rigid vertex stream')
                vertices.add(vertex)
                if not dest & 1:
                    break
    return vertices


def head_strands(model, cat, ultimate, face_regions):
    head = 1 if ultimate else 5
    start, end = struct.unpack_from('<2I', cat, 8)
    section = memoryview(cat)[start:end]
    primary, sibling = set(), set()
    records = links = 0
    for offset in range(0, len(section), 8):
        kind, record = struct.unpack_from('<2I', section, offset)
        if kind == 255:
            break
        if kind != 1:
            continue
        count, parent, flags, mode = struct.unpack_from('<4B', section, record)
        if parent != 1:
            continue
        assert (flags, mode) == (0, 1)
        extra, = struct.unpack_from('<I', section, record+0x60)
        assert extra != 0
        for block, oid, vertices in ((record+0x4c,head,primary), (extra,0,sibling)):
            resource, points, copies = struct.unpack_from('<3I', section, block)
            assert struct.unpack_from('<2H',section,resource) == (0xfffe,oid)
            obj, = struct.unpack_from('<I',model,40+4*oid)
            assert model[obj:obj+4] == b'OBJ\0' and struct.unpack_from('<I',model,obj+4) == (0,)
            size, stream = struct.unpack_from('<2I',model,obj+(32 if ultimate else 16))
            assert 0 < size <= 65536 and stream+32*size <= len(model)
            vertices.update(copy_vertices(section, points, copies, count, size))
        records += 1
        links += count
    else:
        raise ValueError('Missing secondary directory terminator')

    mesh = read_mesh(model,head) if ultimate else read_object(model,head)
    materials = set()
    visible = set()
    for material, indices in mesh.subsets:
        hit = primary.intersection(indices)
        if hit:
            materials.add(material)
            visible.update(hit)
    assert visible == primary
    assert all(primary.isdisjoint(region) for region in face_regions)
    sizes = records, links, len(primary), len(sibling)
    assert sizes == ((13,100,281,281) if ultimate else (16,94,295,295))
    return sizes, sorted(materials)


def ultimate_length(delta):
    # Disc 2's 0x282ef0 refines the reciprocal square root before multiplying by the sum.
    x, y, z = (f32(component*component) for component in delta)
    squared = f32(f32(z+y)+x)
    if squared == 0.:
        return 0.
    inv = f32(1/f32(math.sqrt(squared)))
    estimate = f32(squared*inv)
    estimate = f32(estimate*inv)
    estimate = f32(estimate*inv)
    improved = f32(f32(inv*1.5)-f32(estimate*.5))
    return f32(squared*improved)


def project_contact(kind, args, point, *, ultimate):
    """Project a kas00 hair endpoint in bone space. Return the native contact flag too."""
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
        if args[0] != 1.:
            raise ValueError('Only the kas00 Y-axis capsules are verified')
        center = [args[1], max(args[4], min(args[5], point[1])), args[2]]
        radius = args[3]
    elif kind == 4 and ultimate:
        radii = args[3:6]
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
        distance = ultimate_length(delta)
        if distance >= radius:
            return point, False
        scale = f32(f32(radius-distance)/distance) if distance else 1.
        return tuple(f32(v+f32(d*scale)) for v,d in zip(point,delta)), True
    # The DOA3 x87 handlers keep Z in ST and spill X, Y and the length to float32.
    delta[0], delta[1] = f32(delta[0]), f32(delta[1])
    distance = f32(math.hypot(*delta))
    if distance >= radius:
        return point, False
    if distance == 0.:
        return point, True
    scale = (radius-distance)/distance
    return tuple(v+d*scale for v,d in zip(point,delta)), True
