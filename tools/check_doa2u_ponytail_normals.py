"""Check the Disc 2 ponytail normals against native vertex-buffer writes at every frame."""
import argparse
import struct
from pathlib import Path

import numpy as np

from check_fighting_hair import Replay
from doa2u_pose import pose_matrices, prepare
from viewer_session import open_session


def normal_meshes(cat):
    start, end = struct.unpack_from('<2I', cat, 8)
    section = cat[start:end]

    def word(at):
        return struct.unpack_from('<I', section, at)[0]

    for at in range(0, len(section)-7, 8):
        kind, record = struct.unpack_from('<2I', section, at)
        if kind == 255:
            return
        if kind != 1 or section[record+1] != 1:
            continue
        for part in (record+76, word(record+96)):
            if not part or not (relation := word(part+16)):
                continue
            selector, obj = struct.unpack_from('<2H', section, word(part))
            count, sources, constant, indices, front, back = struct.unpack_from('<6I', section, relation)
            assert selector == 0xfffe and 0 < count <= 256 and not constant
            offsets = struct.unpack_from(f'<{count}I', section, sources)
            assert all(offset and offset % 32 == 0 for offset in offsets)
            faces, signs = [], []
            while length := word(indices):
                parity, a, b = struct.unpack_from('<3I', section, indices+4)
                assert parity in (0, 1) and length <= count
                indices += 16
                for t in range(length):
                    c = word(indices)
                    indices += 4
                    faces.append((a, b, c))
                    signs.append(-1 if (parity+t)%2 else 1)
                    a, b = b, c
            assert faces and max(max(row) for row in faces) < count
            output = {}
            for sign, cursor in ((1, front), (-1, back)):
                if not cursor:
                    continue
                for point in range(count):
                    copies = word(cursor)
                    cursor += 4
                    for _ in range(copies):
                        vertex, offset = divmod(word(cursor), 32)
                        assert offset == 12 and vertex not in output
                        output[vertex] = (point, sign)
                        cursor += 4
            yield obj, np.array(offsets)//32, np.array(faces), np.array(signs, dtype=np.float32), output
    raise ValueError('Missing secondary directory terminator')


def check(session, slots):
    meshes = list(normal_meshes(session.cat))
    assert meshes
    prepared = prepare(session.rig, session.select)
    samples = 0
    worst = 0.
    for slot in slots:
        native = Replay(True, session.rig, bytes(session.model), bytes(session.cat))
        clip = session.clips[slot]
        for tick in range(clip.count):
            native.frame(tick, pose_matrices(prepared, clip.sample(tick)))
            for obj, sources, faces, winding, target in meshes:
                raw = native.cpu.mem_read(native.buffers[obj], 32*native.vertex_counts[obj])
                vertices = np.frombuffer(raw, dtype='<f4').reshape(-1, 8)
                points = vertices[sources, :3]
                p, q, r = points[faces].transpose(1, 0, 2)
                triangles = np.cross(q-p, r-q) * winding[:, None]
                lengths = np.linalg.norm(triangles, axis=1)
                assert (lengths > 0).all()
                triangles /= lengths[:, None]
                normals = np.zeros_like(points)
                np.add.at(normals, faces.ravel(), triangles.repeat(3, axis=0))
                lengths = np.linalg.norm(normals, axis=1)
                assert (lengths > 0).all()
                normals /= lengths[:, None]
                assert target.keys() == native.normal_targets[obj]
                owners, signs = np.array(list(target.values())).T
                delta = np.linalg.norm(normals[owners]*signs[:, None]-vertices[list(target), 3:6], axis=1)
                assert np.isfinite(delta).all() and delta.max() < 1e-5
                worst = max(worst, float(delta.max()))
                samples += len(delta)
    return samples, worst


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('iso', type=Path)
    cli.add_argument('--costume', type=int, default=0)
    cli.add_argument('--motions', type=int, nargs='+', default=(0, 1, 12, 60, 61))
    args = cli.parse_args()
    with args.iso.open('rb') as disc:
        session = open_session(disc.fileno(), 'hika', -1, args.costume, 'hika')
    if not session.ultimate:
        cli.error('Select a DOA2 Ultimate Disc 2 ISO')
    print('Normal samples and maximum distance', check(session, args.motions))
