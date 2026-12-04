import struct
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app/src/main/python"))
from secondary import HeadHair, project


class StrandSkinTest(unittest.TestCase):
    def test_shandy_attachment_uses_the_wearers_mesh_number(self):
        from secondary import tie_objects

        self.assertEqual(tie_objects(85, 'leifang'), (0,))
        self.assertEqual(tie_objects(85, 'hitomi'), (3,))
        self.assertEqual(tie_objects(266, 'lisa'), (3,))
        self.assertEqual(tie_objects(266, 'tina'), ())

    def test_translation_weights_recover_authored_points_including_extremes(self):
        from secondary import translation_corners, translation_weights

        corners = translation_corners(2.)
        for point in ((-2., -2., -2.), (2., 2., 2.), (1., -1.5, 0.25)):
            weights = translation_weights(point, 2.)
            self.assertGreaterEqual(min(weights), 0.)
            self.assertAlmostEqual(sum(weights), 1.)
            for axis in range(3):
                self.assertAlmostEqual(sum(w*p[axis] for w,p in zip(weights,corners)), point[axis])

    def test_local_box_keeps_boundary_points_and_clamps_each_axis(self):
        bounds = (-1., 2., 3., 5., -4., -2.)
        boundary = (2., 4., -4.)
        self.assertIs(project(boundary, 7, bounds), boundary)
        self.assertEqual(project((-2., 7., -3.), 7, bounds), (-1., 5., -3.))

    def test_ties_follow_the_resource_and_keep_the_attachment_draw_order(self):
        from secondary import tie_attachments

        data = bytearray(1100)
        # Both attachments follow their strands. The object 3 draw precedes 2.
        targets = (2, 3, 2, 3, 2, 3, 2, 3, 3, 2)
        for slot, obj in enumerate(targets):
            record = 100 + 96*slot
            if slot < 8:
                struct.pack_into('<2I', data, 8*slot, 1, record)
                struct.pack_into('<I', data, record+76, record+80)
                struct.pack_into('<2H', data, record+80, 0xfff8, obj)
            else:
                struct.pack_into('<2I', data, 8*slot, 0, record)
                data[record+4:record+6] = bytes((0xfd, obj))
                struct.pack_into('<3f', data, record+36, 1., 1., 1.)
        struct.pack_into('<I', data, 80, 0xff)
        self.assertEqual(list(tie_attachments(data, (2, 3))),
                         [(3, [1, 3, 5, 7]), (2, [0, 2, 4, 6])])
        # Moving only object 3 to the pelvis must preserve submission order.
        data[100 + 96*8 + 1] = 2
        self.assertEqual(list(tie_attachments(data, {2: (0, 4), 3: (2, 4)})),
                         [(3, [1, 3, 5, 7]), (2, [0, 2, 4, 6])])
        with self.assertRaises(ValueError):
            list(tie_attachments(data, (2, 3)))
        data[100 + 96*8 + 1] = 0
        struct.pack_into('<H', data, 100+82, 3)
        with self.assertRaises(ValueError):
            list(tie_attachments(data, (2, 3)))

    def test_rigid_accessory_keeps_its_authored_offset(self):
        from secondary import attachment_records

        data = bytearray(96)
        struct.pack_into('<4I', data, 0, 0, 24, 0xff, 0)
        data[28:30] = bytes((0xfd, 6))
        struct.pack_into('<3f', data, 60, 1., 1., 1.)
        struct.pack_into('<3f', data, 76, 0., .25, -.125)
        self.assertEqual(list(attachment_records(data, {6: (0, 0)})),
                         [(6, [], (0., .25, -.125))])
        struct.pack_into('<f', data, 80, float('nan'))
        with self.assertRaises(ValueError):
            list(attachment_records(data, {6: (0, 0)}))

    def test_tie_layout_respects_the_wearers_registered_variant(self):
        from secondary import verified_tie_layout

        self.assertEqual(verified_tie_layout(109, 'tina')[3], (2, 5))
        self.assertEqual(verified_tie_layout(109, 'christie'), {1: (0, 4), 2: (2, 5), 3: (2, 5)})
        self.assertEqual(verified_tie_layout(64, 'christie')[2], (0, 3))
        self.assertEqual(verified_tie_layout(64, 'tina'), {3: (0, 3)})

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

    def test_chest_anchor_preserves_physics_root(self):
        from secondary import Strand
        strand = Strand(0, .1, .01, .2, .4, (.1, .2, .3), (0., 0., 0.), 1., 0.,
                        [], [], {}, anchored_draw=True)
        self.assertEqual(strand.draw_root, (0., 0., 0.))
        self.assertEqual(strand.root, (.1, .2, .3))

    def test_rounded_sphere_contact_before_angle_quantization(self):
        from doax_rigid import contact
        p = (-0.10934853553771973, -0.029517948627471924, -0.07666657865047455)
        args = (0., .07999999821186066, .007999999448657036, .18299999833106995)
        value, hit = contact(p, 4, args)
        self.assertTrue(hit)
        self.assertEqual(value, (-.113434799015522, -.033610545098781586, -.07983049750328064))
