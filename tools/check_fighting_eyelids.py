"""Compare retail eyelid writes for Disc 2 Kasumi or Japan 3.1 kas00."""
import argparse
from pathlib import Path
import struct

from check_fighting_hair import Replay
from check_fighting_shapes import kasumi_assets, words
from model_skeleton import f32


def check_buffer(raw, rest, positions):
    expected = bytearray(rest)
    error = 0.
    for offset, xyz in positions:
        actual = struct.unpack_from('<3f', raw, offset)
        error = max(error, *(abs(a-b) for a, b in zip(actual, xyz)))
        expected[offset:offset+12] = raw[offset:offset+12]
    # Normals, UVs and positions outside the eyelid group stay intact.
    assert expected == raw and error < 2e-7, error
    return error


def ultimate(rig, model, cat):
    from unicorn import UC_HOOK_CODE
    from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_EIP, UC_X86_REG_ESP

    from blink import eye_scripts
    from doa2u_eyelids import Disc2Eyelids

    eyelids = Disc2Eyelids(model, cat)
    scripts = eye_scripts(rig, ultimate=True)
    starts = [0]
    for script in scripts:
        starts.append(starts[-1] + 60 + script['activeTicks'])
    n = Replay(True, rig, model, cat, register_hair=False)
    n.call(0x283730)
    n.call(0x2841a0)
    main_start, main_end, start, end = words(cat, 4, 4)
    main = cat[main_start:main_end]
    for offset in range(4, len(main)-7, 8):
        kind, rel = words(main, offset, 2)
        if kind == 5:
            break
    else:
        raise ValueError('No facial shape mapping in the costume')
    assert main[rel:rel+4] == b'apa\0' and cat[start:start+4] == b'apv\0'
    descriptor = start + words(cat, start+16, 1)[0]
    count_shapes, obj, count, normals, forms, dest, _ = words(cat, descriptor, 7)
    assert (count_shapes, count, normals) == (7, 288, 0) and obj == eyelids.obj
    destinations = words(cat, start+dest, count)
    neutral, _, closed, _ = words(cat, start+forms, 4)
    def shape(offset):
        return list(struct.iter_unpack('<3f', cat[start+offset:start+offset+12*count]))
    opened, shut = shape(neutral), shape(closed)

    apv, mapping, actor = 0x1350000, 0x1550000, 0x8509a0
    n.install_buffer(model, obj)
    n.write(0xeb34a0+4*obj, n.read(n.objects+4*obj))
    n.cpu.mem_write(apv, cat[start:end])
    n.call(0x60360, 0, apv, apv)
    n.cpu.mem_write(mapping, main)
    n.call(0x605c0, 0, mapping+rel, mapping)
    record = actor+0x98
    assert n.read(record) == apv+descriptor-start
    table = n.read(n.read(record)+16)
    choices = iter((0, 0, 0, 1, 0, 2, 0, 0))
    calls = []
    def random_word(cpu, address, size, user):
        sp = cpu.reg_read(UC_X86_REG_ESP)
        calls.append(tick)
        cpu.reg_write(UC_X86_REG_EAX, next(choices))
        cpu.reg_write(UC_X86_REG_ESP, sp+4)
        cpu.reg_write(UC_X86_REG_EIP, n.read(sp))
    n.cpu.hook_add(UC_HOOK_CODE, random_word, begin=0x3352a4, end=0x3352a4)
    n.cpu.mem_write(actor+0xbc, struct.pack('<BBH', 1, 0, 1))
    n.cpu.mem_write(0x852f38, bytes([0x20]))
    n.cpu.mem_write(0x87ad34, struct.pack('<f', 1.))
    size = 32*n.vertex_counts[obj]
    rest = bytes(n.cpu.mem_read(n.buffers[obj], size))
    weights, errors = [], []
    for tick in range(320):
        n.call(0x5fe10, 0)
        pointers = (n.read(record+8), n.read(record+12))
        assert all(p in (table, table+8) for p in pointers)
        mix = struct.unpack('<2f', n.cpu.mem_read(record+20, 8))
        w = sum(v for p, v in zip(pointers, mix) if p == table+8)
        weights.append(w)
        run = max(i for i,start in enumerate(starts) if start <= tick)
        script_weights = scripts[run % 3]['weights']
        offset = tick - starts[run]
        predicted = script_weights[offset] if offset < len(script_weights) else 0.
        assert abs(w-predicted) < 2e-7, (tick, w, predicted)
        n.call(0x5db80, record)
        raw = bytes(n.cpu.mem_read(n.buffers[obj], size))
        positions = ((dst, [f32(f32(a*(1-w))+f32(b*w)) for a,b in zip(op,cl)])
                     for dst, op, cl in zip(destinations, opened, shut))
        errors.append(check_buffer(raw, rest, positions))
        baked = eyelids.bake(model, predicted)
        app_positions = ((dst, struct.unpack_from('<3f', baked, eyelids.start+dst)) for dst in destinations)
        errors.append(check_buffer(raw, rest, app_positions))
    peaks = [i for i,w in enumerate(weights) if w > .9999 and weights[i-1] <= .9999]
    assert calls == [0,0,79,79,177,177,296,296] and peaks == [13,92,113,199,309]
    assert weights[0] == weights[-1] == 0.
    print('Disc 2: 320 stationary-body updates, closed at', peaks, 'max vertex error', max(errors))


