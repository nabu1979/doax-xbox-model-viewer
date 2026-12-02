"""Read DOA3 kas00 CAT joint records and bake their vertices in bone A space."""
import math
import struct

from joints import blended, frames, xyz, inverse_affine
from model_skeleton import identity, multiply
from model_format import Mesh


def joint_records(companion, *, skip_empty_slots=False):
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
    if skip_empty_slots:
        # DOA2 Ultimate uses the value 1 for unused joint directory slots.
        offsets = [offset for offset in offsets if offset != 1]
    records = {}
    for start, end in zip(offsets, offsets[1:] + [len(section)]):
        if not first <= start <= end-12:
            raise ValueError("Invalid joint record span")
        targets, frame, obj, bone_a, bone_b, flags = struct.unpack_from('<2I4B', section, start)
        pair = bone_a, bone_b
        if (pair in records or flags != 1 or frame < start+12
                or frame+160 > targets or targets+4 > end):
            raise ValueError("Unsupported CAT joint record")
        records[pair] = obj, section[frame:targets], section[targets:end]
    return records


def neck_record(companion):
    try:
        return joint_records(companion)[1, 0]
    except KeyError as error:
        raise ValueError("Missing head-to-torso joint") from error


def neutral_neck(mesh, frame_data, targets, head_translation):
    x, y, mirrored_z = head_translation
    relative = [1,0,0,0, 0,1,0,0, 0,0,1,0, -x,-y,mirrored_z,1]
    return bend_joint(mesh, frame_data, targets, relative)


def bend_joint(mesh, frame_data, targets, relative, *, allow_overwrite=False):
    # Samples are in native coordinates. Convert back to glTF after bending.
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
                if remainder or index >= len(positions) or (index in touched and not allow_overwrite):
                    raise ValueError("Invalid neck vertex target")
                touched.add(index)
                positions[index], normals[index] = (px, py, -pz), (nx, ny, -nz)
                offset = read_word()
    if sample != len(frame_data) or cursor != len(targets) or not touched:
        raise ValueError("Unconsumed neck joint data")
    return Mesh(tuple(positions), tuple(normals), mesh.uvs, mesh.weights, mesh.subsets)

def bind_matrices(offsets, records):
    """Align each joint's authored A/B axes in the neutral, arms-out pose."""
    # CAT gives the parent for each of its twelve joints. The hands attach
    # directly to the forearms and both eyes attach directly to the head.
    parents = {child: parent for child, parent in records}
    parents.update({5:4, 11:10, 15:1, 16:1})
    order = (0, 1, 6, 7, 3, 12, 13, 9, 8, 4, 5, 14, 10, 11, 15, 16)
    if len(offsets) != 17 or len(records) != 12 or set(parents) != set(order):
        raise ValueError("Unsupported body hierarchy")
    worlds = {2: identity()}
    for slot in order:
        parent = parents[slot]
        if parent not in worlds:
            raise ValueError("Invalid parent in body hierarchy")
        matrix = identity()
        if (slot, parent) in records:
            data = records[slot, parent][1]
            axes = []
            for side in (0, 16):
                basis = identity()
                for axis in range(3):
                    vector = struct.unpack_from('<3f', data, 32*axis+side)
                    # The measured kas00 bind bases are signed quarter turns.
                    rounded = [round(value) for value in vector]
                    if any(abs(a-b) > 1e-5 for a,b in zip(vector, rounded)):
                        raise ValueError("Unsupported joint bind basis")
                    basis[4*axis:4*axis+3] = rounded
                rows = [basis[i:i+3] for i in (0,4,8)]
                if any(sum(v*v for v in row) != 1 for row in rows) or any(
                    sum(abs(row[i]) for row in rows) != 1 for i in range(3)
                ):
                    raise ValueError("Invalid joint bind basis")
                axes.append(basis)
            matrix = multiply(multiply(inverse_affine(axes[0]), axes[1]), worlds[parent])
        # XBE rest offsets are expressed in the neutral body axes; limb
        # geometry has its own CAT orientation in those axes.
        matrix[12:15] = [p+d for p,d in zip(worlds[parent][12:15], offsets[slot])]
        worlds[slot] = matrix
    return worlds
