"""Compare live and frozen geometry for every fighting costume offered by one ISO."""
import argparse
from contextlib import redirect_stdout
import hashlib
import json
import struct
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


def check_ultimate_pairs(iso, rig):
    from check_fighting_hair import Replay
    from fighting_costumes import catalog_from_iso
    from unicorn.x86_const import UC_X86_REG_EAX

    _, catalog, archives = catalog_from_iso(iso)
    retail = Replay(True, rig, b'', b'', register_hair=False)
    def call(routine, *args):
        retail.call(routine, *args)
        return retail.cpu.reg_read(UC_X86_REG_EAX)

    pairs = 0
    for actor in catalog:
        variants = {v['costume']: v for v in actor['variants'] if 'archive' in v}
        for costume, variant in variants.items():
            address = call(0xd3570, actor['select'], costume)
            ids = struct.unpack('<2H', retail.cpu.mem_read(address, 4))
            for role, file_id in zip(('xpr', 'cat'), ids):
                archive = {0: 'doa2/datadvd.afs', 2: 'doa2/datahdd2.afs'}[call(0xf6f10, file_id)]
                member = call(0xf6f20, file_id)
                assert (archive, member) == (variant['archive'], variant[role])
                assert archives[archive][member]['name'].lower() == variant['stem'].lower()+'.'+role
            pairs += 1
    assert pairs == 248, pairs


def check_hair(session):
    from check_fighting_hair import Replay, compare_frame
    from fighting_hair import KasumiHair, upper_offsets
    from doa2u_pose import pose_matrices as ultimate_pose, prepare
    from doa3_motion import pose_matrices as doa3_pose

    if session.ultimate:
        prepared = prepare(session.rig, session.select)
    else:
        offsets = upper_offsets(False, session.rig, 17, session.select)
    for clip in session.clips.values():
        original = Replay(session.ultimate, session.rig, bytes(session.model), bytes(session.cat), body_objects=session.body_strands)
        hair = KasumiHair(session.model, session.cat, ultimate=session.ultimate, body_objects=session.body_strands)
        for tick in range(clip.count):
            motion = clip.sample(tick)
            worlds = ultimate_pose(prepared, motion, body_objects=session.body_strands) if session.ultimate else doa3_pose(session.rig, offsets, motion, wrists=hair.world_count > 17)
            compare_frame(original, hair, original.frame(tick, worlds), hair.step(worlds))


def check_sampled_poses(session, iso, fighter, outfit, live, path):
    from check_doa2u_body import check as check_ultimate_body
    from check_doa3_costume_seams import check as check_doa3_body
    from check_doa3_hair_layers import check as check_doa3_layers
    from check_doa3_native_skirt import check as check_doa3_cloth
    from doa3_cloth import Disc3Skirt

    if session.has_hair:
        check_hair(session)
    for slot, clip in session.clips.items():
        for tick in (clip.count-1, 0, clip.count//2):
            pose = session.frame(slot, tick)
            session.save(slot, tick, path)
            compare(live, pose, Glb(path.read_bytes()))
            if session.ultimate:
                check_ultimate_body(iso, slot, tick, path, outfit, fighter)
            else:
                check_doa3_body(iso, outfit, slot, tick, path, fighter)
                if session.stem in Disc3Skirt.stems:
                    check_doa3_cloth(iso, fighter, outfit, slot, tick, simulation=True, candidate=path)
                for parent, obj in Disc3Skirt.panel_meshes(session.stem):
                    check_doa3_cloth(iso, fighter, outfit, slot, tick, simulation=True, candidate=path, parent=parent, obj=obj)
                if session.has_hair:
                    check_doa3_layers(session, slot, tick, Glb(path.read_bytes()))


def check(iso, *, verify_poses=False):
    def load(fighter, outfit):
        with iso.open('rb') as disc:
            return open_session(disc.fileno(), fighter, -1, outfit, fighter)

    first = load('kasumi', 0)
    if not isinstance(first, FightingPose):
        raise ValueError('Use a supported DOA2 Ultimate Disc 2 or DOA3 ISO')
    if verify_poses and first.ultimate:
        check_ultimate_pairs(iso, first.rig)
    records = {}
    with TemporaryDirectory() as tmp:
        path = Path(tmp) / 'frame.glb'
        for fighter, _ in first.characters:
            base = first if fighter == 'kasumi' else load(fighter, -1)
            for outfit, _ in base.outfits:
                session = base if outfit == base.outfit else load(fighter, outfit)
                assert {0, 1, 12, 60, 61} <= session.clips.keys()
                live = Glb(session.live_preview(0, 0))
                if verify_poses:
                    with redirect_stdout(sys.stderr):
                        check_sampled_poses(session, iso, fighter, outfit, live, path)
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
    parser.add_argument('--verify-poses', action='store_true',
                        help='Also compare the last, first and middle frames per motion with the retail XBE')
    args = parser.parse_args()
    print(json.dumps(check(args.iso, verify_poses=args.verify_poses), sort_keys=True))
