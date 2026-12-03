"""Compare every exported DOA3 joint vertex with the retail joint writer (requires Unicorn)."""
import argparse
import math
from pathlib import Path
import struct

from check_reference import Glb
from doa3_motion import pose_matrices
from joints import inverse_affine
from viewer_session import open_session
from unicorn import Uc, UC_ARCH_X86, UC_HOOK_CODE, UC_MODE_32
from unicorn.x86_const import (UC_X86_REG_CR4, UC_X86_REG_EAX, UC_X86_REG_EBP, UC_X86_REG_EDI,
                               UC_X86_REG_EIP, UC_X86_REG_ESP)


def check(path, costume, slot, tick, glb, character="kasumi"):
    with path.open('rb') as source:
        session = open_session(source.fileno(), character, -1, costume, character)
    if session.edition != 'DOA3 Japan 3.1':
        raise ValueError("Expected DOA3 Japan 3.1")
    model, cat, rig = session.model, session.cat, session.rig
    cpu = Uc(UC_ARCH_X86, UC_MODE_32)
    cpu.mem_map(0x10000, 0x1f00000)
    for _, address, _, offset, size in rig.sections:
        if size:
            cpu.mem_write(address, rig.data[offset:offset + size])
    stop, stack = 0x1d02000, 0x1d10004
    xpr, section, objects = 0x1300000, 0x1600000, 0x1700000
    worlds, inverses = 0x1800000, 0x1801000
    cpu.reg_write(UC_X86_REG_CR4, cpu.reg_read(UC_X86_REG_CR4) | 0x200)
    cpu.mem_write(stop, bytes.fromhex('db e3'))  # FNINIT
    cpu.emu_start(stop, stop + 2)
    cpu.mem_write(xpr, model)
    joint_offset, = struct.unpack_from('<I', cat, 16)
    cpu.mem_write(section, cat[joint_offset:])

    def write(address, *values):
        cpu.mem_write(address, struct.pack(f'<{len(values)}I', *values))

    def read(address):
        return struct.unpack('<I', cpu.mem_read(address, 4))[0]

    buffers = {}
    count, = struct.unpack_from('<I', model, 24)
    for i in range(count):
        entry, = struct.unpack_from('<I', model, 40 + i * 4)
        vertices, offset = struct.unpack_from('<2I', model, entry + 16)
        handle = objects + 256 * i
        write(0x59c670 + 4 * i, handle)
        write(handle + 0x14, xpr + offset)
        buffers[handle] = i, vertices, xpr + offset

    def lock(machine, address, size, user):
        sp = machine.reg_read(UC_X86_REG_ESP)
        write(read(sp + 16), read(sp + 4))

    # Only the GPU buffer lock is replaced. The game initializes every joint,
    # computes its relative matrix, and copies/transforms the actual vertices.
    cpu.mem_write(0x1dddc0, bytes.fromhex('c2 14 00'))
    cpu.hook_add(UC_HOOK_CODE, lock, begin=0x1dddc0, end=0x1dddc0)

    def call(address, *args):
        write(stack, stop, *args)
        cpu.reg_write(UC_X86_REG_ESP, stack)
        cpu.emu_start(address, stop, count=10000000)
        if cpu.reg_read(UC_X86_REG_EIP) != stop:
            raise ValueError("Joint routine did not return")

    cpu.reg_write(UC_X86_REG_EDI, section)
    call(0x51f00, 0)
    table = rig.word(rig.pos(0x2dc578 + 4 * session.select))
    offsets = [struct.unpack_from('<3f', rig.data, rig.pos(table + 16 * i)) for i in range(17)]
    for i, matrix in enumerate(pose_matrices(rig, offsets, session.clips[slot].sample(tick))):
        cpu.mem_write(worlds + 64 * i, struct.pack('<16f', *matrix))
        cpu.mem_write(inverses + 64 * i, struct.pack('<16f', *inverse_affine(matrix)))
    output = Glb(glb.read_bytes())
    if session.chest:
        from check_doa3_chest import NativeChest
        chest = NativeChest(session)
        clip = session.clips[slot]
        for frame in range(tick+1):
            torso = pose_matrices(rig, offsets, clip.sample(frame))[0]
            assert chest.step(torso) == session.chest.weight(clip, frame)
        raw = chest.stream()
        cpu.mem_write(xpr + session.chest.start, raw)
        node, = (n for n in output.doc['nodes'] if n.get('name') == f'{session.stem}_obj_{chest.obj}')
        primitive = output.doc['meshes'][node['mesh']]['primitives'][0]
        accessor = output.doc['accessors'][primitive['attributes']['POSITION']]
        positions = output.view(accessor['bufferView'])
        for v in {offset//32 for offset in chest.native.writes[chest.obj]}:
            x,y,z = struct.unpack_from('<3f', raw, 32*v)
            assert struct.unpack_from('<3f', positions, 12*v) == (x,y,-z), (chest.obj, v, frame)
    from doa3_object import rigid_draws
    wrists = [(bone, obj) for bone, obj in rigid_draws(cat) if bone in (19, 20)]
    joint_bones = set()
    for i in range(cpu.mem_read(0x588830, 1)[0]):
        joint_bones.update(cpu.mem_read(0x588030 + 32*i + 12, 2))
    if wrists or joint_bones.intersection((19, 20)):
        # Execute the original wrist solver with the same 17 input matrices.
        # Feed its two results, not the viewer's results, to the joint routine.
        bp = stack + 256
        write(bp+12, worlds)
        write(bp-12, 0)
        cpu.reg_write(UC_X86_REG_ESP, stack)
        cpu.reg_write(UC_X86_REG_EBP, bp)
        cpu.emu_start(0x9f385, 0x9f532, count=10000)
        if cpu.reg_read(UC_X86_REG_EIP) != 0x9f532:
            raise ValueError("Retail wrist routine did not finish")
        by_name = {node['name']: node for node in output.doc['nodes'] if 'mesh' in node}
        for bone, obj in wrists:
            native = struct.unpack('<16f', cpu.mem_read(worlds+64*bone, 64))
            matrix = by_name[f'{session.stem}_obj_{obj}']['matrix']
            error = max(abs(n - (-v if (i//4==2) != (i%4==2) else v))
                        for i,(n,v) in enumerate(zip(native, matrix, strict=True)))
            print(f'Wrist {bone} object {obj}, maximum retail matrix difference {error:.9g}')
            if not math.isfinite(error) or error >= 1e-5:
                raise ValueError("Wrist transform differs from retail")
        for bone in (19, 20):
            native = struct.unpack('<16f', cpu.mem_read(worlds + 64*bone, 64))
            cpu.mem_write(inverses + 64*bone, struct.pack('<16f', *inverse_affine(native)))
    cpu.reg_write(UC_X86_REG_EAX, 0)
    call(0x51ffb, worlds, inverses)

    meshes = {n['name']: output.doc['meshes'][n['mesh']] for n in output.doc['nodes'] if 'mesh' in n}
    max_position = max_normal = 0.0
    total = 0
    for i in range(cpu.mem_read(0x588830, 1)[0]):
        ordinal, count, address = buffers[read(0x588030 + 32 * i)]
        primitives = meshes[f'{session.stem}_obj_{ordinal}']['primitives']
        def vectors(attribute):
            accessor, = {p['attributes'][attribute] for p in primitives}
            view = output.doc['accessors'][accessor]['bufferView']
            return struct.iter_unpack('<3f', output.view(view))
        vertices = struct.iter_unpack('<6f8x', cpu.mem_read(address, 32 * count))
        for native, point, normal in zip(vertices, vectors('POSITION'), vectors('NORMAL'), strict=True):
            if not all(math.isfinite(v) for v in (*native, *point, *normal)):
                raise ValueError("Non-finite joint vertex")
            x, y, z, nx, ny, nz = native
            max_position = max(max_position, math.dist(point, (x, y, -z)))
            max_normal = max(max_normal, math.dist(normal, (nx, ny, -nz)))
        total += count
    print(f'{total} joint vertices, maximum position distance {max_position:.9g}, normal distance {max_normal:.9g}')
    if not total or max(max_position, max_normal) >= 1e-5:
        raise ValueError("Export differs from retail joint vertices")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('glb', type=Path)
    parser.add_argument('--character', default='kasumi')
    parser.add_argument('--costume', type=int, default=1)
    parser.add_argument('--motion', type=int, default=0)
    parser.add_argument('--tick', type=int, default=0)
    args = parser.parse_args()
    check(args.iso, args.costume, args.motion, args.tick, args.glb, args.character)
