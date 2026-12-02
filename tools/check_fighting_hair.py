"""Replay the two verified kas00 hair updates from a user-supplied ISO (requires Unicorn)."""
import argparse
from dataclasses import dataclass
import math
from pathlib import Path
import struct

from check_fighting_shapes import kasumi_assets
from fighting_head_strands import copy_vertices, head_strands
from joints import inverse_affine
from model_pose import identity
from unicorn import UC_ARCH_X86, UC_HOOK_CODE, UC_HOOK_MEM_WRITE, UC_MODE_32, Uc
from unicorn.x86_const import UC_X86_REG_CR4, UC_X86_REG_EAX, UC_X86_REG_ECX
from unicorn.x86_const import UC_X86_REG_EIP, UC_X86_REG_ESI, UC_X86_REG_ESP


@dataclass(frozen=True)
class Addresses:
    register: int
    reset: int
    advance: int
    worlds: int
    inverses: int
    objects: int
    lock: int
    stage_height: int


DOA2U = Addresses(0x4bed0, 0x58d30, 0x591a0, 0x850504, 0x80b7a0, 0x80b7a4, 0x346190, 0x146920)
DOA3 = Addresses(0x3bce0, 0x3bdd0, 0x3c080, 0x56cd9c, 0x4e0750, 0x4e0754, 0x1dddc0, 0xdbff0)


