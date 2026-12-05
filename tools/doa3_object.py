"""Export a DOA3 disc costume object or assemble the neutral or posed body of a verified Kasumi costume."""
import argparse
from pathlib import Path
from dataclasses import replace
import math
import struct

from doa2u_cloth_lighting import ClothFace, add_colors
from fighting_costumes import catalog_from_iso
from exporter import Document, add_materials, emit_mesh, pack
from model_format import DiffuseMaterial, Mesh, ReflectionTexture
from disc import Disc
from fighting_hair import KasumiHair, read_head_strands, sample_hair
from doa3_skirt import SkirtContact
from playback import mirror
from rig import Rig
from doa3_motion import FighterMotions, opening_motion, pose_matrices, read_clip
from doa3_neck import (neck_record, neutral_neck, joint_records, bind_matrices, bend_joint,
                       copy_joint_seams, normalize_companion)
from joints import inverse_affine, xyz
from model_skeleton import multiply


KASUMI_BODY_COSTUMES = {0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16}


# Separate exterior and lining draws in the retail pelvis object. Indices
# identify authored textures, including the distinct dress colors.
LINED_SKIRTS = {
    'aya00': (3, (55,), 56), 'aya01': (3, (54,), 55),
    'aya03': (3, (12, 51), 11), 'kor09': (3, (38,), 39),
    'kas01': (6, (57, 58), 59), 'kas04': (6, (59, 60), 61), 'kas05': (6, (58, 59), 60),
    'lei00': (2, (19, 20), 48), 'lei01': (2, (17, 18), 46),
    'lei02': (2, (17, 18), 46), 'lei03': (2, (17, 18), 46),
}


# Ultimate already winds the two surfaces in opposite directions. Only the
# pelvis draw needs one-sided materials, including on the alternate hair models.
ULTIMATE_LINED_SKIRTS = {
    **{f'lei{model:02}': (1, (13, 15), 23) for model in (0, 1, 17, 18, 19, 20, 21, 37, 38, 39)},
    'lei04': (1, (11, 13), 16), 'lei24': (1, (11, 13), 16),
    'kor03': (3, (28,), 29),
}


def lined_skirt_mesh(mesh, stem, obj):
    spec = LINED_SKIRTS.get(stem)
    if spec is None or obj != spec[0]:
        return mesh
    _, exterior, lining = spec
    positions = mesh.positions
    def face_normal(a, b, c):
        u = [y-x for x,y in zip(positions[a], positions[b])]
        v = [y-x for x,y in zip(positions[a], positions[c])]
        return (u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0])
    # The same skirt panel has UV seams and can use different diagonals on
    # its two sides. Compare their geometry in the undeformed model.
    outward = {}
    for texture, indices in mesh.subsets:
        if texture in exterior:
            for a,b,c in zip(indices[::3], indices[1::3], indices[2::3]):
                n = face_normal(a,b,c)
                for vertex in (a,b,c):
                    total = outward.setdefault(positions[vertex], [0., 0., 0.])
                    for axis in range(3):
                        total[axis] += n[axis]
    subsets = []
    for texture, indices in mesh.subsets:
        if texture == lining:
            aligned = []
            for a,b,c in zip(indices[::3], indices[1::3], indices[2::3]):
                n = face_normal(a,b,c)
                orientation = sum(sum(x*y for x,y in zip(n, outward.get(positions[v], ())))
                                  for v in (a,b,c))
                aligned.extend((a,c,b) if orientation > 0 else (a,b,c))
            indices = tuple(aligned)
        subsets.append((texture,indices))
    return replace(mesh, subsets=tuple(subsets))


