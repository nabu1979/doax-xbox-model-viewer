"""Bake one motion sample into a self-contained textured GLB."""
import json
import math
import struct
import pkgutil
from pathlib import Path

from doa2u_cloth_lighting import ClothFace
from chest import posed_positions, vertex_shapes
from disc import Disc
from joints import bend
import model_format as mf
from rig import Rig
from wardrobe import suits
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


def draw_palette(rig, model, draw, mesh):
    obj = struct.unpack_from('<I', model, 40+draw["object"]*4)[0]
    count = 1+struct.unpack_from('<I', model, obj+4)[0]
    p = rig.pos(0x33f988+16*draw["palette"])
    record = rig.data[p:p+16]
    used = min(count, record[0], record.count(0xff, 1))
    ops = mf.palette_operations(record, used)
    weights = mesh.weights
    if used < count:
        # Two costume layouts have a fourth weight but only three complete
        # matrices. Accept the unused tail only at float32 rounding precision.
        if any(sum(w[used:]) > 1e-6 for w in weights):
            raise ValueError("Missing matrix for a nonzero vertex weight")
        weights = [tuple(v/sum(w[:used]) for v in w[:used]) + (0.,)*(4-used) for w in weights]
    return ops, weights


def add_part(doc, label, model, draws, rig, offsets, world, bindings=None, chest_weight=0., eyelids=None, blink=0.):
    mats = {}
    for draw in draws:
        oid = draw["object"]
        mesh = mf.read_mesh(model,oid)
        if "bone" in draw:
            ops = [(draw["bone"], [])]
            weights = [(1.,)]*len(mesh.positions)
        else:
            ops, weights = draw_palette(rig,model,draw,mesh)
        matrices = mf.palette_matrices(ops, offsets, world)
        if 'matrix' in draw:
            matrices = [draw['matrix']]
        if 'local_offset' in draw:
            from secondary import transform
            matrix, = matrices
            matrix[12:15] = transform(matrix, draw['local_offset'])
        scale = draw.get('seed_scale',1.) * draw.get('scale',1.)
        if scale != 1.:
            matrices = [[v*scale if i<12 else v for i,v in enumerate(m)] for m in matrices]
        positions = mesh.positions
        if eyelids and oid in eyelids:
            positions = posed_positions(positions, vertex_shapes(mesh, eyelids[oid]), blink)
        elif bindings and oid in bindings:
            positions = posed_positions(positions, vertex_shapes(mesh, bindings[oid]), chest_weight)
        pos = [apply(matrices,w,v,True) for v,w in zip(positions,weights)]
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
    payloads = list(tr.texture_payloads(model,True))
    decoded = {}
    def pixels(index):
        if index not in decoded:
            _,tex,pix,pal,error = payloads[index]
            if error:
                raise ValueError(error)
            decoded[index] = tex,tr.decode(tex,pix,pal)
        return decoded[index]

    # Keep image order identical to the existing one-stage exports.
    textured = []
    for key, index in mats.items():
        if isinstance(key, ClothFace):
            continue
        if isinstance(key, mf.ReflectionTexture):
            # Both retail stages use camera-space lookup coordinates. The
            # portable base color is the opaque first map's linear-light mean.
            _, rgba = pixels(key.texture)
            if min(rgba[3::4]) != 255:
                raise ValueError("Unsupported translucent reflection map")
            linear = [(v / 255 / 12.92 if v <= 10 else ((v / 255 + .055) / 1.055) ** 2.4)
                      for v in range(256)]
            count = len(rgba) // 4
            color = [round(math.fsum(linear[v] for v in rgba[c::4]) / count, 7) for c in range(3)]
            j['materials'][index] = dict(name=f'{label}_{key.texture}_reflection', doubleSided=True,
                pbrMetallicRoughness=dict(baseColorFactor=[*color, 1.], metallicFactor=0, roughnessFactor=1))
        elif isinstance(key, mf.DiffuseMaterial):
            j['materials'][index] = dict(doubleSided=True, alphaMode='OPAQUE',
                pbrMetallicRoughness=dict(baseColorFactor=key.rgba, metallicFactor=0, roughnessFactor=1))
        else:
            textured.append(key)
    def texture_order(key):
        if isinstance(key, mf.UvOverlay):
            return (key.base, key.overlay, 1)
        return key if isinstance(key, tuple) else (key, -1)

    for key in sorted(textured, key=texture_order):
        i = texture_order(key)[0]
        tex, rgba = pixels(i)
        name = f'{label}_{i}'
        if isinstance(key, mf.UvOverlay):
            layer, over = pixels(key.overlay)
            if (layer.width, layer.height) != (tex.width, tex.height) or min(rgba[3::4]) != 255:
                raise ValueError("Unsupported UV overlay dimensions or base alpha")
            # The second stage blends the opaque base with itself. The third
            # blends all four channels with the overlay at the same UV.
            merged = bytearray(rgba)
            for pos in range(0, len(over), 4):
                alpha = over[pos+3]
                for channel in range(pos, pos+4):
                    mixed = over[channel]*alpha + rgba[channel]*(255-alpha)
                    merged[channel] = (mixed+127)//255
            rgba = bytes(merged)
            name += f'_uv{key.overlay}'
        elif isinstance(key, tuple):
            name += f'_env{key[1]}'
            # A view-dependent environment lookup has no direct glTF equivalent.
            # Bake its average alpha-weighted reflection into the textured color.
            _, env = pixels(key[1])
            alpha = env[3::4]
            denominator = 255*len(alpha)
            retained = denominator-sum(alpha)
            merged = bytearray(rgba)
            for channel in range(3):
                light = sum(a*v for a,v in zip(alpha,env[channel::4]))
                lut = bytes(round((v*retained+light)/denominator) for v in range(256))
                merged[channel::4] = rgba[channel::4].translate(lut)
            rgba = bytes(merged)
        png = tr.png(tex.width,tex.height,rgba)
        doc.binary.extend(bytes(-len(doc.binary)%4))
        view = len(j['bufferViews'])
        j['bufferViews'].append(dict(buffer=0,byteOffset=len(doc.binary),byteLength=len(png)))
        doc.binary.extend(png)
        index = len(j['images'])
        j['images'].append(dict(name=name,bufferView=view,mimeType='image/png'))
        j['textures'].append(dict(source=index))
        j['materials'][mats[key]] = dict(name=name,doubleSided=True,
            alphaMode='BLEND' if min(rgba[3::4])<255 else 'OPAQUE',
            pbrMetallicRoughness=dict(baseColorTexture=dict(index=index),metallicFactor=0,roughnessFactor=1))

    for key, index in mats.items():
        if isinstance(key, ClothFace):
            base = j['materials'][mats[key.texture]]
            if base['alphaMode'] != 'OPAQUE':
                raise ValueError('Expected opaque Disc 2 cloth')
            j['materials'][index] = dict(base, name=base['name'] + '_corner_' + str(key.vertices[0]),
                                         extensions={'KHR_materials_unlit': {}})
            used = j.setdefault('extensionsUsed', [])
            if 'KHR_materials_unlit' not in used:
                used.append('KHR_materials_unlit')


