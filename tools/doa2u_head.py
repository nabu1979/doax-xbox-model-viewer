"""Export the neutral Kasumi kas00 head and eyes from DOA2 Ultimate Disc 2."""
import argparse
import math
from pathlib import Path
from random import Random
import struct

from fighting_costumes import catalog_from_iso
from disc import Disc
from doa3_object import add_object
from exporter import Document, add_materials, pack
from model_format import Mesh, read_mesh
from rig import Rig


def restore_member(data, *, companion):
    """Restore a selected XPR or CAT using the retail loader's word count."""
    start = 20 if companion else 12
    if len(data) < start:
        raise ValueError("Truncated costume member")
    tag, size, header = struct.unpack_from('<III', data)
    if companion:
        sections = struct.unpack_from('<4I', data, 4)
        count = next((p for p in reversed(sections) if p), 0)
        if size != 20 or count < 20:
            raise ValueError("Invalid Kasumi CAT sections")
        magic = 0x20
    else:
        if size != len(data) or not start <= header <= size:
            raise ValueError("Invalid XPR size")
        count = size - start
        magic = int.from_bytes(b'XPR0', 'little')
    if start + count > len(data):
        raise ValueError("Costume data span outside file")
    if tag == magic:
        return data

    # 0x1fd20 initializes MT19937 with a single 32-bit seed. Python's
    # Random.seed(int) uses a different initialization of the same generator.
    state = [tag ^ magic]
    for i in range(1, 624):
        previous = state[-1]
        state.append((1812433253 * (previous ^ (previous >> 30)) + i) & 0xffffffff)
    generator = Random(0)
    generator.setstate((3, (*state, 624), None))
    out = bytearray(data)
    struct.pack_into('<I', out, 0, magic)
    for pos in range(start, start + count - 3, 4):
        word, = struct.unpack_from('<I', data, pos)
        mask = (generator.getrandbits(32) + 0x31415926) & 0xffffffff
        struct.pack_into('<I', out, pos, word ^ mask)
    return out


def head_parts(cat):
    if len(cat) < 32:
        raise ValueError("Truncated head companion")
    tag, base, end = struct.unpack_from('<3I', cat)
    if tag != 0x20 or not 20 <= base <= end - 12 or end > len(cat):
        raise ValueError("Invalid CAT main section")
    kind, variant, script = struct.unpack_from('<3I', cat, base)
    if (kind, variant) != (2, 0xffffffff) or not 12 <= script < end - base:
        raise ValueError("Unsupported Kasumi draw list")
    selected = {}
    pos = base + script
    while pos < end:
        op = cat[pos]
        if op == 0:
            if set(selected) != {1, 17, 21}:
                raise ValueError("Missing head or eye draw")
            return selected
        if op not in (1, 2) or pos + 3 > end:
            raise ValueError("Unsupported primary draw instruction")
        selector, obj = cat[pos+1:pos+3]
        if op == 1 and selector in (1, 17, 21):
            if selector in selected:
                raise ValueError("Repeated head or eye draw")
            selected[selector] = obj
        pos += 3
    raise ValueError("Unterminated primary draw list")


def head_glb(xpr, cat, exe):
    model = restore_member(xpr, companion=False)
    parts = head_parts(restore_member(cat, companion=True))
    table = exe.word(exe.pos(0x6978e0 + 5 * 4))
    doc = Document()
    del doc.json['skins']
    materials = {}
    root = doc.json['nodes'][0]

    def mirror(rows):
        return tuple((x, y, -z) for x, y, z in rows)

    for bone in (1, 17, 21):
        obj = parts[bone]
        mesh = read_mesh(model, obj)
        rigid = Mesh(mirror(mesh.positions), mirror(mesh.normals), mesh.uvs, (), mesh.subsets)
        node = add_object(doc, 'kas00', obj, materials, rigid)
        if bone == 1:
            head = node
        else:
            x, y, z = struct.unpack_from('<3f', exe.data, exe.pos(table + bone * 16))
            if not all(map(math.isfinite, (x, y, z))):
                raise ValueError("Invalid Kasumi eye offset")
            node['translation'] = [x, y, -z]
            head.setdefault('children', []).append(root['children'].pop())
    add_materials(doc, 'kas00', model, materials)
    return pack(doc)


def export(iso, output):
    edition, records, archives = catalog_from_iso(iso)
    if edition != 'DOA2 Ultimate Disc 2':
        raise ValueError("Expected DOA2 Ultimate Disc 2")
    kasumi = next(row for row in records if row['select'] == 5)
    costume = next(v for v in kasumi['variants'] if (v['row'], v['column']) == (0, 0))
    if costume['costume'] != 0:
        raise ValueError("Unexpected first Kasumi costume")
    # The two kas00 copies on this disc have identical hashes. Take the
    # catalogued DVD pair and validate its names before using its offsets.
    archive = 'doa2/datadvd.afs'
    item = next((v for v in costume['filename_candidates'] if v['archive'] == archive), None)
    if item is None:
        raise ValueError("Kasumi kas00 missing from DVD archive")
    with iso.open('rb') as f:
        disc = Disc(f.fileno())
        pair = []
        for ext in ('xpr', 'cat'):
            entry = archives[archive][item[ext]]
            if entry['name'].lower() != 'kas00.' + ext:
                raise ValueError("Unexpected costume member")
            pair.append(disc.read(entry['offset'], entry['size']))
        output.write_bytes(head_glb(*pair, Rig(disc.read(*disc.root[b'doa2.xbe']))))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    export(args.iso, args.output)
