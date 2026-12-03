"""Check every indexed action frame against the original fighter's command clock."""
import argparse
from pathlib import Path
import struct

from check_fighting_hair import Replay
from disc import Disc
from doa3_motion import read_clip
from fighting_costumes import catalog_from_iso
from unicorn.x86_const import UC_X86_REG_ESI
from viewer_session import action_bank, open_session


def action_sources(session, bank, action):
    if session.ultimate:
        update, cursor, clock, selection = 0xdf8a0, 0x8a75fc, 0x8a7618, 0x8a6bdc
    else:
        update, cursor, clock, selection = 0x8d8e0, 0x5cc77c, 0x5cc790, 0x5cb684
    native = Replay(session.ultimate, session.rig, b'', b'', register_hair=False)
    base = 0x1900000
    index, = struct.unpack_from('<I', bank, 0x54)
    start, = struct.unpack_from('<I', bank, index + 4*action)
    native.cpu.mem_write(base, bank)
    native.write(cursor, base+start)
    native.write(clock + 0x14, 1, 1, 1)  # source frame, next wait, next command
    clip = session.clips[session.clips.ACTION_BASE + action]
    switches_at_end = action in session.clips.switches
    release_tick = clip.count - 1 if switches_at_end else clip.count
    for tick in range(release_tick + 1):
        native.cpu.reg_write(UC_X86_REG_ESI, 0)
        native.call(update)
        slot, = struct.unpack('<H', native.cpu.mem_read(selection, 2))
        frame = native.read(clock+0x14)
        assert native.read(clock+0x30) == int(tick == release_tick), (action, tick, 'release clock')
        if tick == clip.count:
            break
        yield slot, frame - 1
        # Advance one integer MOT sample. The retail scheduler decides whether
        # to resume the script and may replace BOTH the source slot and time.
        native.write(clock+0x14, frame+1)


def check(session, bank, action):
    clip = session.clips[session.clips.ACTION_BASE + action]
    sources, events = {}, []
    previous = None
    for tick, (slot, frame) in enumerate(action_sources(session, bank, action)):
        if slot != previous:
            events.append((tick, slot, frame + 1))
            previous = slot
        if slot not in sources:
            sources[slot] = read_clip(session.clips.personal.data, slot, ultimate=session.ultimate)
        assert clip.sample(tick) == sources[slot].sample(frame), (action, tick, slot, frame)
    print(session.fighter, action, clip.count, 'frames; (action tick, MOT, one-based start)', events, flush=True)
    return clip.count


def audit(iso):
    edition, _, archives = catalog_from_iso(iso)
    entries = archives['doa2/datahdd.afs' if edition == 'DOA2 Ultimate Disc 2' else 'loadfile.afs']
    count = frames = people = 0
    with iso.open('rb') as f:
        disc = Disc(f.fileno())
        for who, _ in open_session(f.fileno(), 'kasumi', -1).characters:
            session = open_session(f.fileno(), who, -1, -1, who)
            if not session.clips.actions:
                continue
            people += 1
            name = action_bank(who)
            entry, = (item for item in entries.values() if item['name'].lower() == name and item['size'])
            bank = disc.read(entry['offset'], entry['size'])
            for action in session.clips.actions:
                frames += check(session, bank, action)
                count += 1
    print(edition, people, 'fighters,', count, 'actions,', frames, 'source frames')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('iso', type=Path)
    audit(cli.parse_args().iso)
