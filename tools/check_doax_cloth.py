"""Compare DOAX wardrobe cloth with the US XBE on a flat, isolated stage (requires Unicorn)."""
import argparse
import math
from pathlib import Path
import struct
from tempfile import TemporaryDirectory

from check_doax_secondary import attachment_worlds, directory, trace, verify_costume
from check_motion import Glb, compare_pose, rows
from doax_cloth import BeachCloth, CLOTH_OUTFITS
from exporter import read_character
from joints import inverse_affine
from model_animation import parse_clip
from model_format import read_mesh
from playback import Playback, mirror
from rig import Rig
from secondary import transform


class RetailCloth:
    """Run the original registration, reset and update routines with a private vertex buffer."""
    section = 0x1010000
    record = 0x1070000
    particles = 0x1080000
    buffer = 0x1100000
    stack = 0xfc0004
    stop = 0xfc8000

    def __init__(self, exe, model, cat):
        from unicorn import Uc, UC_ARCH_X86, UC_MODE_32, UC_HOOK_MEM_WRITE
        from unicorn.x86_const import UC_X86_REG_CR4, UC_X86_REG_EAX, UC_X86_REG_ESI

        data, entries = directory(cat)
        pos, = (offset for kind, offset in entries if kind == 2)
        self.parent, bank, obj, self.columns, self.levels = data[pos+2:pos+7]
        assert bank == 0 and obj & 128
        mesh = read_mesh(model, obj & 127)
        (_, start, self.stride, count), = mesh.streams
        original = model[start:start+self.stride*count]
        cursor, = struct.unpack_from('<I', data, pos+0x44)
        offsets, = struct.unpack_from('<I', data, pos+0x58)
        self.copies = []
        for _ in range(self.columns*self.levels):
            group = []
            while True:
                if offsets:
                    sentinel, = struct.unpack_from('<f', data, offsets)
                    offsets += 16
                    if sentinel == 999.:
                        break
                while True:
                    entry, = struct.unpack_from('<I', data, cursor)
                    if entry == 0xffffffff:
                        break
                    cursor += 4
                    vertex, follows = divmod(entry, self.stride)
                    assert vertex < count and follows in (0, 1)
                    group.append(vertex)
                    if not follows:
                        break
                if not offsets:
                    break
            self.copies.append(group)
        self.expected = {v*self.stride+b for group in self.copies for v in group for b in range(12)}
        self.writes = set()
        cpu = self.cpu = Uc(UC_ARCH_X86, UC_MODE_32)
        cpu.mem_map(0x10000, 0x1200000)
        for _, address, _, at, size in Rig(exe).sections:
            if size:
                cpu.mem_write(address, exe[at:at+size])
        cpu.reg_write(UC_X86_REG_CR4, cpu.reg_read(UC_X86_REG_CR4) | 0x200)
        cpu.mem_write(0xfc0100, bytes.fromhex('db e3'))
        cpu.emu_start(0xfc0100, 0xfc0102)
        cpu.mem_write(self.section, data)
        for field in range(0x34, 0x5c, 4):
            offset, = struct.unpack_from('<I', data, pos+field)
            if offset:
                assert offset < len(data)
                self.write(self.section+pos+field, self.section+offset)
        for address, value in ((0xa241d4, 0xf20000), (0x499b48, 0x4d3650), (0x4256ec, 0x4d72f0),
                               (0x493170, 0x1090000), (0x1090000+4*(obj & 127), 0x10a0000),
                               (0x10a0024, 0x10b0000)):
            self.write(address, value)
        # Flat floor, no scene-specific event. Body-contact dispatch remains active.
        cpu.mem_write(0x121490, bytes.fromhex('d9 ee c3'))
        cpu.mem_write(0x4d9688, b'\x00')
        cpu.mem_write(0x1e4d00, b'\xb8'+struct.pack('<I', self.buffer)+bytes.fromhex('c2 08 00'))
        cpu.mem_write(0x1e4dd0, bytes.fromhex('c2 04 00'))
        cpu.mem_write(self.buffer, original)
        self.size = len(original)

        def capture(cpu, access, address, size, value, user):
            start = address-self.buffer
            self.writes.update(range(start, start+size))

        cpu.hook_add(UC_HOOK_MEM_WRITE, capture, begin=self.buffer, end=self.buffer+self.size-1)
        self.call(0x5adf0, (self.particles,), {UC_X86_REG_EAX: self.section+pos, UC_X86_REG_ESI: self.record})
        assert cpu.reg_read(UC_X86_REG_EAX) == self.columns*(self.levels+1)

    def write(self, address, value):
        self.cpu.mem_write(address, struct.pack('<I', value))

    def call(self, ip, args, registers):
        from unicorn.x86_const import UC_X86_REG_EIP, UC_X86_REG_ESP

        self.cpu.mem_write(self.stack, struct.pack(f'<{len(args)+1}I', self.stop, *args))
        self.cpu.reg_write(UC_X86_REG_ESP, self.stack)
        for register, value in registers.items():
            self.cpu.reg_write(register, value)
        self.cpu.emu_start(ip, self.stop, count=2_000_000)
        assert self.cpu.reg_read(UC_X86_REG_EIP) == self.stop

    def step(self, world, tick):
        from unicorn.x86_const import UC_X86_REG_EDI, UC_X86_REG_EDX

        inverses = [inverse_affine(m) for m in world]
        for address, bank in ((0x4d3650, world), (0x4d72f0, inverses)):
            self.cpu.mem_write(address, b''.join(struct.pack('<16f', *m) for m in bank))
        self.writes.clear()
        if tick == 0:
            self.call(0x5b150, (), {UC_X86_REG_EDI: self.record, UC_X86_REG_EDX: 0})
        else:
            self.call(0x5b9e0, (self.record, 1, 0), {})
        assert self.writes == self.expected
        return self.cpu.mem_read(self.buffer, self.size)


