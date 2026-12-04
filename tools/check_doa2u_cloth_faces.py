"""Count nondegenerate rendered faces using a zero normal in the original Disc 2 cloth buffer."""
import argparse
from collections import Counter
from pathlib import Path

import numpy as np

from check_doa2u_body import retail_pose_frames
from check_doa2u_native_skirt import Disc2Cloth
from model_format import read_mesh
from viewer_session import open_session


def inspect(iso, character, costume, entry, parent, obj, motions):
    with iso.open('rb') as source:
        session = open_session(source.fileno(), character, -1, costume, character)
    if not session.ultimate:
        raise ValueError("Expected DOA2 Ultimate Disc 2")
    mesh = read_mesh(session.model, obj, ultimate=True)
    if len(mesh.streams) != 1 or mesh.streams[0][2] != 32:
        raise ValueError("Expected one 32-byte vertex stream")
    triangles = np.asarray([v for _, indices in mesh.subsets for v in indices]).reshape(-1, 3)
    for motion in motions:
        cloth = Disc2Cloth(session, entry=entry, parent=parent, obj=obj)
        frames = Counter()
        faces = set()
        for tick, worlds in enumerate(retail_pose_frames(iso, session, cloth.actor, motion, session.clips[motion].count)):
            raw, _ = cloth.step(tick, worlds)
            vertices = np.frombuffer(raw, dtype='<f4').reshape(-1, 8)
            assert len(vertices) == len(mesh.positions)
            zero = (vertices[:, 3:6] == 0.).all(axis=1)
            candidates = np.flatnonzero(zero[triangles].any(axis=1))
            corners = vertices[triangles[candidates], :3].astype(np.float64)
            cross = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
            positive = candidates[(cross != 0.).any(axis=1)]
            frames[len(positive)] += 1
            faces.update(map(int, positive))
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
    args = cli.parse_args()
    inspect(args.iso, args.character, args.costume, args.entry, args.parent, args.object, args.motions)
