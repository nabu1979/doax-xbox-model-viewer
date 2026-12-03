"""Check Hitomi 03's crouch using triangles from the two frozen GLBs, in Blender."""
import argparse
from pathlib import Path
import struct
import sys

from mathutils.bvhtree import BVHTree

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'tools'), str(ROOT/'app/src/main/python')]
from check_reference import Glb
from doa2u_head import posed_body_glb
from joints import xyz
from model_pose import identity
from viewer_session import open_session


def surface(glb, object_id, materials=None):
    node, = (node for node in glb.doc['nodes'] if node.get('name') == f'kor03_obj_{object_id}')
    mesh = glb.doc['meshes'][node['mesh']]
    triangles, positions = [], []
    for primitive in mesh['primitives']:
        material = glb.doc['materials'][primitive['material']]['name']
        if materials and material not in materials:
            continue
        accessor = glb.doc['accessors'][primitive['attributes']['POSITION']]
        points = struct.iter_unpack('<3f', glb.view(accessor['bufferView']))
        start = len(positions)
        matrix = node.get('matrix', identity())
        positions.extend(xyz(matrix, p, True) for p in points)
        indices = [start+i for i, in glb.values(primitive['indices'])]
        assert len(indices) % 3 == 0
        triangles.extend(zip(indices[::3], indices[1::3], indices[2::3], strict=True))
    assert positions and triangles
    return BVHTree.FromPolygons(positions, triangles, all_triangles=True), len(triangles)


def intersections(glb):
    # Retail materials 28/29 are the two sides; rigid draw slots 6/12 point to OBJ 10/23.
    skirt, faces = surface(glb, 3, {'kor03_28', 'kor03_29'})
    assert faces == 332
    return tuple(len(skirt.overlap(surface(glb, thigh)[0])) for thigh in (10, 23))


def check(iso, candidate):
    with iso.open('rb') as source:
        session = open_session(source.fileno(), 'hitomi', -1, 3, 'hitomi')
    assert session.ultimate and session.stem == 'kor03'
    def frozen(skirt):
        return Glb(posed_body_glb(session.model, session.cat, session.rig, session.clips[12], 16,
                                  hair=session.has_hair, stem=session.stem, select=session.select, skirt=skirt))
    before = intersections(frozen(False))
    after = intersections(Glb(candidate.read_bytes()) if candidate else frozen(True))
    print('Hitomi 03, motion 012, frame 17, left/right thigh intersections', before, after)
    assert before == (98, 106) and after == (0, 0)


def sweep(iso):
    """Measure the two thigh surfaces over complete personal and common clips."""
    from doa2u_pose import pose_matrices, prepare
    from doa2u_skirt import Disc2Skirt
    from model_format import read_mesh

    with iso.open('rb') as source:
        session = open_session(source.fileno(), 'hitomi', -1, 3, 'hitomi')
    assert session.ultimate and session.stem == 'kor03'

    def geometry(obj, materials=None):
        mesh = read_mesh(session.model, obj, ultimate=True)
        faces = [triangle for material, indices in mesh.subsets if materials is None or material in materials
                 for triangle in zip(indices[::3], indices[1::3], indices[2::3], strict=True)]
        return [point[:3] for point in mesh.positions], faces

    def tree(matrix, points, faces):
        return BVHTree.FromPolygons([xyz(matrix, point, True) for point in points], faces, all_triangles=True)

    rig = prepare(session.rig, session.select)
    rest, faces = geometry(3, {28, 29})
    assert len(faces) == 332
    legs = [(bone, *geometry(obj)) for bone, obj in ((6, 10), (12, 23))]
    for group, bank, base in [('personal', session.clips.personal, 0),
                              ('common', session.clips.common, session.clips.COMMON_BASE)]:
        pairs, touched, total = [0, 0], [0, 0], 0
        for slot in bank:
            cloth = Disc2Skirt.for_costume(session.model, session.cat, session.stem)
            clip = session.clips[base + slot]
            for tick in range(clip.count):
                worlds = pose_matrices(rig, clip.sample(tick))
                cloth.step(worlds)
                moving = rest.copy()
                changes, _ = cloth.vertices(worlds)
                for vertex, point in changes.items():
                    moving[vertex] = point
                thighs = [tree(worlds[bone], points, triangles) for bone, points, triangles in legs]
                for i, points in enumerate((rest, moving)):
                    skirt = tree(worlds[2], points, faces)
                    hits = sum(len(skirt.overlap(thigh)) for thigh in thighs)
                    pairs[i] += hits
                    touched[i] += bool(hits)
            total += clip.count
        print(group, len(bank), 'clips,', total, 'frames; fixed / animated triangle pairs',
              pairs, 'frames with overlap', touched, flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--compare-glb', type=Path, help='The frozen GLB at frame 17 (zero-based tick 16)')
    parser.add_argument('--sweep', action='store_true', help='Also measure all personal and common clips')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])
    check(args.iso, args.compare_glb)
    if args.sweep:
        sweep(args.iso)