def cull_skirt_backfaces(doc, stem, materials, *, ultimate=False):
    spec = (ULTIMATE_LINED_SKIRTS if ultimate else LINED_SKIRTS).get(stem)
    if spec is None:
        return
    obj, exterior, lining = spec
    nodes = [n for n in doc.json['nodes'] if n.get('name') == f'{stem}_obj_{obj}']
    if not nodes:
        return
    clones = {}
    for texture in (*exterior, lining):
        source = materials[texture]
        clones[source] = len(doc.json['materials'])
        doc.json['materials'].append(dict(doc.json['materials'][source], doubleSided=False))
    for node in nodes:
        for primitive in doc.json['meshes'][node['mesh']]['primitives']:
            source = primitive['material']
            if source in clones:
                primitive['material'] = clones[source]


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


def read_object(model, ordinal, *, base_color_only=False):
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
    zero_normals = set()
    for pos in range(vertex_data, vertex_data+32*vertices, 32):
        x,y,z,nx,ny,nz,u,v = struct.unpack_from('<8f', model, pos)
        if not all(map(math.isfinite,(x,y,z,nx,ny,nz,u,v))):
            raise ValueError("Unsupported vertex data")
        if nx == ny == nz == 0:
            zero_normals.add(len(positions))
        elif abs(math.hypot(nx,ny,nz)-1) > 0.01:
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
        material = texture
        if stages == 3 and base_color_only:
            # Three-stage cloth pass. Only its authored base color is portable
            # in this inspection mode. Validate the two ancillary stage records.
            if (len(record) < 41 or record[28] not in (0, 1) or record[29] != 3
                    or record[30] not in (0x400, 0x1000400)
                    or record[31] >= textures or record[32:34] != (1, 4)
                    or record[34] not in (0x400, 0x1000400)
                    or record[35:39] != (0x888, 0, 5, 1024)):
                raise ValueError("Unsupported three-stage material")
            if record[30] == 0x1000400:
                if record[28] != 0 or record[34] != 0x1000400:
                    raise ValueError("Unsupported reflection texture coordinates")
                material = ReflectionTexture(texture)
        elif stages != 1:
            raise ValueError("Requires a single base color texture")
        if stages == 1 and record[27:31] == (0x888, 0, 5, 0x400):
            # Retail registers a null texture and combines DIFFUSE and CURRENT.
            # +0x24 is the diffuse field passed to the material setter.
            rgba = struct.unpack_from('<4f', model, cursor + 0x24)
            if rgba[3] != 1. or not all(0. <= value <= 1. for value in rgba[:3]):
                raise ValueError("Unsupported diffuse-only material")
            material = DiffuseMaterial(rgba)
        elif texture >= textures:
            raise ValueError("Missing base color texture")
        draw_header = 27 + 4*stages
        draws = record[draw_header]
        first_draw = draw_header+2
        if not draws or words != first_draw+4*draws or record[draw_header+1] != 0:
            raise ValueError("Invalid draw list")
        faces = []
        for j in range(first_draw, words, 4):
            size, start, triangles, mode = record[j:j+4]
            if mode not in (0, 2, 0x900, 0x901) or not triangles or size != 32*(triangles+2) or start != next_index:
                raise ValueError("Unsupported strip or index span")
            if j != first_draw:
                # Subsequent records start at the pair of degenerate connector
                # indices. The first real index is two words farther along.
                if mode == 2:
                    if start+1 >= count or indices[start] != indices[start+1]:
                        raise ValueError("Invalid strip parity connector")
                    start += 1
                if start+2 >= count or indices[start-1] != indices[start] or indices[start+1] != indices[start+2]:
                    raise ValueError("Invalid strip connector")
                start += 2
            next_index = start + triangles + 2
            if next_index > count:
                raise ValueError("Strip outside index buffer")
            faces.extend(strip_faces(indices[start:next_index], positions, normals))
        if faces:
            subsets.append((material, tuple(faces)))
        cursor += words*4
    else:
        raise ValueError("Missing material terminator")
    if next_index != count:
        raise ValueError("Unconsumed index data")
    if not subsets:
        raise ValueError("No drawable triangles")
    if zero_normals:
        # Preserve the native vertices and UV seams. A zero vector cannot be a
        # glTF normal; recover it from a coincident vertex of the same object.
        candidates = {positions[i]: set() for i in zero_normals}
        for i, point in enumerate(positions):
            if point in candidates and i not in zero_normals:
                candidates[point].add(normals[i])
        surface = {}
        for _, faces in subsets:
            for j in range(0, len(faces), 3):
                a, b, c = faces[j:j+3]
                affected = zero_normals.intersection((a, b, c))
                if not affected:
                    continue
                ab = [v-u for u,v in zip(positions[a],positions[b])]
                ac = [v-u for u,v in zip(positions[a],positions[c])]
                # The exporter emits the opposite winding. Accumulating
                # these area vectors weights the neighboring visible faces.
                for vertex in affected:
                    direction = surface.setdefault(vertex, [0., 0., 0.])
                    for axis in range(3):
                        j1, j2 = (axis+1)%3, (axis+2)%3
                        direction[axis] += ac[j1]*ab[j2] - ac[j2]*ab[j1]
        for i in zero_normals:
            options = candidates[positions[i]]
            if i not in surface:
                raise ValueError("Unresolved zero normal")
            if not options:
                raise ValueError("Missing coincident normal on visible triangle")
            if len(options) == 1:
                normals[i], = options
                continue
            ranked = sorted((sum(a*b for a,b in zip(n, surface[i])), n) for n in options)
            if ranked[-1][0] <= ranked[-2][0]:
                raise ValueError("Ambiguous normal at collapsed triangle")
            normals[i] = ranked[-1][1]
    return Mesh(tuple(positions),tuple(normals),tuple(uvs),(),tuple(subsets))


