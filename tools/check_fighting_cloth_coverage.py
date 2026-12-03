"""List the handling of each original cloth record in the viewer’s selectable fighting outfits."""
import argparse
import csv
from pathlib import Path
import struct
import sys

from fighting_playback import FightingSkin
from viewer_session import FightingPose, open_session


def cloth_rows(session):
    start, end = struct.unpack_from('<2I', session.cat, 8)
    section = memoryview(session.cat)[start:end]
    skin = FightingSkin(session)
    simulated = {
        piece.record_offset
        for mesh in skin.cloths.values()
        for piece in getattr(mesh, 'pieces', (mesh,))
    }
    contact = skin.skirt
    for offset in range(0, len(section) - 7, 8):
        kind, record = struct.unpack_from('<II', section, offset)
        if kind == 255:
            if simulated or contact is not None:
                raise ValueError(f'{session.stem}: active cloth missing from CAT')
            return
        if kind != 2:
            continue
        mode, axis, parent, separate, obj = struct.unpack_from('5B', section, record)
        if record in simulated:
            simulated.remove(record)
            handling = 'simulation'
        elif contact is not None and (parent, obj) == (contact.parent, contact.obj):
            # The thigh-contact pass uses the first type-2 record on these outfits.
            handling = 'thigh-contact'
            contact = None
        else:
            handling = 'pending'
        yield (offset // 8, mode, axis, parent, separate, obj, handling)
    raise ValueError(f'{session.stem}: unterminated cloth directory')


def inventory(iso):
    def load(fighter, outfit):
        with iso.open('rb') as disc:
            return open_session(disc.fileno(), fighter, -1, outfit, fighter)

    first = load('kasumi', 0)
    if not isinstance(first, FightingPose):
        raise ValueError('Expected DOA2 Ultimate Disc 2 or DOA3 Japan 3.1')
    title = 'DOA2U' if first.ultimate else 'DOA3'
    for fighter, _ in first.characters:
        base = first if fighter == 'kasumi' else load(fighter, -1)
        for outfit, _ in base.outfits:
            session = base if outfit == base.outfit else load(fighter, outfit)
            for row in cloth_rows(session):
                yield (title, fighter, outfit, session.stem, *row)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', nargs='+', type=Path)
    args = parser.parse_args()
    writer = csv.writer(sys.stdout, lineterminator='\n')
    writer.writerow(['title', 'character', 'outfit', 'model', 'CAT_slot', 'mode', 'axis',
                     'parent', 'separate_draw', 'object', 'handling'])
    for disc in args.iso:
        writer.writerows(inventory(disc))
