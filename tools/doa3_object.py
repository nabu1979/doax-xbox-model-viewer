"""Export one local-space, single-stage DOA3 mesh from a registered disc costume."""
import argparse
from pathlib import Path
import math
import struct

from fighting_costumes import catalog_from_iso
from exporter import Document, add_materials, emit_mesh, pack
from model_format import Mesh
from disc import Disc


def strip_faces(strip, positions, normals):
    # Xbox strips occur in both winding orders in a single material.
    # Orient the strip using the authored normals. emit_mesh reverses each
    # triangle once more for the mirrored Z axis used by the GLB writer.
    faces = []
    alignment = 0.0
    for i in range(len(strip) - 2):
        a, b, c = strip[i:i+3]
        if a == b or a == c or b == c:
            continue
        if i % 2:
            a, b = b, a
        faces.append((a, b, c))
        ab = tuple(v-u for u, v in zip(positions[a], positions[b]))
        ac = tuple(v-u for u, v in zip(positions[a], positions[c]))
        for axis in range(3):
            j, k = (axis+1) % 3, (axis+2) % 3
            alignment += (ab[j]*ac[k] - ab[k]*ac[j]) * sum(normals[v][axis] for v in (a, b, c))
    return [v for a, b, c in faces for v in ((b, a, c) if alignment > 0 else (a, b, c))]


def read_object(model, ordinal):
    if len(model) < 40 or model[:4] != b'XPR0' or model[20:24] != b'MDL\0':
        raise ValueError("Missing DOA3 model header")
    total, header = struct.unpack_from('<II', model, 4)
    objects, textures = struct.unpack_from('<II', model, 24)
    if not (40 + 4*objects <= header <= total == len(model)) or not 0 <= ordinal < objects:
        raise ValueError("Invalid model size or object ordinal")
    obj, = struct.unpack_from('<I', model, 40 + 4*ordinal)
    if obj+96 > header or model[obj:obj+4] != b'OBJ\0':
        raise ValueError("Invalid object header")
    if any(struct.unpack_from('<2I', model, obj+4)) or any(struct.unpack_from('<12I', model, obj+32)):
        raise ValueError("Unsupported vertex layout")
    vertices, vertex_data, count, index_data = struct.unpack_from('<4I', model, obj+16)
    if not (0 < vertices <= 65536 and header <= vertex_data <= total-32*vertices and
            obj+104 <= index_data <= header-2*count):
        raise ValueError("Invalid vertex or index buffer")
    positions, normals, uvs = [], [], []
    for pos in range(vertex_data, vertex_data+32*vertices, 32):
        x,y,z,nx,ny,nz,u,v = struct.unpack_from('<8f', model, pos)
        if not all(map(math.isfinite,(x,y,z,nx,ny,nz,u,v))) or abs(math.hypot(nx,ny,nz)-1) > 0.01:
            raise ValueError("Unsupported vertex data")
        positions.append((x,y,-z))
        normals.append((nx,ny,-nz))
        uvs.append((u,v))
    indices = struct.unpack_from(f'<{count}H', model, index_data)
    if not indices or max(indices) >= vertices:
        raise ValueError("Invalid vertex index")
    cursor = obj+96
    subsets = []
    next_index = 0
    while cursor + 8 <= index_data:
        tag, words = struct.unpack_from('<II', model, cursor)
        if tag == 0:
            if words != 0x12345678 or cursor+8 != index_data:
                raise ValueError("Unexpected end of material records")
            break
        if tag != 0x80000000 or words < 33 or cursor + words*4 > index_data:
            raise ValueError("Unsupported material record")
        record = struct.unpack_from(f'<{words}I', model, cursor)
        stages, texture = record[26:28]
        if stages != 1 or texture >= textures:
            raise ValueError("Requires a single base color texture")
        draws = record[31]
        if not draws or words != 33+4*draws or record[32] != 0:
            raise ValueError("Invalid draw list")
        faces = []
        for j in range(33, words, 4):
            size, start, triangles, mode = record[j:j+4]
            if mode != 0 or not triangles or size != 32*(triangles+2) or start != next_index:
                raise ValueError("Unsupported strip or index span")
            if j != 33:
                # Subsequent records start at the pair of degenerate connector
                # indices. The first real index is two words farther along.
                if start+2 >= count or indices[start-1] != indices[start] or indices[start+1] != indices[start+2]:
                    raise ValueError("Invalid strip connector")
                start += 2
            next_index = start + triangles + 2
            if next_index > count:
                raise ValueError("Strip outside index buffer")
            faces.extend(strip_faces(indices[start:next_index], positions, normals))
        if faces:
            subsets.append((texture, tuple(faces)))
        cursor += words*4
    else:
        raise ValueError("Missing material terminator")
    if next_index != count:
        raise ValueError("Unconsumed index data")
    if not subsets:
        raise ValueError("No drawable triangles")
    return Mesh(tuple(positions),tuple(normals),tuple(uvs),(),tuple(subsets))


def object_glb(model, stem, ordinal):
    mesh = read_object(model, ordinal)
    doc = Document()
    del doc.json['skins']
    attrs = dict(POSITION=doc.accessor(mesh.positions,'VEC3',target=34962,bounds=True),
                 NORMAL=doc.accessor(mesh.normals,'VEC3',target=34962),
                 TEXCOORD_0=doc.accessor(mesh.uvs,'VEC2',target=34962))
    materials = {}
    emit_mesh(doc, stem, ordinal, mesh, attrs, materials)
    add_materials(doc, stem, model, materials)
    return pack(doc)


def export(path, select, row, column, ordinal, destination):
    edition, records, archives = catalog_from_iso(path)
    if edition != 'DOA3 Japan 3.1':
        raise ValueError('The object layout requires DOA3 Japan 3.1')
    variants = (v for entry in records if entry['select'] == select for v in entry['variants'])
    variant = next((v for v in variants if (v['row'],v['column']) == (row,column)), None)
    if variant is None:
        raise ValueError('Unknown costume row/column')
    member = archives[variant['archive']][variant['xpr']]
    with path.open('rb') as f:
        model = Disc(f.fileno()).read(member['offset'], member['size'])
    destination.write_bytes(object_glb(model, variant['stem'], ordinal))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--select', type=int, default=5)
    parser.add_argument('--row', type=int, default=0)
    parser.add_argument('--column', type=int, default=2)
    parser.add_argument('--object', type=int, default=5)
    args = parser.parse_args()
    export(args.iso,args.select,args.row,args.column,args.object,args.output)