def add_object(doc, stem, ordinal, materials, mesh, *, position_overrides=None, normal_overrides=None, preserve_collapsed=False, cloth_world=None):
    positions = mesh.positions
    if position_overrides:
        positions = list(positions)
        for index, point in position_overrides.items():
            if not 0 <= index < len(positions):
                raise ValueError('Invalid secondary vertex index')
            positions[index] = point
    normals = mesh.normals
    if normal_overrides:
        normals = list(normals)
        for index, value in normal_overrides.items():
            normals[index] = value
    collapsed = {v for v, n in (normal_overrides or {}).items() if preserve_collapsed and n == (0., 0., 0.)}
    if collapsed:
        for material, indices in mesh.subsets:
            if isinstance(material, ClothFace):
                if cloth_world is None or tuple(indices) != material.vertices:
                    raise ValueError('Missing transform or unexpected corners for cloth lighting')
                continue
            for a, b, c in zip(indices[::3], indices[1::3], indices[2::3]):
                if collapsed.isdisjoint((a, b, c)):
                    continue
                u = tuple(x-y for x, y in zip(positions[b], positions[a]))
                v = tuple(x-y for x, y in zip(positions[c], positions[a]))
                if any(u[i]*v[j] != u[j]*v[i] for i,j in ((1,2), (2,0), (0,1))):
                    raise ValueError('Zero cloth normal on a nondegenerate triangle')
        # glTF requires a unit base NORMAL. A fixed morph records the native zero
        # on collapsed triangles and the separately vertex-lit Disc 2 faces.
        for v in collapsed:
            normals[v] = (0., 1., 0.)
    attrs = dict(POSITION=doc.accessor(positions, 'VEC3', target=34962, bounds=True),
                 NORMAL=doc.accessor(normals, 'VEC3', target=34962),
                 TEXCOORD_0=doc.accessor(mesh.uvs, 'VEC2', target=34962))
    emit_mesh(doc, stem, ordinal, mesh, attrs, materials)
    if cloth_world is not None:
        for prim, (material, indices) in zip(doc.json['meshes'][-1]['primitives'], mesh.subsets, strict=True):
            if isinstance(material, ClothFace):
                samples = [(v, (0., 0., 0.) if v in collapsed else xyz(cloth_world, normals[v])) for v in indices]
                add_colors(doc, prim, len(normals), samples)
    if collapsed:
        delta = [(0., -1., 0.) if v in collapsed else (0., 0., 0.) for v in range(len(normals))]
        target = doc.accessor(delta, 'VEC3', target=34962)
        output = doc.json['meshes'][-1]
        output['weights'] = [1.]
        for prim in output['primitives']:
            prim['targets'] = [dict(NORMAL=target)]
    return doc.json['nodes'][-1]


