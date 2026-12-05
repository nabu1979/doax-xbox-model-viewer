"""Check Ordinary-view head layers against the Japanese DOA3 3.1 executable."""
import argparse
import math
from pathlib import Path
import struct

from unicorn import UC_HOOK_CODE
from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDX, UC_X86_REG_EDI, UC_X86_REG_ESP

from check_fighting_hair import Replay
from check_doa3_native_skirt import Disc3Cloth, SharedClothBuffer, combined_buffer
from doa3_cloth import Disc3Skirt
from check_reference import Glb
from doa3_motion import pose_matrices
from doa3_object import rigid_draws
from fighting_hair import upper_offsets
from playback import gl_matrix, mirror
from viewer_session import open_session


def check(session, slot, tick, glb):
    assert not session.ultimate and session.has_hair
    native = Replay(False, session.rig, bytes(session.model), bytes(session.cat), body_objects=session.body_strands)
    offsets = upper_offsets(False, session.rig, 17, session.select)
    garments = {obj: Disc3Cloth.for_mesh(session, bone, obj)
                for bone, obj in Disc3Skirt.panel_meshes(session.stem)
                if obj in native.embedded_parents}
    garment_frames = {}
    shared = {obj: SharedClothBuffer(session, pieces) for obj, pieces in garments.items()
              if any(p.shared_normals for p in pieces)}
    shared_raw = {}
    from check_doa3_chest import NativeChest
    engines = [native, *(piece.native for pieces in garments.values() for piece in pieces), *(batch.native for batch in shared.values())]
    chests = [chest for engine in engines if (chest := NativeChest.on_mesh(session, engine)) is not None]
    for frame in range(tick+1):
        worlds = pose_matrices(session.rig, offsets, session.clips[slot].sample(frame), wrists=bool(native.pose_bones & {19, 20}))
        for chest in chests:
            assert chest.step(worlds[0]) == session.chest.weight(session.clips[slot], frame)
        native.frame(frame, worlds)
        for obj, pieces in garments.items():
            garment_frames[obj] = [(c, c.step(frame, worlds)) for c in pieces]
            if obj in shared:
                shared_raw[obj] = shared[obj].step(frame, worlds, garment_frames[obj])
    cpu = native.cpu
    observed = []
    def collect(machine, addr, size, user):
        sp = machine.reg_read(UC_X86_REG_ESP)
        assert (native.read(sp+4), native.read(sp+8)) == (0x3f800000, 0)
        observed.append((machine.reg_read(UC_X86_REG_EAX), struct.unpack('<16f', cpu.mem_read(0xa49220, 64))))
    queue = 0x17e1d0
    cpu.mem_write(queue, b'\xc2\x08\0')
    cpu.hook_add(UC_HOOK_CODE, collect, begin=queue, end=queue)

    start, end = struct.unpack_from('<2I', session.cat, 8)
    section = session.cat[start:end]
    record, state = 0x1100000, 0x1101000
    submitted = list(native.direct_draws)
    for at in range(0, len(section)-7, 8):
        kind, off = struct.unpack_from('<2I', section, at)
        if kind == 255:
            break
        if kind != 3:
            continue
        oid, mode, bone = struct.unpack_from('<HBB', section, off)
        if bone != 1 or mode != 2:
            continue
        assert oid in native.buffers
        cpu.mem_write(record, section[off:off+28])
        cpu.reg_write(UC_X86_REG_ECX, record)
        cpu.reg_write(UC_X86_REG_EDX, state)
        native.call(0x43740)
        for view in (1, 2, 0):
            observed.clear()
            cpu.mem_write(0x584288, bytes([view]))
            cpu.reg_write(UC_X86_REG_EDI, state)
            native.call(0x437a0)
            assert len(observed) == int(view == 0)
        (pointer, world), = observed
        assert pointer == native.read(native.objects+4*oid)
        submitted.append((oid, world))
    primary = rigid_draws(session.cat)
    for obj, bone in native.embedded_parents.items():
        draw_bone, = (b for b, o in primary if o == obj)
        if draw_bone == bone:
            matrix = worlds[bone]
        else:
            assert (bone, draw_bone) in ((4, 19), (10, 20)) and draw_bone in native.pose_bones
            matrix = struct.unpack('<16f', cpu.mem_read(native.worlds+64*draw_bone, 64))
        submitted.insert(0, (obj, matrix))
    objects = {obj for obj, _ in submitted}
    assert objects == native.targets.keys() - {native.head}
    nodes = {obj: iter([n for n in glb.doc['nodes'] if n['name'] == f'{session.stem}_obj_{obj}'])
             for obj in objects}
    for oid, world in submitted:
        node = next(nodes[oid])
        assert max(abs(x-y) for x,y in zip(node['matrix'], gl_matrix(world), strict=True)) < 1e-5
        prim = glb.doc['meshes'][node['mesh']]['primitives'][0]
        count = native.vertex_counts[oid]
        buffer = (combined_buffer(garment_frames[oid], native, shared_raw=shared_raw.get(oid)) if oid in garments
                  else cpu.mem_read(native.buffers[oid], 32*count))
        for attribute, layout in (('POSITION', '<3f20x'), ('NORMAL', '<12x3f8x')):
            acc = glb.doc['accessors'][prim['attributes'][attribute]]
            actual = struct.iter_unpack('<3f', glb.view(acc['bufferView']))
            original = struct.iter_unpack(layout, buffer)
            assert max(math.dist(mirror(p), q) for p,q in zip(original, actual, strict=True)) < 1e-5
    assert all(next(source, None) is None for source in nodes.values())
    return objects


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('iso', type=Path)
    cli.add_argument('glb', type=Path)
    cli.add_argument('--costume', type=int, required=True)
    cli.add_argument('--motion', type=int, default=12)
    cli.add_argument('--tick', type=int, default=17)
    cli.add_argument('--character', default='kasumi')
    args = cli.parse_args()
    with args.iso.open('rb') as disc:
        actor = open_session(disc.fileno(), args.character, -1, args.costume, args.character)
    print('Verified head layer objects', sorted(check(actor, args.motion, args.tick, Glb(args.glb.read_bytes()))))
