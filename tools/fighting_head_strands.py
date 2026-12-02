"""Inspect the type-1 head chains in the two verified kas00 companions."""
import struct

from doa3_object import read_object
from model_format import read_mesh
from fighting_hair import strand_vertices


def copy_vertices(section, position, copies, links, vertex_count):
    return {v for ring in strand_vertices(section, position, copies, links, vertex_count) for v in ring}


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
