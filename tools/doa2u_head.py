"""Export the Kasumi kas00 head or a posed bust from DOA2 Ultimate Disc 2."""
import argparse
import math
from pathlib import Path
from random import Random
import struct

from fighting_costumes import catalog_from_iso
from disc import Disc
from fighting_hair import KasumiHair, sample_hair
from doa2u_pose import pose_matrices, prepare, hair_worlds
from doa2u_skirt import Disc2ClothAnchors, Disc2Skirt
from doa3_motion import read_clip
from doa3_neck import bend_joint, joint_records
from doa2u_cloth_lighting import split_faces
from doa3_object import accessory_records, add_object, cull_skirt_backfaces
from exporter import Document, add_materials, apply, pack
from model_format import Mesh, palette_matrices, palette_operations, read_mesh
from model_pose import euler, inverse_rigid, multiply
from joints import inverse_affine, xyz
from playback import gl_matrix, mirror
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


def head_parts(cat, *, bust=False, torso=False):
    required = {0, 1, 17, 21} if bust or torso else {1, 17, 21}
    if torso:
        required.add(2)
    selected = {}
    for op, selector, obj in primary_draws(cat):
        if op == 1 and selector in required:
            if selector in selected:
                raise ValueError(f"Repeated rigid draw for bone {selector}")
            selected[selector] = obj
    if set(selected) != required:
        raise ValueError(f"Missing rigid draw for bones {sorted(required - set(selected))}")
    return selected


def primary_draws(cat):
    if len(cat) < 32:
        raise ValueError("Truncated head companion")
    tag, base, end = struct.unpack_from('<3I', cat)
    if tag != 0x20 or not 20 <= base <= end - 12 or end > len(cat):
        raise ValueError("Invalid CAT main section")
    # The loader at 0x5ba47 reads (value, tag) pairs. Tag 1 registers the
    # primary list; a costume can have other descriptors in front of it.
    scripts = []
    for pos in range(base, end-7, 8):
        value, kind = struct.unpack_from('<II', cat, pos)
        if kind == 0:
            break
        if kind == 1:
            scripts.append(base + value)
    else:
        raise ValueError("Unterminated CAT descriptor table")
    if len(scripts) != 1 or not pos+8 <= scripts[0] < end:
        raise ValueError("Unsupported primary draw list")
    pos = scripts[0]
    while pos < end:
        op = cat[pos]
        if op == 0:
            return
        if op not in (1, 2) or pos+3 > end:
            raise ValueError("Unsupported primary draw instruction")
        yield op, cat[pos+1], cat[pos+2]
        pos += 3
    raise ValueError("Unterminated primary draw list")


def head_glb(xpr, cat, exe, *, bust=False, torso=False, angles=(0., 0., 0.), chest_angles=(0., 0., 0.),
             hair_positions=None):
    model = restore_member(xpr, companion=False)
    companion = restore_member(cat, companion=True)
    parts = head_parts(companion, bust=bust, torso=torso)
    table = exe.word(exe.pos(0x6978e0 + 5 * 4))
    doc = Document()
    del doc.json['skins']
    materials = {}
    root = doc.json['nodes'][0]

    def offset(bone):
        xyz = struct.unpack_from('<3f', exe.data, exe.pos(table + bone * 16))
        if not all(map(math.isfinite, xyz)):
            raise ValueError("Invalid Kasumi rig offset")
        return xyz

    def geometry(obj):
        mesh = read_mesh(model, obj, ultimate=True)
        return Mesh(tuple(map(mirror, mesh.positions)), tuple(map(mirror, mesh.normals)),
                    mesh.uvs, (), mesh.subsets)

    def add(obj, mesh, parent=None):
        node = add_object(doc, 'kas00', obj, materials, mesh,
                          position_overrides=hair_positions if obj == parts[1] else None)
        if parent is not None:
            parent.setdefault('children', []).append(root['children'].pop())
        return node

    pelvis = add(parts[2], geometry(parts[2])) if torso else None
    chest = add(parts[0], geometry(parts[0]), pelvis) if bust or torso else None
    head = add(parts[1], geometry(parts[1]), chest)
    for bone in (17, 21):
        eye = add(parts[bone], geometry(parts[bone]), head)
        eye['translation'] = mirror(offset(bone))

    if bust or torso:
        records = joint_records(companion, skip_empty_slots=True)

        def attach_joint(child, parent, node, rotation):
            local = euler(rotation)
            local[12:15] = offset(child)
            node['matrix'] = gl_matrix(local)
            if (child, parent) not in records:
                raise ValueError(f"Missing Kasumi joint {child} to {parent}")
            obj, frames, targets = records[child, parent]
            # Disc 2's writer visits targets in stream order, including repeats.
            mesh = bend_joint(geometry(obj), frames, targets, inverse_rigid(local), allow_overwrite=True)
            add(obj, mesh, node)

        attach_joint(1, 0, head, angles)
        if torso:
            attach_joint(0, 2, chest, chest_angles)
    add_materials(doc, 'kas00', model, materials)
    return pack(doc)


