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
