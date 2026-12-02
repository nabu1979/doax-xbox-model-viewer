import struct
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from doa2u_head import head_parts, restore_member


class UltimateHeadTest(unittest.TestCase):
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
        script = bytes((2,1,9, 1,17,2, 1,1,1, 1,21,3, 0))
        data = struct.pack('<8I', 32,20,32+len(script),0,0, 2,0xffffffff,12) + script
        self.assertEqual(head_parts(data), {1:1, 17:2, 21:3})
        with self.assertRaisesRegex(ValueError, 'Unterminated'):
            head_parts(
                struct.pack('<8I', 32,20,32+len(script)-1,0,0, 2,0xffffffff,12) + script[:-1])
