"""Decode the sparse slot directories in the fighting games' t_*.mot files."""
import argparse
import math
from pathlib import Path

from disc import Disc
from doa3_motion import decode_clip, sparse_directory
from fighting_costumes import catalog_from_iso


def sparse_clips(data, ultimate):
    slots, previous = sparse_directory(data)
    for slot, table in slots.items():
        yield slot, decode_clip(data, table, previous[table], ultimate)


def inspect(path):
    edition, _, archives = catalog_from_iso(path)
    ultimate = edition == 'DOA2 Ultimate Disc 2'
    entries = archives['doa2/datahdd.afs' if ultimate else 'loadfile.afs']
    total = frames = bundles = 0
    with path.open('rb') as source:
        disc = Disc(source.fileno())
        for index, entry in entries.items():
            name = entry['name'].lower()
            if not (name.startswith('t_') and name.endswith('.mot') and entry['size']):
                continue
            rows = []
            for slot, clip in sparse_clips(disc.read(entry['offset'], entry['size']), ultimate):
                for tick in (0, clip.count // 2, clip.count - 1):
                    assert all(map(math.isfinite, clip.sample(tick)))
                rows.append((slot, clip.count))
                frames += clip.count
            print(index, name, rows)
            bundles += 1
            total += len(rows)
    print(edition, bundles, 'files,', total, 'clips,', frames, 'frames')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    inspect(parser.parse_args().iso)