def check(fd, character, outfit, slot, path):
    exe, char, (_, _, model, cat, bank) = read_character(fd, character, outfit)
    native, cloth = RetailCloth(exe, model, cat), BeachCloth(model, cat)
    rig, clip = Rig(exe), parse_clip(bank, slot)
    prepared = rig.prepare(char)
    samples = {}
    worst = 0.
    for tick in range(clip.count):
        world = rig.evaluate(prepared, clip, tick)
        raw = native.step(world, tick)
        vertices = cloth.binding.positions(cloth.at(tick, None, world))
        positions = {}
        for group in native.copies:
            for vertex in group:
                xyz = struct.unpack_from('<3f', raw, vertex*native.stride)
                error = math.dist(vertices[vertex], xyz)
                assert math.isfinite(error) and error < 1e-5, (tick, vertex, error)
                worst = max(worst, error)
                if tick in (0, clip.count//2, clip.count-1):
                    positions[vertex] = mirror(transform(world[cloth.parent], xyz))
        if positions:
            samples[tick] = positions
    session = Playback(fd, character, outfit)
    live = Glb(session.preview(slot, 0))
    for tick, positions in reversed(samples.items()):
        session.save(slot, tick, path)
        frozen = Glb(path.read_bytes())
        label = char['title'] + '_obj_' + str(cloth.obj)
        mesh, = (n['mesh'] for n in frozen.doc['nodes'] if n.get('name') == label)
        attributes = frozen.doc['meshes'][mesh]['primitives'][0]['attributes']
        exported = rows(frozen, attributes['POSITION'], '3f')
        assert max(math.dist(exported[v], p) for v,p in positions.items()) < 1e-5
        matrices = list(struct.iter_unpack('<16f', session.matrices(slot, tick)))
        compare_pose(live, matrices, frozen, session.chest_weight(slot, tick))
    if session.costume:
        _, entries = directory(cat)
        chains = [i for i, (kind, _) in enumerate(entries) if kind == 1]
        poses = {}
        accessory, reference = trace(fd, character, outfit, chains, [slot], poses, full_motion=True)
        worlds = attachment_worlds(fd, character, outfit, {key: poses[key][0] for key in reference})
        verify_costume(fd, character, outfit, {k: {accessory: reference[k]} for k in sorted(reference, reverse=True)},
                       worlds, path)
    print(character, outfit, slot, clip.count, 'frames, max local XYZ error', worst)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('--character', default='hitomi')
    parser.add_argument('--outfit', type=int, choices=sorted(CLOTH_OUTFITS), default=72)
    parser.add_argument('--motion', type=int, default=61)
    args = parser.parse_args()
    with args.iso.open('rb') as source, TemporaryDirectory() as directory_name:
        check(source.fileno(), args.character, args.outfit, args.motion, Path(directory_name)/'stopped.glb')
