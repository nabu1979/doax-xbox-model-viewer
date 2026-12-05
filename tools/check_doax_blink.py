"""Run the verified US DOAX face update with a still actor (optional dependency: unicorn 2.x)."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory
import struct

from check_reference import roster
from check_motion import compare_pose, Glb, logical_meshes, rows
from playback import Playback
from rig import Rig


def trace(exe, cid=None):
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
    cpu.mem_write(0x4d6ff1, bytes([roster()['hitomi']['cid'] if cid is None else cid]))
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


def verify(fd, key, path):
    session = Playback(fd,key)
    native = trace(session.exe, session.char['cid'])
    expected = [0.] * len(native)
    start = 0
    for script in session.blinks:
        for i, w in enumerate(script['weights']):
            expected[start+i] = w
        start += script['activeTicks'] + 60
    assert max(abs(a-b) for a,b in zip(native, expected, strict=True)) < 2e-7
    assert [i for i,v in enumerate(native) if v>.9999 and native[i-1]<.9999] == [13,91,112,196]

    pose = session.char['slot'], session.char['tick']
    live = Glb(session.preview(*pose))
    eyes = [m for m, _, _ in logical_meshes(live) if m.get('weights') == [0.]]
    assert len(eyes) == 1
    primitive = eyes[0]['primitives'][0]
    delta = rows(live,primitive['targets'][0]['POSITION'],'3f')
    assert max(abs(v[1]) for v in delta) > .005
    joints = list(struct.iter_unpack('<16f',session.matrices(*pose)))
    for weight in (0., .5, 1.):
        session.save(*pose,path,weight)
        compare_pose(live,joints,Glb(path.read_bytes()),blink=weight)
    print(key, 'native timing and three frozen eyelid poses passed', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    with parser.parse_args().iso.open('rb') as f, TemporaryDirectory() as tmp:
        for key in roster():
            verify(f.fileno(),key,Path(tmp)/'blink.glb')
