"""Decode the sparse slot directories in the fighting games' t_*.mot files."""
import argparse
import math
from pathlib import Path
import struct

from disc import Disc
from doa3_motion import decode_clip
from fighting_costumes import catalog_from_iso


def sparse_clips(data, ultimate):
    rows = []
    seen = set()
    for pos in range(0, len(data) - 7, 8):
        slot, table = struct.unpack_from('<II', data, pos)
        if slot == 0xffffffff:
            if table or not rows:
                raise ValueError('Invalid sparse MOT terminator')
            break
        if slot >= 1024 or slot in seen or table % 4 or table + 176 > len(data):
            raise ValueError('Invalid sparse MOT directory')
        rows.append((slot, table))
        seen.add(slot)
    else:
        raise ValueError('Unterminated sparse MOT directory')
    ordered = sorted({table for _, table in rows})
    previous = dict(zip(ordered, [pos + 8] + [table + 176 for table in ordered[:-1]]))
    for slot, table in rows:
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
