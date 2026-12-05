"""Replay the tag partner's authored motion clock on both player sides of each registered opening."""
import argparse
import csv
import hashlib
from pathlib import Path
import struct

from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_EBX, UC_X86_REG_EDI, UC_X86_REG_ESI

from check_fighting_tag_banks import check_slots
from check_fighting_tag_pairs import PairDispatch, dispatch_rows
from disc import Disc
from fighting_costumes import catalog_from_iso
from viewer_session import action_bank, open_session


def partner_frames(dispatch, bank, motion):
    native = dispatch.native
    cpu = native.cpu
    ultimate = dispatch.ultimate
    record, script = dispatch.partner_record
    assert dispatch.partner_opening(record, script) == (motion, 1)
    # check_slots runs the game's own tag loader. The actor's MOT root points to the resulting directory.
    check_slots(native, bank.data, bank)
    native.write(record + (0x78 if ultimate else 0x74), 0x1900000)
    native.write(0x87ad34 if ultimate else 0x30e3fc, 0x3f800000)
    if not ultimate:
        cpu.mem_write(0x598e80, bytes([1]))  # normal gameplay
        # The caller at 0x9cda9 discards the sound backend result; it still records the sound request.
        cpu.mem_write(0xa56e0, bytes([0xc3]))
    count = bank.frame_counts[motion]
    clock, update, sample, finish = ((0xeeef0, 0xefd00, 0xf0480, 0xf1560) if ultimate
                                    else (0x9f540, 0x9c640, 0x9d5a0, 0x9f690))
    trace = []
    reached = None
    for tick in range(4*count+240):
        # Same order as the respective gameplay tick. The game owns both the integer and fractional clock.
        cpu.reg_write(UC_X86_REG_ESI if ultimate else UC_X86_REG_EDI, record)
        native.call(clock)
        if ultimate:
            native.call(update, record)
        else:
            cpu.reg_write(UC_X86_REG_EBX, record)
            native.call(update)
        native.call(sample, record)
        slot, frame = struct.unpack('<2H', cpu.mem_read(record + (0x44 if ultimate else 0x40), 4))
        fraction, = struct.unpack('<f', cpu.mem_read(record + (0x6c if ultimate else 0x68), 4))
        active = bool(native.read(record) & 3)
        trace.append((slot, frame, fraction, active))
        cpu.reg_write(UC_X86_REG_EAX, record)
        native.call(finish)
        if reached is None and (slot, frame) == (motion, count):
            reached = tick
        if slot != motion or not active or (reached is not None and tick >= reached+2):
            break
    else:
        raise ValueError('Original partner clock did not reach a motion boundary')
    return trace


def clock_assets(iso):
    _, _, archives = catalog_from_iso(iso)
    with iso.open('rb') as file:
        disc = Disc(file.fileno())
        roster = open_session(file.fileno(), 'kasumi', -1)
        ultimate = roster.ultimate
        archive = archives['doa2/datahdd.afs' if ultimate else 'loadfile.afs']
        entries = {item['name'].lower(): item for item in archive.values()}
        banks, actors, names = {}, {}, {}
        for name, _ in roster.characters:
            session = open_session(file.fileno(), name, -1, fighter=name)
            item = entries.get(action_bank(name))
            if item and item['size'] >= 0x88:
                names[session.select] = name
                actors[session.select] = session
                banks[session.select] = disc.read(item['offset'], item['size'])
    return roster, banks, actors, names


def audit(iso):
    roster, banks, actors, names = clock_assets(iso)
    ultimate = roster.ultimate
    rows = {}
    for actor, session in actors.items():
        paired = session.paired_tags
        for entry, partner, local, remote, _ in dispatch_rows(roster.rig, actor, ultimate):
            if partner not in banks or actor not in actors[partner].clips.tags:
                continue
            motions = actors[partner].clips.tags[actor]
            base, = struct.unpack_from('<I', banks[actor])
            action, = struct.unpack_from('<H', banks[actor], base + 8*local)
            sides = []
            for side in (0, 1):
                dispatch = PairDispatch(roster.rig, ultimate)
                dispatch.dispatch_side(entry, actor, partner, local, remote, banks[partner], side)
                slot, start = dispatch.opening(banks[actor], action)
                key = session.clips.TAG_BASE + partner*session.clips.TAG_SLOTS + slot
                if key not in paired:
                    break
                assert start == 1
                opposite = paired[key]
                sides.append(partner_frames(dispatch, motions, opposite))
            if not sides:
                continue
            assert len(sides) == 2 and sides[0] == sides[1]
            trace = sides[0]
            count = motions.frame_counts[opposite]
            reached = next((i+1 for i, (m,f,_,_) in enumerate(trace) if (m,f)==(opposite,count)), 0)
            assert reached and all(m == opposite and 1 <= f <= count for m,f,_,_ in trace[:reached])
            frames = [f for _,f,_,_ in trace[:reached]]
            assert frames[0] == 1 and all(b-a in (0, 1) for a,b in zip(frames, frames[1:]))
            repeats = reached-count
            signature = hashlib.sha256()
            for state in trace:
                signature.update(struct.pack('<HHf?', *state))
            last_slot, last_frame, _, active = trace[-1]
            tag = ('DOA2U' if ultimate else 'DOA3', names[actor], names[partner], slot, opposite)
            result = (*tag, count, reached, repeats, len(trace)-reached, last_slot, last_frame, int(active), signature.hexdigest())
            if tag in rows:
                assert rows[tag] == result
            rows[tag] = result
    assert len(rows) == sum(len(s.paired_tags) for s in actors.values())
    return sorted(rows.values())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--csv', type=Path, help='Write the observed first pass and the next two native ticks')
    args = parser.parse_args()
    rows = audit(args.iso)
    if args.csv:
        with args.csv.open('w', newline='') as file:
            writer = csv.writer(file, lineterminator='\n')
            writer.writerow(('title', 'actor', 'partner', 'actor_mot', 'partner_mot', 'mot_frames', 'ticks_to_last',
                             'repeated_frames', 'extra_ticks', 'last_mot', 'last_frame', 'active', 'clock_sha256'))
            writer.writerows(rows)
    print(len(rows), 'ordered partner clocks,', sum(r[6] for r in rows), 'ticks to the final MOT frame on each side')
