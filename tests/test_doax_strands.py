import struct
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app/src/main/python"))
from secondary import HeadHair, project


class StrandSkinTest(unittest.TestCase):
    def test_local_box_keeps_boundary_points_and_clamps_each_axis(self):
        bounds = (-1., 2., 3., 5., -4., -2.)
        boundary = (2., 4., -4.)
        self.assertIs(project(boundary, 7, bounds), boundary)
        self.assertEqual(project((-2., 7., -3.), 7, bounds), (-1., 5., -3.))

    def test_sparse_links_count_distinct_points_including_seam_copies(self):
        body = bytearray(128)
        struct.pack_into('<I', body, 48, 64)
        struct.pack_into('<I', body, 100, 112)
        p, q, r, t = (0., 0., 0.), (1., 0., 0.), (0., 1., 0.), (0., 0., 1.)
        strand = SimpleNamespace(nodes=[{0: p, 1: p, 2: q, 3: r}, {4: p, 5: q, 6: r, 7: t}])
        self.assertEqual(HeadHair(body, [strand], compact=True).direct_nodes, {0})
        self.assertEqual(HeadHair(body, [strand]).direct_nodes, set())

    def test_shared_head_vertex_uses_last_chain_in_draw_order(self):
        body = bytearray(128)
        struct.pack_into('<I', body, 48, 64)
        struct.pack_into('<I', body, 100, 112)
        first = SimpleNamespace(nodes=[{0: (1., 0., 0.), 1: (0., 1., 0.)}])
        last = SimpleNamespace(nodes=[{0: (0., 0., 1.)}])
        hair = HeadHair(body, [first, last], compact=True)
        self.assertEqual(hair.vertices[0][:2], (1, (0., 0., 1.)))
        self.assertEqual(hair.vertices[1][:2], (0, (0., 1., 0.)))

    def test_split_head_preserves_material_order_and_shared_vertex_joints(self):
        from model_format import Mesh
        from playback import skin_groups

        # Each original material fits. Their combined draws need 258 joints.
        subsets = ((0, tuple(range(255))), (1, (254, 255, 256)), (0, (254, 256, 257)))
        mesh = Mesh((), (), (), (), subsets)
        ids = [(i, 0, 0, 0) for i in range(258)]
        palettes = [{}]
        groups = list(skin_groups(mesh, ids, palettes, 0, True))
        self.assertEqual([list(p) for p in palettes], [list(range(255)), [254, 0, 255, 256, 257]])
        self.assertEqual([s for part, _, _ in groups for s in part.subsets], list(subsets))
        for part, local, skin in groups:
            bones = list(palettes[skin])
            for _, indices in part.subsets:
                for v in indices:
                    self.assertEqual(tuple(bones[i] for i in local[v]), ids[v])