def japan(rig, model, cat):
    from unicorn.x86_const import UC_X86_REG_EDX

    n = Replay(False, rig, model, cat, register_hair=False)
    main, end_main, start, end = words(cat, 4, 4)
    registry, lnk, actor = 0x1e01000, 0x1e30000, 0x1e00000
    n.cpu.mem_write(registry, cat[main+words(cat, main+8, 1)[0]:end_main])
    n.call(0x49380, 0)
    n.cpu.reg_write(UC_X86_REG_EDX, registry)
    n.call(0x49410, 0)
    obj = n.cpu.mem_read(0x58428d, 1)[0]
    assert obj == 5
    n.install_buffer(model, obj)
    n.write(0x59c670+4*obj, n.read(n.objects+4*obj))
    n.write(0xa49264, 0x1960000)
    section = cat[start:end]
    assert section[:8] == b'LNK\x000100'
    n.cpu.mem_write(lnk, section)
    directory = words(section, 16, 1)[0]
    record = directory + words(section, directory+4, 1)[0]
    forms, groups, neutral, closed, second = words(section, record, 5)
    assert forms == 3 and (second-closed)//6 == 202
    scale = struct.unpack_from('<f', rig.data, rig.pos(0x25160c))[0]
    offsets = []
    cursor = record+groups
    for i in range((second-closed)//6):
        copies, = struct.unpack_from('<H', section, cursor)
        vertices = struct.unpack_from(f'<{copies}H', section, cursor+2)
        cursor += 2*(copies+1)
        op = struct.unpack_from('<3h', section, record+neutral+6*i)
        delta = struct.unpack_from('<3h', section, record+closed+6*i)
        offsets.extend((32*v, op, delta) for v in vertices)
    assert len({v for v,_,_ in offsets}) == len(offsets) == 441
    # Prescribe a single expression channel. This exercises the retail writer,
    # independently of the controller that decides when a blink should start.
    state = 0x584438
    n.write(actor+0x1c, lnk+directory)
    n.write(state+0x150, actor)
    n.write(state+0x154, forms)
    n.cpu.mem_write(state+0x156, struct.pack('<24h', -1, 0, *([-1]*22)))
    n.cpu.mem_write(state+0x130, struct.pack('<H', 1))
    size = 32*n.vertex_counts[obj]
    rest = bytes(n.cpu.mem_read(n.buffers[obj], size))
    errors = []
    for weight in (0., .5, 1., .5, 0.):
        n.cpu.mem_write(state+0xd4, struct.pack('<f', weight))
        n.call(0x4d110, actor)
        raw = bytes(n.cpu.mem_read(n.buffers[obj], size))
        points = ((dst, [f32((a+weight*b)*scale) for a,b in zip(op,delta)]) for dst,op,delta in offsets)
        errors.append(check_buffer(raw, rest, points))
    print('Japan 3.1: 441 eyelid vertices at five prescribed weights, max error', max(errors))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--costume', type=int, default=0, help='Disc 2 Kasumi model number')
    args = parser.parse_args()
    if args.costume:
        from viewer_session import open_session
        with args.iso.open('rb') as source:
            session = open_session(source.fileno(), 'kasumi', -1, args.costume, 'kasumi')
        if not session.ultimate:
            parser.error('--costume is only available for Disc 2')
        rig, model, cat, disc2 = session.rig, bytes(session.model), bytes(session.cat), True
    else:
        _, disc2, rig, model, cat, _ = kasumi_assets(args.iso)
    (ultimate if disc2 else japan)(rig, model, cat)
