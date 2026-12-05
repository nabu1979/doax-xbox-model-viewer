"""Compare a fighter's DOA3 disc menu and file choices with the Japanese 3.1 executable."""
import argparse
from pathlib import Path
import struct

from fighting_costumes import catalog_from_iso
from disc import Disc
from doa3_neck import normalize_companion
from rig import Rig
from unicorn import Uc, UC_ARCH_X86, UC_HOOK_CODE, UC_MODE_32
from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDX, UC_X86_REG_EIP, UC_X86_REG_ESP


def check(path, *, select=5, companions=False):
    edition, catalog, archives = catalog_from_iso(path)
    if edition != 'DOA3 Japan 3.1':
        raise ValueError("Expected DOA3 Japan 3.1")
    actor = next((row for row in catalog if row['select'] == select), None)
    if not actor or not actor.get('variants'):
        raise ValueError(f'No disc-backed wardrobe for selector {select}')
    members = archives['loadfile.afs']
    with path.open('rb') as source:
        disc = Disc(source.fileno())
        rig = Rig(disc.read(*disc.root[b'default.xbe']))
    cpu = Uc(UC_ARCH_X86, UC_MODE_32)
    cpu.mem_map(0x10000, 0xd00000)
    for _, address, _, offset, size in rig.sections:
        if size:
            cpu.mem_write(address, rig.data[offset:offset + size])
    stack, stop, read_entry = 0xcf8000, 0xcf9000, 0xcf9010
    # Expose every disc row without depending on save data. The selector,
    # costume ID arithmetic and both file lookups still run in the game code.
    prefix = rig.data[rig.pos(0x2ff868 + select)]
    cpu.mem_write(0x59fb16 + prefix, bytes([len(actor['widths'])]))
    cpu.mem_write(0x5b2130, struct.pack('<I', read_entry))
    observed = []

    def capture(machine, address, size, user):
        sp = machine.reg_read(UC_X86_REG_ESP)
        observed.append(struct.unpack('<I', machine.mem_read(sp + 4, 4))[0])

    cpu.hook_add(UC_HOOK_CODE, capture, begin=read_entry, end=read_entry)
    # Replace only archive I/O, XPR decoding and CAT initialization.
    for address in (read_entry, 0x86f90):
        cpu.mem_write(address, b'\xc3')
    cpu.mem_write(0x860fd, b'\x90' * 5)  # Run the raw CAT loader separately if requested.
    if companions:
        # Section consumers are outside this header check.
        for address in (0x49640, 0x45710):
            cpu.mem_write(address, b'\xc3')

    def call(address, arg):
        cpu.mem_write(stack, struct.pack('<2I', stop, arg))
        cpu.reg_write(UC_X86_REG_ESP, stack)
        cpu.emu_start(address, stop, count=1000)
        if cpu.reg_read(UC_X86_REG_EIP) != stop:
            raise ValueError("Costume routine did not return")

    for variant in actor['variants']:
        cpu.reg_write(UC_X86_REG_EAX, select)
        cpu.reg_write(UC_X86_REG_EDX, variant['row'])
        call(0xcd870, variant['column'])
        costume = cpu.reg_read(UC_X86_REG_EAX) & 255
        observed.clear()
        cpu.reg_write(UC_X86_REG_ECX, select)
        call(0x86060, 0)
        if costume != variant['costume'] or observed != [variant['xpr'], variant['cat']]:
            raise ValueError(f"Menu or asset mismatch for {variant}: {costume}, {observed}")
        if companions:
            entry = members[variant['cat']]
            with path.open('rb') as source:
                source.seek(entry['offset'])
                companion = source.read(entry['size'])
            expected = struct.unpack_from('<4I', normalize_companion(companion), 4)
            base = 0x800000
            if len(companion) > 0x100000:
                raise ValueError("Unexpected CAT size")
            cpu.mem_write(base, companion)
            cpu.mem_write(0x5a0cf8, struct.pack('<I', base))
            cpu.reg_write(UC_X86_REG_EAX, 0)
            call(0x49560, 0)
            offsets = [struct.unpack('<I', cpu.mem_read(p, 4))[0] - base
                       for p in (0x5a0d08, 0x5a0cfc, 0x5a0d00, 0x5a0d04)]
            if tuple(offsets) != expected:
                raise ValueError(f"CAT sections differ for {variant['stem']}")
        print(variant['row'], variant['column'], costume, *(members[i]['name'] for i in observed))
    print(f"Matched {len(actor['variants'])} disc slots")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--select', type=int, default=5, help='Original fighter selector (default: Kasumi)')
    parser.add_argument('--companions', action='store_true', help='Check all four section offsets in each actual CAT member')
    args = parser.parse_args()
    check(args.iso, select=args.select, companions=args.companions)
