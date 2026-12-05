import struct
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app/src/main/python'))
from fighting_cloth import SkirtBinding


class ClothBindingTest(unittest.TestCase):
    def test_duplicate_destinations_use_the_mesh_stride(self):
        points = [(1., 2., 3.), (4., 5., 6.)]
        for stride in (32, 36):
            with self.subTest(stride=stride):
                section = bytearray(128)
                section[5:7] = bytes((2, 1))
                struct.pack_into('<I', section, 0x44, 96)
                # The low bit continues the first particle's list across a UV seam.
                struct.pack_into('<3I', section, 96, 1, stride, 2*stride)
                binding = SkirtBinding.read(section, 0, 3, stride)
                self.assertEqual(binding.positions(points), {0: points[0], 1: points[0], 2: points[1]})