def object_glb(model, stem, ordinal):
    doc = Document()
    del doc.json['skins']
    materials = {}
    add_object(doc, stem, ordinal, materials, read_object(model, ordinal))
    add_materials(doc, stem, model, materials)
    return pack(doc)


def rigid_draws(companion):
    """Read the FE rigid parts, optional FD eyes and optional FB wrists."""
    if len(companion) < 20:
        raise ValueError("Truncated DOA3 CAT header")
    version, base, end = struct.unpack_from('<3I', companion)
    if version != 1 or not 20 <= base < end <= len(companion):
        raise ValueError("Invalid DOA3 CAT main section")
    if base+4 > end:
        raise ValueError("Missing CAT descriptor table")
    cursor = base+4
    sections = {}
    while cursor+4 <= end:
        kind, = struct.unpack_from('<I', companion, cursor)
        if kind == 0:
            break
        if cursor+8 > end or kind in sections:
            raise ValueError("Invalid CAT descriptor")
        relative, = struct.unpack_from('<I', companion, cursor+4)
        sections[kind] = base+relative
        cursor += 8
    else:
        raise ValueError("Unterminated CAT descriptor table")
    start = sections.get(1)
    # Tag 3 can relocate to the section base; the primary draw list is tag 1.
    if start is None or any(not cursor+4 <= pos < end for kind, pos in sections.items()
                            if (kind, pos) != (3, base)):
        raise ValueError("Missing or invalid CAT draw section")
    stop = min((pos for pos in sections.values() if pos > start), default=end)
    script = companion[start:stop]
    if len(script) < 20 or script[0] != 0xfe or max(script[1:16]) >= 0xe0:
        raise ValueError("Unsupported rigid-part group")
    draws = list(enumerate(script[1:16]))
    cursor = 16
    if script[cursor] == 0xfd:
        if max(script[cursor+1:cursor+3]) >= 0xe0 or script[cursor+3] < 0xe0:
            raise ValueError("Unsupported DOA3 eye group")
        draws.extend(zip((15, 16), script[cursor+1:cursor+3]))
        cursor += 3
    elif script[cursor] != 0xfb or script[cursor+3] != 0xf9:
        raise ValueError("Unsupported rigid-part or eye group")
    if script[cursor] == 0xfb:
        if (cursor+3 >= len(script) or max(script[cursor+1:cursor+3]) >= 0xe0
                or script[cursor+3] < 0xe0):
            raise ValueError("Unsupported DOA3 forearm draw group")
        draws.extend(zip((19, 20), script[cursor+1:cursor+3]))
    return draws


def hair_layer_draws(companion):
    """Select normal-view type-3 draws attached directly to the head bone."""
    start, end = struct.unpack_from('<2I', companion, 8)
    section = memoryview(companion)[start:end]
    result = []
    for at in range(0, len(section)-7, 8):
        kind, record = struct.unpack_from('<2I', section, at)
        if kind == 255:
            return result
        if kind != 3:
            continue
        obj, mode, bone = struct.unpack_from('<HBB', section, record)
        if mode == 2 and bone == 1:
            if (any(struct.unpack_from('<3f', section, record+4))
                    or any(struct.unpack_from('<3H', section, record+20)) or (bone, obj) in result):
                raise ValueError("Unsupported head layer transform or repeated draw")
            result.append((bone, obj))
    raise ValueError("Missing end of secondary directory")


