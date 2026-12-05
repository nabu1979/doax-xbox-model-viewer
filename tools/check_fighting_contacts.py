"""Compare isolated hair contact projections and one motion against the original XBE."""
import argparse
from itertools import product
import math
from pathlib import Path
import struct

from check_fighting_hair import Replay, kasumi_assets, upper_offsets, upper_pose
from fighting_hair import doa3_hair_worlds, project_contact
from unicorn import UC_HOOK_CODE
from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDI, UC_X86_REG_EDX, UC_X86_REG_ESI, UC_X86_REG_ESP

ROUTINES = {True: {0: 0x4c140, 1: 0x4c290, 2: 0x4c4d0, 3: 0x4c8b0, 4: 0x4c9a0, 5: 0x4c450}, False: {0: 0x3c720, 1: 0x3c8e0, 2: 0x3cae0, 3: 0x3cde0, 4: 0x3ce80, 5: 0x3ca50}}

DOA3_CONTACT_REGS = {
    0: (UC_X86_REG_ESI, UC_X86_REG_EAX),
    3: (UC_X86_REG_ECX, UC_X86_REG_EDX),
    1: (UC_X86_REG_ECX, UC_X86_REG_EDX),
    2: (UC_X86_REG_EAX, UC_X86_REG_EDI),
    4: (UC_X86_REG_ECX, UC_X86_REG_EAX),
    5: (UC_X86_REG_EDX, UC_X86_REG_ECX),
}


def contacts(cat, body_objects=()):
    start, end = struct.unpack_from('<2I', cat, 8)
    data = cat[start:end]
    shapes = set()
    for i in range(0, len(data), 8):
        kind, record = struct.unpack_from('<2I', data, i)
        if kind == 255:
            return sorted(shapes)
        if kind != 1:
            continue
        if data[record+1] != 1:
            ref, = struct.unpack_from('<I', data, record+76)
            selector, obj = struct.unpack_from('<2H', data, ref)
            key = (data[record+1], obj) if selector == 0xfffe else obj if selector == 0xffff else selector
            if key not in body_objects:
                continue
        pos, = struct.unpack_from('<I', data, record+72)
        while pos and data[pos+1] != 255:
            shapes.add(struct.unpack_from('<BBxx6f', data, pos))
            pos += 28
    raise ValueError('Missing secondary directory terminator')


def sample_volume(kind, args):
    if kind in (0, 1, 5):
        pairs = list(zip(args[::2], args[1::2]))
        return [(lo+hi)/2 for lo,hi in pairs], [(hi-lo)/2 for lo,hi in pairs]
    if kind == 2 and args[0] == 1.:
        return (args[1], (args[4]+args[5])/2, args[2]), (args[3], args[3]+(args[5]-args[4])/2, args[3])
    if kind == 2 and args[0] == 0.:
        return ((args[4]+args[5])/2, args[2], args[1]), (args[3]+(args[5]-args[4])/2, args[3], args[3])
    if kind == 2 and args[0] == 2.:
        return (args[1], args[2], (args[4]+args[5])/2), (args[3], args[3], args[3]+(args[5]-args[4])/2)
    if kind == 3:
        return args[:3], (args[3],)*3
    if kind == 4:
        return args[:3], args[3:]
    raise ValueError('Unsupported contact volume')


def sample_grid(replay, cat, body_objects=()):
    src, dst = 0x18f1000, 0x18f1040
    results = {}
    for _, kind, *args in contacts(cat, body_objects):
        ip = ROUTINES[replay.ultimate][kind]
        replay.cpu.mem_write(src, struct.pack('<6f', *args))
        center, spread = sample_volume(kind, args)
        tested, worst = results.get(kind, (0, 0.))
        for factors in product((-1.11, -1., -.99, -.53, -.001, 0., .17, .61, .99, 1., 1.11), repeat=3):
            raw = struct.pack('<3f', *(c+f*r for c,f,r in zip(center, factors, spread)))
            point = struct.unpack('<3f', raw)
            replay.cpu.mem_write(dst, raw)
            if replay.ultimate:
                replay.call(ip, dst, src)
            else:
                regs = DOA3_CONTACT_REGS[kind]
                replay.cpu.reg_write(regs[0], dst)
                replay.cpu.reg_write(regs[1], src)
                replay.call(ip)
            native = struct.unpack('<3f', replay.cpu.mem_read(dst, 12))
            actual, hit = project_contact(kind, args, point, ultimate=replay.ultimate)
            actual = struct.unpack('<3f', struct.pack('<3f', *actual))
            assert replay.cpu.reg_read(UC_X86_REG_EAX) == int(hit), (kind, point, args, hit)
            worst = max(worst, *(abs(a-b) for a,b in zip(native, actual)))
            tested += 1
        assert worst < 1e-6, (kind, worst)
        results[kind] = tested, worst
    return results


