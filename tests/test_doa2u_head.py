import struct
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from doa2u_head import head_parts, primary_draws, restore_member
from doa3_neck import joint_records
from check_doa2u_bust import Geometry, check_pose


class UltimateHeadTest(unittest.TestCase):
    def test_untextured_draw_uses_diffuse_and_does_not_consume_a_texture_index(self):
        from model_format import DiffuseMaterial, read_mesh

        model = bytearray(512)
        model[20:24] = b'MDL\0'
        struct.pack_into('<II', model, 24, 1, 0)
        struct.pack_into('<I', model, 40, 48)
        model[48:52] = b'OBJ\0'
        struct.pack_into('<II', model, 52, 0, 4)
        struct.pack_into('<4I', model, 80, 3, 352, 3, 448)
        draw = 48 + 160
        struct.pack_into('<II', model, draw, 0x80000000, 128)
        color = (.25, .5, 1., 1.)
        struct.pack_into('<4f', model, draw + 32, *color)
        struct.pack_into('<4I', model, draw + 112, 32, 0, 1, 2)
        for i, (x, y) in enumerate(((0., 0.), (1., 0.), (0., 1.))):
            struct.pack_into('<8f', model, 352 + 32*i, x, y, 0., 0., 0., 1., x, y)
        struct.pack_into('<3H', model, 448, 0, 1, 2)

        self.assertEqual(read_mesh(model, 0, ultimate=True).subsets,
                         ((DiffuseMaterial(color), (0, 1, 2)),))
        with self.assertRaises(ValueError):
            read_mesh(model, 0)

    def test_full_body_seam_check_detects_an_open_joint_with_unchanged_topology(self):
        from check_doa2u_body_seams import check
        edge = Geometry([(0., 0., 0.), (1., 0., 0.)], ())
        guard = {21: edge, 23: edge}
        links = {(21, 23): [(0, 0), (1, 1)]}
        self.assertEqual(check(guard, links, guard), 0.)
        moved = Geometry([(0., .001, 0.), edge.vertices[1]], ())
        with self.assertRaisesRegex(ValueError, "OBJ 21 and 23"):
            check(guard, links, {21: edge, 23: moved})

    def test_resource_word_order_and_partial_tail(self):
        seed = 5489
        # The first two outputs of the standard single-seed MT19937 vector.
        stream = [3499211612, 581869302]
        masks = [(v + 0x31415926) & 0xffffffff for v in stream]
        magic = int.from_bytes(b'XPR0', 'little')
        header = struct.pack('<III', magic ^ seed, 21, 12)
        data = header + struct.pack('<II', masks[0] ^ 1, masks[1] ^ 2) + b'x'
        expect = struct.pack('<4sIIIIc', b'XPR0', 21, 12, 1, 2, b'x')
        self.assertEqual(restore_member(data, companion=False), expect)
        self.assertEqual(restore_member(expect, companion=False), expect)

    def test_companion_only_transforms_the_declared_span(self):
        header = struct.pack('<5I', 0x20 ^ 5489, 20, 24, 0, 0)
        data = header + bytes(24) + b'tail'
        decoded = restore_member(data, companion=True)
        self.assertEqual(decoded[:20], struct.pack('<5I', 0x20, 20, 24, 0, 0))
        self.assertNotEqual(decoded[20:44], bytes(24))
        self.assertEqual(decoded[44:], b'tail')
        with self.assertRaisesRegex(ValueError, 'outside'):
            restore_member(data[:43], companion=True)

    def test_only_rigid_head_and_eyes_are_selected(self):
        script = bytes((2,1,9, 1,0,11, 1,17,2, 1,1,1, 1,21,3, 0))
        data = struct.pack('<11I', 32,20,44+len(script),0,0, 2,0xffffffff,24,1,0,0) + script
        self.assertEqual(head_parts(data), {1:1, 17:2, 21:3})
        self.assertEqual(head_parts(data, bust=True), {0:11, 1:1, 17:2, 21:3})
        with self.assertRaisesRegex(ValueError, 'Unterminated'):
            head_parts(
                struct.pack('<11I', 32,20,44+len(script)-1,0,0, 2,0xffffffff,24,1,0,0) + script[:-1])

    def test_primary_draw_descriptor_can_follow_a_scalar(self):
        script = bytes((1, 0, 7, 0))
        def companion(descriptors):
            return struct.pack('<5I', 32, 20, 20 + len(descriptors) * 8 + len(script), 0, 0) + b''.join(
                struct.pack('<II', value, kind) for value, kind in descriptors) + script
        self.assertEqual(list(primary_draws(companion([(2, 12), (24, 1), (0, 0)]))), [(1, 0, 7)])
        for bad in ([(2, 12), (0, 0)], [(24, 1), (24, 1), (0, 0)], [(4, 1), (0, 0)]):
            with self.subTest(descriptors=bad), self.assertRaises(ValueError):
                list(primary_draws(companion(bad)))

    def test_doa3_zero_flags_swap_only_the_parent_wrist(self):
        for a, b, expected in [(5, 20, (5, 19)), (11, 19, (11, 20)), (19, 0, (19, 0))]:
            header = struct.pack('<5I', 1, 20, 20, 20, 20)
            record = struct.pack('<2I4B', 180, 20, 7, a, b, 0) + bytes(164)
            cat = header + struct.pack('<2I', 8, 0) + record
            self.assertEqual(set(joint_records(cat)), {expected})
            with self.assertRaisesRegex(ValueError, 'Unsupported CAT joint'):
                joint_records(cat, skip_empty_slots=True)

    def test_empty_joint_slots_are_specific_to_ultimate(self):
        header = struct.pack('<5I', 32, 20, 20, 20, 20)
        record = struct.pack('<2I4B', 184, 24, 30, 1, 0, 1) + bytes(164)
        def companion(slot):
            return header + struct.pack('<3I', 12, slot, 0) + record

        with self.assertRaisesRegex(ValueError, 'record span'):
            joint_records(companion(1))
        result = joint_records(companion(1), skip_empty_slots=True)
        self.assertEqual(set(result), {(1, 0)})
        obj, frames, targets = result[1, 0]
        self.assertEqual((obj, len(frames), len(targets)), (30, 160, 4))
        with self.assertRaisesRegex(ValueError, 'record span'):
            joint_records(companion(2), skip_empty_slots=True)

    def test_seam_check_tracks_bound_vertices_even_when_a_duplicate_stays_put(self):
        origin = (0., 0., 0.)
        rigid = Geometry([origin], ())
        neutral = {1: rigid, 30: Geometry([origin, origin], ())}
        pose = {1: rigid, 30: Geometry([origin, (0.001, 0., 0.)], ())}
        links = [(0, 1, 0), (1, 1, 0)]
        self.assertEqual(check_pose(neutral, links, neutral), 0.)
        with self.assertRaisesRegex(ValueError, 'seam exceeds'):
            check_pose(neutral, links, pose)
