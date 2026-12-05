import struct
import unittest
from tools.inspect_actions import read_actions


class ActionIndexTest(unittest.TestCase):
    def test_record_boundaries_aliases_and_conditional_operands(self):
        # An action plays one clip, waits, then requests a non-adjacent clip.
        index = [4, 4, 22, 0]
        code = [0, 61, 2, 1, 45, 0, 70, 1, 255, 0xf0, 7, 0, 4, 1, 255]
        bank = struct.pack("<I", 6+2*len(code)) + struct.pack("<15H2x4I", *code, *index)
        rows = list(read_actions(bank, {0: 2, 1: 1, 0xf0: 1, 255: 0}))
        self.assertEqual(rows[0]["ids"], [0, 1])
        self.assertEqual(rows[0]["commands"], [[0,61,2], [1,45], [0,70,1], [255]])
        self.assertTrue(rows[0]["terminated"])
        self.assertEqual(rows[1]["commands"][0], [0xf0,7])

    def test_truncated_command_cannot_consume_next_record(self):
        bank = struct.pack("<IHHH2x3I", 12, 0, 61, 255, 4, 8, 0)
        rows = list(read_actions(bank, {0: 2, 255: 0}))
        self.assertFalse(rows[0]["terminated"])
        self.assertTrue(rows[1]["terminated"])

    def test_retail_index_ends_with_one_zero_word(self):
        bank = struct.pack("<IHH1000IH", 8, 255, 0, *([4]*1000), 0)
        row, = read_actions(bank, {255: 0})
        self.assertEqual(row["ids"], list(range(1000)))
        self.assertTrue(row["terminated"])
        with self.assertRaisesRegex(ValueError, "Truncated"):
            list(read_actions(bank[:-1], {255: 0}))

    def test_reject_index_overlap(self):
        with self.assertRaisesRegex(ValueError, "overlaps"):
            list(read_actions(struct.pack("<3I", 4, 4, 0), {}))
