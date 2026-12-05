import struct
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from doax_chest import chest_weights
from model_pose import identity


class ChestMotionTest(unittest.TestCase):
    def test_height_step_in_the_default_scene_matches_the_us_executable(self):
        heights = (0, 0, 0, .02, .02, .02, 0, 0)
        matrices = []
        for y in heights:
            torso = identity()
            torso[13] = y
            matrices.append([torso])
        rig = Mock(data=struct.pack('<4f', .128, .85, 20., .25))
        rig.pos.return_value = 0
        rig.evaluate.side_effect = matrices
        # The US 0x64af0 record at +0x7c after each input torso matrix.
        expected = (0, 0, 0, -.46973658, -.36338031, -.22910784, .44582039, .44975635)
        actual = chest_weights(rig, {}, Mock(count=len(heights)), len(heights)-1)
        for result, reference in zip(actual, expected, strict=True):
            self.assertAlmostEqual(result, reference, places=6)


class ChestBindingTest(unittest.TestCase):
    def test_costume_binding_selects_second_stream_and_stops_at_sentinel(self):
        from chest import bindings, posed_positions, vertex_shapes
        from model_format import Mesh
        model, cat = bytearray(512), bytearray(256)
        struct.pack_into('<I', model, 24, 2)
        struct.pack_into('<I', model, 44, 64)
        struct.pack_into('<II', model, 68, 0, 4)
        struct.pack_into('<II', model, 128, 2, 288)
        struct.pack_into('<5I', cat, 0, 0, 20, 40, 64, 256)
        struct.pack_into('<4I', cat, 20, 4, 16, 0, 0)
        cat[36:38] = bytes((1, 0xfe))
        struct.pack_into('<4sIII', cat, 64, b'apv\0', 2, 16, 0xffffffff)
        # The low object field deliberately differs from the bound OBJ 1.
        struct.pack_into('<7I', cat, 80, 3, 2 << 16, 1, 0, 44, 68, 0)
        struct.pack_into('<6I', cat, 108, 72, 0, 84, 0, 96, 0)
        struct.pack_into('<I9f', cat, 132, 40, 1,2,3, 3,2,3, -1,2,3)
        bound = bindings(model, cat)
        mesh = Mesh((), (), (), (), (), ((0,288,40,2),))
        shapes = list(vertex_shapes(mesh, bound[1]))
        self.assertEqual([i for i,_ in shapes], [1])
        for weight, x in [(0., 1), (.5, 2), (-.5, 0)]:
            posed = posed_positions([(9,9,9)]*2, shapes, weight)
            self.assertEqual(posed, [(9,9,9),(x,2,3)])