def convert(exe, character, body, companion, suit, suit_cat, motion, chest_bindings=(None, None), chest_weight=0.,
            eyelids=None, blink=0., attachments=()):
    rig = Rig(exe)
    offsets, world = rig.solve(character,motion)
    body, joints = bend(body,companion,world)
    doc = Document()
    del doc.json['skins']
    body_draws, _ = mf.companion_draws(companion)
    suit_draws, skipped = mf.companion_draws(suit_cat)
    if skipped:
        raise ValueError("未対応の衣装描画コマンドです。")
    add_part(doc,character["stem"],body,body_draws+joints,rig,offsets,world,chest_bindings[0],chest_weight,eyelids,blink)
    if attachments and character['tick'] == 0:
        from secondary import SEED_SCALE
        attachments = [draw if 'matrix' in draw else dict(draw, seed_scale=SEED_SCALE) for draw in attachments]
    add_part(doc,character["title"],suit,[*suit_draws, *attachments],rig,offsets,world,chest_bindings[1],chest_weight)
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


def read_character(fd, key, outfit_id=-1):
    disc = Disc(fd)
    exe = disc.executable()
    c = roster()[key]
    catalog = suits(exe, c["cid"])
    if outfit_id < 0:
        outfit_id = next(i for i, row in catalog.items() if row['model'] == c['suit'])
    if outfit_id not in catalog:
        raise ValueError("このキャラクターに登録されていない衣装です。")
    outfit = catalog[outfit_id]
    expected = list(c["files"])
    if outfit['model'] != c['suit']:
        import characters
        manifest = json.loads(pkgutil.get_data("characters", "outfit_hashes.json"))
        for position, ordinal in ((2, outfit['model']), (3, outfit['cat'])):
            size, digest = manifest[str(ordinal)]
            expected[position] = dict(bytes=size, sha256=digest, name=f"datahdd.afs #{ordinal}")
    archives = [b'datadvd.afs']*2 + [b'datahdd.afs']*2 + [b'datadvd.afs']
    ordinals = [c["body"],c["body"]+1,outfit["model"],outfit["cat"],c["motion"]]
    assets = [disc.member(ar,n,entry) for ar,n,entry in zip(archives,ordinals,expected)]
    c = dict(c, suit=outfit["model"], title=outfit["title"], outfit_id=outfit_id,
             outfits=[(i,row['title']) for i,row in catalog.items()])
    return exe, c, assets


def export_fd(fd, key, destination):
    exe, c, assets = read_character(fd, key)
    Path(destination).write_bytes(convert(exe,c,*assets))
