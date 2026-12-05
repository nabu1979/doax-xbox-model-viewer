"""Measure Kasumi kas00 head and chest shapes in the two verified fighting games."""
import argparse
import math
from pathlib import Path
import struct

from fighting_costumes import catalog_from_iso
from fighting_head_strands import head_strands
from disc import Disc
from rig import Rig
from doa2u_head import restore_member
from doa3_motion import read_clip


def words(data, pos, count):
    return struct.unpack_from(f'<{count}I', data, pos)


def apv_shapes(model, cat, index, *, vertices=None):
    base, = words(cat, 12, 1)
    if cat[base:base+4] != b'apv\0':
        raise ValueError("Missing DOA2U APV section")
    record, = words(cat, base+8+4*index, 1)
    n, oid, count, normals, shapes, dest, _ = words(cat, base+record, 7)
    if normals or (index,oid) not in ((2,1),(3,1),(4,11)):
        raise ValueError("Unexpected kas00 APV binding")
    obj, = words(model, 40+4*oid, 1)
    num, start = words(model, obj+32, 2)
    stride = 32+4*words(model,obj+4,1)[0]
    addresses = words(cat,base+dest,count)
    if any(d % stride or d >= num*stride for d in addresses):
        raise ValueError("APV vertex outside its mesh")
    if vertices is not None:
        vertices.update(address//stride for address in addresses)
    original = [struct.unpack_from('<3f',model,start+d) for d in addresses]
    shapes = [[struct.unpack_from('<3f',cat,base+p+12*i) for i in range(count)]
              for p in words(cat,base+shapes,2*n)[::2]]
    error = max(abs(a-b) for src,neutral in zip(original,shapes[0]) for a,b in zip(src,neutral))
    assert error < 1e-6
    delta = [max(math.dist(a,b) for a,b in zip(shapes[0],form)) for form in shapes[1:]]
    return oid, count, len(set(addresses)), error, delta


def lnk_shapes(model, cat, index, oid, *, vertices=None):
    base, end = words(cat, 12, 2)
    if cat[base:base+8] != b'LNK\x000100':
        raise ValueError("Missing DOA3 LNK 0100 section")
    table = base + words(cat, base+16, 1)[0]
    rec = table + words(cat, table+4+4*index, 1)[0]
    n, = words(cat, rec, 1)
    offsets = words(cat,rec+4,n+2)
    span = offsets[2]-offsets[1]
    if not n or span <= 0 or span % 6 or rec+offsets[-1]+span > end:
        raise ValueError("Invalid packed shape span")
    count = span//6
    cursor = rec+offsets[0]
    obj, = words(model,40+4*oid,1)
    num, start = words(model,obj+16,2)
    seen, error = set(), 0.
    for i in range(count):
        copies, = struct.unpack_from('<H',cat,cursor)
        group = struct.unpack_from(f'<{copies}H',cat,cursor+2)
        cursor += 2*(1+copies)
        q = struct.unpack_from('<3h',cat,rec+offsets[1]+6*i)
        for v in group:
            assert v < num and v not in seen
            seen.add(v)
            p = struct.unpack_from('<3f',model,start+32*v)
            error = max(error, *(abs(a-b/32768) for a,b in zip(p,q)))
    assert cursor+4 == rec+offsets[1] and words(cat,cursor,1) == (0,)
    assert error < 4e-5
    if vertices is not None:
        vertices.update(seen)
    delta = []
    for offset in offsets[2:]:
        block = cat[rec+offset:rec+offset+span]
        delta.append(max(math.hypot(*row)/32768 for row in struct.iter_unpack('<3h', block)))
    return oid, count, len(seen), error, delta


def kasumi_assets(iso, *, motion=None):
    """Load the verified game executable and its DVD kas00 pair."""
    edition, _, archives = catalog_from_iso(iso)
    ultimate = edition == 'DOA2 Ultimate Disc 2'
    entries = archives['doa2/datadvd.afs' if ultimate else 'loadfile.afs']
    with iso.open('rb') as handle:
        disc = Disc(handle.fileno())
        def member(ext):
            row, = (e for e in entries.values() if e['name'].lower() == 'kas00.'+ext)
            return disc.read(row['offset'], row['size'])
        model, cat = member('xpr'), member('cat')
        executable = b'doa2.xbe' if ultimate else b'default.xbe'
        rig = Rig(disc.read(*disc.root[executable]))
        clip = None
        if motion is not None:
            bank = archives['doa2/datahdd.afs' if ultimate else 'loadfile.afs']
            entry = bank[25 if ultimate else 311]
            if entry['name'].lower() != 'kasumi.mot':
                raise ValueError('Expected Kasumi personal motion bank')
            clip = read_clip(disc.read(entry['offset'], entry['size']), motion)
    if ultimate:
        model = restore_member(model, companion=False)
        cat = restore_member(cat, companion=True)
    return edition, ultimate, rig, bytes(model), bytes(cat), clip


def main(iso):
    edition, ultimate, _, model, cat, _ = kasumi_assets(iso)
    eyes, mouth = set(), set()
    if ultimate:
        results = [apv_shapes(model,cat,i,vertices=region) for i,region in ((2,eyes),(3,mouth),(4,None))]
    else:
        results = [lnk_shapes(model,cat,i,oid,vertices=region) for i,oid,region in ((0,5,eyes),(2,5,mouth),(3,1,None))]
    for region, result in zip(('eyes','mouth','chest'),results):
        oid, groups, vertices, err, delta = result
        print(edition, region, 'OBJ',oid, 'groups',groups,'vertices',vertices,
              'neutral max error',err,'max travel per shape',delta)
    sizes, materials = head_strands(model,cat,ultimate,(eyes,mouth))
    print(edition, 'head chains, links, primary/sibling vertices', sizes,
          'head texture indices', materials, 'overlap with eye/mouth shapes', 0)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    main(parser.parse_args().iso)
