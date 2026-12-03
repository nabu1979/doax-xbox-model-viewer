"""Check visible CAT type-3 mode-2 subsets at the original Disc 2 render queue."""
import argparse
from pathlib import Path
import struct

from unicorn import UC_HOOK_CODE
from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_EBX, UC_X86_REG_ESP

from check_fighting_hair import Replay
from viewer_session import open_session


def check(session):
    if not session.ultimate:
        raise ValueError('Select a DOA2 Ultimate Disc 2 ISO')
    native = Replay(True, session.rig, b'', b'', register_hair=False)
    native.call(0x283730)
    native.call(0x2841a0)
    # Assume the object is in the frustum and intercept only the two device
    # setters and the enqueue boundary. Retail code selects every subset and queue.
    native.cpu.mem_write(0x286790, bytes.fromhex('b8 01 00 00 00 c3'))
    native.cpu.mem_write(0x344210, bytes.fromhex('c2 08 00'))
    native.cpu.mem_write(0x346240, bytes.fromhex('c3'))
    native.cpu.mem_write(0x2871c0, bytes.fromhex('c3'))
    submitted = []

    def queue(cpu, address, size, user):
        stack = cpu.reg_read(UC_X86_REG_ESP)
        command = cpu.reg_read(UC_X86_REG_EBX)
        tag, length = struct.unpack('<II', cpu.mem_read(command, 8))
        assert native.read(stack+4) == tag
        assert native.read(stack+8) == 0xea66e4
        assert native.read(0xea6698) == 0x100 and native.read(0xea66a8) == 0x3f800000
        submitted.append(command)
        cpu.reg_write(UC_X86_REG_EAX, command + length)

    native.cpu.hook_add(UC_HOOK_CODE, queue, begin=0x2871c0, end=0x2871c0)
    start, end = struct.unpack_from('<II', session.cat, 8)
    section = session.cat[start:end]
    obj_ptr, record, state = 0x1200000, 0x1100000, 0x1101000
    layers = subsets = 0
    for at in range(0, len(section)-7, 8):
        kind, pos = struct.unpack_from('<II', section, at)
        if kind == 255:
            return layers, subsets
        if kind != 3 or section[pos+2] != 2:
            continue
        obj, = struct.unpack_from('<H', section, pos)
        obj_start, = struct.unpack_from('<I', session.model, 40+4*obj)
        blocks, = struct.unpack_from('<I', session.model, obj_start+8)
        cursor = obj_start+32+32*blocks
        expected = []
        while struct.unpack_from('<I', session.model, cursor)[0]:
            length, = struct.unpack_from('<I', session.model, cursor+4)
            assert 128 <= length <= 192
            expected.append(obj_ptr+cursor-obj_start)
            cursor += length
        assert expected
        native.cpu.mem_write(obj_ptr, bytes(session.model[obj_start:cursor+4]))
        native.write(native.objects+4*obj, obj_ptr)
        native.cpu.mem_write(record, bytes(section[pos:pos+28]))
        native.call(0x4e0f0, state, record)
        for mask in (0, 0x0800, 0x8000):
            submitted.clear()
            native.write(0x8504ec, mask)
            native.call(0x56750, state)
            assert submitted == ([] if mask else expected), (session.stem, obj, mask)
        layers += 1
        subsets += len(expected)
    raise ValueError("Missing end of secondary directory")


def audit(iso):
    models = layers = subsets = 0
    with iso.open('rb') as source:
        initial = open_session(source.fileno(), 'kasumi', -1)
        for fighter, _ in initial.characters:
            actor = open_session(source.fileno(), fighter, -1, -1, fighter)
            for outfit, _ in actor.outfits:
                session = open_session(source.fileno(), fighter, -1, outfit, fighter)
                count, primitives = check(session)
                if count:
                    models += 1
                    layers += count
                    subsets += primitives
            print(fighter, 'cumulative models, submissions, subsets', models, layers, subsets, flush=True)
    return models, layers, subsets


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('iso', type=Path)
    audit(cli.parse_args().iso)
