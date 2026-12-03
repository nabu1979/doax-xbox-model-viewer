"""Check the simultaneous tag starts shown by the viewer against both retail dispatch paths."""
import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import struct

from check_fighting_hair import Replay
from disc import Disc
from doa3_motion import FighterMotions
from fighting_costumes import catalog_from_iso
from unicorn import UC_HOOK_CODE
from unicorn.x86_const import (UC_X86_REG_EAX, UC_X86_REG_EBX, UC_X86_REG_ECX, UC_X86_REG_EDX, UC_X86_REG_EIP,
                               UC_X86_REG_ESI, UC_X86_REG_ESP)
from viewer_session import action_bank, open_session


def dispatch_rows(rig, actor, ultimate):
    """Enumerate only the explicit rows before the default in each original function."""
    if ultimate:
        functions = ((0x6ae360, 0x110df0), (0x6ae738, 0x110a10))
    else:
        functions = ((0x2cd318, 0xb41e0), (0x2cd720, 0xb3e50))
    for table, function in functions:
        address = rig.word(rig.pos(table + actor*4))
        seen = set()
        while True:
            partner, remote, local, lateral, forward = struct.unpack_from('<BxHH2xff', rig.data, rig.pos(address))
            if partner == 255 or local == 65535:
                break
            if partner not in seen:
                yield function, partner, local, remote, (lateral, forward)
                seen.add(partner)
            address += 16


