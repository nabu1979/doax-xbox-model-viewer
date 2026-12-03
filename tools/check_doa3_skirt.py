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


def check(iso, costume):
    with iso.open('rb') as disc:
        session = open_session(disc.fileno(), 'kasumi', -1, costume, 'kasumi')
    assert session.edition == 'DOA3 Japan 3.1'
    draws = rigid_draws(session.cat)
    cloth = SkirtContact(session.model, session.cat, draws, read_object)
    mesh = read_object(session.model, cloth.obj, base_color_only=True)
    # Use the original draw materials independently of the corrected vertex map.
    fabric = {6: (35, 36), 8: (36, 37)}[costume]
    faces = [indices[i:i+3] for mat, indices in mesh.subsets if mat in fabric
             for i in range(0,len(indices),3)]
    assert len(faces) == 320 and all(v in cloth.copies for face in faces for v in face)
    original = list(map(mirror, mesh.positions))
    legs = []
    for slot in (6, 12):
        obj, = (obj for bone,obj in draws if bone == slot)
        thigh = read_object(session.model, obj, base_color_only=True)
        legs.append((slot, list(map(mirror, thigh.positions)), triangles(thigh)))
    offsets = upper_offsets(False, session.rig, 17)
    for slot, clip in session.clips.items():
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
        print(f'kas{costume:02d}', slot, clip.count, 'frames, intersecting face pairs before / after', before, after, flush=True)
        assert after == 0


if __name__ == '__main__':
    disc = Path(sys.argv[sys.argv.index('--')+1])
    for costume in (6, 8):
        check(disc, costume)
