"""Compare live and frozen geometry for every fighting costume offered by one ISO."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from check_fighting_playback import Glb, compare
from viewer_session import FightingPose, open_session


def static_signature(glb):
    digest = hashlib.sha256()
    for key in ('nodes', 'meshes', 'materials', 'textures', 'accessors'):
        digest.update(json.dumps(glb.doc[key], sort_keys=True, separators=(',', ':')).encode())
    for accessor in glb.doc['accessors']:
        digest.update(glb.view(accessor['bufferView']))
    for index in range(len(glb.doc['images'])):
        header, pixels = glb.bitmap(index)
        digest.update(header)
        digest.update(pixels)
    return digest.hexdigest()


def check(iso):
    def load(fighter, outfit):
        with iso.open('rb') as disc:
            return open_session(disc.fileno(), fighter, -1, outfit, fighter)

    first = load('kasumi', 0)
    if not isinstance(first, FightingPose):
        raise ValueError('Use a supported DOA2 Ultimate Disc 2 or DOA3 ISO')
    records = {}
    with TemporaryDirectory() as tmp:
        path = Path(tmp) / 'frame.glb'
        for fighter, _ in first.characters:
            base = first if fighter == 'kasumi' else load(fighter, -1)
            for outfit, _ in base.outfits:
                session = base if outfit == base.outfit else load(fighter, outfit)
                assert {0, 1, 12, 60, 61} <= session.clips.keys()
                live = Glb(session.live_preview(0, 0))
                session.frame(0, 1)
                pose = session.frame(12, 17)
                session.save(12, 17, path)
                frozen = Glb(path.read_bytes())
                triangles, _ = compare(live, pose, frozen)
                records[f'{fighter}/{outfit}'] = {
                    'static': static_signature(frozen),
                    'triangles': triangles,
                    'images': len(frozen.doc['images']),
                }
            print(first.edition, fighter, len(base.outfits), file=sys.stderr, flush=True)
    return records


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    args = parser.parse_args()
    print(json.dumps(check(args.iso), sort_keys=True))
