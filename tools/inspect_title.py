"""Inventory an original Xbox title using directory and default.xbe reads only."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app/src/main/python"))
from disc import Disc


def inspect(path):
    with path.open("rb") as source:
        disc = Disc(source.fileno())
        files = [{"path": name.decode("latin-1"), "offset": offset, "size": size}
                 for name, offset, size in disc.files()]
        return dict(image=path.name, bytes=disc.length, partition=disc.base,
                    executable=disc.identity(), files=files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("iso", type=Path)
    print(json.dumps(inspect(parser.parse_args().iso), indent=2, ensure_ascii=False))
