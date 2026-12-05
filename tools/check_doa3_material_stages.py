"""Check texture bindings, coordinate sources and color operations against DOA3 Japan 3.1."""
import argparse
from pathlib import Path
import struct

from unicorn import Uc, UC_ARCH_X86, UC_HOOK_CODE, UC_MODE_32
from unicorn.x86_const import (UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDI,
                               UC_X86_REG_EIP, UC_X86_REG_ESI, UC_X86_REG_ESP)
from viewer_session import open_session


def check(iso, fighter, object_id, first_stage, expected, *, expected_count=1, costume=0):
    with iso.open('rb') as source:
        session = open_session(source.fileno(), fighter, -1, costume, fighter)
    if session.edition != 'DOA3 Japan 3.1':
        raise ValueError("Expected DOA3 Japan 3.1")
    game = Uc(UC_ARCH_X86, UC_MODE_32)
    game.mem_map(0x10000, 0x1f00000)
    for _, address, _, offset, size in session.rig.sections:
        if size:
            game.mem_write(address, session.rig.data[offset:offset + size])

    def write(address, *values):
        game.mem_write(address, struct.pack(f'<{len(values)}I', *values))

    def word(address):
        return struct.unpack('<I', game.mem_read(address, 4))[0]

    def call(address, *args):
        stack, stop = 0x1d10000, 0x1d02000
        write(stack, stop, *args)
        game.reg_write(UC_X86_REG_ESP, stack)
        game.emu_start(address, stop, count=100000)
        if game.reg_read(UC_X86_REG_EIP) != stop:
            raise ValueError("Material routine did not return")

    model = session.model
    start, = struct.unpack_from('<I', model, 40 + object_id * 4)
    end, = struct.unpack_from('<I', model, start + 28)
    address = 0x1300000
    game.mem_write(address, model[start:end])
    textures, = struct.unpack_from('<I', model, 28)
    for texture in range(textures):
        write(0x5a2920 + 16 * texture, 0x10000 + 16 * texture)
    game.reg_write(UC_X86_REG_EAX, 0)
    game.reg_write(UC_X86_REG_ECX, 0)
    call(0x87310, address)

    calls = []
    bind, coordinates = 0x1dd670, 0x1de5e0

    def capture(machine, entry, size, user):
        stack = machine.reg_read(UC_X86_REG_ESP)
        calls.append((entry, word(stack + 4), word(stack + 8)))

    # Only the two device setters are replaced. The game resolves the texture
    # handles, computes the coordinate source and writes its own color state.
    for entry in (bind, coordinates):
        game.mem_write(entry, b'\xc2\x08\x00')
        game.hook_add(UC_HOOK_CODE, capture, begin=entry, end=entry)

    offset = start + 96
    matches = 0
    while offset + 8 <= end:
        tag, words = struct.unpack_from('<2I', model, offset)
        if tag == 0:
            break
        if tag != 0x80000000 or words < 33 or offset + 4 * words > end:
            raise ValueError("Unexpected material record")
        stage_count, = struct.unpack_from('<I', model, offset + 104)
        if struct.unpack_from('<4I', model, offset + 108) == first_stage:
            if stage_count != len(expected):
                raise ValueError("Unexpected stage count")
            for stage, (texture, coord, rgb) in enumerate(expected):
                handle = 0 if texture is None else 0x10000 + 16 * texture
                descriptor = address + offset - start + 108 + 16 * stage
                if word(descriptor) != handle:
                    raise ValueError("Retail texture relocation differs")
                for cache in (0xa494a8, 0xa494b8, 0xa494c8):
                    write(cache + stage * 4, 0xffffffff)
                states = [a + stage * 0x80 for a in (0x1eada0, 0x1eada8, 0x1eadac)]
                for state in states:
                    write(state, 0)
                calls.clear()
                game.reg_write(UC_X86_REG_EDI, descriptor)
                game.reg_write(UC_X86_REG_ESI, stage)
                call(0x17e410, 0)
                if ((bind, stage, handle) not in calls or (coordinates, stage, coord) not in calls
                        or tuple(map(word, states)) != rgb):
                    raise ValueError(f"Retail state differs for {fighter} stage {stage}")
                print(fighter, object_id, stage, texture, hex(coord), rgb)
            matches += 1
        offset += 4 * words
    if matches != expected_count:
        raise ValueError(f"Expected {expected_count} matching materials, found {matches}")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    path = parser.parse_args().iso
    check(path, 'tina', 1, (0x888, 0, 5, 0x400), [(None, 0, (4, 0, 1))])
    check(path, 'hika', 2, (6, 1, 3, 0x400), [
        (6, 0, (2, 2, 0)), (3, 0x30000, (14, 2, 1)), (None, 0, (4, 0, 1)),
    ])
    for fighter, obj, base, env, count in [('hayate', 0, 32, 2, 2), ('bayman', 2, 25, 0, 1)]:
        check(path, fighter, obj, (base, 0, 3, 0x1000400), [
            (base, 0x30000, (2, 2, 0)), (env, 0x30000, (14, 2, 1)), (None, 0, (4, 0, 1)),
        ], expected_count=count)

    # The two coincident skirt surfaces bind different base images in the game.
    for fighter, costume, obj, textures in (
            ('ayane', 0, 3, (55, 56)), ('leifan', 0, 2, (19, 20, 48)),
            ('leifan', 1, 2, (17, 18, 46)), ('leifan', 2, 2, (17, 18, 46)),
            ('leifan', 3, 2, (17, 18, 46)), ('ayane', 3, 3, (51,)),
            ('hitomi', 9, 3, (38, 39)), ('kasumi', 1, 6, (59,)),
            ('kasumi', 4, 6, (61,)), ('kasumi', 5, 6, (60,))):
        for texture in textures:
            check(path, fighter, obj, (texture, 0, 0, 0x400),
                  [(texture, 0, (4, 2, 0))], costume=costume)
    for texture, reflection in ((54, 1), (55, 2)):
        check(path, 'ayane', 3, (texture, 0, 3, 0x400), [
            (texture, 0, (2, 2, 0)), (reflection, 0x30000, (14, 2, 1)), (None, 0, (4, 0, 1)),
        ], costume=1)

    # The pleated skirt has alpha on the hem and lining. Both use the original UVs.
    for texture in (11, 12):
        check(path, 'ayane', 3, (texture, 1, 1, 0x400),
              [(texture, 0, (4, 2, 0))], costume=3)
    for costume, textures in ((1, (57, 58)), (4, (59, 60)), (5, (58, 59))):
        for texture in textures:
            check(path, 'kasumi', 6, (texture, 0, 3, 0x400), [
                (texture, 0, (2, 2, 0)), (2, 0x30000, (14, 2, 1)), (None, 0, (4, 0, 1)),
            ], costume=costume)
