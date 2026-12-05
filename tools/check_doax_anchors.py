"""Check which wardrobe vertex the DOAX US XBE reads for special secondary attachments."""
import argparse
import math
from pathlib import Path
import struct

from check_doax_secondary import costume_cat, directory, outfit_hashes
from check_reference import roster
from chest import bindings
from disc import Disc
from exporter import read_character
from model_format import read_mesh
from rig import Rig
from wardrobe import suits


def check_vertex(exe, model, cat):
    from unicorn import Uc, UC_ARCH_X86, UC_MODE_32
    from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_EDI, UC_X86_REG_EDX, UC_X86_REG_EIP, UC_X86_REG_ESP

    data, entries = directory(cat)
    pos, = (p for kind, p in entries if kind == 0xf8)
    resource, = struct.unpack_from('<I', data, pos+0x4c)
    copies, = struct.unpack_from('<I', data, pos+0x54)
    selector, obj = struct.unpack_from('<2H', data, resource)
    assert selector == 0xfff8
    obj &= 0xfff
    offset, = struct.unpack_from('<I', data, copies)
    (_, start, stride, count), = read_mesh(model, obj).streams
    index, flag = divmod(offset, stride)
    assert index < count and flag in (0, 1)
    shapes = bindings(model, cat)[obj][start + index*stride]

    cpu = Uc(UC_ARCH_X86, UC_MODE_32)
    cpu.mem_map(0x10000, 0x1200000)
    for _, address, _, at, size in Rig(exe).sections:
        if size:
            cpu.mem_write(address, exe[at:at+size])

    def word(address, value):
        cpu.mem_write(address, struct.pack('<I', value))

    section, buffer, output = 0x1010000, 0x1100000, 0x1000080
    stack, stop = 0xfc0004, 0xfc8000
    cpu.mem_write(section, data)
    word(section+pos+0x4c, section+resource)
    word(section+pos+0x54, section+copies)
    word(0x493170, 0x1090000)
    word(0x1090000+4*obj, 0x10a0000)
    word(0x10a0024, 0x10b0000)
    cpu.mem_write(buffer, model[start:start+count*stride])
    # Return the private stream from the original GPU lock call.
    cpu.mem_write(0x1e4d00, b'\xb8' + struct.pack('<I', buffer) + bytes.fromhex('c2 08 00'))
    for shape in shapes:
        cpu.mem_write(buffer+index*stride, struct.pack('<3f', *shape))
        cpu.mem_write(output, b'\xff' * 16)
        word(stack, stop)
        cpu.reg_write(UC_X86_REG_EDX, section+pos)
        cpu.reg_write(UC_X86_REG_EDI, output)
        cpu.reg_write(UC_X86_REG_ESP, stack)
        cpu.emu_start(0x58340, stop, count=5000)
        assert cpu.reg_read(UC_X86_REG_EIP) == stop and cpu.reg_read(UC_X86_REG_EAX) == 1
        assert cpu.mem_read(output, 16) == cpu.mem_read(buffer+index*stride, 16)
    return max(math.dist(shapes[0], target) for target in shapes[1:])


def check_wardrobe(fd):
    disc = Disc(fd)
    exe, hashes = disc.executable(), outfit_hashes()
    distances = []
    for key, actor in roster().items():
        for outfit, entry in suits(exe, actor['cid']).items():
            cat = costume_cat(disc, hashes, entry['cat'])
            if any(kind == 0xf8 for kind, _ in directory(cat)[1]):
                model, loaded_cat = read_character(fd, key, outfit)[2][2:4]
                assert cat == loaded_cat
                distances.append(check_vertex(exe, model, cat))
    assert len(distances) == 130
    print('Outfits:', len(distances), 'with nonzero displacement:', sum(d > 0 for d in distances),
          'rest-to-target distance range:', min(distances), max(distances))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    args = parser.parse_args()
    with args.iso.open('rb') as source:
        check_wardrobe(source.fileno())