class PairDispatch:
    action_bank_base = 0x1400000

    def __init__(self, rig, ultimate):
        self.ultimate = ultimate
        self.native = n = Replay(ultimate, rig, b'', b'', register_hair=False)
        self.loaded_bank = None
        self.events = []
        self.partner_position = None
        actor, partner = (0x10cce0, 0xf1a00) if ultimate else (0xade30, 0x9bf60)
        if ultimate:
            n.call(0x283730)
            n.call(0x2841a0)
            n.cpu.mem_write(0xee2c0, b'\xc3')
        # Flat ground at zero, returned in ST(0). Capture both action assignments
        # during a single dispatch, without advancing either participant's clock.
        n.cpu.mem_write(0xf52d0 if ultimate else 0xa29f0, bytes.fromhex('d9 ee c3'))
        # Keep the partner's setup path intact through action initialization.
        # The remaining calls prepare skeleton resources and stage effects.
        init = 0xf12c0 if ultimate else 0x9c4d0
        resources = (0xf08e0, 0xef0d0) if ultimate else (0x9e3e0, 0x4f520)
        for address in (actor, *resources):
            n.cpu.mem_write(address, b'\xc3')
        for address, capture in ((actor, self.actor_event), (partner, self.partner_event),
                                 (init, self.partner_setup)):
            n.cpu.hook_add(UC_HOOK_CODE, capture, begin=address, end=address)

    def actor_event(self, cpu, address, size, data):
        sp = cpu.reg_read(UC_X86_REG_ESP)
        role = self.native.read(sp+8) if self.ultimate else cpu.reg_read(UC_X86_REG_EBX)
        self.events.append(('actor', role, self.native.read(sp+4)))

    def partner_event(self, cpu, address, size, data):
        sp = cpu.reg_read(UC_X86_REG_ESP)
        role = self.native.read(sp+4) if self.ultimate else cpu.reg_read(UC_X86_REG_ECX)
        argument = sp + (8 if self.ultimate else 4)
        position = self.native.read(argument+4)
        self.partner_position = struct.unpack('<3f', cpu.mem_read(position, 12))
        assert all(map(math.isfinite, self.partner_position))
        self.events.append(('partner', role, self.native.read(argument)))

    def partner_setup(self, cpu, address, size, data):
        sp = cpu.reg_read(UC_X86_REG_ESP)
        record = self.native.read(sp+4) if self.ultimate else cpu.reg_read(UC_X86_REG_ESI)
        position, yaw, flip = (0x10, 0x38, 0xb) if self.ultimate else (0xc, 0x34, 0xa)
        side, character, _, model_slot = cpu.mem_read(record+5, 4)
        location = struct.unpack('<3f', cpu.mem_read(record+position, 12))
        heading, = struct.unpack('<H', cpu.mem_read(record+yaw, 2))
        self.setup = side, character, model_slot, location, heading, tuple(cpu.mem_read(record+flip, 2))

        # Resource 0x15 supplies the actual action-pointer directory to the partner initializer.
        # Only the selected entry needs relocation for this opening instruction.
        n = self.native
        action = n.read(sp+8) if self.ultimate else cpu.reg_read(UC_X86_REG_EAX)
        mode = n.read(sp+(12 if self.ultimate else 4))
        assert mode == 0 and action < 0x400
        directory, = struct.unpack_from('<I', self.loaded_bank, 0x54)
        table_entry = directory + 4*action
        offset, = struct.unpack_from('<I', self.loaded_bank, table_entry)
        assert offset+2 <= len(self.loaded_bank)
        script = self.action_bank_base + offset
        n.write(self.action_bank_base+table_entry, script)
        slot = cpu.mem_read(record+9, 1)[0]
        assert slot == model_slot
        if self.ultimate:
            n.write(0x8a3cf8 + 4*(slot*33+0x15), self.action_bank_base+directory)
        else:
            n.write(n.read(0x5a0cf4+28*slot)+0x54, self.action_bank_base+directory)
        self.partner_record = record, script

    def partner_opening(self, record, script):
        """Run the partner's own interpreter up to its call selecting a MOT and start frame."""
        n = self.native
        if self.ultimate:
            cursor, update, chosen = 0x70, 0xefd00, 0xee550
        else:
            cursor, update, chosen = 0x6c, 0x9c640, 0x9cea0
        assert n.read(record+cursor) == script
        n.write(n.stack, n.stop, record)
        n.cpu.reg_write(UC_X86_REG_ESP, n.stack)
        if not self.ultimate:
            n.cpu.reg_write(UC_X86_REG_EBX, record)
        def capture(cpu, address, size, data):
            cpu.emu_stop()

        hook = n.cpu.hook_add(UC_HOOK_CODE, capture, begin=chosen, end=chosen)
        try:
            n.cpu.emu_start(update, n.stop, count=10000)
        finally:
            n.cpu.hook_del(hook)
        assert n.cpu.reg_read(UC_X86_REG_EIP) == chosen
        sp = n.cpu.reg_read(UC_X86_REG_ESP)
        if self.ultimate:
            assert n.read(sp+4) == record
            return n.read(sp+8), n.read(sp+12)
        assert n.cpu.reg_read(UC_X86_REG_EAX) == record
        return n.cpu.reg_read(UC_X86_REG_EDX), n.read(sp+4)

    def dispatch_side(self, entry, actor, partner, actor_row, partner_row, partner_bank, side, placement=None):
        n = self.native
        if self.loaded_bank is not partner_bank:
            assert self.action_bank_base+len(partner_bank) <= 0x1800000
            n.cpu.mem_write(self.action_bank_base, partner_bank)
            self.loaded_bank = partner_bank
        base, = struct.unpack_from('<I', partner_bank)
        partner_action, = struct.unpack_from('<H', partner_bank, base + 8*partner_row)
        self.events.clear()
        self.partner_position = None
        self.setup = self.partner_record = None
        if placement is not None:
            yaw, mirrored, lateral, forward = placement
            actor_base = 0x87ae30 + 0x94*side if self.ultimate else 0x59cf58 + 0x68*side
            n.cpu.mem_write(actor_base+4, struct.pack('<3f', 1.25, .5, -2.375))
            n.write(actor_base+0x14, yaw)
            n.cpu.mem_write(actor_base+(0x3e if self.ultimate else 0x3a), bytes([mirrored]))
        if self.ultimate:
            n.cpu.mem_write(0x87ae31 + 0x94*side, bytes([actor]))
            n.cpu.mem_write(0x87ae51 + 0x94*side, bytes([side]))
            n.cpu.mem_write(0x87ae0d + 7*side, bytes([partner]))
            n.write(0x8a3cf8 + (side ^ 2)*132, 0x1800000)
            n.cpu.mem_write(0x1800000, partner_bank[base:])
            n.call(entry, side)
        else:
            n.cpu.mem_write(0x59cf59 + 0x68*side, bytes([actor]))
            n.cpu.mem_write(0x59cf5b + 0x68*side, bytes([side]))
            n.cpu.mem_write(0x59cf45 + 5*side, bytes([partner]))
            n.write(0x5a0cf4 + (side ^ 2)*28, 0x1800000)
            n.write(0x1800000, 0x1801000)
            n.cpu.mem_write(0x1801000, partner_bank[base:])
            n.cpu.reg_write(UC_X86_REG_EAX, side)
            n.call(entry)
        assert self.events == [('actor', side, actor_row), ('partner', side, partner_action)], self.events
        setup_side, character, model_slot, location, heading, flips = self.setup
        assert (setup_side, character, model_slot, location) == (side, partner, side^2, self.partner_position)
        if placement is not None:
            assert heading == (yaw + 16384) & 0xffff and flips == (mirrored, mirrored)
            angle = yaw * math.tau / 65536
            across = angle + (-math.pi/2 if mirrored else math.pi/2)
            expected = (1.25 + math.cos(angle)*forward + math.cos(across)*lateral, 0.,
                        -2.375 - math.sin(angle)*forward - math.sin(across)*lateral)
            assert math.dist(self.partner_position, expected) < 1e-6, (self.partner_position, expected)
        return partner_action

    def check_roles(self, entry, actor, partner, actor_row, partner_row, partner_bank, *, placement=None):
        starts = []
        for side in (0, 1):
            action = self.dispatch_side(entry, actor, partner, actor_row, partner_row, partner_bank, side, placement)
            if placement is None:
                # The two dispatches can reuse one partner work area. Sample before the next side runs.
                starts.append(self.partner_opening(*self.partner_record))
        if starts:
            assert starts[0] == starts[1]
            self.partner_start = starts[0]
        return action

    def opening(self, bank, action):
        if self.ultimate:
            update, selected, cursor, clock, slot = 0xdf8a0, 0xdd65e, 0x8a75fc, 0x8a7618, 0x8a6bdc
        else:
            update, selected, cursor, clock, slot = 0x8d8e0, 0x8f361, 0x5cc77c, 0x5cc790, 0x5cb684
        n = self.native
        base = 0x1a10000
        index, = struct.unpack_from('<I', bank, 0x54)
        offset, = struct.unpack_from('<I', bank, index + 4*action)
        n.cpu.mem_write(base, bank)
        n.write(cursor, base + offset)
        n.write(clock+0x14, 1, 1, 1)
        n.write(clock+0x30, 0)
        n.write(n.stack, n.stop, 0)
        n.cpu.reg_write(UC_X86_REG_ESI, 0)
        n.cpu.reg_write(UC_X86_REG_ESP, n.stack)
        n.cpu.emu_start(update, selected, count=10000)
        assert n.cpu.reg_read(UC_X86_REG_EIP) == selected, (action, 'no motion selected')
        motion, = struct.unpack('<H', n.cpu.mem_read(slot, 2))
        return motion, n.read(clock+0x14)


