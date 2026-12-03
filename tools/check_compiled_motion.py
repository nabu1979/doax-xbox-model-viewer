"""Compare an Android motion archive with its source poses, live skin and textured frozen exports."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from check_fighting_playback import compare
from check_motion import compare_pose
from check_reference import Glb
from motion_bake import compile_clip
from viewer_session import open_session


class KeepRunning:
    def get(self):
        return False


def check(iso, character, costume, slot, temporary):
    def open_actor():
        with iso.open('rb') as source:
            actor = open_session(source.fileno(), character, costume, costume, character)
        fighting = 'edition' in json.loads(actor.info())
        preview = actor.live_preview if fighting else actor.preview
        return actor, Glb(preview(slot, 0)), fighting

    actor, live, fighting = open_actor()
    info = json.loads(actor.info())
    frames, joints = dict(info['clips'])[slot], info['joints']
    stride = 64*joints + 4
    digest = hashlib.sha256()
    archive = temporary / 'motion.dvp'
    assert compile_clip(actor, slot, frames, joints, archive, KeepRunning())
    reference, _, _ = open_actor()
    with ZipFile(archive) as clip:
        magic, key, count, bones, block = struct.unpack('<4s4I', clip.read('header'))
        assert (magic, key, count, bones) == (b'DVP1', slot, frames, joints)
        assert block > 0
        for first in range(0, frames, block):
            raw = clip.read(str(first // block))
            length = min(block, frames-first)
            assert len(raw) == length * stride
            for offset in range(length):
                packet = raw[stride*offset:stride*(offset+1)]
                assert packet == reference.frame(slot, first+offset), (slot, first+offset)
                digest.update(packet)

        saved = temporary / 'stopped.glb'
        for tick, blink in ((frames-1, 0.), (0, 1.), (frames//2, .5)):
            raw = clip.read(str(tick//block))
            offset = (tick % block) * stride
            packet = raw[offset:offset+stride]
            assert packet == reference.frame(slot, tick)
            reference.save(slot, tick, saved, blink)
            static = Glb(saved.read_bytes())
            if fighting:
                compare(live, packet, static)
            else:
                matrices = list(struct.iter_unpack('<16f', packet[:-4]))
                weight, = struct.unpack_from('<f', packet, stride-4)
                compare_pose(live, matrices, static, weight, blink)
    print(f'{frames} frames, {joints} joints, SHA-256 {digest.hexdigest()}; three frozen poses verified')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--character', required=True)
    parser.add_argument('--costume', type=int, default=-1)
    parser.add_argument('--motion', type=int, required=True)
    args = parser.parse_args()
    with TemporaryDirectory() as directory:
        check(args.iso, args.character, args.costume, args.motion, Path(directory))
