from pathlib import Path
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app/src/main/python"))
from disc import Disc, MAGIC, SECTOR


def record(name, sector, size, *, folder=False, right=0):
    return struct.pack("<HHIIBB", 0, right, sector, size, 16 if folder else 0, len(name)) + name


def image(iso, cyclic=False):
    base = 0x02080000
    header = bytearray(SECTOR)
    header[:20] = header[-20:] = MAGIC
    root = record(b"DEFAULT.XBE", 36, 512, right=7).ljust(28, b"\0")
    child = record(b"loop", 35, 18, folder=True) if cyclic else record(b"file.bin", 37, 1)
    root += record(b"Data", 35, len(child), folder=True)
    struct.pack_into("<II", header, 20, 34, len(root))
    executable = bytearray(512)
    executable[:4] = b"XBEH"
    cert = 0x140
    struct.pack_into("<II", executable, 0x104, 65536, len(executable))
    struct.pack_into("<I", executable, 0x118, 65536+cert)
    struct.pack_into("<III", executable, cert, 0xb0, 0, 0x12345678)
    executable[cert+12:cert+16] = "仮組".encode("utf-16-le")
    struct.pack_into("<4I", executable, cert+0xa0, 2, 0, 1, 42)
    for sector, data in [(32, header), (34, root), (35, child), (36, executable), (37, b"x")]:
        iso.seek(base+sector*SECTOR)
        iso.write(data)
    iso.flush()


class TitleInventoryTest(unittest.TestCase):
    def test_nested_extents_and_certificate(self):
        with tempfile.TemporaryFile() as iso:
            image(iso)
            disc = Disc(iso.fileno())
            files = {p:(off,n) for p,off,n in disc.files()}
            self.assertEqual(disc.read(*files[b"data/file.bin"]), b"x")
            identity = disc.identity()
            self.assertEqual((identity["title"], identity["title_id"], identity["region"],
                              identity["disc"], identity["version"]), ("仮組", "12345678", 2, 1, 42))

    def test_directory_cycle(self):
        with tempfile.TemporaryFile() as iso:
            image(iso, cyclic=True)
            with self.assertRaisesRegex(ValueError, "サブディレクトリ"):
                list(Disc(iso.fileno()).files())
