"""Display the two fighting games using compact glTF skins and the original MOT clocks."""
import math
import struct

from itertools import chain

from doa2u_cloth_lighting import ClothFace, split_faces, add_colors
from doa2u_head import draw_bone, primary_body_draws, uses_split_wrists
from doa2u_pose import hair_worlds, prepare, pose_matrices as ultimate_pose
from doa3_motion import pose_matrices as doa3_pose
from doa3_skirt import SkirtContact
from doa3_cloth import Disc3Skirt
from doa2u_skirt import Disc2ClothAnchors, Disc2Skirt
from doa3_neck import bend_vertices, joint_records, seam_vertices
from doa3_object import (accessory_records, cull_skirt_backfaces, hair_layer_draws, lined_skirt_mesh,
                         read_object, rigid_draws, uses_wrist_matrices)
from exporter import Document, add_materials, emit_mesh, pack
from fighting_hair import KasumiHair, doa3_hair_worlds
from joints import blended, frames, inverse_affine, xyz
from model_cache import prepared_model, tuple_key
from model_format import Mesh, palette_matrices, palette_operations, read_mesh
from model_skeleton import identity, multiply
from playback import gl_matrix, mirror

UNIT = (1., 0., 0., 0.)


def normal_frame(parent, y):
    # Map the live vertex's +Y normal to its current object-space normal.
    alt = (0., -y[2], y[1]) if abs(y[0]) < .9 else (-y[1], y[0], 0.)
    length = math.hypot(*alt)
    x = tuple(v/length for v in alt) if length else (1., 0., 0.)
    z = (x[1]*y[2]-x[2]*y[1], x[2]*y[0]-x[0]*y[2], x[0]*y[1]-x[1]*y[0])
    return multiply([*x,0.,*y,0.,*z,0.,0.,0.,0.,1.], parent)


def batches(subsets, influences, weights):
    """Group triangles in draw order; each Filament skin can address at most 256 joints."""
    palette, vertices, draws = {}, {}, []
    for texture, indices in subsets:
        for at in range(0, len(indices), 3):
            face = indices[at:at+3]
            bones = {j for v in face for j,w in zip(influences[v], weights[v]) if w}
            if len(palette) + len(bones - palette.keys()) > 256:
                yield palette, vertices, draws
                palette, vertices, draws = {}, {}, []
            for j in sorted(bones):
                palette.setdefault(j, len(palette))
            if not draws or draws[-1][0] != texture:
                draws.append((texture, []))
            draws[-1][1].extend(vertices.setdefault(v, len(vertices)) for v in face)
    if draws:
        yield palette, vertices, draws


