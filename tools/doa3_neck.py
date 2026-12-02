"""Read the DOA3 kas00 CAT neck joint and bake a neutral head-to-torso transform."""
import math
import struct

from joints import blended, frames, xyz
from model_format import Mesh


def neck_record(companion):
    if len(companion) < 20:
        raise ValueError("Truncated CAT")
    base, = struct.unpack_from('<I', companion, 16)
    section = memoryview(companion)[base:]
    if len(section) < 4:
        raise ValueError("Missing joint section")
    first, = struct.unpack_from('<I', section)
    if first < 8 or first % 4 or first > len(section):
        raise ValueError("Invalid joint directory size")
    offsets = [value for value, in struct.iter_unpack('<I', section[:first])]
    if offsets.pop() != 0:
        raise ValueError("Missing joint directory terminator")
    result = None
    for start, end in zip(offsets, offsets[1:] + [len(section)]):
        if not first <= start <= end-12:
            raise ValueError("Invalid joint record span")
        targets, frame, obj, bone_a, bone_b, flags = struct.unpack_from('<2I4B', section, start)
        if (bone_a, bone_b) == (1, 0):
            if (result is not None or flags != 1 or frame < start+12
                    or frame+160 > targets or targets+4 > end):
                raise ValueError("Unsupported neck joint record")
            result = obj, section[frame:targets], section[targets:end]
    if result is None:
        raise ValueError("Missing head-to-torso joint")
    return result


def neutral_neck(mesh, frame_data, targets, head_translation):
    # Source samples use native Xbox coordinates. The result is local to the
    # head and must share its glTF Z reflection with the two rigid meshes.
    x, y, mirrored_z = head_translation
    relative = [1,0,0,0, 0,1,0,0, 0,0,1,0, -x,-y,mirrored_z,1]
    axes = frames(relative, struct.unpack_from('<40f', frame_data))
    positions, normals = list(mesh.positions), list(mesh.normals)
    touched = set()
    sample = 160
    cursor = 0

    def read_word():
        nonlocal cursor
        if cursor+4 > len(targets):
            raise ValueError("Truncated neck target stream")
        word, = struct.unpack_from('<I', targets, cursor)
        cursor += 4
        return word

    while (step := read_word()) != 0:
        if step > 16:
            raise ValueError("Invalid joint interpolation step")
        matrix = relative if step == 16 else blended(axes, step)
        while (offset := read_word()) != 0xffffffff:
            if sample+32 > len(frame_data):
                raise ValueError("Truncated joint sample")
            data = struct.unpack_from('<8f', frame_data, sample)
            sample += 32
            px, py, pz = xyz(matrix, data[:3], True)
            nx, ny, nz = xyz(matrix, data[4:7])
            if not all(map(math.isfinite, (px, py, pz))) or not math.isclose(math.hypot(nx, ny, nz), 1.0, abs_tol=0.01):
                raise ValueError("Invalid joint vertex data")
            while offset != 0xffffffff:
                index, remainder = divmod(offset, 32)
                if remainder or index >= len(positions) or index in touched:
                    raise ValueError("Invalid neck vertex target")
                touched.add(index)
                positions[index], normals[index] = (px, py, -pz), (nx, ny, -nz)
                offset = read_word()
    if sample != len(frame_data) or cursor != len(targets) or not touched:
        raise ValueError("Unconsumed neck joint data")
    return Mesh(tuple(positions), tuple(normals), mesh.uvs, mesh.weights, mesh.subsets)
