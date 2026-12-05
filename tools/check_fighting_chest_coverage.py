"""List authored chest shapes and playback support for each selectable fighting model."""
import argparse
import csv
from pathlib import Path
import struct
import sys

from check_fighting_cloth_coverage import inventory


def chest_rows(session):
    start, end = struct.unpack_from('<2I', session.cat, 12)
    payload = memoryview(session.cat)[start:end]
    source = []
    if session.ultimate and payload[:4] == b'apv\0':
        count, = struct.unpack_from('<I', payload, 4)
        for slot in range(4, min(7, count)):
            offset, = struct.unpack_from('<I', payload, 8 + 4 * slot)
            if offset:
                source.append(f'APV-{slot}')
    elif not session.ultimate and payload[:8] == b'LNK\x000100':
        count, = struct.unpack_from('<I', payload, 8)
        if count >= 2:
            table, = struct.unpack_from('<I', payload, 16)
            entries, = struct.unpack_from('<I', payload, table)
            if entries >= 4:
                offset, = struct.unpack_from('<i', payload, table + 16)
                if offset > 0:
                    forms, = struct.unpack_from('<I', payload, table + offset)
                    if forms:
                        source.append(f'LNK-3/{forms}')

    if session.chest:
        expected = ['APV-4'] if session.ultimate else ['LNK-3/2']
        if source != expected:
            raise ValueError(f'{session.stem}: active controller disagrees with costume directory')
        yield ('+'.join(source), session.chest.obj, len(session.chest.shapes), 'simulation')
    else:
        yield ('+'.join(source), '', '', 'pending' if source else 'no-authored-chest-record')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', nargs='+', type=Path)
    args = parser.parse_args()
    writer = csv.writer(sys.stdout, lineterminator='\n')
    writer.writerow(['title', 'character', 'outfit', 'model', 'shapes', 'object', 'vertices', 'handling'])
    for path in args.iso:
        writer.writerows(inventory(path, chest_rows))
