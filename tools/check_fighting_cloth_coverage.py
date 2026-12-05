"""List original cloth panels or hair and accessory chains in the viewer’s selectable fighting outfits."""
import argparse
import csv
from pathlib import Path
import struct
import sys

from fighting_hair import garment_binding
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


def strand_rows(session):
    start, end = struct.unpack_from('<2I', session.cat, 8)
    section = memoryview(session.cat)[start:end]
    hair = FightingSkin(session).hair
    active = iter(hair.strands if hair else ())
    for offset in range(0, len(section) - 7, 8):
        kind, record = struct.unpack_from('<II', section, offset)
        if kind == 255:
            if next(active, None) is not None:
                raise ValueError(f'{session.stem}: active strand missing from CAT')
            return
        if kind != 1:
            continue
        count, parent, source, mode = section[record:record+4]
        resource, = struct.unpack_from('<I', section, record+76)
        selector, obj = struct.unpack_from('<2H', section, resource)
        key = garment_binding(selector, obj, parent)
        selected = session.has_hair and (parent == 1 or key in session.body_strands)
        if selected:
            strand = next(active, None)
            first_object = obj if selector >= 0xfffe else selector
            if strand is None or (strand.parent, strand.head) != (parent, first_object):
                raise ValueError(f'{session.stem}: active strand differs from CAT slot {offset//8}')
        yield (offset//8, count, parent, source, mode, selector, obj, 'simulation' if selected else 'pending')
    raise ValueError(f'{session.stem}: unterminated strand directory')


def inventory(iso, records=cloth_rows):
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
            for row in records(session):
                yield (title, fighter, outfit, session.stem, *row)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', nargs='+', type=Path)
    parser.add_argument('--strands', action='store_true', help='List type-1 hair and accessory chains instead of cloth panels')
    args = parser.parse_args()
    writer = csv.writer(sys.stdout, lineterminator='\n')
    columns = (['links', 'parent', 'source', 'mode', 'selector', 'object_field'] if args.strands else
               ['mode', 'axis', 'parent', 'separate_draw', 'object'])
    writer.writerow(['title', 'character', 'outfit', 'model', 'CAT_slot', *columns, 'handling'])
    for disc in args.iso:
        writer.writerows(inventory(disc, strand_rows if args.strands else cloth_rows))
