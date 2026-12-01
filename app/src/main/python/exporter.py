"""Bake one motion sample into a self-contained textured GLB."""
import json
import math
import struct
import pkgutil
from pathlib import Path

from disc import Disc
from joints import bend
import model_format as mf
from rig import Rig
import texture_rip as tr

class Document:
    def __init__(self):
        self.binary = bytearray()
        self.json = {'asset': {'version': '2.0', 'generator': 'private model exporter'},
                     'scene': 0, 'scenes': [{'nodes': [0]}],
                     'nodes': [{'name': 'root', 'children': []}],
                     'meshes': [], 'skins': [], 'materials': [],
                     'images': [], 'textures': [], 'accessors': [], 'bufferViews': []}

    def accessor(self, rows, kind, component=5126, target=None, bounds=False):
        widths = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
        width = widths[kind]
        if not rows or any(len(row) != width for row in rows):
            raise ValueError('Invalid accessor shape')
        if any(not math.isfinite(v) for row in rows for v in row):
            raise ValueError('Nonfinite accessor value')
        self.binary.extend(b'\0' * (-len(self.binary) % 4))
        start = len(self.binary)
        fmt = '<' + {5126: 'f', 5123: 'H', 5125: 'I'}[component] * width
        for row in rows:
            self.binary.extend(struct.pack(fmt, *row))
        view = {'buffer': 0, 'byteOffset': start, 'byteLength': len(self.binary) - start}
        if target:
            view['target'] = target
        index = len(self.json['accessors'])
        accessor = {'bufferView': len(self.json['bufferViews']), 'componentType': component,
                    'count': len(rows), 'type': kind}
        if bounds:
            accessor['min'] = [min(row[i] for row in rows) for i in range(width)]
            accessor['max'] = [max(row[i] for row in rows) for i in range(width)]
        self.json['bufferViews'].append(view)
        self.json['accessors'].append(accessor)
        return index


def roster():
    # Chaquopy's loader also serves non-Python package data from the APK.
    import characters
    return json.loads(pkgutil.get_data("characters", "roster.json"))


def apply(matrix_list, weights, xyz, point):
    result = [sum(w * (sum(xyz[r]*m[4*r+c] for r in range(3)) + (m[12+c] if point else 0.))
                  for w,m in zip(weights,matrix_list)) for c in range(3)]
    if not point:
        length = math.hypot(*result)
        result = [x/length for x in result]
    return (result[0], result[1], -result[2])


def add_part(doc, label, model, draws, rig, offsets, world):
    mats = {}
    for draw in draws:
        oid = draw["object"]
        mesh = mf.read_mesh(model,oid)
        if "bone" in draw:
            ops = [(draw["bone"], [])]
            weights = [(1.,)]*len(mesh.positions)
        else:
            obj = struct.unpack_from('<I',model,40+oid*4)[0]
            count = 1+struct.unpack_from('<I',model,obj+4)[0]
            p = rig.pos(0x33f988+16*draw["palette"])
            ops = mf.palette_operations(rig.data[p:p+16], count)
            weights = mesh.weights
        matrices = mf.palette_matrices(ops, offsets, world)
        pos = [apply(matrices,w,v,True) for v,w in zip(mesh.positions,weights)]
        normals = [apply(matrices,w,v,False) for v,w in zip(mesh.normals,weights)]
        attrs = dict(POSITION=doc.accessor(pos,'VEC3',target=34962,bounds=True),
                     NORMAL=doc.accessor(normals,'VEC3',target=34962),
                     TEXCOORD_0=doc.accessor(mesh.uvs,'VEC2',target=34962))
        emit_mesh(doc, label, oid, mesh, attrs, mats)
    add_materials(doc, label, model, mats)


def emit_mesh(doc, label, oid, mesh, attrs, mats, skin=None):
    j = doc.json
    primitives = []
    for texture,faces in mesh.subsets:
        if texture not in mats:
            mats[texture] = len(j['materials'])
            j['materials'].append(None)
        triangles = [(faces[k+d],) for k in range(0,len(faces),3) for d in (0,2,1)]
        primitives.append(dict(attributes=attrs,material=mats[texture],
                               indices=doc.accessor(triangles,'SCALAR',5123,34963)))
    j['nodes'][0]['children'].append(len(j['nodes']))
    j['nodes'].append(dict(mesh=len(j['meshes']),name=f'{label}_obj_{oid}'))
    if skin is not None:
        j['nodes'][-1]['skin'] = skin
    j['meshes'].append(dict(primitives=primitives))


def add_materials(doc, label, model, mats):
    j = doc.json
    for i,(_,tex,pix,pal,error) in enumerate(tr.texture_payloads(model,True)):
        if i not in mats:
            continue
        if error:
            raise ValueError(error)
        rgba = tr.decode(tex,pix,pal)
        png = tr.png(tex.width,tex.height,rgba)
        doc.binary.extend(bytes(-len(doc.binary)%4))
        view = len(j['bufferViews'])
        j['bufferViews'].append(dict(buffer=0,byteOffset=len(doc.binary),byteLength=len(png)))
        doc.binary.extend(png)
        index = len(j['images'])
        name = f'{label}_{i}'
        j['images'].append(dict(name=name,bufferView=view,mimeType='image/png'))
        j['textures'].append(dict(source=index))
        j['materials'][mats[i]] = dict(name=name,doubleSided=True,
            alphaMode='BLEND' if min(rgba[3::4])<255 else 'OPAQUE',
            pbrMetallicRoughness=dict(baseColorTexture=dict(index=index),metallicFactor=0,roughnessFactor=1))


def convert(exe, character, body, companion, suit, suit_cat, motion):
    rig = Rig(exe)
    offsets, world = rig.solve(character,motion)
    body, joints = bend(body,companion,world)
    doc = Document()
    del doc.json['skins']
    body_draws, _ = mf.companion_draws(companion)
    suit_draws, skipped = mf.companion_draws(suit_cat)
    if skipped:
        raise ValueError("未対応の衣装描画コマンドです。")
    add_part(doc,character["stem"],body,body_draws+joints,rig,offsets,world)
    add_part(doc,character["title"],suit,suit_draws,rig,offsets,world)
    return pack(doc)


def pack(doc):
    if None in doc.json["materials"]:
        raise ValueError("テクスチャが不足しています。")
    doc.json['buffers'] = [dict(byteLength=len(doc.binary))]
    meta = json.dumps(doc.json,separators=(',',':')).encode()
    meta += b' '*(-len(meta)%4)
    binary = doc.binary + bytes(-len(doc.binary)%4)
    return (struct.pack('<4sII',b'glTF',2,28+len(meta)+len(binary)) +
            struct.pack('<I4s',len(meta),b'JSON')+meta+
            struct.pack('<I4s',len(binary),b'BIN\0')+binary)


def read_character(fd, key):
    disc = Disc(fd)
    exe = disc.executable()
    c = roster()[key]
    archives = [b'datadvd.afs']*2 + [b'datahdd.afs']*2 + [b'datadvd.afs']
    ordinals = [c["body"],c["body"]+1,c["suit"],c["suit"]+1,c["motion"]]
    assets = [disc.member(ar,n,expected) for ar,n,expected in zip(archives,ordinals,c["files"])]
    return exe, c, assets


def export_fd(fd, key, destination):
    exe, c, assets = read_character(fd, key)
    Path(destination).write_bytes(convert(exe,c,*assets))
