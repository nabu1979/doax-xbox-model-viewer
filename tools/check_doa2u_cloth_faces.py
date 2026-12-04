"""Count nondegenerate rendered faces using a zero normal in the original Disc 2 cloth buffer."""
import argparse
from collections import Counter
from pathlib import Path

import numpy as np

from check_doa2u_body import retail_pose_frames
from check_doa2u_native_skirt import Disc2Cloth
from model_format import read_mesh
from viewer_session import open_session


def check_lighting(session, obj, motion, native, skin, geometry):
    from doa2u_cloth_lighting import FACES

    expected_obj, faces = FACES[session.stem]
    assert expected_obj == obj
    indices = np.asarray(faces).ravel()
    _, _, position, normal, joints, weights, _ = geometry
    weights = np.asarray(weights)[indices, :, None, None]
    joints = np.asarray(joints)[indices]
    position, normal = np.asarray(position)[indices], np.asarray(normal)[indices]
    light = np.array([.45, .85, -.65]) / np.linalg.norm([.45, .85, -.65])
    worst = np.zeros(3)
    for frame in (*range(len(native)), len(native)//2, 0, len(native)-1):
        packet = np.frombuffer(skin.frame(motion, frame)[:-4], dtype='<f4').reshape(-1, 4, 4)
        matrix = (packet[joints] * weights).sum(axis=1)
        points = np.einsum('vi,vij->vj', position, matrix[:, :3, :3]) + matrix[:, 3, :3]
        normals = np.einsum('vi,vij->vj', normal, matrix[:, :3, :3])
        source_p, source_n = native[frame]
        delta = (np.linalg.norm(points-source_p, axis=1).max(), np.linalg.norm(normals-source_n, axis=1).max(),
                 .75 * np.abs(np.clip(normals @ light, 0., 1.) - np.clip(source_n @ light, 0., 1.)).max())
        assert all(err < 1e-5 for err in delta), (session.stem, motion, frame, delta)
        worst = np.maximum(worst, delta)
    print('Playback and reverse seek, maximum position, normal and studio-light errors', worst, flush=True)


def inspect(iso, character, costume, entry, parent, obj, motions, studio_light=False):
    with iso.open('rb') as source:
        session = open_session(source.fileno(), character, -1, costume, character)
    if not session.ultimate:
        raise ValueError("Expected DOA2 Ultimate Disc 2")
    mesh = read_mesh(session.model, obj, ultimate=True)
    if len(mesh.streams) != 1 or mesh.streams[0][2] != 32:
        raise ValueError("Expected one 32-byte vertex stream")
    triangles = np.asarray([v for _, indices in mesh.subsets for v in indices]).reshape(-1, 3)
    if studio_light:
        from doa2u_cloth_lighting import FACES
        from fighting_playback import FightingSkin
        skin = FightingSkin(session)
        parts = list(skin.geometry())
        geometry, = [part for part in parts if part[0] == obj]
        indices = np.asarray(FACES[session.stem][1]).ravel()
    for motion in motions:
        native = []
        cloth = Disc2Cloth(session, entry=entry, parent=parent, obj=obj)
        frames = Counter()
        faces = set()
        for tick, worlds in enumerate(retail_pose_frames(iso, session, cloth.actor, motion, session.clips[motion].count)):
            raw, _ = cloth.step(tick, worlds)
            vertices = np.frombuffer(raw, dtype='<f4').reshape(-1, 8)
            assert len(vertices) == len(mesh.positions)
            if studio_light:
                m = np.asarray(worlds[parent]).reshape(4, 4)
                p = vertices[indices, :3] @ m[:3, :3] + m[3, :3]
                n = vertices[indices, 3:6] @ m[:3, :3]
                native.append((p * [1, 1, -1], n * [1, 1, -1]))
            zero = (vertices[:, 3:6] == 0.).all(axis=1)
            candidates = np.flatnonzero(zero[triangles].any(axis=1))
            corners = vertices[triangles[candidates], :3].astype(np.float64)
            cross = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
            positive = candidates[(cross != 0.).any(axis=1)]
            frames[len(positive)] += 1
            faces.update(map(int, positive))
        if studio_light:
            assert {tuple(triangles[i]) for i in faces} <= set(FACES[session.stem][1])
            check_lighting(session, obj, motion, native, skin, geometry)
        print(session.stem, motion, 'frame counts by affected faces', dict(sorted(frames.items())),
              'face indices', sorted(faces), flush=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('iso', type=Path)
    cli.add_argument('character')
    cli.add_argument('costume', type=int)
    cli.add_argument('entry', type=int, help='Secondary directory slot')
    cli.add_argument('parent', type=int, help='Original parent bone')
    cli.add_argument('object', type=int, help='Original OBJ number')
    cli.add_argument('--motions', type=int, nargs='+', default=[0, 1, 12, 60, 61])
    cli.add_argument('--check-studio-light', action='store_true', help='Compare rendered corner inputs through playback and reverse seeks')
    args = cli.parse_args()
    inspect(args.iso, args.character, args.costume, args.entry, args.parent, args.object, args.motions, args.check_studio_light)
