"""Resolve wearable suits and their wearer-specific resources in the verified US XBE."""
import struct

from rig import Rig


def suits(exe, cid):
    rig = Rig(exe)

    def pointer(address):
        return rig.word(rig.pos(address))

    def title(item):
        names = pointer(0x3095f8 + 4*item)
        start = rig.pos(pointer(names+8))
        label = exe[start:exe.index(0,start,start+128)].decode('cp1252')
        return ' '.join(label.replace('@|',' ').split())

    wearer = pointer(0x2f5f78 + cid*4)
    result = {}
    for item in range(1, 0x149):
        address = pointer(0x3003e8 + item*4)
        if not address:
            continue
        entry = rig.pos(address)
        mask = struct.unpack_from('<H',exe,entry+16)[0]
        if exe[entry:entry+2] != b'\x02\x00' or not mask & wearer:
            continue
        variants = pointer(0x315f88 + item*4)
        for index in range(16):
            bits, model, cat = struct.unpack_from('<IHH',exe,rig.pos(variants+index*12))
            if bits & wearer:
                # Resource IDs address a combined list. The HDD archive begins
                # immediately after the 257 entries in the DVD archive.
                result[item] = dict(title=title(item), model=model-257, cat=cat-257)
                break
        else:
            raise ValueError(f'衣装 {item} の着用データがありません。')
    return result
