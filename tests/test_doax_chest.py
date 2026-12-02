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
