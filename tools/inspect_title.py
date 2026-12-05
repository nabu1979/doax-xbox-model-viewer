"""Inventory disc files, root executables and CRI AFS indexes with bounded reads."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app/src/main/python"))
from afs_extract import read_entries
from disc import Disc, SUPPORTED_XBE


# Executable hashes from the upstream ports, not hashes inferred from the image filename.
EDITIONS = {
    SUPPORTED_XBE: "DOAX US",
    "30d5bd3ff363afb72ea4d5058537013e284df0930f1921d345aeaf44af288a0c": "DOA2 Ultimate Disc 2",
    "469cb086048020d04fbc45b05fd5c470b479f06013d77d736c0ea11df5de85df": "DOA3 Japan 3.1",
}


class ArchiveView:
    """Expose one archive to the AFS metadata reader using archive-relative offsets."""
    def __init__(self, disc, start, size):
        self.disc, self.start, self.size = disc, start, size
        self.pos = 0

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = (0, self.pos, self.size)[whence] + offset
        if not 0 <= self.pos <= self.size:
            raise ValueError("AFS seek outside disc member")
        return self.pos

    def read(self, size):
        size = min(size, self.size-self.pos)
        data = self.disc.read(self.start+self.pos, size)
        self.pos += len(data)
        return data


def inspect(path):
    with path.open("rb") as source:
        disc = Disc(source.fileno())
        files, executables, archives = [], [], []
        for name, offset, size in disc.files():
            filename = name.decode("latin-1")
            files.append(dict(path=filename, offset=offset, size=size))
            if name.endswith(b".xbe") and b"/" not in name:
                identity = disc.identity(name)
                executables.append(dict(path=filename, edition=EDITIONS.get(identity["sha256"]), **identity))
            if name.endswith(b".afs"):
                try:
                    entries = read_entries(ArchiveView(disc, offset, size))
                except ValueError as error:
                    archives.append(dict(path=filename, error=str(error)))
                    continue
                members = [dict(index=i, name=e.name, offset=offset+e.offset, size=e.size)
                           for i, e in enumerate(entries) if e.size]
                archives.append(dict(path=filename, entries=len(entries), members=members))
        default = next((e for e in executables if e["path"] == "default.xbe"), None)
        return dict(image=path.name, bytes=disc.length, partition=disc.base, executable=default,
                    executables=executables, archives=archives, files=files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("iso", type=Path)
    print(json.dumps(inspect(parser.parse_args().iso), indent=2, ensure_ascii=False))
