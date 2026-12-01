import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"app/src/main/python"))
from disc import Disc, MAGIC, SECTOR


class DiscTest(unittest.TestCase):
    def test_partition_offset_and_bad_xbe(self):
        with tempfile.TemporaryFile() as iso:
            base = 0x02080000
            header = bytearray(SECTOR)
            header[:20] = header[-20:] = MAGIC
            struct.pack_into("<II", header, 20, 33, 25)
            iso.seek(base+32*SECTOR)
            iso.write(header)
            iso.write(struct.pack("<HHIIBB",0,0,34,4,0,11)+b"default.xbe")
            iso.seek(base+34*SECTOR)
            iso.write(b"XBEH")
            iso.flush()
            disc = Disc(iso.fileno())
            self.assertEqual(disc.root[b"default.xbe"], (base+34*SECTOR,4))
            with self.assertRaisesRegex(ValueError, "未対応"):
                disc.executable()

    def test_pipe(self):
        reader, writer = os.pipe()
        try:
            with self.assertRaisesRegex(ValueError, "端末内"):
                Disc(reader)
        finally:
            os.close(reader)
            os.close(writer)