def draw_bone(rig, selector):
    # The Disc 2 rigid drawing function translates extended slots before indexing matrices.
    slot = rig.data[rig.pos(0x64c930+selector)] if selector >= 0x80 else selector
    if slot >= 32:
        raise ValueError("Invalid rigid bone selector")
    return slot


def primary_body_draws(model, companion, exe, joints):
    """Leave shared, singly transformed objects to the CAT joint writer."""
    joint_bones = {obj: a for (a, _), (obj, _, _) in joints.items()}
    for op, selector, obj in primary_draws(companion):
        if obj not in joint_bones:
            yield op, selector, obj
            continue
        # Disc 2 updates this same vertex buffer before both draws. For the
        # verified opaque parts both passes use the joint's world matrix.
        if op == 1:
            bone = draw_bone(exe, selector)
        else:
            start = exe.pos(0x64c8b0 + 16*selector)
            bone, offsets = palette_operations(exe.data[start:start+16], used_count=1)[0]
            pointer, = struct.unpack_from('<I', model, 40+4*obj)
            weights, = struct.unpack_from('<I', model, pointer+4)
            if weights or offsets:
                raise ValueError("Shared CAT object uses a distinct primary palette")
        if bone != joint_bones[obj]:
            raise ValueError("Shared CAT object uses a distinct primary bone")