def audit(iso):
    edition, _, archives = catalog_from_iso(iso)
    ultimate = edition == 'DOA2 Ultimate Disc 2'
    archive = archives['doa2/datahdd.afs' if ultimate else 'loadfile.afs']
    entries = {m['name'].lower(): m for m in archive.values()}
    banks, tags, published = {}, {}, {}
    with iso.open('rb') as f:
        disc = Disc(f.fileno())
        roster = open_session(f.fileno(), 'kasumi', -1)
        rig = roster.rig
        for name, _ in roster.characters:
            session = open_session(f.fileno(), name, -1, fighter=name)
            actor = session.select
            entry = entries.get(action_bank(name))
            if entry and entry['size'] >= 0x88:
                banks[actor] = disc.read(entry['offset'], entry['size'])
            info = json.loads(session.info())
            for key, other in info['pairedTags'].items():
                partner, slot = divmod(int(key) - FighterMotions.TAG_BASE, FighterMotions.TAG_SLOTS)
                published[actor, partner, slot] = other
            tags[actor] = {partner: set(bank.frame_counts) for partner, bank in session.clips.tags.items()}
    dispatch = PairDispatch(rig, ultimate)
    verified = defaultdict(set)
    positions = 0
    for actor, bank in banks.items():
        base, = struct.unpack_from('<I', bank)
        for entry, partner, local, remote, offsets in dispatch_rows(rig, actor, ultimate):
            if partner not in banks:
                continue
            action, = struct.unpack_from('<H', bank, base + 8*local)
            other = dispatch.check_roles(entry, actor, partner, local, remote, banks[partner])
            slot, start = dispatch.opening(bank, action)
            opposite, other_start = dispatch.partner_start
            assert (opposite, other_start) == dispatch.opening(banks[partner], other)
            if start == other_start == 1 and slot in tags[actor].get(partner, ()) and opposite in tags[partner].get(actor, ()):
                verified[actor, partner, slot].add(opposite)
                for angle, mirrored in ((0, 0), (0, 1), (16384, 0), (16384, 1), (8192, 0), (24576, 1)):
                    dispatch.check_roles(entry, actor, partner, local, remote, banks[partner],
                                         placement=(angle, mirrored, *offsets))
                    positions += 2
    expected = {key: next(iter(values)) for key, values in verified.items() if len(values) == 1}
    assert expected and published == expected, (set(published.items()) ^ set(expected.items()))
    print(edition, len(expected), 'ordered tag starts match both original player sides and both source clocks,',
          positions, 'partner placements, heading and mirror settings at action initialization')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    audit(parser.parse_args().iso)