class Replay:
    """Isolate one actor's hair, with a flat stage and host-backed vertex buffers."""
    worlds, inverses, objects = 0x1a04000, 0x1a06000, 0x1a08000
    section, records, states = 0x1c00000, 0x1c10000, 0x1c20000
    stop, stack = 0x1d22000, 0x1d30004

    def __init__(self, ultimate, rig, model, cat, *, chest_contacts=True):
        self.ultimate = ultimate
        self.game = DOA2U if ultimate else DOA3
        self.head = 1 if ultimate else 5
        self.cpu = cpu = Uc(UC_ARCH_X86, UC_MODE_32)
        cpu.mem_map(0x10000, 0x2100000)
        for _, address, _, offset, size in rig.sections:
            if size:
                cpu.mem_write(address, rig.data[offset:offset+size])
        cpu.reg_write(UC_X86_REG_CR4, cpu.reg_read(UC_X86_REG_CR4) | 0x200)
        cpu.mem_write(self.stop, bytes.fromhex('db e3'))  # FNINIT
        cpu.emu_start(self.stop, self.stop+2)
        cpu.mem_write(self.game.stage_height, bytes.fromhex('d9 ee c3'))  # return 0.0 in ST(0)
        self.write(self.game.worlds, self.worlds)
        self.write(self.game.inverses, self.inverses)
        self.write(self.game.objects, self.objects)
        self.buffers, self.targets, self.writes = {}, {}, {}
        self.vertex_counts = {}
        for oid in (0, self.head):
            self.install_buffer(model, oid)
        cpu.hook_add(UC_HOOK_CODE, self.lock, begin=self.game.lock, end=self.game.lock)
        cpu.mem_write(self.game.lock, bytes((0xc2, 8 if ultimate else 20, 0)))
        start, end = struct.unpack_from('<2I', cat, 8)
        data = cat[start:end]
        assert len(data) <= self.records-self.section
        cpu.mem_write(self.section, data)
        self.chains = []
        for at in range(0, len(data), 8):
            kind, src = struct.unpack_from('<2I', data, at)
            if kind == 255:
                break
            if kind == 1 and data[src+1] == 1:
                self.register(data, src, chest_contacts)
        else:
            raise ValueError('Missing end of secondary directory')
        self.expected = {oid: {32*v+i for v in targets for i in range(12)}
                         for oid, targets in self.targets.items()}

    def write(self, address, *values):
        self.cpu.mem_write(address, struct.pack(f'<{len(values)}I', *values))

    def read(self, address):
        return struct.unpack('<I', self.cpu.mem_read(address, 4))[0]

    def call(self, routine, *args):
        self.write(self.stack, self.stop, *args)
        self.cpu.reg_write(UC_X86_REG_ESP, self.stack)
        self.cpu.emu_start(routine, self.stop, count=5000000)
        if self.cpu.reg_read(UC_X86_REG_EIP) != self.stop:
            raise RuntimeError(f'Native call {routine:#x} failed to return')

    def install_buffer(self, model, oid):
        obj, = struct.unpack_from('<I', model, 40+4*oid)
        count, start = struct.unpack_from('<2I', model, obj+(32 if self.ultimate else 16))
        assert 0 < count*32 <= 0x40000 and start+32*count <= len(model)
        actor_obj, buffer = 0x1b00000+256*oid, 0x1900000+0x40000*(oid != 0)
        self.write(self.objects+4*oid, actor_obj)
        self.write(actor_obj+(36 if self.ultimate else 20), buffer)
        self.cpu.mem_write(buffer, model[start:start+32*count])
        self.buffers[oid], self.vertex_counts[oid] = buffer, count
        self.targets[oid], self.writes[oid] = set(), set()

        def observe(cpu, access, address, size, value, user):
            self.writes[oid].update(range(address-buffer, address-buffer+size))

        self.cpu.hook_add(UC_HOOK_MEM_WRITE, observe, begin=buffer, end=buffer+0x40000-1)

    def lock(self, cpu, ip, size, user):
        stack = cpu.reg_read(UC_X86_REG_ESP)
        buffer = self.read(stack+4)
        assert buffer in self.buffers.values()
        if self.ultimate:
            cpu.reg_write(UC_X86_REG_EAX, buffer)
        else:
            self.write(self.read(stack+16), buffer)

    def register(self, data, src, chest_contacts):
        index = len(self.chains)
        record, state = self.records+0x68*index, self.states+0x1000*index
        sibling, = struct.unpack_from('<I', data, src+0x60)
        for block, oid in ((src+0x4c, self.head), (sibling, 0)):
            target, points, copies = struct.unpack_from('<3I', data, block)
            assert struct.unpack_from('<2H', data, target) == (0xfffe, oid)
            self.targets[oid].update(copy_vertices(data, points, copies, data[src], self.vertex_counts[oid]))
        for at in (*range(src+0x48, src+0x64, 4), *range(sibling, sibling+20, 4)):
            offset, = struct.unpack_from('<I', data, at)
            if offset:
                assert offset < len(data)
                self.write(self.section+at, self.section+offset)
        if not chest_contacts:
            # Counterfactual: only omit bone 0. Preserve the head contacts and their order.
            pos, = struct.unpack_from('<I', data, src+0x48)
            filtered = bytearray()
            while data[pos+1] != 255:
                assert data[pos] in (0, 1)
                if data[pos] == 1:
                    filtered.extend(data[pos:pos+28])
                pos += 28
            temporary = self.states+0x40000+0x800*index
            assert len(filtered)+4 <= 0x800
            self.cpu.mem_write(temporary, bytes(filtered)+data[pos:pos+4])
            self.write(self.section+src+0x48, temporary)
        if self.ultimate:
            pointer = 0x1a00000
            self.write(pointer, state)
            self.call(self.game.register, record, self.section+src, pointer)
        else:
            self.cpu.reg_write(UC_X86_REG_EAX, record)
            self.cpu.reg_write(UC_X86_REG_ECX, self.section+src)
            self.call(self.game.register, state)
        self.chains.append(record)

    def set_pose(self, tick, moving):
        for bone in (0, 1):
            matrix = identity()
            matrix[13] = 1.
            if moving and bone == 1:
                matrix[12] = .04*math.sin(.15*tick)
            self.cpu.mem_write(self.worlds+64*bone, struct.pack('<16f', *matrix))
            self.cpu.mem_write(self.inverses+64*bone, struct.pack('<16f', *inverse_affine(matrix)))

    def frame(self, tick, moving):
        self.set_pose(tick, moving)
        for writes in self.writes.values():
            writes.clear()
        if tick == 0:
            for record in self.chains:
                if self.ultimate:
                    self.call(self.game.reset, record)
                else:
                    self.cpu.reg_write(UC_X86_REG_ESI, record)
                    self.call(self.game.reset)
        elif self.ultimate:
            self.call(self.game.advance, self.records, len(self.chains))
        else:
            self.cpu.reg_write(UC_X86_REG_EAX, len(self.chains))
            self.cpu.reg_write(UC_X86_REG_ECX, self.records)
            self.call(self.game.advance)
        assert self.writes == self.expected, f'Unexpected native vertex writes on frame {tick}'
        positions = {}
        for oid, targets in self.targets.items():
            raw = self.cpu.mem_read(self.buffers[oid], self.vertex_counts[oid]*32)
            positions[oid] = [struct.unpack_from('<3f', raw, 32*v) for v in sorted(targets)]
            assert all(math.isfinite(x) for xyz in positions[oid] for x in xyz)
        return positions


def main(iso):
    edition, ultimate, rig, model, cat = kasumi_assets(iso)
    sizes, _ = head_strands(model, cat, ultimate, ())
    results = {}
    for moving, chest in ((True, True), (False, True), (True, False)):
        replay = Replay(ultimate, rig, model, cat, chest_contacts=chest)
        assert (len(replay.chains), len(replay.targets[replay.head]), len(replay.targets[0])) == (sizes[0], *sizes[2:])
        for tick in range(31):
            final = replay.frame(tick, moving)
        results[moving, chest] = final
    baseline = results[True, True]
    for oid in baseline:
        for label, control in (('stationary head', (False, True)), ('omit chest contacts', (True, False))):
            changes = [math.dist(a,b) for a,b in zip(baseline[oid], results[control][oid])]
            affected = sum(d > 1e-5 for d in changes)
            assert affected > 0 and max(changes) > 1e-3
            print(edition, 'OBJ', oid, label, 'changed', affected, '/', len(changes), 'max', max(changes))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    main(parser.parse_args().iso)
