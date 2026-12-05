# SPDX-License-Identifier: GPL-3.0-or-later
"""Model geometry and draw-palette readers. Executable rig tables stay private."""
from dataclasses import dataclass
import math

from model_animation import unpack


@dataclass(frozen=True)
class Mesh:
    positions: tuple
    normals: tuple
    uvs: tuple
    weights: tuple
    subsets: tuple
    streams: tuple = ()


@dataclass(frozen=True)
class DiffuseMaterial:
    rgba: tuple


@dataclass(frozen=True)
class ReflectionTexture:
    texture: int


@dataclass(frozen=True)
class UvOverlay:
    base: int
    overlay: int


def read_mesh(data, index, *, ultimate=False):
    if data[20:24] != b'MDL\0':
        raise ValueError('Missing model user record')
    count, textures = unpack(data, 24, 'II')
    if not 0 <= index < count:
        raise ValueError('Object ordinal outside model')
    offset = unpack(data, 40 + index * 4, 'I')[0]
    if data[offset:offset + 4] != b'OBJ\0':
        raise ValueError('Missing object record')
    weights, blocks = unpack(data, offset + 4, 'II')
    if weights > 3 or blocks != 4:
        raise ValueError('Unsupported vertex layout')
    # The declaration selects one of four vertex/index pairs in this object.
    # 0x20028 supplies two UV sets; portable base color uses UV0.
    positions, normals, uvs, influences, subsets = [], [], [], [], []
    streams = {}
    layouts = []
    cursor = offset + 32 + blocks * 32
    while True:
        tag = unpack(data, cursor, 'I')[0]
        if tag == 0:
            break
        size = unpack(data, cursor + 4, 'I')[0]
        stages = unpack(data, cursor + 100, 'I')[0]
        kind = tag & 7
        if ultimate and (size, stages, kind) == (128, 0, 0):
            # The Disc 2 renderer supplies the diffuse material at +0x20
            # and disables the unused texture stages.
            rgba = unpack(data, cursor + 32, '4f')
            if rgba[3] != 1. or not all(0. <= channel <= 1. for channel in rgba):
                raise ValueError('Unsupported untextured diffuse color')
            material = DiffuseMaterial(tuple(rgba))
        elif ultimate and (size, stages, kind) == (192, 4, 0):
            first, repeated, overlay, last = [unpack(data, cursor+112+16*i, '4I') for i in range(4)]
            if (first[0] >= textures or overlay[0] >= textures or first[1:] != (0, 3, 0x400)
                    or repeated != (first[0], 0, 4, 0x400) or overlay[1:] != (0, 4, 0x400)
                    or last != (0x888, 0, 5, 0) or unpack(data, cursor+32, '4f') != (1.,)*4):
                raise ValueError('Unsupported four-stage UV overlay')
            material = UvOverlay(first[0], overlay[0])
        else:
            if kind == 2:
                # Disc 2 sends this class through the direct draw path (0x288bb2).
                if not ultimate or (size, stages) != (144, 1) or unpack(data, cursor+116, '3I') != (0, 0, 0x400):
                    raise ValueError('Unsupported direct-draw material')
            elif kind not in (0, 1, 3, 4, 5):
                raise ValueError('Unsupported material command')
            if (size, stages) not in ((144, 1), (176, 3)):
                raise ValueError('Unsupported material command')
            texture = unpack(data, cursor + 112, 'I')[0]
            if texture >= textures:
                raise ValueError('Invalid base color texture')
            material = texture
            if stages == 3:
                reflection, special = (unpack(data, cursor+i, 'I')[0] for i in (128,144))
                if reflection >= textures or special != 0x888:
                    raise ValueError('Unsupported layered material')
                material = (texture, reflection)
        declaration, start, triangles, topology = unpack(data, cursor + size - 16, '4I')
        if declaration not in (32, 0x20028) or topology not in (0, 2):
            raise ValueError('Unsupported subset vertex declaration or topology')
        if declaration not in streams:
            stream = 0 if declaration == 32 else 1
            vertices, vertex_data, indices, index_data = unpack(data, offset + 32 + 32*stream, '4I')
            stride = (declaration & 0xffff) + 4 * weights
            if not vertices or vertex_data + vertices * stride > len(data):
                raise ValueError('Invalid vertex span')
            all_indices = unpack(data, index_data, f'{indices}H')
            if any(i >= vertices for i in all_indices):
                raise ValueError('Vertex index outside buffer')
            layouts.append((len(positions), vertex_data, stride, vertices))
            streams[declaration] = (len(positions), all_indices)
            for i in range(vertices):
                values = unpack(data, vertex_data+i*stride, f'{8+weights}f')
                if not all(math.isfinite(v) for v in values):
                    raise ValueError('Nonfinite vertex')
                w = values[3:3+weights]
                remainder = 1-sum(w)
                # A small subset of original costume weights overshoots one.
                # Project these onto nonnegative weights for glTF skinning.
                if min((*w,remainder)) < -0.0055 or max((*w,remainder)) > 1.0055:
                    raise ValueError('Invalid skin weights')
                if min((*w,remainder)) < 0:
                    positive = tuple(max(0.,v) for v in (*w,remainder))
                    row = tuple(v/sum(positive) for v in positive)
                else:
                    row = (*w,remainder)
                positions.append(values[:3])
                normals.append(values[3+weights:6+weights])
                uvs.append(values[-2:])
                influences.append((*row, *(0.0 for _ in range(3-weights))))
        base_vertex, all_indices = streams[declaration]
        if start + triangles + 2 > len(all_indices):
            raise ValueError('Invalid subset index span')
        strip = all_indices[start:start+triangles+2]
        faces = []
        for i in range(len(strip)-2):
            a, b, c = strip[i:i+3]
            if i & 1:
                a, b = b, a
            if len({a,b,c}) == 3:
                faces.extend((base_vertex+a,base_vertex+b,base_vertex+c))
        if faces:
            subsets.append((material,tuple(faces)))
        cursor += size
    if not subsets:
        raise ValueError('Object has no triangles')
    # Some costume meshes contain zero normals. Recover the local surface
    # direction from incident triangles, including duplicated seam positions.
    missing = [i for i,v in enumerate(normals) if math.hypot(*v) < 1e-8]
    if missing:
        needed = {positions[i] for i in missing}
        sums = {p: [0.,0.,0.] for p in needed}
        for _, indices in subsets:
            for a,b,c in zip(indices[::3], indices[1::3], indices[2::3]):
                targets = {positions[i] for i in (a,b,c)} & needed
                if targets:
                    u = [x-y for x,y in zip(positions[b],positions[a])]
                    v = [x-y for x,y in zip(positions[c],positions[a])]
                    area = [u[(k+1)%3]*v[(k+2)%3]-u[(k+2)%3]*v[(k+1)%3] for k in range(3)]
                    for target in targets:
                        for k in range(3):
                            sums[target][k] += area[k]
        valid = [i for i,n in enumerate(normals) if math.hypot(*n)>1e-8]
        for i in missing:
            nearest = min(valid,key=lambda j: math.dist(positions[i],positions[j]))
            normal = sums[positions[i]]
            length = math.hypot(*normal)
            if length < 1e-12:
                normals[i] = normals[nearest]
            else:
                sign = -1 if sum(x*y for x,y in zip(normal,normals[nearest])) < 0 else 1
                normals[i] = tuple(sign*x/length for x in normal)
    return Mesh(tuple(positions), tuple(normals), tuple(uvs),
                tuple(influences), tuple(subsets), tuple(layouts))


