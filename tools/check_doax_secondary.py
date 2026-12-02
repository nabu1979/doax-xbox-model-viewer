"""Compare DOAX CAT chains with the checked US Xbox executable (optional dependency: unicorn)."""
import argparse
from collections import Counter
import json
from pathlib import Path
import struct

from check_reference import roster
from disc import Disc
from exporter import read_character
from joints import inverse_affine
from model_animation import parse_clip
from model_format import companion_header
from rig import Rig
from secondary import Chain, helena_strands, local_frames, transform
from wardrobe import suits


def directory(cat):
    _, _, start, end, _ = companion_header(cat)
    data = cat[start:end]
    entries = []
    for kind, offset in struct.iter_unpack('<II', data[:len(data)//8*8]):
        if kind & 255 == 255:
            break
        entries.append((kind & 255, offset))
    return data, entries


def inventory(fd):
    disc = Disc(fd)
    exe = disc.executable()
    hashes = json.loads((Path(__file__).resolve().parents[1] /
                         'app/src/main/python/characters/outfit_hashes.json').read_text())
    seen, kinds = set(), Counter()
    populated = 0
    for char in roster().values():
        for suit in suits(exe,char['cid']).values():
            index = suit['cat']
            if index in seen:
                continue
            seen.add(index)
            size, digest = hashes[str(index)]
            cat = disc.member(b'datahdd.afs', index, dict(bytes=size,sha256=digest,name=str(index)))
            _, entries = directory(cat)
            populated += bool(entries)
            kinds.update({kind for kind, _ in entries})
    print('Costume CATs', len(seen), 'with entries', populated, 'per kind', dict(kinds), flush=True)
    assert (len(seen), populated, kinds[1]) == (1654, 976, 904)


def trace(fd, key, outfit, ordinal, slots):
    from unicorn import Uc, UC_ARCH_X86, UC_MODE_32, UC_HOOK_MEM_WRITE
    from unicorn.x86_const import UC_X86_REG_CR4, UC_X86_REG_EAX, UC_X86_REG_EIP, UC_X86_REG_ESP

    exe, char, (body, body_cat, _, suit_cat, motion) = read_character(fd,key,outfit)
    rig = Rig(exe)
    prepared = rig.prepare(char)
    hair = key == 'helena'
    section, entries = directory(body_cat if hair else suit_cat)
    kind, offset = entries[ordinal]
    assert kind == 1
    strand = helena_strands(body,body_cat)[ordinal-8] if hair else None
    cpu = Uc(UC_ARCH_X86,UC_MODE_32)
    cpu.mem_map(0x10000,0x1200000)
    for _, address, _, at, size in rig.sections:
        if size:
            cpu.mem_write(address,exe[at:at+size])

    def write(address, value):
        cpu.mem_write(address,struct.pack('<I',value))

    def read(address):
        return struct.unpack('<I',cpu.mem_read(address,4))[0]

    stack, stop = 0xfc0004, 0xfc8000
    section_base, record, state, buffer = 0x1010000, 0x1070000, 0x1080000, 0x1100000

    def call(ip, *args):
        write(stack,stop)
        for i,arg in enumerate(args):
            write(stack+4*(i+1),arg)
        cpu.reg_write(UC_X86_REG_ESP, stack)
        cpu.emu_start(ip,stop,count=500000)
        assert cpu.reg_read(UC_X86_REG_EIP) == stop

    cpu.reg_write(UC_X86_REG_CR4, cpu.reg_read(UC_X86_REG_CR4) | 0x200)
    cpu.mem_write(0xfc0100,bytes.fromhex('db e3'))
    cpu.emu_start(0xfc0100,0xfc0102)
    # Flat isolated stage. The original record's own body-contact dispatch remains active.
    cpu.mem_write(0x121490, bytes.fromhex('d9 ee c3'))
    for ip in (0x61970,0x5fe60):
        cpu.mem_write(ip,bytes.fromhex('31 c0 c3'))
    # Replace only GPU lock and unlock with access to a private vertex buffer.
    cpu.mem_write(0x1e4d00,b'\xb8'+struct.pack('<I',buffer)+bytes.fromhex('c2 08 00'))
    cpu.mem_write(0x1e4dd0,bytes.fromhex('c2 04 00'))
    cpu.mem_write(section_base,section)
    cpu.mem_write(record,section[offset:offset+100])
    for i in range(0x48,0x64,4):
        relative = read(record+i)
        if relative:
            write(record+i,section_base+relative)
    write(record+0x60,0)  # unused sibling buffer in the isolated head draw
    write(record+0x64,state)
    selector,obj = struct.unpack('<2H',cpu.mem_read(read(record+0x4c),4))
    assert (selector,obj) == ((0xfffe,2) if hair else (0xfff9,1))
    for a,v in [(0xa241d4,0xf20000),(0x499b48,0x4d3650),(0x4256ec,0x4d72f0),
                (0x4256f4 if hair else 0x493170,0x1090000),(0x1090000+4*obj,0x10a0000),
                (0x10a0024,0x10b0000)]:
        write(a,v)
    written = set()
    if not hair:
        def remember(cpu, access, address, size, value, _):
            written.add(address)
        cpu.hook_add(UC_HOOK_MEM_WRITE, remember, begin=buffer,end=buffer+0xffff)
    for slot in slots:
        clip = parse_clip(motion,slot)
        count = clip.count if hair else 121
        chain = Chain(strand) if hair else None
        worst = 0.
        for tick in range(count):
            world = rig.evaluate(prepared,clip,tick)
            inverses = [inverse_affine(m) for m in world]
            for address,bank in [(0x4d3650,world),(0x4d72f0,inverses)]:
                cpu.mem_write(address,b''.join(struct.pack('<16f',*m) for m in bank))
            if tick == 0:
                cpu.reg_write(UC_X86_REG_EAX, record)
                call(0x58740,0)
            else:
                call(0x57300,record)
                call(0x57cb0,record,0)
            if hair:
                directions = chain.step(world,inverses)
                for matrix,row in zip(local_frames(strand,directions,inverses[1]),strand.nodes):
                    for vertex,point in row.items():
                        native = struct.unpack('<3f',cpu.mem_read(buffer+32*vertex,12))
                        worst = max(worst,*(abs(x-y) for x,y in zip(native,transform(matrix,point))))
            else:
                values = [struct.unpack('<f',cpu.mem_read(a,4))[0] for a in sorted(written)]
                if tick == 0:
                    initial = values
                worst = max(worst,*(abs(a-b) for a,b in zip(initial,values,strict=True)))
        if hair:
            assert worst < 1e-5
            print(key, ordinal, slot, count, 'native vertex max error',worst,flush=True)
        else:
            assert len(written) == 45 and worst > .01
            print('Spica',ordinal,slot,'XYZ vertices written',len(written)//3,'max change',worst,flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    with parser.parse_args().iso.open('rb') as iso:
        inventory(iso.fileno())
        for entry in (8,9,10):
            trace(iso.fileno(),'helena',-1,entry,(61,62))
        trace(iso.fileno(),'hitomi',18,0,(61,))
