"""Live GPU skinning for authenticated body, costume and CAT4 joint meshes."""
import json
import struct
from dataclasses import replace
from pathlib import Path

import model_format as mf
from model_cache import prepared_model, tuple_key
from blink import eye_scripts
from chest import ChestTimeline, bindings, eyelid_bindings, posed_positions, vertex_shapes
from doax_cloth import BeachCloth, CLOTH_OUTFITS
from exporter import Document, add_materials, convert, draw_palette, emit_mesh, pack, read_character
from joints import END, blended, frames, inverse_affine, xyz
from model_animation import parse_clip
from model_skeleton import multiply
from rig import Rig
from secondary import HeadHair, HelenaHair, read_strands, SEED_SCALE, StrandTimeline, garment_strands, transform, translation_corners, translation_weights


def mirror(v):
    return (v[0], v[1], -v[2])


def gl_matrix(m):
    return [-x if (i // 4 == 2) != (i % 4 == 2) else x for i, x in enumerate(m)]


# Primary head-buffer chains verified against the retail CAT writer. Sibling
# buffers in these records belong to the alternate, undisplayed head mesh.
HEAD_HAIR_SLOTS = {
    "hitomi": (0, 1, 2, 3, 4, 8, 12, 16, 20, 24, *range(28, 38)),
    "ayane": (*range(15), 16, 17),
    "kasumi": tuple(range(13)),
    "tina": tuple(range(13)),
    "christie": tuple(range(11)),
    "helena": HelenaHair.head_slots,
}


def skin_groups(mesh, ids, palettes, skin, head):
    if palettes is None:
        yield mesh, ids, skin
        return
    palette = palettes[skin]
    if not head or len({bone for row in ids for bone in row}) <= 256:
        local = [tuple(palette.setdefault(bone, len(palette)) for bone in row) for row in ids]
        yield mesh, local, skin
        return

    # The head's original material draws fit independently. Keep their order and
    # vertex indices. Only the palette and JOINTS_0 differ between renderables.
    start = 0
    for i, (_, indices) in enumerate(mesh.subsets):
        required = dict.fromkeys(bone for v in indices for bone in ids[v])
        if len(required) > 256:
            raise ValueError('A head material exceeds the Filament skin limit')
        if len(palette.keys() | required.keys()) > 256:
            local = [tuple(palette.get(bone, 0) for bone in row) for row in ids]
            yield replace(mesh, subsets=mesh.subsets[start:i]), local, skin
            start, skin, palette = i, len(palettes), {}
            palettes.append(palette)
        for bone in required:
            palette.setdefault(bone, len(palette))
    local = [tuple(palette.get(bone, 0) for bone in row) for row in ids]
    yield replace(mesh, subsets=mesh.subsets[start:]), local, skin


def clip_catalog(bank):
    seen, result = set(), {}
    for slot, p in enumerate(struct.unpack_from('<1000I', bank)):
        if not p or p in seen:
            continue
        seen.add(p)
        count, channels = struct.unpack_from('<HH', bank, p)
        if count and channels == 60 and all(struct.unpack_from('<56I', bank, p+4)):
            result[slot] = count
    return result


def joint_meshes(cat):
    def word(p):
        return struct.unpack_from('<I', cat, p)[0]
    def words(p):
        while p+4 <= len(cat):
            yield word(p)
            p += 4
        raise ValueError('Incomplete joint table')
    salt = (word(0)//43)*2537//67
    for _ in range(3):
        salt = salt*59//67
    base = (word(16)-salt) & END
    for entry in words(base):
        if not entry:
            break
        if entry == 1:
            continue
        interior, frame, obj, a, b, flags = struct.unpack_from('<II4B', cat, base+entry)
        if a in (3, 9) and flags & 8:
            continue
        if flags & 48:
            raise ValueError('Unsupported joint copy list')
        b = {(4,8):30, (10,14):31}.get((a,b), b)
        data = struct.unpack_from('<40f', cat, base+frame)
        source = base+frame+160
        stream = words(base+interior)
        replacements = {}
        step = None
        for command in stream:
            if not command:
                break
            if command < 16:
                step = command
            for target in stream:
                if target == END:
                    break
                vertex = struct.unpack_from('<8f', cat, source)
                source += 32
                while target != END:
                    if target % 32:
                        raise ValueError('Unaligned joint vertex')
                    replacements[target//32] = (vertex[:3], vertex[4:7], step)
                    target = next(stream)
        yield obj, a, b, data, replacements


class Playback:
    def __init__(self, fd, key, outfit_id=-1):
        self.exe, self.char, self.assets = read_character(fd, key, outfit_id)
        self.rig = Rig(self.exe)
        self.prepared = self.rig.prepare(self.char)
        self.catalog = clip_catalog(self.assets[-1])
        self.clip_slot, self.clip = None, None
        body, cat, suit, suit_cat, _ = self.assets
        self.bindings = (bindings(body, cat, body=True), bindings(suit, suit_cat))
        self.eyelids = eyelid_bindings(body, cat)
        if len(self.eyelids) != 1 or self.eyelids.keys() & self.bindings[0].keys():
            raise ValueError("Unexpected eye binding in this character")
        self.blinks = eye_scripts(self.rig)
        self.split_head_skin = key in HEAD_HAIR_SLOTS
        self.hair = None
        if key == "helena":
            self.hair = HelenaHair(body, cat)
        elif key == "leifang":
            self.hair = HeadHair(body, read_strands(body, cat, range(6), 0xfffe, 2, 1))
        elif self.split_head_skin:
            strands = read_strands(body, cat, HEAD_HAIR_SLOTS[key], 0xfffe, 2, 1)
            self.hair = HeadHair(body, strands, compact=True)
        self.costume = garment_strands(suit, suit_cat, self.char["outfit_id"], key)
        self.cloth = BeachCloth(suit, suit_cat) if self.char["outfit_id"] in CLOTH_OUTFITS else None
        if self.cloth:
            binding = self.bindings[1].get(self.cloth.obj, {})
            for vertex in self.cloth.vertex_particles:
                binding.pop(self.cloth.stream + self.cloth.stride*vertex, None)
        self.hair_nodes = sum(len(s.nodes) for s in self.hair.strands) if self.hair else 0
        self.strands = (self.hair.strands if self.hair else []) + (self.costume.strands if self.costume else [])
        if self.costume:
            # The actor draws its chains after the APV update. Keep APV for every
            # other vertex, including the fixed roots of the garment attachments.
            for oid, stream in self.costume.streams.items():
                garment = self.bindings[1].get(oid, {})
                for vertex in stream.vertices:
                    garment.pop(stream.buffer + stream.stride*vertex, None)
        self.timeline = None
        self.recipes, self.joints = {}, {}
        self.fit = None

    def info(self):
        return json.dumps(dict(outfits=self.char["outfits"], outfit=self.char["outfit_id"], clips=list(self.catalog.items()), slot=self.char['slot'],
                               tick=self.char['tick'], fit=self.fit, joints=len(self.recipes), blinks=self.blinks))

    def recipe(self, key):
        return self.recipes.setdefault(key, len(self.recipes))

    def select_clip(self, slot):
        if slot not in self.catalog:
            raise ValueError('Unsupported motion slot')
        if slot != self.clip_slot:
            self.clip = parse_clip(self.assets[-1], slot)
            self.clip_slot = slot
            if self.cloth:
                self.cloth.reset()
            self.timeline = ChestTimeline(self.rig, self.prepared, self.clip)
            if self.strands:
                self.strand_timeline = StrandTimeline(self.strands)

    def chest_weight(self, slot, tick):
        self.select_clip(slot)
        return self.timeline.at(tick)

    def strand_frames(self, tick, world):
        def world_at(frame):
            return self.rig.evaluate(self.prepared, self.clip, frame)
        links = self.strand_timeline.at(tick, world_at, world)
        if isinstance(self.hair, HelenaHair):
            self.hair.clear_body(links[:self.hair_nodes], world)
        return links

    def cloth_points(self, tick, world):
        return self.cloth.at(tick, lambda frame: self.rig.evaluate(self.prepared, self.clip, frame), world)

    def evaluate(self, slot, tick):
        self.select_clip(slot)
        world = self.rig.evaluate(self.prepared, self.clip, tick)
        offsets = self.prepared[0]['offsets']
        axes = {}
        strands = self.strand_frames(tick, world) if self.strands else []
        result = []
        cloth = self.cloth_points(tick, world) if self.cloth else None
        attachments = {None: world[0]}
        if self.costume:
            for draw in self.costume.draws_at(tick, self.chest_weight(slot,tick)):
                parent = world[draw['bone']]
                matrix = list(parent)
                if 'local_offset' in draw:
                    matrix[12:15] = transform(parent, draw['local_offset'])
                scale = draw.get('scale',1.) * (SEED_SCALE if tick == 0 else 1.)
                if scale != 1.:
                    matrix[:12] = [v*scale for v in matrix[:12]]
                attachments[draw['object']] = matrix
        rigid = self.costume.rigid_at(strands[self.hair_nodes:],world,self.chest_weight(slot,tick)) if self.costume else []
        for kind, index, arg in self.recipes:
            if kind == 'palette':
                matrix, = mf.palette_matrices([(index, arg)], offsets, world)
            elif kind == 'rigid_link':
                matrix = rigid[index]
            elif kind == 'attachment':
                matrix = attachments[index]
            elif kind == 'cloth':
                parent = world[self.cloth.parent]
                matrix = list(parent)
                matrix[12:15] = transform(parent, cloth[index])
            elif kind in ('costume','costume_bone'):
                # The native draw writes XYZ only. Normals follow the attachment.
                bone, point = arg
                attachment = world[bone] if kind == 'costume_bone' else attachments[bone]
                matrix = list(attachment)
                matrix[12:15] = transform(attachment, transform(strands[self.hair_nodes+index], point))
            elif kind == 'strand':
                matrix = self.hair.skin_matrix(world[1], strands[index], arg)
            else:
                a,b,data = self.joints[index]
                if arg is None:
                    matrix = world[b]
                else:
                    if index not in axes:
                        axes[index] = frames(multiply(world[b], inverse_affine(world[a])), data)
                    matrix = multiply(blended(axes[index], arg), world[a])
            result.append(matrix)
        return result

    def matrices(self, slot, tick):
        return b''.join(struct.pack('<16f', *gl_matrix(m)) for m in self.evaluate(slot,tick))

    def frame(self, slot, tick):
        return self.matrices(slot, tick) + struct.pack('<f', self.chest_weight(slot, tick))

    def geometry(self, model, draw, joint):
        oid = draw['object']
        mesh = mf.read_mesh(model, oid)
        attachment = self.costume and model is self.assets[2] and draw in self.costume.extra_draws
        if 'bone' in draw:
            if 'link' in draw:
                rigid = self.recipe(('rigid_link', self.costume.rigid_draws.index(draw), None))
            elif attachment:
                rigid = self.recipe(('attachment', oid, ()))
            else:
                rigid = self.recipe(('palette', draw['bone'], ()))
            ids = [(rigid,0,0,0)]*len(mesh.positions)
            weights = [(1.,0.,0.,0.)]*len(ids)
        else:
            ops, weights = draw_palette(self.rig,model,draw,mesh)
            indices = [self.recipe(('palette',bone,tuple(map(tuple,translations)))) for bone,translations in ops]
            ids = [tuple(indices+[0]*(4-len(indices)))]*len(mesh.positions)
        pos, normals = list(mesh.positions), list(mesh.normals)
        if joint:
            for vertex, (p, n, step) in joint.items():
                pos[vertex], normals[vertex] = p, n
                ids[vertex] = (self.recipe(('joint',oid,step)),0,0,0)
        if self.hair and model is self.assets[0] and oid == self.hair.object_id:
            start = next(start for start, address, _, _ in mesh.streams if address == self.hair.buffer)
            for vertex, (node, source, barycentric) in self.hair.vertices.items():
                pos[start+vertex] = source
                if node in self.hair.direct_nodes:
                    # One translation per distinct source point costs less than
                    # four interpolation joints for a sparsely populated link.
                    ids[start+vertex] = (self.recipe(('strand',node,source)), 0, 0, 0)
                    weights[start+vertex] = (1., 0., 0., 0.)
                else:
                    ids[start+vertex] = tuple(self.recipe(('strand',node,p)) for p in self.hair.corners)
                    weights[start+vertex] = barycentric
        if self.costume and model is self.assets[2] and oid in self.costume.streams:
            stream = self.costume.streams[oid]
            start = next(i for i, address, _, _ in mesh.streams if address == stream.buffer)
            weights = list(weights)
            bone = oid if attachment else draw.get('bone', self.costume.strands[0].bone)
            recipe = 'costume' if attachment else 'costume_bone'
            if self.costume.compact_skin:
                span = max(abs(v) for node, point in stream.vertices.values() if node is not None for v in point)
                corners = translation_corners(span)
            for vertex, (node, point) in stream.vertices.items():
                i = start+vertex
                if node is None:
                    pos[i] = point
                    continue
                if not attachment and 'bone' not in draw and any(
                        op != (bone, []) for op, w in zip(ops, weights[i]) if w):
                    raise ValueError('Unexpected costume vertex palette')
                pos[i] = (0.,0.,0.)
                if self.costume.compact_skin:
                    ids[i] = tuple(self.recipe((recipe,node,(bone,corner))) for corner in corners)
                    weights[i] = translation_weights(point, span)
                else:
                    ids[i] = (self.recipe((recipe,node,(bone,point))),0,0,0)
                    weights[i] = (1.,0.,0.,0.)
        if self.cloth and model is self.assets[2] and oid == self.cloth.obj:
            weights = list(weights)
            for vertex, (particle, offset) in self.cloth.vertex_particles.items():
                if 'bone' in draw:
                    on_parent = draw['bone'] == self.cloth.parent
                else:
                    on_parent = all(op == (self.cloth.parent, []) for op,w in zip(ops,weights[vertex]) if w)
                if not on_parent:
                    raise ValueError('Unexpected DOAX cloth vertex palette')
                pos[vertex] = offset
                ids[vertex] = (self.recipe(('cloth', particle, None)),0,0,0)
                weights[vertex] = (1.,0.,0.,0.)
        return mesh, pos, normals, ids, weights

    def prepare_model(self):
        body, cat, suit, suit_cat, _ = self.assets
        body_draws, _ = mf.companion_draws(cat)
        suit_draws, skipped = mf.companion_draws(suit_cat)
        if skipped:
            raise ValueError('Unsupported costume draw')
        if self.costume:
            suit_draws.extend(self.costume.extra_draws + self.costume.rigid_draws)
        inserts = {}
        for oid,a,b,data,replacements in joint_meshes(cat):
            self.joints[oid] = (a,b,data)
            inserts[oid] = replacements
            body_draws.append(dict(object=oid,bone=a))
        doc = Document()
        points = []
        # Filament has a per-skin joint limit. The actor and garment can share
        # rig nodes while each uses a compact skin of its own.
        garment_skin_needed = self.costume is not None or self.cloth is not None
        palettes = [{}, {}] if garment_skin_needed else None
        if self.split_head_skin:
            palettes = [*(palettes or [{}]), {}]
        garment_skin = 1
        for label,model,draws,extra,bound in ((self.char['stem'],body,body_draws,inserts,self.bindings[0]),
                                        (self.char['title'],suit,suit_draws,{},self.bindings[1])):
            materials = {}
            for draw in draws:
                oid = draw['object']
                mesh,pos,normals,ids,weights = self.geometry(model,draw,extra.get(oid))
                is_eye = model is body and oid in self.eyelids
                binding = self.eyelids[oid] if is_eye else bound.get(oid)
                shapes = list(vertex_shapes(mesh, binding)) if binding else []
                for i, values in shapes:
                    pos[i] = values[0]
                skin = 0
                if garment_skin_needed and model is suit:
                    # Continue in a new palette at a draw boundary, retaining the
                    # original material order and every vertex of each attachment.
                    required = {index for row in ids for index in row}
                    if palettes[garment_skin] and len(palettes[garment_skin].keys() | required) > 256:
                        garment_skin = len(palettes)
                        palettes.append({})
                    skin = garment_skin
                head = self.split_head_skin and model is body and oid == self.hair.object_id
                if head:
                    skin = len(palettes) - 1
                attrs = dict(POSITION=doc.accessor(list(map(mirror,pos)),'VEC3',target=34962,bounds=True),
                             NORMAL=doc.accessor(list(map(mirror,normals)),'VEC3',target=34962),
                             TEXCOORD_0=doc.accessor(mesh.uvs,'VEC2',target=34962))
                first = len(doc.json['meshes'])
                for part, local, part_skin in skin_groups(mesh, ids, palettes, skin, head):
                    attrs['JOINTS_0'] = doc.accessor(local, 'VEC4', 5123, 34962)
                    if 'WEIGHTS_0' not in attrs:
                        attrs['WEIGHTS_0'] = doc.accessor(weights,'VEC4',target=34962)
                    emit_mesh(doc,label,oid,part,attrs.copy(),materials,skin=part_skin)
                    index = len(doc.json['meshes']) - 1
                    if index != first:
                        doc.json['meshes'][index]['extras'] = dict(sourceMesh=first)
                        doc.json['nodes'][-1]['name'] += f'_part{index-first+1}'
                if shapes:
                    targets = []
                    for side in range(1, len(shapes[0][1])):
                        delta = [(0., 0., 0.)] * len(pos)
                        for i, values in shapes:
                            delta[i] = mirror(tuple(b-a for a,b in zip(values[0], values[side])))
                        targets.append(dict(POSITION=doc.accessor(delta, 'VEC3', target=34962, bounds=True)))
                    for surface in doc.json['meshes'][first:]:
                        surface['weights'] = [0.] if is_eye else [0., 0.]
                        for primitive in surface['primitives']:
                            primitive['targets'] = targets
                points.append((pos, shapes if not is_eye else (), ids, weights))
            add_materials(doc,label,model,materials)
        skins = [list(p) for p in palettes] if palettes is not None else [list(range(len(self.recipes)))]
        return doc, dict(points=points, skins=skins, recipes=list(self.recipes), joints=list(self.joints.items()))

    def preview(self, slot, tick, cache_dir=None, revision=''):
        model_id = ('DOAX', self.char['stem'], self.char['outfit_id'], self.char['title'])
        doc, state, cached = prepared_model(cache_dir, revision, model_id, (self.exe, *self.assets[:4]), self.prepare_model)
        if cached:
            self.recipes = {tuple_key(key): i for i, key in enumerate(state['recipes'])}
            self.joints = dict(state['joints'])
        amount = self.chest_weight(slot, tick)
        matrices = self.evaluate(slot,tick)
        positions = []
        for group, shapes, ids, weights in state['points']:
            for p, indices, row in zip(posed_positions(group, shapes, amount), ids, weights):
                terms = [(xyz(matrices[i],p,True),w) for i,w in zip(indices,row) if w]
                positions.append(mirror([sum(v[k]*w for v,w in terms) for k in range(3)]))
        for surface in doc.json['meshes']:
            if len(surface.get('weights', ())) == 2:
                surface['weights'] = [max(amount, 0.), max(-amount, 0.)]
        ranges = [(min(v),max(v)) for v in zip(*positions)]
        self.fit = [sum(r)/2 for r in ranges]+[2/max(b-a for a,b in ranges)]
        nodes = doc.json['nodes']
        bones = []
        for i, matrix in enumerate(matrices):
            bones.append(len(nodes))
            nodes.append(dict(name=f'joint_{i}',matrix=gl_matrix(matrix)))
        nodes[0]['children'].extend(bones)
        identity = [int(i%5==0) for i in range(16)]
        doc.json['skins'] = []
        for skin in state['skins']:
            if len(skin) > 256:
                raise ValueError('Joint count exceeds the Filament skin limit')
            doc.json['skins'].append(dict(joints=[bones[i] for i in skin], skeleton=0,
                                         inverseBindMatrices=doc.accessor([identity]*len(skin),'MAT4')))
        return pack(doc)

    def save(self, slot, tick, filename, blink=0.):
        if not 0. <= blink <= 1.:
            raise ValueError('Invalid eyelid closure')
        weight = self.chest_weight(slot, tick)
        body, cat, suit, suit_cat, motion = self.assets
        if self.strands or self.cloth:
            world = self.rig.evaluate(self.prepared, self.clip, tick)
        if self.cloth:
            suit = self.cloth.bake_frame(suit, self.cloth_points(tick, world))
        if self.strands:
            links = self.strand_frames(tick, world)
            if self.hair:
                body = self.hair.bake(body, links[:self.hair_nodes])
            if self.costume:
                suit = self.costume.bake(suit, links[self.hair_nodes:])
        draws = self.costume.draws_at(tick, weight) if self.costume else []
        if self.costume and self.costume.rigid_draws:
            matrices = self.costume.rigid_at(links[self.hair_nodes:],world,weight)
            draws = [*draws, *(dict(draw, matrix=m) for draw,m in zip(self.costume.rigid_draws,matrices))]
        Path(filename).write_bytes(convert(self.exe, dict(self.char,slot=slot,tick=tick), body,cat,suit,suit_cat,motion,
                                           chest_bindings=self.bindings, chest_weight=weight,
                                           eyelids=self.eyelids, blink=blink,
                                           attachments=draws))
