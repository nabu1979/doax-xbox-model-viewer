"""Measure the primary fighter's command release with the original tag action and gameplay clock."""
import argparse
import csv
import hashlib
from pathlib import Path
import struct

from unicorn.x86_const import UC_X86_REG_EAX

from check_fighting_tag_banks import check_slots
from check_fighting_tag_clocks import clock_assets
from check_fighting_tag_pairs import PairDispatch, dispatch_rows


def actor_frames(dispatch, side, actions, action, motions, opening):
    native = dispatch.native
    cpu = native.cpu
    ultimate = dispatch.ultimate
    address = 0x1a10000
    directory, = struct.unpack_from('<I', actions, 0x54)
    start, = struct.unpack_from('<I', actions, directory + 4*action)
    cpu.mem_write(address, actions)
    if not ultimate:
        # Effects issued by some DOA3 scripts also read directory 0x5c of this asset.
        native.write(0x5a0cf4 + 28*side, address)
        cpu.reg_write(UC_X86_REG_EAX, side)
        native.call(0x83290)
        assert native.read(native.read(address+0x54) + 4*action) == address+start

    clock = (0x8a7618 if ultimate else 0x5cc790) + 0x34*side
    cursor = (0x8a75fc if ultimate else 0x5cc77c) + 4*side
    slot = (0x8a6c94 if ultimate else 0x5cb750) + 2*side
    native.write(cursor, address+start)
    native.write(clock+0xc, 1, 1, 1, 1, 1)
    native.write(clock+0x30, 0)

    # One normal-speed tick on a loaded solo actor. Authored waits, speed changes,
    # source selection and the release flag are all owned by the original routines.
    speed = 0x3f800000
    native.write(clock+8, speed)
    native.write(0x87ad34 if ultimate else 0x30e3fc, speed)
    native.write((0x8a6d7c if ultimate else 0x5cbcb8) + 4*side, speed)
    native.write(0x87ae40 + 0x94*side if ultimate else 0x59cf68 + 0x68*side, speed)
    check_slots(native, motions.data, motions)
    native.write((0x87d07c if ultimate else 0x5a0d60) + 4*side, 0x1900000)
    if ultimate:
        cpu.mem_write(0x87ad74 + side, bytes((1,)))
        cpu.mem_write(0x87ae52 + 0x94*side, bytes((side,)))
        cpu.mem_write(0x8a3fac + 16*side, bytes((3,)))
        native.call(0xe5a10, side)
    else:
        cpu.mem_write(0x59cfbe + 0x68*side, bytes((side,)))
        cpu.reg_write(UC_X86_REG_EAX, side)
        native.call(0x94010)

    count = motions.frame_counts[opening]
    trace = []
    for _ in range(4*count+240):
        if ultimate:
            native.call(0xe5be0, side)
        else:
            cpu.reg_write(UC_X86_REG_EAX, side)
            native.call(0x992f0)
        selected, = struct.unpack('<H', cpu.mem_read(slot, 2))
        clock_float, = struct.unpack('<f', cpu.mem_read(clock+4, 4))
        frame = native.read(clock+0x14)
        released = native.read(clock+0x30)
        trace.append((selected, frame, clock_float, released))
        if selected != opening or frame >= count or released:
            return trace
    raise ValueError('The original primary action did not reach a boundary')


def audit(iso):
    roster, banks, actors, names = clock_assets(iso)
    ultimate = roster.ultimate
    rows = {}
    for actor, session in actors.items():
        paired = session.paired_tags
        for entry, partner, local, remote, _ in dispatch_rows(roster.rig, actor, ultimate):
            if partner not in banks or actor not in actors[partner].clips.tags:
                continue
            table, = struct.unpack_from('<I', banks[actor])
            action, = struct.unpack_from('<H', banks[actor], table+8*local)
            selector = PairDispatch(roster.rig, ultimate)
            slot, start = selector.opening(banks[actor], action)
            key = session.clips.TAG_BASE + partner*session.clips.TAG_SLOTS + slot
            if key not in paired:
                continue
            motions = session.clips.tags[partner]
            traces = []
            for side in (0, 1):
                dispatch = PairDispatch(roster.rig, ultimate)
                dispatch.dispatch_side(entry, actor, partner, local, remote, banks[partner], side)
                traces.append(actor_frames(dispatch, side, banks[actor], action, motions, slot))
            trace, opposite_side = traces
            assert trace == opposite_side and trace[0][:2] == (slot, start) and start == 1
            count = motions.frame_counts[slot]
            assert all(m == slot and 1 <= f <= count and released == 0 for m, f, _, released in trace[:-1])
            last_slot, last_frame, _, released = trace[-1]
            assert released == 1 or last_slot != slot or last_frame == count
            signature = hashlib.sha256()
            for state in trace:
                signature.update(struct.pack('<HHfI', *state))
            key = ('DOA2U' if ultimate else 'DOA3', names[actor], names[partner], slot, paired[key])
            result = (*key, count, len(trace), last_slot, last_frame, released, signature.hexdigest())
            if key in rows:
                assert rows[key] == result
            rows[key] = result
    assert len(rows) == sum(len(s.paired_tags) for s in actors.values())
    return sorted(rows.values())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--csv', type=Path)
    args = parser.parse_args()
    rows = audit(args.iso)
    if args.csv:
        with args.csv.open('w', newline='') as file:
            writer = csv.writer(file, lineterminator='\n')
            writer.writerow(('title', 'actor', 'partner', 'actor_mot', 'partner_mot', 'mot_frames',
                             'ticks_to_boundary', 'last_mot', 'last_frame', 'command_released', 'clock_sha256'))
            writer.writerows(rows)
    print(len(rows), 'ordered primary clocks,', sum(r[6] for r in rows), 'ticks to the first boundary on each side')