def companion_header(data):
    header = list(unpack(data, 0, '5I'))
    salt = ((header[0] // 43) * 2537) // 67
    for i in range(1, 5):
        header[i] = (header[i] - salt) & 0xffffffff
        salt = salt * 59 // 67
    return header


def companion_draws(data, variant=0):
    """Read the primary companion draw list; return draws and ignored opcodes.

    Secondary geometry and material mutations are reported, not simulated.
    Offsets are relative to the first companion section after header decoding.
    """
    header = companion_header(data)
    base = header[1]
    if not 20 <= base < len(data):
        raise ValueError('Invalid companion section')
    cursor, scripts = base, []
    while True:
        kind, relative = unpack(data, cursor, 'II')
        if not kind:
            break
        if kind == 1:
            sub = base + relative
            while True:
                pass_id, script = unpack(data, sub, 'II')
                if not pass_id:
                    break
                scripts.append(base + script)
                sub += 8
        cursor += 8
    if not scripts:
        raise ValueError('Missing primary draw scripts')
    draws, ignored = [], set()
    sizes = {1: 2, 2: 2, 3: 6, 4: 6, 5: 2, 6: 2, 7: 6,
             8: 0, 9: 0, 10: 1, 11: 0, 12: 2, 13: 2}
    for cursor in scripts:
        enabled = True
        while True:
            op = unpack(data, cursor, 'B')[0]
            cursor += 1
            if not op:
                break
            if op not in sizes:
                raise ValueError(f'Unknown draw opcode {op}')
            args = unpack(data, cursor, f'{sizes[op]}B')
            cursor += sizes[op]
            if op == 10:
                enabled = args[0] == variant
            elif op == 11:
                enabled = True
            elif enabled and op in (1, 2, 3, 4):
                selector, obj = args[:2]
                flags = int.from_bytes(bytes(args[2:]), 'little') if op in (3, 4) else 0
                if op in (2, 4):
                    draws.append({'object': obj, 'palette': selector, 'flags': flags | 1})
                else:
                    bone = selector if selector < 128 else selector - 104
                    draws.append({'object': obj, 'bone': bone, 'flags': flags})
            elif enabled and op not in (8, 9):
                ignored.add(op)
    return draws, sorted(ignored)


def palette_operations(record, used_count=None):
    """Decode one 16-byte palette recipe into (bone slot, offset operations)."""
    if len(record) != 16 or not 1 <= record[0] <= 4:
        raise ValueError('Invalid palette recipe')
    count = record[0] if used_count is None else used_count
    if not 1 <= count <= record[0]:
        raise ValueError('Invalid consumed palette count')
    cursor, result = 1, []
    for _ in range(count):
        bone, offsets = None, []
        while cursor < len(record) and record[cursor] != 255:
            op = record[cursor]
            cursor += 1
            if op < 64:
                bone, offsets = op, []
            elif op < 128:
                offsets.append((op & 63, -1))
            else:
                offsets.append((op & 63, 1))
        if bone is None or cursor == len(record):
            raise ValueError('Unterminated palette or offset before bone selection')
        cursor += 1
        result.append((bone, offsets))
    return result


def palette_matrices(operations, offsets, worlds):
    """Apply local translations to row-vector world matrices (WORLD0 first)."""
    result = []
    for bone, translations in operations:
        if not 0 <= bone < len(worlds):
            raise ValueError('Palette bone outside matrix bank')
        matrix = list(worlds[bone])
        if len(matrix) != 16 or not all(math.isfinite(v) for v in matrix):
            raise ValueError('Invalid world matrix')
        for index, sign in translations:
            if not 0 <= index < len(offsets):
                raise ValueError('Palette offset outside rig')
            xyz = offsets[index]
            for column in range(4):
                matrix[12 + column] += sign * sum(xyz[k] * matrix[4*k + column]
                                                 for k in range(3))
        result.append(matrix)
    return result
