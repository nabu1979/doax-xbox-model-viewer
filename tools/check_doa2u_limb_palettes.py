"""Check the kas00 weighted limb draws against the Disc 2 executable using Unicorn."""
import argparse
import math
from pathlib import Path
import struct

from check_fighting_hair import Replay, kasumi_assets
from model_format import palette_operations, palette_matrices, read_mesh
from model_pose import euler
from model_skeleton import f32
from unicorn import UC_HOOK_CODE
from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDX


def check(iso):
    _, ultimate, rig, model, cat, _ = kasumi_assets(iso)
    if not ultimate:
        raise ValueError("This check requires DOA2 Ultimate Disc 2")
    _, base, end = struct.unpack_from('<3I', cat)
    kind, variant, script = struct.unpack_from('<3I', cat, base)
    assert (kind, variant) == (2, 0xffffffff)
    start = base + script
    while start+3 <= end and cat[start] == 1:
        start += 3
    stop = start
    draws = []
    while stop+3 <= end and cat[stop] == 2:
        selector, obj = cat[stop+1:stop+3]
        position = rig.pos(0x64c8b0 + 16*selector)
        ops = palette_operations(rig.data[position:position+16])
        mesh = read_mesh(model, obj)
        assert len(ops) == 2 and all(sum(row[2:]) == 0 for row in mesh.weights)
        draws.append((obj, ops, len(mesh.positions)))
        stop += 3
    assert len(draws) == 4 and cat[stop] == 0
    # Reuse the verified XBE mapping and guest call convention. Only replace the draw callback.
    replay = Replay(ultimate, rig, model, cat)
    cpu = replay.cpu
    context, commands, objects, offsets, worlds, callback = (0x1e00000+i*0x1000 for i in range(6))
    replay.write(context, objects, offsets)
    replay.write(context+0x28, worlds)
    for obj, _, _ in draws:
        replay.write(objects+4*obj, obj+0x100)
    cpu.mem_write(commands, bytes(cat[start:stop+1]))
    table = rig.word(rig.pos(0x6978e0 + 4*5))
    native_offsets = [struct.unpack_from('<3f', rig.data, rig.pos(table+16*i)) for i in range(15)]
    for i, xyz in enumerate(native_offsets):
        cpu.mem_write(offsets+16*i, struct.pack('<4f', *xyz, 0.))
    replay.write(0x64c8ac, callback)
    cpu.mem_write(callback, b'\xc3')
    observed = []
    def draw(cpu, address, size, user):
        obj = cpu.reg_read(UC_X86_REG_ECX) - 0x100
        assert cpu.reg_read(UC_X86_REG_EDX) == 1
        observed.append((obj, struct.unpack('<32f', cpu.mem_read(0xea6730, 128))))
    cpu.hook_add(UC_HOOK_CODE, draw, begin=callback, end=callback)
    worst = 0.
    for step in range(16):
        matrices = []
        for i in range(len(native_offsets)):
            angle = (step+1)*(i+1)/32
            m = euler((.3*angle, -.2*angle, .6*angle))
            m[12:15] = [math.sin(angle+x) for x in (0, 1, 2)]
            m = list(map(f32, m))
            matrices.append(m)
            cpu.mem_write(worlds+64*i, struct.pack('<16f', *m))
        observed.clear()
        replay.call(0x5b940, context, commands+1)
        assert cpu.reg_read(UC_X86_REG_EAX) == commands+stop-start
        for (obj, ops, _), (actual_obj, native) in zip(draws, observed, strict=True):
            assert obj == actual_obj
            expected = [v for row in palette_matrices(ops, native_offsets, matrices) for v in row]
            worst = max(worst, max(abs(a-b) for a,b in zip(expected, native, strict=True)))
    assert worst < 3e-7, worst
    for obj, ops, count in draws:
        print('OBJ', obj, 'vertices', count, 'palette', ops)
    print('16 sets of bone matrices, 64 native draw calls, maximum matrix error', worst)


    # The IK setup reads offsets at bytes 2 and 0 of each 11-byte limb descriptor.
    replay.call(0xee9c0, context, offsets)
    for i in range(4):
        record = rig.pos(0x699c20+11*i)
        end, upper, lower, parent = rig.data[record:record+4]
        assert max(end, lower) < len(native_offsets)
        proximal = math.hypot(*native_offsets[lower])
        distal = math.hypot(*native_offsets[end])
        actual = struct.unpack('<4f', cpu.mem_read(context+0x128+0x110*i, 16))
        expected = (proximal+distal, proximal, distal, proximal**2-distal**2)
        difference = max(abs(a-b) for a,b in zip(actual, expected))
        assert difference < 3e-7, (i, actual, expected)
        print('limb', i, 'end/upper/lower/parent', (end, upper, lower, parent),
              'native lengths', actual[1:3], 'maximum setup error', difference)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    check(parser.parse_args().iso)