def accessory_records(companion, *, disc2_layers=False):
    """Return bone-attached draws in CAT order, including repeated submissions."""
    start, end = struct.unpack_from('<2I', companion, 8)
    section = memoryview(companion)[start:end]
    result = []
    transforms = {}
    for at in range(0, len(section)-7, 8):
        kind, record = struct.unpack_from('<2I', section, at)
        if kind == 255:
            return result
        if kind != 3:
            continue
        obj, mode, bone = struct.unpack_from('<HBB', section, record)
        if mode != 1 and not (disc2_layers and mode == 2):
            continue
        transform = bone, struct.unpack_from('<3f', section, record+4)
        if bone >= 17 or any(struct.unpack_from('<3H', section, record+20)):
            raise ValueError('Unsupported accessory transform')
        if obj in transforms and (mode != 2 or transform != transforms[obj]):
            raise ValueError('Conflicting accessory draws')
        transforms[obj] = transform
        result.append((obj, transform))
    raise ValueError("Missing end of secondary directory")


def accessory_draws(companion):
    return dict(accessory_records(companion))


def rigid_objects(companion):
    return tuple(obj for bone, obj in rigid_draws(companion) if bone < 17)


def upper_objects(companion):
    parts = rigid_objects(companion)
    return parts[0], parts[1], *parts[15:17]


def upper_glb(model, stem, companion, exe, select, *, torso):
    torso_id, head_id, *eyes = upper_objects(companion)
    table = exe.word(exe.pos(0x2dc578 + select*4))
    doc = Document()
    del doc.json['skins']
    materials = {}
    root = doc.json['nodes'][0]

    def attach(part, slot, parent):
        node = add_object(doc, stem, part, materials, read_object(model, part))
        offset = exe.pos(table + 16*slot)
        x, y, z = struct.unpack_from('<3f', exe.data, offset)
        if not all(map(math.isfinite, (x, y, z))):
            raise ValueError("Invalid rig offset")
        node['translation'] = [x, y, -z]
        parent.setdefault('children', []).append(root['children'].pop())
        return node

    if torso:
        chest = add_object(doc, stem, torso_id, materials, read_object(model, torso_id, base_color_only=True))
        head = attach(head_id, 1, chest)
        joint, frames, targets = neck_record(companion)
        neck = neutral_neck(read_object(model, joint), frames, targets, head['translation'])
        add_object(doc, stem, joint, materials, neck)
        head.setdefault('children', []).append(root['children'].pop())
    else:
        head = add_object(doc, stem, head_id, materials, read_object(model, head_id))
    for slot, eye in enumerate(eyes, 15):
        attach(eye, slot, head)
    add_materials(doc, stem, model, materials)
    return pack(doc)


def uses_wrist_matrices(parts, joints):
    # Some costumes have wrist joints even though the FB rigid parts are absent.
    return any(slot in (19, 20) for slot, _ in parts) or any(
        a in (19, 20) or b in (19, 20) for a, b in joints)