def full_body_glb(model, companion, exe, worlds, *, hair_positions=None, hair_normals=None, hair_object=None, layer_positions=None, layer_normals=None, strand_layers=(), stem="kas00", select=5, collapsed_objects=()):
    """Bake the original primary draw list and every CAT joint in the same posed space."""
    table = exe.word(exe.pos(0x6978e0 + select*4))
    offsets = [struct.unpack_from('<3f', exe.data, exe.pos(table+16*i)) for i in range(24)]
    doc = Document()
    del doc.json['skins']
    materials = {}

    def reflected(mesh):
        return Mesh(tuple(map(mirror, mesh.positions)), tuple(map(mirror, mesh.normals)),
                    mesh.uvs, (), mesh.subsets)

    joints = joint_records(companion, skip_empty_slots=True)
    for op, selector, obj in primary_body_draws(model, companion, exe, joints):
        mesh = read_mesh(model, obj, ultimate=True)
        if op == 1:
            has_hair = selector == 1 if hair_object is None else obj == hair_object
            rendered = reflected(mesh)
            if obj in collapsed_objects:
                rendered = split_faces(rendered, stem, obj)
            matrix = gl_matrix(worlds[draw_bone(exe, selector)])
            node = add_object(doc, stem, obj, materials, rendered,
                              position_overrides=(layer_positions or {}).get(obj, hair_positions if has_hair else None),
                              normal_overrides=(layer_normals or {}).get(obj, hair_normals if has_hair else None),
                              preserve_collapsed=obj in collapsed_objects, cloth_world=matrix if obj in collapsed_objects else None)
            node['matrix'] = matrix
        else:
            at = exe.pos(0x64c8b0+16*selector)
            ops = palette_operations(exe.data[at:at+16])
            matrices = palette_matrices(ops, offsets, worlds)
            if not mesh.weights or any(any(row[len(ops):]) for row in mesh.weights):
                raise ValueError("Incomplete DOA2U vertex palette")
            pos = [apply(matrices, w, v, True) for w,v in zip(mesh.weights, mesh.positions, strict=True)]
            normals = [apply(matrices, w, v, False) for w,v in zip(mesh.weights, mesh.normals, strict=True)]
            add_object(doc, stem, obj, materials, Mesh(pos, normals, mesh.uvs, (), mesh.subsets))
    layers = list(strand_layers)
    layers.extend((obj, bone, offset, None) for obj, (bone, offset) in accessory_records(companion, disc2_layers=True))
    layers.extend((obj, bone, None, worlds[bone]) for _, bone, obj in Disc2Skirt.separate_panels.get(stem, ()))
    for obj, bone, offset, world in layers:
        mesh = reflected(read_mesh(model, obj, ultimate=True))
        if world is None:
            world = worlds[bone].copy()
            world[12:15] = xyz(world, offset, True)
        node = add_object(doc, stem, obj, materials, mesh,
                          position_overrides=layer_positions.get(obj) if layer_positions else None,
                          normal_overrides=layer_normals.get(obj) if layer_normals else None)
        node['matrix'] = gl_matrix(world)
    for (a,b), (obj, samples, targets) in joints.items():
        relative = multiply(worlds[b], inverse_affine(worlds[a]))
        mesh = bend_joint(reflected(read_mesh(model, obj, ultimate=True)), samples, targets, relative, allow_overwrite=True)
        add_object(doc, stem, obj, materials, mesh)['matrix'] = gl_matrix(worlds[a])
    add_materials(doc, stem, model, materials)
    cull_skirt_backfaces(doc, stem, materials, ultimate=True)
    return pack(doc)


def uses_split_wrists(companion):
    pairs = joint_records(companion, skip_empty_slots=True)
    return (4,28) in pairs or (10,29) in pairs


def posed_body_glb(model, companion, exe, clip, tick, *, hair, stem="kas00", select=5, skirt=True, body_objects=(), chest=None):
    if not 0 <= tick < clip.count:
        raise ValueError(f"Frame must be in 0..{clip.count-1}")
    prepared = prepare(exe, select)
    actor = KasumiHair(model, companion, ultimate=True, body_objects=body_objects) if hair else None
    wrist_strand = bool(actor and actor.wrist_strand)
    worlds = pose_matrices(prepared, clip.sample(tick), split_wrists=uses_split_wrists(companion), wrist_strand=wrist_strand)
    positions, normals = {}, {}
    hair_object = None
    cloth_meshes = Disc2Skirt.for_actor(model, companion, stem) if skirt else {}
    anchors = Disc2ClothAnchors(cloth_meshes, chest, model, companion)
    collapsed_objects = set()
    cloths = cloth_meshes.values()
    if actor or cloths:
        count = max([actor.world_count if actor else 0] + [cloth.world_count for cloth in cloths])
        for frame in range(tick):
            sample = clip.sample(frame)
            partial = hair_worlds(prepared, sample, count, wrist_strand=wrist_strand)
            if actor:
                actor.update_anchors(chest, clip, frame)
                actor.step(partial, emit_vertices=False)
            anchors.update(clip, frame)
            for cloth in cloths:
                cloth.step(partial)
    anchors.update(clip, tick)
    for cloth in cloths:
        cloth.step(worlds)
        model = cloth.bake(model, worlds)
        pieces = getattr(cloth, 'pieces', (cloth,))
        if any(hasattr(piece, 'fixed_zero_normals') for piece in pieces):
            collapsed_objects.add(cloth.obj)
            for v in cloth.rest_normals:
                raw = struct.unpack_from('<3f', model, pieces[0].stream + 32*v + 12)
                if raw == (0., 0., 0.):
                    normals.setdefault(cloth.obj, {})[v] = raw
    if actor:
        actor.update_anchors(chest, clip, tick)
        heads = actor.step(worlds)
        hair_object = actor.head
        for obj, points in heads.items():
            positions[obj] = {v: mirror(point) for v, point in points.items()}
            if obj in actor.surfaces:
                normals.setdefault(obj, {}).update((v, mirror(n)) for v, n in actor.surfaces[obj].normals(points).items())
    if chest:
        # Disc 2 dispatches APV after its strand and cloth updates for the primary body draw.
        model = chest.bake(model, chest.weight(clip, tick))
        if chest.obj in positions:
            for vertex in chest.shapes:
                positions[chest.obj].pop(vertex, None)
    strand_layers = []
    if actor:
        matrices = actor.rigid_matrices(worlds)
        strand_layers = [(obj, parent, actor.draw_offsets.get(obj, root), matrices.get(index))
                         for index, (parent, obj, root) in enumerate(actor.direct_parts)]
    return full_body_glb(model, companion, exe, worlds, hair_positions=positions.get(hair_object),
                         hair_normals=normals.get(hair_object), hair_object=hair_object,
                         layer_positions=positions, layer_normals=normals, strand_layers=strand_layers, collapsed_objects=collapsed_objects,
                         stem=stem, select=select)


