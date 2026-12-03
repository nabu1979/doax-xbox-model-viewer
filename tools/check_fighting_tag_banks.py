"""Check both editions' ordered tag MOT selection and original actor-slot installation."""
import argparse
from pathlib import Path
import struct

from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDX, UC_X86_REG_ESI
from check_fighting_hair import Replay
from disc import Disc
from doa3_motion import tag_member
from fighting_costumes import catalog_from_iso
from inspect_tag_motions import sparse_clips
from rig import Rig


def selected_file(native, actor, partner):
    cpu = native.cpu
    if native.ultimate:
        record = 0x1900000
        cpu.mem_write(record+4, bytes((partner, actor)))
        cpu.reg_write(UC_X86_REG_ESI, record)
        cpu.emu_start(0xd520f, 0xd5243, count=32)
        return struct.unpack('<H', cpu.mem_read(record+8, 2))[0]
    # Use the caller's own select-to-style lookup before its 19x19 table.
    cpu.reg_write(UC_X86_REG_EAX, partner)
    cpu.reg_write(UC_X86_REG_EDX, actor)
    cpu.emu_start(0x85bc0, 0x85bcc, count=2)
    cpu.emu_start(0x85bf0, 0x85c05, count=8)
    return cpu.reg_read(UC_X86_REG_EAX) & 0xffff


def check_slots(native, data, bank):
    cpu = native.cpu
    base, directory, other = 0x1910000, 0x1900000, 0x1902000
    actor = 2
    actor_table = 0x87d07c if native.ultimate else 0x5a0d60
    native.write(actor_table, other, other, directory, other)
    blank = b'\xff' * 4096
    cpu.mem_write(directory, blank)
    cpu.mem_write(other, blank)
    cpu.mem_write(base, data)
    if native.ultimate:
        native.call(0xd3520, actor, base)
    else:
        cpu.reg_write(UC_X86_REG_EAX, actor)
        cpu.reg_write(UC_X86_REG_ECX, base)
        native.call(0x835c0)
    pointers = struct.unpack('<1024I', cpu.mem_read(directory, 4096))
    assert {i for i, v in enumerate(pointers) if v != 0xffffffff} == set(bank.tables)
    assert cpu.mem_read(other, 4096) == blank
    for slot, table in bank.tables.items():
        assert pointers[slot] == base + table
        tracks = struct.unpack_from('<44I', data, table)
        installed = struct.unpack('<44I', cpu.mem_read(pointers[slot], 176))
        assert all(b == a + base for a, b in zip(tracks, installed))


def check(iso):
    from viewer_session import open_session
    edition, _, archives = catalog_from_iso(iso)
    ultimate = edition == 'DOA2 Ultimate Disc 2'
    members = archives['doa2/datahdd.afs' if ultimate else 'loadfile.afs']
    with iso.open('rb') as f:
        disc = Disc(f.fileno())
        rig = Rig(disc.read(*disc.root[b'doa2.xbe' if ultimate else b'default.xbe']))
        native = Replay(ultimate, rig, b'', b'', register_hair=False)
        first = open_session(f.fileno(), 'kasumi', -1)
        fighters = [name for name, _ in first.characters]
        sessions = {}
        for name in fighters:
            s = open_session(f.fileno(), name, -1, -1, name)
            sessions[s.select] = s
        total = clips = frames = 0
        for actor, session in sessions.items():
            for partner in sessions:
                file_id = selected_file(native, actor, partner)
                member = tag_member(rig, actor, partner, ultimate)
                if file_id == 0xffff:
                    assert member is None and partner not in session.clips.tags
                    continue
                if ultimate:
                    archive, ordinal = struct.unpack_from('<BxH', rig.data, rig.pos(0x69f120+4*file_id))
                    assert archive == 1 and ordinal == member
                else:
                    assert file_id == member
                item = members[member]
                if item['size'] < 192:
                    assert partner not in session.clips.tags
                    continue
                bank = session.clips.tags[partner]
                data = disc.read(item['offset'], item['size'])
                assert data == bank.data
                check_slots(native, data, bank)
                for slot, direct in sparse_clips(data, ultimate):
                    key = session.clips.TAG_BASE + partner * session.clips.TAG_SLOTS + slot
                    clip = session.clips[key]
                    assert clip.count == direct.count == session.clips.frame_counts[key]
                    for tick in (0, clip.count//2, clip.count-1):
                        assert clip.sample(tick) == direct.sample(tick)
                    frames += clip.count
                    clips += 1
                total += 1
        print(edition, len(sessions), 'actors,', len(sessions)**2, 'ordered lookups,',
              total, 'registered banks,', clips, 'slots,', frames, 'frames')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    check(parser.parse_args().iso)
