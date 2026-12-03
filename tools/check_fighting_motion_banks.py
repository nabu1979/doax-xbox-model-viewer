"""Read each distinct personal MOT clip on a supported DOA2U or DOA3 disc."""
import argparse
import math
from pathlib import Path
import struct

from afs_extract import read_entries
from disc import Disc
from doa3_motion import Disc2PackedRootClip, PersonalMotionBank, read_clip
from inspect_title import ArchiveView
from viewer_session import DOA2U_PACKED_MOTIONS, FightingPose, open_session, personal_bank, personal_bank_entries


def audit(iso):
    with iso.open('rb') as source:
        session = open_session(source.fileno(), 'kasumi', -1)
        if not isinstance(session, FightingPose):
            raise ValueError('Select a supported fighting-game ISO')
        disc = Disc(source.fileno())
        path = b'doa2/datahdd.afs' if session.ultimate else b'loadfile.afs'
        _, offset, size = next(entry for entry in disc.files() if entry[0] == path)
        entries = read_entries(ArchiveView(disc, offset, size))
        banks = personal_bank_entries(entries, ultimate=session.ultimate)
        total_slots = total_clips = 0
        for fighter, _ in session.characters:
            member = entries[banks[personal_bank(fighter)]]
            bank = disc.read(offset + member.offset, member.size)
            tables = {}
            for slot in range(len(bank)//4):
                pointer, = struct.unpack_from('<I', bank, slot*4)
                if pointer == 0:
                    break
                tables.setdefault(pointer, slot)
            else:
                raise ValueError('Unterminated personal MOT directory')
            packed = []
            indexed = PersonalMotionBank(bank, session.ultimate)
            assert set(indexed.tables.values()) == set(tables)
            for first_slot in tables.values():
                clip = read_clip(bank, first_slot, ultimate=session.ultimate)
                app_clip = indexed[first_slot]
                assert app_clip.count == indexed.frame_counts[first_slot] == clip.count
                for frame in (0, clip.count//2, clip.count-1):
                    pose = app_clip.sample(frame)
                    assert pose == clip.sample(frame) and all(map(math.isfinite, pose))
                if isinstance(clip, Disc2PackedRootClip):
                    packed.append(first_slot)
            expected = DOA2U_PACKED_MOTIONS.get(fighter, ()) if session.ultimate else ()
            assert tuple(packed) == expected, (fighter, packed, expected)
            print(fighter, slot, 'slots,', len(tables), 'distinct clips, packed rotations', packed)
            total_slots += slot
            total_clips += len(tables)
    print(session.edition, total_slots, 'slots,', total_clips, 'distinct personal clips')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('iso', type=Path)
    audit(cli.parse_args().iso)
