from io import BytesIO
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
    def test_afs_filename_batches_preserve_index_and_ignore_trailing_fields(self):
        from afs_extract import read_entries

        count = 1025
        payload = 16 + count * 8
        directory = payload + count
        table = b"".join(struct.pack("<II", payload+i, 1) for i in range(count))
        names = [f"outfit{i}.xpr" for i in range(count)]
        records = b"".join(name.encode().ljust(32, b"\0") + b"x"*16 for name in names)
        archive = (struct.pack("<4sI", b"AFS\0", count) + table +
                   struct.pack("<II", directory, len(records)) + bytes(count) + records)
        entries = read_entries(BytesIO(archive))
        self.assertEqual([e.name for e in entries], names)
        self.assertEqual([e.offset for e in entries], list(range(payload, directory)))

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

    def test_inventory_reads_secondary_executable_and_nested_archive(self):
        from tools.inspect_title import inspect

        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "untitled.iso"
            with path.open("w+b") as iso:
                image(iso)
                base = 0x02080000
                iso.seek(base + 36*SECTOR)
                second = bytearray(iso.read(512))
                struct.pack_into("<I", second, 0x140+8, 0x87654321)
                archive = bytearray(116)
                struct.pack_into("<4sIIIII", archive, 0, b"AFS\0", 1, 32, 4, 68, 48)
                archive[32:36] = b"XPR0"
                archive[68:78] = b"hit001.xpr"
                nested = record(b"LOADFILE.AFS", 39, len(archive))
                directory = (record(b"DEFAULT.XBE", 36, 512, right=7).ljust(28, b"\0") +
                             record(b"FIGHT.XBE", 38, 512, right=13).ljust(24, b"\0") +
                             record(b"DATA", 35, len(nested), folder=True))
                iso.seek(base+32*SECTOR+24)
                iso.write(struct.pack("<I", len(directory)))
                for sector, data in [(34,directory), (35,nested), (38,second), (39,archive)]:
                    iso.seek(base+sector*SECTOR)
                    iso.write(data)
            result = inspect(path)
            self.assertEqual({e["title_id"] for e in result["executables"]}, {"12345678","87654321"})
            self.assertEqual(result["executable"]["path"], "default.xbe")
            row, = result["archives"]
            self.assertEqual(row["path"], "data/loadfile.afs")
            member, = row["members"]
            self.assertEqual((member["index"], member["name"], member["size"]), (0,"hit001.xpr",4))
            with path.open("rb") as iso:
                iso.seek(member["offset"])
                self.assertEqual(iso.read(4), b"XPR0")