def export(iso, output, *, bust=False, torso=False, body=False, motion=None, tick=0, hair=False):
    if body and motion is None:
        motion = 0
    if motion is not None and not (bust or torso or body):
        raise ValueError("A motion requires a bust, torso or body")
    if hair and motion is None:
        raise ValueError("Hair sampling requires a motion")
    if tick != 0 and motion is None:
        raise ValueError("A tick requires a motion")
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
        exe = Rig(disc.read(*disc.root[b'doa2.xbe']))
        hair_positions = None
        angles = chest_angles = (0., 0., 0.)
        if motion is not None:
            item = archives['doa2/datahdd.afs'].get(25)
            if not item or item['name'].lower() != 'kasumi.mot':
                raise ValueError("Missing Kasumi motion bank")
            clip = read_clip(disc.read(item['offset'], item['size']), motion, ultimate=body)
            if body:
                model = restore_member(pair[0], companion=False)
                cat = restore_member(pair[1], companion=True)
                output.write_bytes(posed_body_glb(model, cat, exe, clip, tick, hair=hair))
                return
            pose = clip.sample(tick)
            chest_angles, angles = pose[6:9], pose[9:12]
            if hair:
                pair = (restore_member(pair[0], companion=False), restore_member(pair[1], companion=True))
                hair_positions = sample_hair(*pair, exe, clip, tick, ultimate=True)
        output.write_bytes(head_glb(*pair, exe, bust=bust, torso=torso, angles=angles,
                                    chest_angles=chest_angles, hair_positions=hair_positions))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    parser.add_argument('output', type=Path)
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument('--body', action='store_true', help='Pose the full body, including weighted legs and CAT joints')
    scope.add_argument('--torso', action='store_true', help='Include the chest, waist joint and pelvis')
    scope.add_argument('--bust', action='store_true', help='Include the chest and CAT neck joint')
    parser.add_argument('--motion', type=int, help='Apply local rotations of a personal MOT slot')
    parser.add_argument('--tick', type=int, help='Zero-based frame in the motion')
    parser.add_argument('--hair', action='store_true', help='Bake the head strands at the selected motion frame')
    args = parser.parse_args()
    if args.hair and args.motion is None and not args.body:
        parser.error('--hair requires --motion')
    if args.motion is not None and not (args.bust or args.torso or args.body):
        parser.error('--motion requires --bust, --torso or --body')
    if args.tick is not None and args.motion is None and not args.body:
        parser.error('--tick requires --motion')
    export(args.iso, args.output, bust=args.bust, torso=args.torso, body=args.body, motion=args.motion, tick=args.tick or 0, hair=args.hair)
