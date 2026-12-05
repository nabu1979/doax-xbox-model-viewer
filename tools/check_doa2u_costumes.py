"""Check Kasumi's Ultimate Disc 2 row/column costume IDs for both player sides."""
import argparse
from pathlib import Path
import struct

from fighting_costumes import catalog_from_iso
from disc import Disc
from rig import Rig
from unicorn import Uc, UC_ARCH_X86, UC_MODE_32
from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_EIP, UC_X86_REG_ESP


def check(path):
    edition, catalog, _ = catalog_from_iso(path)
    if edition != 'DOA2 Ultimate Disc 2':
        raise ValueError("Expected DOA2 Ultimate Disc 2")
    actor = next(row for row in catalog if row['select'] == 5)
    with path.open('rb') as source:
        disc = Disc(source.fileno())
        rig = Rig(disc.read(*disc.root[b'doa2.xbe']))
    cpu = Uc(UC_ARCH_X86, UC_MODE_32)
    cpu.mem_map(0x10000, 0x2100000)
    for _, address, _, offset, size in rig.sections:
        if size:
            cpu.mem_write(address, rig.data[offset:offset + size])
    stack, stop, save = 0x1d00000, 0x1d30000, 0x1f00000
    prefix = rig.data[rig.pos(0x6959c0 + 5)]
    cpu.mem_write(0x87cfa8, struct.pack('<I', save))
    cpu.mem_write(save + 0x2ed8 + prefix, bytes([len(actor['widths'])]))
    ids = set()
    for side in range(2):
        for variant in actor['variants']:
            args = stop, 5, variant['row'], variant['column'], side
            cpu.mem_write(stack, struct.pack('<5I', *args))
            cpu.reg_write(UC_X86_REG_ESP, stack)
            cpu.emu_start(0x11e570, stop, count=4000)
            costume = cpu.reg_read(UC_X86_REG_EAX) & 255
            if cpu.reg_read(UC_X86_REG_EIP) != stop or costume != variant['costume']:
                raise ValueError(f"Selector mismatch on side {side} for {variant}: {costume}")
            ids.add(costume)
    print(f"Matched {len(actor['variants'])} slots on each side, {len(ids)} distinct costume IDs")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    check(parser.parse_args().iso)