def substitute_contacts(replay):
    def project(cpu, ip, size, kind):
        if replay.ultimate:
            sp = cpu.reg_read(UC_X86_REG_ESP)
            dest, params = struct.unpack('<2I', cpu.mem_read(sp+4, 8))
        else:
            regs = DOA3_CONTACT_REGS[kind]
            dest, params = (cpu.reg_read(reg) for reg in regs)
        point = struct.unpack('<3f', cpu.mem_read(dest, 12))
        args = struct.unpack('<6f', cpu.mem_read(params, 24))
        projected, hit = project_contact(kind, args, point, ultimate=replay.ultimate)
        if hit:
            cpu.mem_write(dest, struct.pack('<3f', *projected))
        cpu.reg_write(UC_X86_REG_EAX, int(hit))

    for kind, ip in ROUTINES[replay.ultimate].items():
        replay.cpu.hook_add(UC_HOOK_CODE, project, user_data=kind, begin=ip, end=ip)
        replay.cpu.mem_write(ip, bytes((0xc3,)))


def main(iso, motion, costume=None, character='kasumi'):
    select = 5
    body_objects = ()
    if costume is None:
        edition, ultimate, rig, model, cat, clip = kasumi_assets(iso, motion=motion)
    else:
        from viewer_session import FightingPose, open_session
        with iso.open('rb') as file:
            session = open_session(file.fileno(), character, -1, costume, character)
        if not isinstance(session, FightingPose):
            raise ValueError('Select a supported fighting-game ISO')
        select = session.select
        body_objects = session.body_strands
        edition, ultimate, rig = session.edition, session.ultimate, session.rig
        model, cat, clip = bytes(session.model), bytes(session.cat), session.clips[motion]
    reference = Replay(ultimate, rig, model, cat, body_objects=body_objects)
    print(edition, 'isolated samples and max component error by contact type', sample_grid(reference, cat, body_objects), flush=True)
    portable = Replay(ultimate, rig, model, cat, body_objects=body_objects)
    substitute_contacts(portable)
    world_count = max(reference.pose_bones)+1
    offsets = upper_offsets(ultimate, rig, 17 if not ultimate and world_count > 2 else 2, select)
    if ultimate and world_count > 2:
        from doa2u_pose import pose_matrices, prepare
        prepared = prepare(rig, session.select)
    worst = 0.
    for frame in range(clip.count):
        pose = clip.sample(frame)
        if not ultimate:
            worlds = doa3_hair_worlds(rig, offsets, pose, world_count)
        elif world_count > 2:
            worlds = pose_matrices(prepared, pose)
        else:
            worlds = upper_pose(True, offsets, pose)
        a, b = reference.frame(frame, worlds), portable.frame(frame, worlds)
        for oid in a:
            distances = (math.dist(p, q) for p, q in zip(a[oid], b[oid], strict=True))
            worst = max(worst, max(distances, default=0.))
    print(edition, 'motion', motion, 'frames', clip.count, 'max hair vertex distance', worst)
    assert worst < 1e-5, (edition, motion, worst)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--motion', type=int, default=12)
    parser.add_argument('--costume', type=int, help='Use the wardrobe entry selected by the viewer')
    parser.add_argument('--character', default='kasumi', help='Fighter ID for the selected wardrobe entry')
    args = parser.parse_args()
    if args.character != 'kasumi' and args.costume is None:
        parser.error('--character requires --costume')
    main(args.iso, args.motion, args.costume, args.character)
