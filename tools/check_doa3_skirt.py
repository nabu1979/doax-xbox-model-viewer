"""Run with blender -b -P tools/check_doa3_skirt.py -- path/to/DOA3.iso."""
from pathlib import Path
import sys

from mathutils.bvhtree import BVHTree

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'tools'), str(ROOT/'app/src/main/python')]
from doa3_motion import pose_matrices
from doa3_object import read_object, rigid_draws
from doa3_skirt import SkirtContact
from fighting_hair import upper_offsets
from joints import xyz
from playback import mirror
from viewer_session import open_session


def triangles(mesh):
    return [indices[i:i+3] for _, indices in mesh.subsets for i in range(0, len(indices), 3)]


def check(iso, costume, slots=None, character="kasumi"):
    with iso.open('rb') as disc:
        session = open_session(disc.fileno(), character, -1, costume, character)
    assert session.edition == 'DOA3 Japan 3.1'
    draws = rigid_draws(session.cat)
    cloth = SkirtContact.for_costume(session.model, session.cat, draws, read_object, session.select, session.stem)
    assert cloth is not None
    mesh = read_object(session.model, cloth.obj, base_color_only=True)
    # Use the original draw materials independently of the corrected vertex map.
    if character == 'hitomi':
        assert session.stem == 'kor09'
        fabric = (38,39)
        face_count = 332
    else:
        fabric = {6: (35,36), 7: (37,38), 8: (36,37), 11: (1,29,30), 14: (1,29,30),
                  12: (1,30,31), 13: (1,30,31), 15: (1,30,31), 16: (1,30,31)}[costume]
        face_count = 320 if costume < 10 else 528
    faces = [indices[i:i+3] for mat, indices in mesh.subsets if mat in fabric
             for i in range(0,len(indices),3)]
    assert len(faces) == face_count
    # Six-level skirts include the fixed part of the waist above the sewn edge.
    if costume < 10:
        assert all(v in cloth.copies for face in faces for v in face)
    original = list(map(mirror, mesh.positions))
    legs = []
    for slot in (6, 12):
        obj, = (obj for bone,obj in draws if bone == slot)
        thigh = read_object(session.model, obj, base_color_only=True)
        legs.append((slot, list(map(mirror, thigh.positions)), triangles(thigh)))
    offsets = upper_offsets(False, session.rig, 17, session.select)
    for slot in session.clips if slots is None else slots:
        clip = session.clips[slot]
        before = after = 0
        for tick in range(clip.count):
            worlds = pose_matrices(session.rig, offsets, clip.sample(tick))
            thighs = [BVHTree.FromPolygons([xyz(worlds[b], p, True) for p in pts], ts, all_triangles=True)
                      for b,pts,ts in legs]
            corrected = original.copy()
            points = cloth.points(worlds)
            for vertex,key in cloth.copies.items():
                corrected[vertex] = points[key]
            def intersections(positions):
                tree = BVHTree.FromPolygons([xyz(worlds[cloth.parent], p, True) for p in positions],
                                            faces, all_triangles=True)
                return sum(len(tree.overlap(leg)) for leg in thighs)
            before += intersections(original)
            after += intersections(corrected)
        print(session.stem, slot, clip.count, 'frames, intersecting face pairs before / after', before, after, flush=True)
        assert after == 0


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('disc', type=Path)
    parser.add_argument('--character', choices=('kasumi','hitomi'), default='kasumi')
    parser.add_argument('--costumes', nargs='+', type=int)
    parser.add_argument('--motions', nargs='+', type=int)
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:])
    defaults = [9] if args.character == 'hitomi' else sorted(int(s[3:]) for s in SkirtContact.stems)
    for costume in args.costumes or defaults:
        check(args.disc, costume, args.motions, args.character)