class FightingSkin:
    def __init__(self, session):
        self.session = session
        self.bones = {}
        self.joint_axes = {}
        self.frames = {}
        self.frame_slot = None
        self.secondary_slot = None
        self.secondary_tick = -1
        self.hair = KasumiHair(session.model, session.cat, ultimate=session.ultimate, body_objects=session.body_strands) if session.has_hair else None
        self.skirt = None
        self.attachment_records = accessory_records(session.cat, disc2_layers=session.ultimate)
        self.accessories = dict(self.attachment_records)
        self.seams = {}
        self.joints = joint_records(session.cat, skip_empty_slots=session.ultimate, seam_sources=self.seams)
        rig = session.rig
        if session.ultimate:
            self.cloths = Disc2Skirt.for_actor(session.model, session.cat, session.stem)
            self.cloth_anchors = Disc2ClothAnchors(self.cloths, session.chest, session.model, session.cat)
            self.prepared = prepare(rig, session.select)
            self.split_wrists = uses_split_wrists(session.cat)
            self.wrist_strand = bool(self.hair and self.hair.wrist_strand)
            self.offsets = self.prepared[0]
        else:
            self.cloths = Disc3Skirt.for_actor(session.model, session.cat, session.stem)
            self.draws = rigid_draws(session.cat)
            self.primary_draw_count = len(self.draws)
            self.skirt = SkirtContact.for_costume(session.model, session.cat, self.draws, read_object,
                                                 session.select, session.stem)
            if self.hair:
                self.draws.extend((parent, obj) for parent, obj, _ in self.hair.direct_parts)
                self.draws.extend(hair_layer_draws(session.cat))
            self.draws.extend((bone, obj) for obj,(bone, _) in self.accessories.items())
            self.split_wrists = uses_wrist_matrices(self.draws, self.joints) or bool(self.hair and self.hair.world_count > 17)
            table = rig.word(rig.pos(0x2dc578 + session.select*4))
            self.offsets = [struct.unpack_from('<3f', rig.data, rig.pos(table+16*i)) for i in range(17)]

    def bone(self, *key):
        return self.bones.setdefault(key, len(self.bones))

    def geometry(self):
        session = self.session
        model, cat, rig = session.model, session.cat, session.rig
        meshes = {}
        if session.ultimate:
            primary = list(primary_body_draws(model, cat, rig, self.joints))
            strand_start = len(primary)
            attachments = ((1, bone, obj) for obj, (bone, _) in self.attachment_records)
            strands = ((1, parent, obj) for parent, obj, _ in (self.hair.direct_parts if self.hair else ()))
            cloth_draws = ((1, bone, obj) for _, bone, obj in Disc2Skirt.separate_panels.get(session.stem, ()))
            draws = chain(primary, strands, attachments, cloth_draws)
        else:
            strand_start = self.primary_draw_count
            draws = ((1, bone, obj) for bone, obj in self.draws)
        for index, (op, bone, obj) in enumerate(draws):
            if session.ultimate:
                mesh = read_mesh(model, obj, ultimate=True)
                mesh = Mesh(tuple(map(mirror, mesh.positions)), tuple(map(mirror, mesh.normals)),
                            mesh.uvs, mesh.weights, mesh.subsets)
            else:
                mesh = lined_skirt_mesh(read_object(model, obj, base_color_only=True), session.stem, obj)
            meshes[obj] = mesh
            positions, normals = list(mesh.positions), list(mesh.normals)
            secondary_positions = set()
            for binding in (session.chest, session.eyelids):
                if not binding or obj != binding.obj:
                    continue
                for vertex, forms in binding.shapes.items():
                    positions[vertex] = mirror(forms[0])
            count = len(positions)
            if op == 2:
                at = rig.pos(0x64c8b0 + 16*bone)
                ops = palette_operations(rig.data[at:at+16])
                if not mesh.weights or any(any(row[len(ops):]) for row in mesh.weights):
                    raise ValueError("Incomplete DOA2U vertex palette")
                ids = tuple(self.bone('palette', b, tuple(map(tuple, t))) for b,t in ops)
                influences = [ids + (0,)*(4-len(ids))] * count
                weights = mesh.weights
            else:
                bone = draw_bone(rig, bone) if session.ultimate else bone
                direct_index = index - strand_start
                if self.hair and direct_index in self.hair.rigid_indices:
                    rigid = self.bone('hair_rigid', direct_index)
                elif self.hair and obj in self.hair.draw_offsets:
                    rigid = self.bone('hair_anchor', obj)
                elif obj in self.accessories:
                    rigid = self.bone('accessory', obj)
                else:
                    rigid = self.bone('world', bone)
                influences = [(rigid, 0, 0, 0)] * count
                weights = [UNIT] * count
                if self.hair and obj in self.hair.target_bones:
                    # Embedded strands write mesh-local vertices. The draw's bone places them in the scene.
                    if obj in self.hair.draw_offsets and bone != self.hair.target_bones[obj]:
                        raise ValueError("Strand and draw bones do not match")
                    # Most hair follows the head normal even as its position changes.
                    for strand in self.hair.strands:
                        for ring in strand.copies.get(obj, ()):
                            for vertex in ring:
                                secondary_positions.add(vertex)
                                positions[vertex] = (0., 0., 0.)
                                influences[vertex] = (self.bone('hair', obj, vertex, bone), 0, 0, 0)
                    if surface := self.hair.surfaces.get(obj):
                        for vertex in surface.destinations:
                            secondary_positions.add(vertex)
                            positions[vertex] = (0., 0., 0.)
                            normals[vertex] = (0., 1., 0.)
                            influences[vertex] = (self.bone('hair', obj, vertex, bone), 0, 0, 0)
                if cloth := self.cloths.get(obj):
                    if bone != cloth.parent:
                        raise ValueError("Cloth and primary mesh bones do not match")
                    for v, key in cloth.representatives.items():
                        secondary_positions.add(v)
                        if session.chest and session.chest.obj == obj and v in session.chest.shapes:
                            # A normal-only update may need this vertex's own deformed position.
                            key = v
                        positions[v] = (0., 0., 0.)
                        influences[v] = (self.bone('cloth', obj, key), 0, 0, 0)
                        if v in cloth.rest_normals:
                            normals[v] = (0., 1., 0.)
                if self.skirt and obj == self.skirt.obj:
                    for vertex, key in self.skirt.copies.items():
                        secondary_positions.add(vertex)
                        positions[vertex] = (0., 0., 0.)
                        influences[vertex] = (self.bone('skirt', key), 0, 0, 0)
                if session.ultimate and index < strand_start and session.chest and obj == session.chest.obj:
                    hair_surface = self.hair.surfaces.get(obj) if self.hair else None
                    for vertex in sorted(secondary_positions.intersection(session.chest.shapes)):
                        if (hair_surface and vertex in hair_surface.destinations) or (cloth and vertex in cloth.rest_normals):
                            influences[vertex] = (self.bone('chest_surface', obj, vertex, bone), 0, 0, 0)
                        else:
                            secondary_positions.remove(vertex)
                            positions[vertex] = mirror(session.chest.shapes[vertex][0])
                            influences[vertex] = (rigid, 0, 0, 0)
            yield obj, mesh, positions, normals, influences, weights, secondary_positions

        for (a,b), (obj, samples, targets) in self.joints.items():
            if session.ultimate:
                raw = read_mesh(model, obj, ultimate=True)
                mesh = Mesh(tuple(map(mirror, raw.positions)), tuple(map(mirror, raw.normals)),
                            raw.uvs, (), raw.subsets)
            else:
                mesh = read_object(model, obj, base_color_only=True)
            pos, norm = list(mesh.positions), list(mesh.normals)
            ids = [(self.bone('world', a), 0, 0, 0)] * len(pos)
            for v, side, p, n in seam_vertices(mesh, self.seams.get((a,b), ()), meshes):
                source = b if side else a
                if side and n is None:
                    pos[v] = (0., 0., 0.)
                    joint = self.bone('copy', a, b, mirror(p))
                else:
                    pos[v] = p
                    joint = self.bone('world', source)
                if n is not None:
                    norm[v] = n
                ids[v] = (joint, 0, 0, 0)
            self.joint_axes[a,b] = struct.unpack_from('<40f', samples)
            for v, step, p, n in bend_vertices(mesh, samples, targets, session.ultimate):
                pos[v], norm[v] = mirror(p), mirror(n)
                joint = self.bone('world', b) if step == 16 else self.bone('bend', a, b, step)
                ids[v] = (joint, 0, 0, 0)
            yield obj, mesh, pos, norm, ids, [UNIT]*len(pos), set()

    def prepare_model(self):
        doc = Document()
        palettes = []
        materials = {}
        chest = self.session.chest
        bindings = {binding.obj: binding for binding in (chest, self.session.eyelids) if binding}
        patches = []
        for obj, mesh, pos, norm, ids, weights, secondary_positions in self.geometry():
            if self.session.ultimate and obj in self.cloths:
                mesh = split_faces(mesh, self.session.stem, obj)
            for palette, vertices, draws in batches(mesh.subsets, ids, weights):
                attrs = dict(POSITION=doc.accessor([pos[v] for v in vertices], 'VEC3', target=34962, bounds=True),
                             NORMAL=doc.accessor([norm[v] for v in vertices], 'VEC3', target=34962),
                             TEXCOORD_0=doc.accessor([mesh.uvs[v] for v in vertices], 'VEC2', target=34962),
                             JOINTS_0=doc.accessor([tuple(palette[j] if w else 0 for j,w in zip(ids[v],weights[v]))
                                                   for v in vertices], 'VEC4', 5123, 34962),
                             WEIGHTS_0=doc.accessor([weights[v] for v in vertices], 'VEC4', target=34962))
                emit_mesh(doc, self.session.stem, obj, Mesh((), (), (), (), draws), attrs, materials, skin=len(palettes))
                primitives = doc.json['meshes'][-1]['primitives']
                for index, (prim, (material, indices)) in enumerate(zip(primitives, draws, strict=True)):
                    if isinstance(material, ClothFace):
                        original = material.vertices
                        if any(weights[v] != UNIT for v in original) or len(indices) != 3:
                            raise ValueError('Expected one single-influence cloth triangle')
                        # Save source corner order for the Android shader. emit_mesh reverses winding.
                        corners = [(vertices[v], ids[v][0], norm[v]) for v in original]
                        prim['extras'] = {'clothLighting': corners}
                        patches.append((len(doc.json['meshes']) - 1, index, len(vertices), corners))
                if binding := bindings.get(obj):
                    surface = doc.json['meshes'][-1]
                    sides = (1, 2) if binding is chest else (1,)
                    surface['weights'] = [0.] * len(sides)
                    targets = []
                    for side in sides:
                        deltas = []
                        for vertex in vertices:
                            forms = binding.shapes.get(vertex) if vertex not in secondary_positions else None
                            delta = tuple(b-a for a,b in zip(forms[0], forms[side])) if forms else (0., 0., 0.)
                            deltas.append(mirror(delta))
                        targets.append(dict(POSITION=doc.accessor(deltas, 'VEC3', target=34962, bounds=True)))
                    for primitive in surface['primitives']:
                        primitive['targets'] = targets
                palettes.append(list(palette))
        add_materials(doc, self.session.stem, self.session.model, materials)
        cull_skirt_backfaces(doc, self.session.stem, materials, ultimate=self.session.ultimate)
        return doc, dict(palettes=palettes, patches=patches, bones=list(self.bones), axes=list(self.joint_axes.items()))

    def preview(self, slot, tick, cache_dir=None, revision=''):
        session = self.session
        model_id = (session.edition, session.fighter, session.select, session.stem, session.outfit)
        if session.eyelids:
            model_id += ('eyelids',)
        doc, state, cached = prepared_model(cache_dir, revision, model_id,
                                            (session.rig.data, session.model, session.cat), self.prepare_model)
        if cached:
            self.bones = {tuple_key(key): i for i, key in enumerate(state['bones'])}
            self.joint_axes = {tuple(key): values for key, values in state['axes']}
        matrix_nodes = []
        nodes = doc.json['nodes']
        packet = self.frame(slot,tick)
        if session.chest:
            weight = session.chest.weight(session.clips[slot], tick)
            for surface in doc.json['meshes']:
                if len(surface.get('weights', ())) == 2:
                    surface['weights'] = [max(weight, 0.), max(-weight, 0.)]
        for mesh, index, count, corners in state['patches']:
            primitive = doc.json['meshes'][mesh]['primitives'][index]
            samples = [(v, xyz(struct.unpack_from('<16f', packet, joint*64), n)) for v, joint, n in corners]
            add_colors(doc, primitive, count, samples)
        for j in range(len(self.bones)):
            matrix_nodes.append(len(nodes))
            nodes.append(dict(name=f'joint_{j}', matrix=struct.unpack_from('<16f', packet, j*64)))
        nodes[0]['children'].extend(matrix_nodes)
        for palette in state['palettes']:
            doc.json['skins'].append(dict(joints=[matrix_nodes[j] for j in palette], skeleton=0,
                                         inverseBindMatrices=doc.accessor([identity()]*len(palette), 'MAT4')))
        return pack(doc)

    def frame(self, slot, tick):
        clip = self.session.clips[slot]
        if not 0 <= tick < clip.count:
            raise ValueError("Frame outside motion")
        if self.frame_slot != slot:
            self.frames.clear()
            self.frame_slot = slot
        if tick not in self.frames:
            pose = clip.sample(tick)
            worlds = (ultimate_pose(self.prepared, pose, split_wrists=self.split_wrists,
                                    wrist_strand=self.wrist_strand) if self.session.ultimate
                      else doa3_pose(self.session.rig, self.offsets, pose, wrists=self.split_wrists))
            points = {}
            if self.hair or self.cloths:
                if self.secondary_slot != slot or tick <= self.secondary_tick:
                    if self.hair:
                        self.hair.links = [None]*len(self.hair.strands)
                    for cloth in self.cloths.values():
                        cloth.reset()
                    self.secondary_tick = -1
                world_count = max([self.hair.world_count if self.hair else 0] +
                                  [cloth.world_count for cloth in self.cloths.values()])
                for i in range(self.secondary_tick+1, tick):
                    motion = clip.sample(i)
                    partial = (hair_worlds(self.prepared, motion, world_count, wrist_strand=self.wrist_strand) if self.session.ultimate
                               else doa3_hair_worlds(self.session.rig, self.offsets, motion, world_count))
                    if self.hair:
                        if self.session.ultimate:
                            self.hair.update_anchors(self.session.chest, clip, i)
                        self.hair.step(partial, emit_vertices=False)
                    if self.session.ultimate:
                        self.cloth_anchors.update(clip, i)
                    for cloth in self.cloths.values():
                        cloth.step(partial)
                if self.hair:
                    if self.session.ultimate:
                        self.hair.update_anchors(self.session.chest, clip, tick)
                    points = self.hair.step(worlds)
                if self.session.ultimate:
                    self.cloth_anchors.update(clip, tick)
                for cloth in self.cloths.values():
                    cloth.step(worlds)
                self.secondary_slot, self.secondary_tick = slot, tick
            weight = self.session.chest.weight(clip, tick) if self.session.chest else 0.
            packet = self.packet(worlds, points, weight)
            if (len(self.frames) + 1) * len(packet) > 8 * 1024 * 1024 and self.frames:
                del self.frames[next(iter(self.frames))]
            self.frames[tick] = packet
        return self.frames[tick]

    def packet(self, worlds, points, chest_weight):
        chest = self.session.chest
        bindings = {binding.obj: binding for binding in (chest, self.session.eyelids) if binding}

        def rest_position(obj, vertex, rest):
            if chest and obj == chest.obj and vertex in chest.shapes:
                neutral, positive, negative = chest.shapes[vertex]
                side = positive if chest_weight >= 0. else negative
                return tuple(a + abs(chest_weight)*(b-a) for a, b in zip(neutral, side))
            return rest

        skirt = self.skirt.points(worlds) if self.skirt else {}
        hair_normals = {obj: surface.normals(points[obj]) for obj,surface in self.hair.surfaces.items()} if self.hair else {}
        garments = {}
        for obj, cloth in self.cloths.items():
            preceding = (chest.surface_positions(cloth.normal_sources, chest_weight)
                         if not self.session.ultimate and chest and obj == chest.obj else None)
            garments[obj] = cloth.vertices(worlds, preceding)
        rigid_hair = self.hair.rigid_matrices(worlds) if self.hair else {}
        axes = {}
        out = bytearray(64*len(self.bones)+4)
        for key, j in self.bones.items():
            kind, a, *rest = key
            if kind == 'world':
                matrix = worlds[a]
            elif kind == 'hair_rigid':
                matrix = rigid_hair[a]
            elif kind == 'accessory':
                bone, offset = self.accessories[a]
                matrix = worlds[bone].copy()
                matrix[12:15] = xyz(matrix, offset, True)
            elif kind == 'chest_surface':
                vertex, bone = rest
                surface = garments.get(a)
                normal = surface[1][vertex] if surface and vertex in surface[1] else hair_normals[a][vertex]
                matrix = normal_frame(worlds[bone], normal)
                matrix[12:15] = xyz(worlds[bone], rest_position(a, vertex, None), True)
            elif kind == 'cloth':
                vertex, = rest
                cloth = self.cloths[a]
                parent = worlds[cloth.parent]
                cloth_points, cloth_normals = garments[a]
                if vertex in cloth_normals:
                    matrix = normal_frame(parent, cloth_normals[vertex])
                    point = cloth_points[vertex] if vertex in cloth_points else rest_position(a, vertex, cloth.rest_positions[vertex])
                else:
                    matrix = parent.copy()
                    point = cloth_points[vertex]
                matrix[12:15] = xyz(parent, point, True)
            elif kind == 'skirt':
                matrix = worlds[self.skirt.parent].copy()
                matrix[12:15] = xyz(matrix, skirt[a], True)
            elif kind == 'palette':
                matrix, = palette_matrices([(a,rest[0])], self.offsets, worlds)
            elif kind == 'bend':
                b, step = rest
                if (a,b) not in axes:
                    relative = multiply(worlds[b], inverse_affine(worlds[a]))
                    axes[a,b] = frames(relative, self.joint_axes[a,b])
                matrix = multiply(blended(axes[a,b],step), worlds[a])
            else:
                if kind in ('hair', 'hair_anchor'):
                    parent = worlds[rest[1] if kind == 'hair' else self.hair.target_bones[a]]
                    matrix = parent.copy()
                    origin = self.hair.draw_offsets.get(a, (0., 0., 0.))
                    if kind == 'hair':
                        vertex = rest[0]
                        if vertex in hair_normals.get(a, {}):
                            matrix = normal_frame(parent, hair_normals[a][vertex])
                            point = points[a][vertex] if vertex in points[a] else rest_position(a, vertex, self.hair.surfaces[a].rest[vertex])
                        else:
                            point = points[a][vertex]
                        origin = tuple(p+v for p,v in zip(origin, point))
                    matrix[12:15] = xyz(parent, origin, True)
                else:
                    b, p = rest
                    matrix = worlds[a].copy()
                    matrix[12:15] = xyz(worlds[b], p, True)
            struct.pack_into('<16f', out, 64*j, *gl_matrix(matrix))
        struct.pack_into('<f', out, 64*len(self.bones), chest_weight)
        return bytes(out)
