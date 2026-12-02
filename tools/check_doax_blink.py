"""Run the verified US DOAX face update with a still actor (optional dependency: unicorn 2.x)."""
import argparse
from pathlib import Path
import struct

from check_reference import roster
from disc import Disc
from rig import Rig


def trace(exe):
    from unicorn import Uc, UC_ARCH_X86, UC_MODE_32, UC_HOOK_CODE
    from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_EIP, UC_X86_REG_ESP

    rig = Rig(exe)
    cpu = Uc(UC_ARCH_X86, UC_MODE_32)
    cpu.mem_map(0x10000, 0x1000000)
    for _, address, _, offset, length in rig.sections:
        if length:
            cpu.mem_write(address, exe[offset:offset+length])
    ret, stack, actor = 0xf20000, 0xf10004, 0x4c9ca0
    def write(address, value):
        cpu.mem_write(address, struct.pack('<I', value))
    def read(address):
        return struct.unpack('<I', cpu.mem_read(address,4))[0]
    # The two CRT rand() results control the wait and the choice of eye script.
    # Select each script once. The face update and all shape interpolation are original code.
    choices = iter((0,0, 0,1, 0,2))
    def next_random(cpu, address, size, _):
        sp = cpu.reg_read(UC_X86_REG_ESP)
        cpu.reg_write(UC_X86_REG_EAX, next(choices))
        cpu.reg_write(UC_X86_REG_ESP, sp+4)
        cpu.reg_write(UC_X86_REG_EIP, read(sp))
    cpu.hook_add(UC_HOOK_CODE, next_random, begin=0x1ba3ed, end=0x1ba3ed)
    cpu.mem_write(0xf00000, bytes.fromhex('db e3'))  # finit
    cpu.emu_start(0xf00000,0xf00002)
    record, apv, table = actor+0x90, 0xf03000, 0xf03080
    write(record, apv)
    write(apv, 6)
    write(apv+16, table)
    cpu.mem_write(actor+0xb4, b'\x01')
    cpu.mem_write(0x4d6ff1, bytes([roster()['hitomi']['cid']]))
    write(stack, ret)
    write(stack+4, 0)
    weights = []
    for _ in range(240):
        cpu.reg_write(UC_X86_REG_ESP, stack)
        cpu.emu_start(0x64720, ret, count=30000)
        assert cpu.reg_read(UC_X86_REG_EIP) == ret
        values = struct.unpack('<2f', cpu.mem_read(record+20,8))
        weights.append(sum(v for pos,v in zip((8,12),values) if read(record+pos) == table+8))
    return weights


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    with parser.parse_args().iso.open('rb') as f:
        values = trace(Disc(f.fileno()).executable())
    assert [i for i,v in enumerate(values) if v>.9999 and values[i-1]<.9999] == [13,91,112,196]
    assert all(abs(values[i]) < 1e-6 for i in (0,20,98,119,234))
    print('Still actor, three eye scripts, fully closed at ticks 13, 91, 112, 196.')
