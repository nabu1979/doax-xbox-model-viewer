"""Compare the original DOAX rigid-link draw submissions with live and frozen meshes."""
import argparse
import math
from pathlib import Path
import struct
from tempfile import TemporaryDirectory

import numpy as np
from unicorn import Uc, UC_ARCH_X86, UC_HOOK_CODE, UC_MODE_32
from unicorn.x86_const import UC_X86_REG_CR4, UC_X86_REG_ECX, UC_X86_REG_EDI, UC_X86_REG_EIP, UC_X86_REG_ESI, UC_X86_REG_ESP

from check_doax_secondary import RetailAnchor, directory
from check_motion import Glb, compare_pose, rows
from exporter import read_character
from joints import inverse_affine
from model_format import read_mesh
from playback import Playback
from rig import Rig


class RigidDraws:
    """Run the US XBE's reset/update loop and observe each object submitted to D3D."""
    section = 0x1010000
    record = 0x1070000
    context = record - 0x1c
    objects = 0x1090000
    handles = 0x10a0000

    def __init__(self, exe, char, model, cat, bank):
        section, entries = directory(cat)
        self.cpu = cpu = Uc(UC_ARCH_X86, UC_MODE_32)
        cpu.mem_map(0x10000, 0x1200000)
        for _, address, _, offset, size in Rig(exe).sections:
            if size:
                cpu.mem_write(address, exe[offset:offset+size])
        cpu.reg_write(UC_X86_REG_CR4, cpu.reg_read(UC_X86_REG_CR4) | 0x200)
        cpu.mem_write(0xfc0100, b'\xdb\xe3')
        cpu.emu_start(0xfc0100, 0xfc0102)
        cpu.mem_write(self.section, section)
        state = 0x1080000
        self.count = 0
        for kind, pos in entries:
            if kind != 1:
                continue
            offset, = struct.unpack_from('<I', section, pos+76)
            if struct.unpack_from('<H', section, offset)[0] != 0xffd7:
                continue
            at = self.record + self.count*104
            self.count += 1
            cpu.mem_write(at, section[pos:pos+100])
            for field in range(0x48, 0x64, 4):
                value, = struct.unpack_from('<I', section, pos+field)
                if value:
                    self.word(at+field, self.section+value)
            self.word(at+100, state)
            state += section[pos]*64
        assert self.count and state < self.objects
        for address, value in ((0x4c56c0, self.context), (0xa241d4, 0xf20000),
                               (0x499b48, 0x4d3650), (0x4256ec, 0x4d72f0), (0x493170, self.objects)):
            self.word(address, value)
        cpu.mem_write(self.context+2, bytes([self.count]))
        cpu.mem_write(0x121490, b'\xd9\xee\xc3')  # flat stage
        for obj in range(struct.unpack_from('<I', model, 24)[0]):
            self.word(self.objects+4*obj, self.handles+256*obj)
        self.anchor = RetailAnchor(cpu, exe, char, model, cat, bank) if any(k == 248 for k, _ in entries) else None
        self.draws = []
        for address in (0x17d520, 0x17d670):
            cpu.hook_add(UC_HOOK_CODE, self.submission, begin=address, end=address)
            cpu.mem_write(address, b'\xc3')

    def word(self, address, value):
        self.cpu.mem_write(address, struct.pack('<I', value))

    def submission(self, cpu, ip, size, user):
        obj, remainder = divmod(cpu.reg_read(UC_X86_REG_ECX)-self.handles, 256)
        assert not remainder and obj >= 0
        self.draws.append((obj, struct.unpack('<16f', cpu.mem_read(0xa24190, 64))))

    def frame(self, slot, tick, world):
        cpu = self.cpu
        self.draws.clear()
        if self.anchor:
            self.anchor.sample(slot, tick)
        for address, matrices in ((0x4d3650, world), (0x4d72f0, map(inverse_affine, world))):
            cpu.mem_write(address, b''.join(struct.pack('<16f', *m) for m in matrices))
        cpu.mem_write(self.context, bytes([int(tick == 0)]))
        cpu.reg_write(UC_X86_REG_ESI, self.context)
        cpu.reg_write(UC_X86_REG_EDI, self.record)
        cpu.reg_write(UC_X86_REG_ESP, 0xfc0004)
        cpu.emu_start(0x56fcd, 0x57037, count=200000*self.count)
        assert cpu.reg_read(UC_X86_REG_EIP) == 0x57037
        return self.draws.copy()


def check(fd, wearer, outfit, path):
    actor = Playback(fd, wearer, outfit)
    exe, char, (_, _, model, cat, bank) = read_character(fd, wearer, outfit)
    reference = RigidDraws(exe, char, model, cat, bank)
    objects = [draw['object'] for draw in actor.costume.rigid_draws]
    vertices = {obj: np.array([(*p, 1.) for p in read_mesh(model, obj).positions]) for obj in set(objects)}
    slots = [slot for slot in actor.catalog if 61 <= slot <= 63][:2]
    assert len(slots) == 2
    live = Glb(actor.preview(slots[0], 0))
    assert all(len(skin['joints']) <= 256 for skin in live.doc['skins'])
    frozen = {}
    for slot in slots:
        actor.select_clip(slot)
        worst = 0.
        for tick in range(actor.catalog[slot]):
            world = actor.rig.evaluate(actor.prepared, actor.clip, tick)
            draws = reference.frame(slot, tick, world)
            assert [obj for obj, _ in draws] == objects
            frames = actor.strand_frames(tick, world)[actor.hair_nodes:]
            matrices = actor.costume.rigid_at(frames, world, actor.chest_weight(slot, tick))
            for (obj, original), actual in zip(draws, matrices, strict=True):
                difference = (np.asarray(actual)-original).reshape(4,4)[:, :3]
                error = np.linalg.norm(vertices[obj] @ difference, axis=1).max()
                assert math.isfinite(error) and error < 1e-5, (wearer, outfit, slot, tick, obj, error)
                worst = max(worst, error)
            if tick in (0, actor.catalog[slot]//2, actor.catalog[slot]-1):
                frozen[slot, tick] = draws
        print(wearer, outfit, slot, actor.catalog[slot], 'frames, max vertex distance', worst)

    for (slot, tick), draws in reversed(frozen.items()):
        actor.save(slot, tick, path)
        saved = Glb(path.read_bytes())
        compare_pose(live, list(struct.iter_unpack('<16f', actor.matrices(slot, tick))), saved,
                     actor.chest_weight(slot, tick))
        for (obj, mat), mesh in zip(draws, saved.doc['meshes'][-len(draws):], strict=True):
            assert len({prim['attributes']['POSITION'] for prim in mesh['primitives']}) == 1
            sample = rows(saved, mesh['primitives'][0]['attributes']['POSITION'], '3f')
            expected = (vertices[obj] @ np.asarray(mat).reshape(4,4)[:, :3]) * (1,1,-1)
            assert np.linalg.norm(expected-sample, axis=1).max() < 1e-5
    print(wearer, outfit, 'six frozen and reverse-seek poses passed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('character')
    parser.add_argument('outfit', type=int)
    args = parser.parse_args()
    with args.iso.open('rb') as iso, TemporaryDirectory() as tmp:
        check(iso.fileno(), args.character, args.outfit, Path(tmp)/'frozen.glb')
