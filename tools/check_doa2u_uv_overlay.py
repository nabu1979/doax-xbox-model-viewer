"""Compare Helena 10's four texture stages and baked texels with Ultimate Disc 2."""
import argparse
from pathlib import Path
import struct

from unicorn import UC_HOOK_CODE
from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_EBX, UC_X86_REG_ECX, UC_X86_REG_ESP

from check_fighting_hair import Replay
from check_reference import Glb
from texture_rip import texture_payloads, decode
from viewer_session import open_session


def check(iso, glb):
    with iso.open('rb') as file:
        actor = open_session(file.fileno(), 'hika', -1, 10, 'hika')
    assert actor.ultimate and actor.outfit == 10
    result = Glb(glb.read_bytes())
    retail = Replay(True, actor.rig, actor.model, actor.cat, register_hair=False)
    cpu = retail.cpu
    context, textures, obj = 0x1100000, 0x1101000, 0x1110000
    retail.write(context+0x18, textures)
    for i in range(struct.unpack_from('<I', actor.model, 28)[0]):
        retail.write(textures+4*i, textures+0x1000+4*i)
    bind, coord = 0x345490, 0x346ab0
    calls = []
    def capture(machine, address, size, user):
        sp = machine.reg_read(UC_X86_REG_ESP)
        calls.append((address, retail.read(sp+4), retail.read(sp+8)))
    for entry in (bind, coord):
        cpu.mem_write(entry, b'\xc2\x08\x00')
        cpu.hook_add(UC_HOOK_CODE, capture, begin=entry, end=entry)

    payloads = list(texture_payloads(actor.model, True))
    def pixels(i):
        _, texture, data, palette, error = payloads[i]
        assert not error and (texture.width, texture.height) == (32, 32)
        return decode(texture, data, palette)
    base, over = pixels(38), pixels(2)
    expected = bytearray()
    for pos in range(0, len(base), 4):
        assert base[pos+3] == 255
        alpha = over[pos+3]/255
        expected.extend(round(a*(1-alpha)+b*alpha) for a,b in zip(base[pos:pos+4], over[pos:pos+4]))

    for oid in (7, 20):
        start, = struct.unpack_from('<I', actor.model, 40+4*oid)
        ptr, end = start+160, None
        while struct.unpack_from('<I', actor.model, ptr)[0]:
            size, = struct.unpack_from('<I', actor.model, ptr+4)
            if size == 192:
                assert end is None
                end = ptr
            ptr += size
        assert end is not None
        # Run the loader on the original material list. Empty device buffer
        # slots keep this check independent of GPU allocation.
        cpu.mem_write(obj, bytes(actor.model[start:ptr+4]))
        cpu.mem_write(obj+32, bytes(128))
        cpu.reg_write(UC_X86_REG_ECX, obj)
        cpu.reg_write(UC_X86_REG_EBX, context)
        cpu.reg_write(UC_X86_REG_EAX, 0)
        retail.call(0x289c80, context+0x60)
        stages = obj+end-start+112
        for i in range(4):
            retail.write(0xea6710+8*i, 0xffffffff, 0xffffffff)
        cpu.reg_write(UC_X86_REG_EAX, stages)
        calls.clear()
        retail.call(0x286d30, 4)
        for stage, (texture, rgb, alpha) in enumerate((
                (38, (2,2,1), (4,2,0)), (38, (14,2,1), (14,2,1)),
                (2, (14,2,1), (14,2,1)), (None, (4,0,1), (4,0,1)))):
            assert (bind, stage, 0 if texture is None else textures+0x1000+4*texture) in calls
            assert (coord, stage, 0) in calls
            for off, reference in ((0, rgb), (0x10, alpha)):
                state = 0x355090+0x80*stage+off
                assert tuple(retail.read(state+d) for d in (0,8,12)) == reference
        node, = (n for n in result.doc['nodes'] if n['name'] == f'{actor.stem}_obj_{oid}')
        found = 0
        for prim in result.doc['meshes'][node['mesh']]['primitives']:
            mat = result.doc['materials'][prim['material']]
            if mat.get('name') == f'{actor.stem}_38_uv2':
                assert mat['alphaMode'] == 'BLEND'
                idx = mat['pbrMetallicRoughness']['baseColorTexture']['index']
                header, rows = result.bitmap(result.doc['textures'][idx]['source'])
                assert struct.unpack_from('>2I', header) == (32,32)
                assert rows == b''.join(b'\0'+expected[i:i+128] for i in range(0,len(expected),128))
                found += 1
        assert found == 1
    print('Two retail four-stage draws, UV0, RGB/alpha states and all 1024 baked RGBA texels agree.')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('iso', type=Path)
    cli.add_argument('glb', type=Path)
    args = cli.parse_args()
    check(args.iso, args.glb)