def body_glb(model, stem, companion, exe, select, pose=None, *, hair_positions=None, hair_objects=None, hair_matrices=None, hair_normals=None, cloth_surface=None, body_objects=(), cloth_surfaces=None, authored_meshes=None):
    surfaces = dict(cloth_surfaces or {})
    if cloth_surface:
        obj, cloth_positions, cloth_normals = cloth_surface
        surfaces[obj] = cloth_positions, cloth_normals
    parts = rigid_draws(companion)
    strand_start = len(parts)
    animated_hair = hair_objects is not None
    if hair_objects is None:
        hair_objects = {parts[1][1]: hair_positions}
    draw_offsets = {}
    if select == 5 or animated_hair:
        if body_objects:
            layers = KasumiHair(model, companion, ultimate=False, body_objects=body_objects).direct_parts
        else:
            layers = ((s.parent, obj, s.root) for s in read_head_strands(model, companion, False)
                      for obj in s.draw_objects)
        for parent, obj, offset in layers:
            parts.append((parent, obj))
            draw_offsets[obj] = offset
        parts.extend(hair_layer_draws(companion))
    for obj, (bone, offset) in accessory_draws(companion).items():
        parts.append((bone, obj))
        draw_offsets[obj] = offset
    seam_sources = {}
    records = joint_records(companion, seam_sources=seam_sources)
    table = exe.word(exe.pos(0x2dc578 + select*4))
    offsets = [struct.unpack_from('<3f', exe.data, exe.pos(table + 16*i)) for i in range(17)]
    if not all(math.isfinite(v) for offset in offsets for v in offset):
        raise ValueError("Invalid body rig offset")
    wrists = uses_wrist_matrices(parts, records)
    if wrists and pose is None:
        raise ValueError("A motion sample is required for DOA3 wrist twists")
    worlds = bind_matrices(offsets, records) if pose is None else pose_matrices(exe, offsets, pose, wrists=wrists)
    skirt = SkirtContact.for_costume(model, companion, parts, read_object, select, stem)
    if skirt is not None:
        points = skirt.points(worlds)
        hair_objects = dict(hair_objects)
        hair_objects[skirt.obj] = {v: mirror(points[key]) for v,key in skirt.copies.items()}
    doc = Document()
    del doc.json['skins']
    materials = {}
    nodes = {}
    rigid = {}
    for index, (slot, ordinal) in enumerate(parts):
        mesh = read_object(model, ordinal, base_color_only=True)
        if authored_meshes and ordinal in authored_meshes:
            # LNK writes positions into an existing vertex buffer. Its strip
            # indices, winding and authored shading stay fixed as the body moves.
            rest = authored_meshes[ordinal]
            mesh = replace(mesh, subsets=rest.subsets, normals=rest.normals)
        mesh = lined_skirt_mesh(mesh, stem, ordinal)
        rigid[ordinal] = mesh
        positions = hair_objects.get(ordinal)
        normals = hair_normals.get(ordinal) if hair_normals else None
        if ordinal in surfaces:
            # Strip winding and seam copies come from the authored mesh. Apply
            # the cloth after decoding the strip, as the retail draw does.
            cloth_positions, cloth_normals = surfaces[ordinal]
            positions = dict(positions or {})
            positions.update((v, mirror(p)) for v, p in cloth_positions.items())
            normals = dict(normals or {})
            normals.update((v, mirror(n)) for v, n in cloth_normals.items())
        node = add_object(doc, stem, ordinal, materials, mesh, position_overrides=positions, normal_overrides=normals,
                          preserve_collapsed=ordinal in surfaces)
        # Native row-vector matrices flatten in the same order as glTF's
        # column-major transpose. Reflect both the local and world Z axes.
        world = worlds[slot]
        if hair_matrices and index - strand_start in hair_matrices:
            world = hair_matrices[index - strand_start]
        elif ordinal in draw_offsets:
            world = list(world)
            world[12:15] = xyz(world, draw_offsets[ordinal], True)
        node['matrix'] = [(-v if (i//4 == 2) != (i%4 == 2) else v) for i,v in enumerate(world)]
        if ordinal not in draw_offsets:
            nodes[slot] = node
    for (a, b), (ordinal, values, targets) in records.items():
        relative = multiply(worlds[b], inverse_affine(worlds[a]))
        mesh = read_object(model, ordinal, base_color_only=True)
        if (a, b) in seam_sources:
            mesh = copy_joint_seams(mesh, seam_sources[a, b], rigid, relative)
        mesh = bend_joint(mesh, values, targets, relative)
        add_object(doc, stem, ordinal, materials, mesh)
        nodes[a].setdefault('children', []).append(doc.json['nodes'][0]['children'].pop())
    add_materials(doc, stem, model, materials)
    cull_skirt_backfaces(doc, stem, materials)
    return pack(doc)


def body_clip(disc, members, motion, action, tick):
    def actor_file(index, expected):
        entry = members.get(index)
        if not entry or entry['name'].lower() != expected:
            raise ValueError(f"Missing Kasumi archive member {expected}")
        return disc.read(entry['offset'], entry['size'])

    if tick < 0:
        raise ValueError("Negative pose time")
    start = 0
    if action is not None:
        motion, start = opening_motion(actor_file(310, 'kasumi.bin'), action, include_common=True)
    if motion >= FighterMotions.COMMON_BASE:
        clip = read_clip(actor_file(0, 'comon.mot'), motion - FighterMotions.COMMON_BASE)
    else:
        clip = read_clip(actor_file(311, 'kasumi.mot'), motion)
    return clip, start + tick


def export(path, select, row, column, ordinal, destination, *, head=False, bust=False, body=False, motion=None, action=None, tick=0, hair=False):
    if hair and motion is None and action is None:
        raise ValueError("Hair sampling requires a motion or action")
    edition, records, archives = catalog_from_iso(path)
    if edition != 'DOA3 Japan 3.1':
        raise ValueError('The object layout requires DOA3 Japan 3.1')
    variants = (v for entry in records if entry['select'] == select for v in entry['variants'])
    variant = next((v for v in variants if (v['row'],v['column']) == (row,column)), None)
    if variant is None:
        raise ValueError('Unknown costume row/column')
    members = archives[variant['archive']]
    with path.open('rb') as f:
        disc = Disc(f.fileno())
        xpr = members[variant['xpr']]
        model = disc.read(xpr['offset'], xpr['size'])
        posed = motion is not None or action is not None
        if head or bust or body or posed:
            allowed = KASUMI_BODY_COSTUMES if body or posed else {0}
            if select != 5 or variant['costume'] not in allowed:
                raise ValueError("This costume is not supported by the selected assembly")
            cat = members[variant['cat']]
            companion = normalize_companion(disc.read(cat['offset'], cat['size']))
            exe = Rig(disc.read(*disc.root[b'default.xbe']))
            if body or posed:
                pose = hair_positions = None
                if posed:
                    clip, frame = body_clip(disc, members, motion, action, tick)
                    pose = clip.sample(frame)
                    if hair:
                        hair_positions = sample_hair(model, companion, exe, clip, frame, ultimate=False, all_objects=True)
                glb = body_glb(model, variant['stem'], companion, exe, select, pose, hair_objects=hair_positions)
            else:
                glb = upper_glb(model, variant['stem'], companion, exe, select, torso=bust)
        else:
            glb = object_glb(model, variant['stem'], ordinal)
    destination.write_bytes(glb)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--select', type=int, default=5)
    parser.add_argument('--row', type=int, default=0)
    parser.add_argument('--column', type=int, default=2)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--object', type=int, default=5)
    mode.add_argument('--head', action='store_true', help="Assemble Kasumi's neutral head and eyes")
    mode.add_argument('--bust', action='store_true', help="Include the upper torso with base-color cloth")
    mode.add_argument('--body', action='store_true', help="Assemble the neutral rigid body and CAT joints")
    mode.add_argument('--motion', type=int, help="Pose the body using a Kasumi MOT slot")
    mode.add_argument('--action', type=int, help="Pose the opening clip of a Kasumi action")
    parser.add_argument('--tick', type=int, help="Ticks since the selected motion or action opening")
    parser.add_argument('--hair', action='store_true', help='Bake the head strands at the selected motion or action frame')
    args = parser.parse_args()
    if args.hair and args.motion is None and args.action is None:
        parser.error('--hair requires --motion or --action')
    if args.tick is not None and args.motion is None and args.action is None:
        parser.error('--tick requires --motion or --action')
    export(args.iso,args.select,args.row,args.column,args.object,args.output, head=args.head, bust=args.bust, body=args.body, motion=args.motion, action=args.action, tick=args.tick or 0, hair=args.hair)
