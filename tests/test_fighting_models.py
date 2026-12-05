import struct
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from fighting_costumes import kasumi_pairs
from doa3_object import read_object


def two_strip_model(parity=False):
    obj = 44
    words = 41
    index_offset = obj + 96 + words * 4 + 8
    indices = (0, 1, 2, 2, 3, 3, 4, 5)
    if parity:
        indices = indices[:3] + (2,) + indices[3:]
    header = index_offset + 2 * len(indices)
    model = bytearray(header + 6 * 32)
    struct.pack_into("<4sII", model, 0, b"XPR0", len(model), header)
    struct.pack_into("<4sII", model, 20, b"MDL\0", 1, 1)
    struct.pack_into("<I4s", model, 40, obj, b"OBJ\0")
    struct.pack_into("<4I", model, obj+16, 6, header, len(indices), index_offset)
    mat = obj + 96
    struct.pack_into("<II", model, mat, 0x80000000, words)
    struct.pack_into("<I", model, mat+26*4, 1)
    struct.pack_into("<10I", model, mat+31*4, 2, 0, 96, 0, 1, 0, 96, 3, 1, 2 if parity else 0)
    struct.pack_into(f"<II{len(indices)}H", model, index_offset-8, 0, 0x12345678, *indices)
    coords = [(0,0), (1,0), (0,1), (2,0), (2,1), (3,0)]
    for i, (x,y) in enumerate(coords):
        struct.pack_into("<8f", model, header+i*32, x,y,0, 0,0,1, x,y)
    return model, index_offset, mat


class FightingModelsTest(unittest.TestCase):
    def test_zero_normal_on_unregistered_visible_face_is_rejected(self):
        from doa3_object import add_object
        from exporter import Document
        from model_format import Mesh

        mesh = Mesh(((0., 0., 0.), (1., 0., 0.), (0., 1., 0.)), ((0., 0., 1.),)*3,
                    ((0., 0.), (1., 0.), (0., 1.)), (), ((0, (0, 1, 2)),))
        with self.assertRaisesRegex(ValueError, 'nondegenerate triangle'):
            add_object(Document(), 'other', 0, {}, mesh, normal_overrides={1: (0., 0., 0.)},
                       preserve_collapsed=True)

    def test_ultimate_costume_rows_only_offer_present_and_distinct_models(self):
        from viewer_session import disc2_hairstyles
        variants = [dict(row=0, costume=i) for i in (12,12,52,72)]
        variants += [dict(row=1, costume=i) for i in (18,18,38,18)]
        groups = disc2_hairstyles('kasumi', variants, {52,72,18,38})
        self.assertEqual([(base, [i for i,_ in styles]) for base,styles in groups],
                         [(12,[52,72]), (18,[18,38])])
        for _, styles in groups:
            self.assertEqual(len(styles), len({label for _,label in styles}))
        self.assertEqual(disc2_hairstyles('ayane', variants, {12}), [])

    def test_japan_costume_rows_keep_disc_ids_and_hair_columns_on_partial_discs(self):
        from viewer_session import disc3_hairstyles
        variants = [dict(row=row, column=column, costume=model)
                    for row, models in enumerate(((3, 2, 0), (5, 4, 1), (8, 7, 6)))
                    for column, model in enumerate(models)]
        available = {0, 6, 7, 8}
        groups = disc3_hairstyles('kasumi', variants, available)
        self.assertEqual(groups, [(0, [(0, '髪を下ろす')]),
                                  (2, [(8, 'ポニーテール'), (7, '三つ編み'), (6, '髪を下ろす')])])
        self.assertEqual(disc3_hairstyles('leifan', variants, available), [])

    def test_split_palettes_preserve_triangles_and_materials(self):
        from fighting_playback import batches
        count = 258
        weights = [(1.,0.,0.,0.)]*count
        ids = [(i,999,0,0) for i in range(count)]
        subsets = [(4, list(range(252))), (7, list(range(252,count)))]
        packed = list(batches(subsets, ids, weights))
        self.assertEqual([len(p) for p,_,_ in packed], [255,3])
        self.assertEqual([(mat, [list(vertices)[i] for i in faces])
                          for _,vertices,rows in packed for mat,faces in rows],
                         [(4,list(range(252))), (7,[252,253,254]), (7,[255,256,257])])

    def test_joint_seam_position_only_and_transformed_normal(self):
        from doa3_neck import copy_joint_seams
        from model_format import Mesh
        from model_pose import translation

        original = Mesh(((0., 0., 0.),) * 2, ((0., 1., 0.),) * 2, (), (), ())
        source = Mesh(((1., 2., 3.),), ((1., 0., 0.),), (), (), ())
        end = 0xffffffff
        stream = struct.pack('<8I', 1, 0, end, 0, 32, end, end, end)
        seam = copy_joint_seams(original, [(1, 7, stream)], {7: source}, translation((3., 0., 2.)))
        self.assertEqual(seam.positions, ((4., 2., 1.),) * 2)
        self.assertEqual(seam.normals, ((0., 1., 0.), (1., 0., 0.)))
        self.assertEqual(original.positions[0], (0., 0., 0.))

    def test_companion_with_encoded_section_offsets(self):
        from doa3_neck import normalize_companion

        plain = struct.pack('<5I', 1, 20, 44, 72, 100) + bytes(128)
        self.assertIs(normalize_companion(plain), plain)
        encoded = struct.pack('<5I', 32 * 70 + 1, 20 ^ 70, 44 ^ 50, 72 ^ 35, 100 ^ 25)
        self.assertEqual(normalize_companion(encoded + plain[20:]), plain)

    def test_second_strip_skips_two_join_indices_and_preserves_normal_direction(self):
        model, _, _ = two_strip_model()
        mesh = read_object(model, 0)
        self.assertEqual(mesh.subsets, ((0, (0, 1, 2, 4, 3, 5)),))

    def test_zero_normals_confined_to_a_collapsed_triangle(self):
        model, _, _ = two_strip_model()
        vertex_base, = struct.unpack_from('<I', model, 8)
        for vertex in range(3):
            struct.pack_into('<6f', model, vertex_base + 32 * vertex, 2., 0., 0., 0., 0., 0.)
        mesh = read_object(model, 0)
        self.assertEqual(mesh.positions[:3], (mesh.positions[3],) * 3)
        self.assertEqual(mesh.normals[:3], (mesh.normals[3],) * 3)
        self.assertEqual(len(set(mesh.uvs[:3])), 3)
        # A distinct nonzero normal at the same position is ambiguous.
        struct.pack_into('<6f', model, vertex_base + 32 * 4, 2., 0., 0., 0., 1., 0.)
        with self.assertRaisesRegex(ValueError, "Ambiguous normal"):
            read_object(model, 0)
        struct.pack_into('<f', model, vertex_base, 1.)
        with self.assertRaisesRegex(ValueError, "visible triangle"):
            read_object(model, 0)

    def test_reflection_and_uv_materials_can_share_a_texture(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        from exporter import Document, add_materials
        from model_format import ReflectionTexture

        doc = Document()
        doc.json['materials'] = [None, None]
        texture = SimpleNamespace(width=2, height=1)
        payload = (0, texture, b'', None, None)
        pixels = bytes((0, 0, 0, 255, 255, 255, 255, 255))
        with patch('exporter.tr.texture_payloads', return_value=[payload]), patch(
                'exporter.tr.decode', return_value=pixels) as decode:
            add_materials(doc, 'test', b'', {ReflectionTexture(0): 0, 0: 1})
            reflection, textured = [m['pbrMetallicRoughness'] for m in doc.json['materials']]
            self.assertEqual(reflection['baseColorFactor'], [.5, .5, .5, 1.])
            self.assertEqual(textured['baseColorTexture']['index'], 0)
            self.assertEqual(len(doc.json['images']), 1)
            decode.return_value = pixels[:-1] + bytes([254])
            with self.assertRaisesRegex(ValueError, "translucent reflection"):
                add_materials(doc, 'test', b'', {ReflectionTexture(0): 0})

    def test_null_texture_uses_verified_diffuse_stage(self):
        from model_format import DiffuseMaterial

        model, _, mat = two_strip_model()
        struct.pack_into('<4I', model, mat + 27 * 4, 0x888, 0, 5, 0x400)
        white = (1., 1., 1., 1.)
        struct.pack_into('<4f', model, mat + 0x24, *white)
        self.assertEqual(read_object(model, 0).subsets, ((DiffuseMaterial(white), (0, 1, 2, 4, 3, 5)),))
        struct.pack_into('<f', model, mat + 0x24, .5)
        self.assertEqual(read_object(model, 0).subsets[0][0], DiffuseMaterial((.5, 1., 1., 1.)))
        struct.pack_into('<f', model, mat + 0x24, 1.5)
        with self.assertRaisesRegex(ValueError, "diffuse-only"):
            read_object(model, 0)
        struct.pack_into('<I', model, mat + 29 * 4, 3)
        with self.assertRaisesRegex(ValueError, "Missing base color"):
            read_object(model, 0)

    def test_empty_joint_bend_requires_exact_terminator(self):
        from doa3_neck import bend_vertices

        self.assertEqual(list(bend_vertices(None, bytes(160), bytes(4), False)), [])
        for frame_size, target_size in ((160, 8), (192, 4)):
            with self.subTest(frame_size=frame_size, target_size=target_size):
                with self.assertRaisesRegex(ValueError, "Unconsumed"):
                    list(bend_vertices(None, bytes(frame_size), bytes(target_size), False))

    def test_parity_connector_consumes_one_extra_repeated_index(self):
        model, index_offset, _ = two_strip_model(parity=True)
        self.assertEqual(read_object(model, 0).subsets, ((0, (0, 1, 2, 4, 3, 5)),))
        struct.pack_into('<H', model, index_offset+6, 1)
        with self.assertRaisesRegex(ValueError, "parity connector"):
            read_object(model, 0)

    def test_invalid_join_or_unhandled_material_fails(self):
        model, offset, _ = two_strip_model()
        struct.pack_into("<H", model, offset+8, 2)
        with self.assertRaisesRegex(ValueError, "connector"):
            read_object(model, 0)
        model, _, mat = two_strip_model()
        struct.pack_into("<I", model, mat+26*4, 3)
        with self.assertRaisesRegex(ValueError, "single base color"):
            read_object(model, 0)

    def test_loader_candidate_keeps_duplicate_pairs_and_ignores_special_names(self):
        base = {0: {"name": "kas00.xpr"}, 1: {"name": "kas00.cat"}}
        dvd = {24: base[0], 25: base[1], 26: {"name":"kasA0.xpr"}, 27: {"name":"kasA0.cat"}}
        result = kasumi_pairs({"doa2/datahdd2.afs":base, "doa2/datadvd.afs":dvd})
        self.assertEqual(list(result), [0])
        self.assertEqual([row["xpr"] for row in result[0]], [0,24])


class PersonalBankTest(unittest.TestCase):
    def test_brad_uses_his_own_bank_when_names_repeat(self):
        from types import SimpleNamespace
        from viewer_session import action_bank, personal_bank, personal_bank_entries
        entries = [SimpleNamespace(name=n, size=256) for n in
                   ("suiken.bin", "suiken.mot", "chin.bin", "suiken.mot")]
        self.assertEqual(personal_bank_entries(entries, ultimate=False), {personal_bank("brad"): 1})
        self.assertEqual(personal_bank_entries(entries, ultimate=True), {})
        entries.extend(SimpleNamespace(name=n, size=256) for n in ("leifang.bin", "leifan.mot"))
        self.assertEqual(entries[4].name, action_bank("leifan"))
        self.assertEqual(entries[5].name, personal_bank("leifan"))
        entries[1].size = 0
        self.assertEqual(personal_bank_entries(entries, ultimate=False), {"leifan.mot": 5})


class KasumiAssemblyTest(unittest.TestCase):
    def test_disc2_cloth_uses_particle_in_unspecified_triangle_source(self):
        from doa2u_hair_normals import SecondarySurface
        surface = SecondarySurface((1, 2, None), ((0, 1, 2, 0),), {9:(2, 1)},
                                   {1:(0., 0., 0.), 2:(1., 0., 0.)}, {})
        particles = ((8., 8., 8.), (9., 9., 9.), (0., 1., 0.))
        self.assertEqual(surface.normals({}, particles)[9], (0., 0., 1.))
        self.assertEqual(surface.normals({}, (*particles[:2], (0., 0., 1.)))[9], (0., -1., 0.))

    def test_cloth_on_one_mesh_rejects_cross_panel_normal_inputs(self):
        from types import SimpleNamespace
        from fighting_cloth import ClothMesh

        def panel(position, normal, source):
            return SimpleNamespace(parent=0, obj=1, world_count=1,
                                   binding=SimpleNamespace(targets={position}),
                                   surface=SimpleNamespace(sources=(source,)),
                                   representatives={position: position, normal: normal},
                                   rest_normals={normal: (0., 1., 0.)}, rest_positions={})

        first = panel(1, 2, 1)
        second = panel(3, 4, 3)
        self.assertEqual(set(ClothMesh([first, second]).representatives), {1, 2, 3, 4})
        second.surface.sources = (1,)
        for pieces in ([first, second], [second, first]):
            with self.assertRaisesRegex(ValueError, 'depend on each other'):
                ClothMesh(pieces)

    def test_shin_cloth_limits_angle_radius_and_descent_in_parent_space(self):
        from doa2u_skirt import ColumnLimit, column_angle

        record = bytearray(52)
        struct.pack_into('<Iffi2f', record, 0, 1, 0., 0., 0, 0., 1.)
        struct.pack_into('<3f', record, 0x20, 1., 1., -.25)
        limit = ColumnLimit(record, 0, 3)
        self.assertEqual(column_angle(-1, (1., 0., 0.)), 0)
        column = limit.column(-1, (1., 0., 0.))
        direction, height = limit.direction(column, (0., 0., 0.), (0., 0., 2.), .5)
        self.assertAlmostEqual(direction[0], 1., places=6)
        self.assertAlmostEqual(direction[2], 0., places=6)
        self.assertEqual((direction[1], height), (-.25, .25))

    def test_disc2_tapered_endpoint_and_inactive_contact(self):
        from doa2u_skirt import project_edge
        from fighting_hair import project_contact

        shape = (0., 0., 1., 2., -1., 1.)
        for z, expected in ((-1., 1.), (0., 1.5), (1., 2.)):
            point, hit = project_contact(7, shape, (.5, 0., z), ultimate=True)
            self.assertTrue(hit)
            self.assertAlmostEqual(point[0], expected)
            self.assertEqual(point[1:], (0., z))
        outside = (0., 0., 4.)
        self.assertEqual(project_contact(7, shape, outside, ultimate=True), (outside, False))
        a, b = (.5, 0., 0.), (-.5, 0., 0.)
        self.assertEqual(project_contact(8, shape, a, ultimate=True), (a, False))
        self.assertEqual(project_edge(8, shape, a, b), (a, b, False))

    def test_capsule_edges_preserve_reversed_cap_order(self):
        from doa2u_skirt import project_edge
        from doa3_cloth import project_capsule

        shape = (1., 0., 0., 1., .5, -.5)
        a, b = (.25, 0., 0.), (.25, 0., .25)
        u, v, hit = project_edge(2, shape, a, b)
        self.assertTrue(hit)
        for first, last in ((u, v), project_capsule(shape, a, b)):
            self.assertGreater(first[1], 0.)
            self.assertEqual(first[1], last[1])

    def test_disc3_normal_uses_preceding_cloth_particle_for_empty_source(self):
        from doa3_cloth import Disc3Surface
        surface = Disc3Surface((1, 2, None), ((0, 1, 2, 0),), {9:(2, 1)},
                               {1:(0., 0., 0.), 2:(1., 0., 0.)}, {})
        self.assertEqual(surface.normals({})[9], (0., 0., 0.))
        self.assertEqual(surface.normals({}, ((0.,0.,0.), (0.,0.,0.), (0.,1.,0.)))[9], (0., 0., 1.))

    def test_disc2_cloth_reads_previous_chest_frame_and_resets_to_mesh(self):
        from types import SimpleNamespace
        from doa2u_chest import Disc2Chest
        from doa2u_skirt import Disc2ClothAnchors

        cat = bytearray(128)
        struct.pack_into('<2I', cat, 8, 16, len(cat))
        struct.pack_into('<I', cat, 16 + 0x50, 96)
        struct.pack_into('<3I', cat, 16 + 96, 32, 0xffffffff, 0)
        model = bytearray(80)
        rest = (1., 2., 3.)
        struct.pack_into('<3f', model, 16 + 32, *rest)
        roots = [(0., 0., 0.)] * 3
        piece = SimpleNamespace(flags=8, roots=roots.copy(), particle_roots=roots,
                                stream=16, record_offset=0)
        chest = Disc2Chest.__new__(Disc2Chest)
        chest.obj = 2
        chest.shapes = {1: ((0., 0., 0.), (1., 0., 0.), (-1., 0., 0.))}
        chest.weight = lambda clip, tick: clip[tick]
        anchors = Disc2ClothAnchors({2: piece}, chest, model, cat)
        clip = (.75, -.5)
        for frame, expected in ((0, rest), (1, (.75, 0., 0.)), (2, (-.5, 0., 0.)), (0, rest)):
            anchors.update(clip, frame)
            self.assertEqual(roots, [expected, (0., 0., 0.), (0., 0., 0.)])

    def test_disc3_cloth_normal_reads_chest_after_lnk_before_cloth_positions(self):
        from types import SimpleNamespace
        from doa3_chest import Disc3Chest
        from doa3_cloth import Disc3Skirt, Disc3Surface
        from model_skeleton import identity

        chest = Disc3Chest.__new__(Disc3Chest)
        chest.shapes = {1: ((0., 0., 0.), (0., 0., 1.), (0., 0., -1.))}
        cloth = Disc3Skirt.__new__(Disc3Skirt)
        cloth.parent, cloth.initial, cloth.particle_normals = 0, False, False
        cloth.hem, cloth.history, cloth.rest_normals = [], [], {}
        rest = {1: (0., 0., 0.), 2: (1., 0., 0.), 3: (0., 1., 0.)}
        cloth.surface = Disc3Surface((1, 2, 3), ((0, 1, 2, 0),), {3: (0, 1)}, rest, {})
        cloth.binding = SimpleNamespace(positions=lambda points: {2: rest[2]})
        for weight in (1., -1., 0.):
            preceding = chest.surface_positions({1, 2}, weight)
            self.assertEqual(preceding, {1: (0., 0., weight)})
            positions, normals = cloth.vertices([identity()], preceding)
            self.assertEqual(positions, {2: rest[2]})
            self.assertEqual(normals, cloth.surface.normals(preceding | positions))
            self.assertEqual(normals == cloth.surface.normals(positions), weight == 0.)

    def test_disc3_cloth_keeps_direction_when_contact_table_is_absent(self):
        from doa3_cloth import Disc3Skirt
        from model_skeleton import f32, identity

        model, _, _ = two_strip_model()
        section = bytearray(160)
        section[:8] = bytes((1, 2, 0, 0, 0, 1, 1, 255))
        struct.pack_into('<10f', section, 12, .01, 0, 0, 0, .01, 0, 1, 0, 0, 1)
        struct.pack_into('<7I', section, 0x34, 0, 0, 96, 100, 116, 0, 0)
        struct.pack_into('<i', section, 96, -16384)
        struct.pack_into('<3f', section, 100, 1., 1., 0.)
        struct.pack_into('<I', section, 116, 0)
        section[121] = 255  # An explicitly present table with no contact shapes.
        length = f32(.01)
        for table, expected in ((0, length), (120, f32(1. + length) - 1.)):
            with self.subTest(table=table):
                struct.pack_into('<I', section, 0x48, table)
                cloth = Disc3Skirt(model, section, 0)
                cloth.step([identity()])
                self.assertEqual(cloth.history[0][0][1], (expected, 0., 0.))

    def test_disc3_cloth_axis_selects_the_radial_plane(self):
        from doa3_cloth import Disc3Skirt

        cloth = object.__new__(Disc3Skirt)
        cloth.radial_axis = 1
        bias = cloth.column_bias(-1, (0., 1., 0.), .25, .5)
        self.assertAlmostEqual(bias[0], 0., places=4)
        self.assertAlmostEqual(bias[1], .25, places=5)
        self.assertEqual(bias[2], -.5)
        cloth.radial_axis = 2
        bias = cloth.column_bias(-1, (0., 0., 1.), .25, .5)
        self.assertAlmostEqual(bias[2], .25, places=5)
        self.assertEqual(bias[1], -.5)

    def test_disc3_cloth_guides_follow_the_limb_and_preserve_the_angular_wrap(self):
        from doa3_cloth import Disc3ColumnLimit
        from model_skeleton import identity

        data = bytearray(52)
        struct.pack_into('<Iffi2f', data, 0, 2, 0., 0., 8192, .02, .2)
        struct.pack_into('<2B', data, 24, 3, 17)
        struct.pack_into('<3f', data, 32, .2, .4, -.03)
        limit = Disc3ColumnLimit(data, 0, [(0., 1., 0.)], [-1])
        self.assertEqual(limit.columns, [16383])
        worlds = [list(identity()) for _ in range(15)]
        worlds[3][12:15] = [1., 2., 3.]
        self.assertEqual(tuple(limit.guide_point(worlds, 3)), (1., 2., 3.))
        self.assertAlmostEqual(limit.guide_point(worlds, 17)[2], 3.2, places=6)
        self.assertEqual(limit.signed(32768), 32768)
        self.assertEqual(limit.signed(32769), -32767)

    def test_disc3_cloth_column_limits_reach_and_inner_radius_in_the_xy_plane(self):
        from doa3_cloth import Disc3ColumnLimit

        data = bytearray(52)
        struct.pack_into('<Iffi2f', data, 0, 2, 0., 0., 8192, .125, .5)
        struct.pack_into('<3f', data, 32, .25, .5, -.0625)
        limit = Disc3ColumnLimit(data, 0, [(1., 0., 0.)], [-1])
        heights = [0.]
        root, direction = limit.constrain(0, (0., 0., 0.), (.03125, 0., 0.), heights)
        self.assertEqual(root, (0., 0., 0.))
        self.assertEqual(direction, (.125, 0., -.0625))
        self.assertEqual(heights, [-.0625])

    def test_disc3_tapered_capsule_projects_points_and_cloth_edges(self):
        from doa3_cloth import project_tapered_capsule
        from fighting_hair import project_contact

        shape = (0., 0., 1., 2., -1., 1.)
        for z, radius in ((-1., 1.), (0., 1.5), (1., 2.)):
            a, b = (.5, 0., z), (.5, .25, z)
            expected = (radius, 0., z)
            self.assertEqual(project_contact(7, shape, a, ultimate=False), (expected, True))
            self.assertEqual(project_tapered_capsule(shape, a, b), (expected, (radius, .25, z)))

    def test_shared_cloth_normals_split_their_previous_skin_aliases(self):
        from types import SimpleNamespace
        from fighting_cloth import ClothMesh

        def piece(aliases, srcs, ultimate=False):
            return SimpleNamespace(obj=2, parent=2, world_count=3, ultimate=ultimate,
                                   representatives=aliases, rest_positions={}, rest_normals=dict.fromkeys(aliases),
                                   surface=SimpleNamespace(sources=srcs), binding=SimpleNamespace(targets=set()))

        first = piece({0: 0, 1: 0}, (2,))
        second = piece({1: 1, 3: 1}, (4,))
        self.assertEqual(ClothMesh([first, second]).representatives, {0: 0, 1: 1, 3: 3})
        second.binding.targets.add(1)
        with self.assertRaises(ValueError):
            ClothMesh([first, second])
        with self.assertRaises(ValueError):
            ClothMesh([first, piece({1: 1}, (), ultimate=True)])

    def test_open_strip_shares_only_the_matching_seam_vertex(self):
        from fighting_cloth import SkirtBinding

        section = bytearray(144)
        section[0] = 1
        section[5:7] = bytes((3, 2))
        struct.pack_into('<I', section, 8, 2)
        struct.pack_into('<I', section, 0x44, 96)
        struct.pack_into('<6I', section, 96, 0, 32, 64, 96, 0, 128)
        binding = SkirtBinding.read(section, 0, 5)
        points = [(float(i), 0., 0.) for i in range(6)]
        self.assertEqual(binding.positions(points)[0], points[4])
        struct.pack_into('<I', section, 112, 32)
        with self.assertRaises(ValueError):
            SkirtBinding.read(section, 0, 5)
        section[8] = 0
        struct.pack_into('<I', section, 112, 0)
        with self.assertRaises(ValueError):
            SkirtBinding.read(section, 0, 5)

    def test_doa3_x_capsule_keeps_second_coordinate_until_projection(self):
        from fighting_hair import project_contact
        from model_skeleton import f32

        capsule = tuple(map(f32, (0., .07, .17, .21, -.04, .04)))
        point = tuple(map(f32, (-.07, .013, .166)))
        projected, hit = project_contact(2, capsule, point, ultimate=False)
        self.assertTrue(hit)
        self.assertEqual(tuple(map(f32, projected)),
                         (-0.07378853857517242, -0.006826692260801792, 0.1781233251094818))

    def test_fighting_sphere_in_bone_space(self):
        from fighting_hair import project_contact

        sphere = (1., 2., 3., .5, 0., 0.)
        for ultimate in (False, True):
            with self.subTest(ultimate=ultimate):
                self.assertEqual(project_contact(3, sphere, (1., 2., 3.25), ultimate=ultimate),
                                 ((1., 2., 3.5), True))
                self.assertEqual(project_contact(3, sphere, (1., 2., 3.5), ultimate=ultimate),
                                 ((1., 2., 3.5), False))
                self.assertEqual(project_contact(3, sphere, sphere[:3], ultimate=ultimate),
                                 (sphere[:3], True))
                with self.assertRaises(ValueError):
                    project_contact(99, sphere, sphere[:3], ultimate=ultimate)

    def test_disc3_inner_capsule(self):
        from fighting_hair import project_contact

        capsule = (1., 0., 0., .5, -1., 1.)
        self.assertEqual(project_contact(6, capsule, (1., 0., 0.), ultimate=False),
                         ((.5, 0., 0.), True))
        self.assertEqual(project_contact(6, capsule, (0., 1.5, 0.), ultimate=False),
                         ((0., 1.5, 0.), False))
        with self.assertRaises(ValueError):
            project_contact(6, capsule, (1., 0., 0.), ultimate=True)

    def test_garment_box_nearest_face_and_boundary(self):
        from fighting_hair import project_contact

        box = (0., 2., -1., 1., -3., 2.)
        for ultimate in (False, True):
            for point, expected, hit in (((1., 0., 0.), (0., 0., 0.), True),
                                         ((1., 0., 1.75), (1., 0., 2.), True),
                                         ((1., -1., 0.), (1., -1., 0.), True),
                                         ((1., -1.5, 0.), (1., -1.5, 0.), False)):
                with self.subTest(ultimate=ultimate, point=point):
                    self.assertEqual(project_contact(0, box, point, ultimate=ultimate), (expected, hit))

    def test_rigid_and_eye_slots_come_from_companion(self):
        from doa3_object import upper_objects
        script = bytes((0xfe, *range(15), 0xfd, 20, 21, 0xf9))
        cat = struct.pack('<5I', 1, 20, 36+len(script), 0, 0) + struct.pack('<4I', 256, 1, 16, 0) + script
        self.assertEqual(upper_objects(cat), (0,1,20,21))
        with self.assertRaisesRegex(ValueError, "eye group"):
            upper_objects(cat.replace(bytes([0xfd]), bytes([0xfa])))

    def test_wrist_matrices_can_be_referenced_only_by_joints(self):
        from doa3_object import uses_wrist_matrices

        rigid = [(slot, slot) for slot in range(17)]
        self.assertFalse(uses_wrist_matrices(rigid, {(0, 2): None}))
        self.assertTrue(uses_wrist_matrices(rigid, {(5, 19): None}))
        self.assertTrue(uses_wrist_matrices(rigid + [(20, 25)], {}))

    def test_primary_section_with_tag_three_pointing_to_base(self):
        from doa3_object import rigid_draws

        script = bytes((0xfe, *range(15), 0xfd, 15, 16, 0xf9))
        section = struct.pack('<6I', 256, 1, 24, 3, 0, 0) + script
        cat = struct.pack('<5I', 1, 20, 20+len(section), 0, 0) + section
        self.assertEqual(rigid_draws(cat), list(enumerate(range(17))))

    def test_wrists_after_body_without_separate_eye_objects(self):
        from doa3_object import rigid_draws, upper_objects

        script = bytes((0xfe, *range(15), 0xfb, 8, 23, 0xf9))
        cat = struct.pack('<9I', 1, 20, 36+len(script), 0, 0, 256, 1, 16, 0) + script
        self.assertEqual(rigid_draws(cat), [*enumerate(range(15)), (19, 8), (20, 23)])
        self.assertEqual(upper_objects(cat), (0, 1))
        with self.assertRaisesRegex(ValueError, "forearm"):
            rigid_draws(cat[:-3] + bytes((0xfd, 23, 0xf9)))

    def test_neck_targets_and_handedness(self):
        from doa3_neck import neck_record, neutral_neck
        from model_format import Mesh
        axes = [0.] * 40
        for i in range(3):
            axes[8*i+i] = axes[8*i+4+i] = 1.
        frame = struct.pack('<40f8f', *axes, 1,2,3,1, 0,0,1,0)
        targets = struct.pack('<5I', 16, 0, 0xffffffff, 0xffffffff, 0)
        cat = (struct.pack('<5I', 1,20,20,20,20) + struct.pack('<4I4B', 8,0,20+len(frame),20, 25,1,0,1)
               + frame + targets)
        obj, values, stream = neck_record(cat)
        self.assertEqual(obj, 25)
        m = Mesh(((0.,0.,0.),(9.,9.,9.)), ((0.,0.,1.),)*2, (), (), ())
        result = neutral_neck(m, values, stream, (1.,2.,-2.))
        self.assertEqual(result.positions, ((0.,0.,-1.),(9.,9.,9.)))
        self.assertEqual(result.normals[0], (0.,0.,-1.))
        with self.assertRaisesRegex(ValueError, "vertex target"):
            neutral_neck(m, values, struct.pack('<5I',16,1,0xffffffff,0xffffffff,0), (0,0,0))

    def test_disc2_joint_repeats_write_in_stream_order(self):
        from doa3_neck import bend_joint
        from model_format import Mesh
        from model_pose import identity
        axes = [0.] * 40
        for i in range(3):
            axes[8*i+i] = axes[8*i+4+i] = 1.
        frames = struct.pack('<56f', *axes, 1,2,3,1, 0,0,1,0, 4,5,6,1, 0,1,0,0)
        targets = struct.pack('<7I', 16, 0, 0xffffffff, 0, 0xffffffff, 0xffffffff, 0)
        mesh = Mesh(((0,0,0),), ((0,0,1),), (), (), ())
        with self.assertRaisesRegex(ValueError, "vertex target"):
            bend_joint(mesh, frames, targets, identity())
        result = bend_joint(mesh, frames, targets, identity(), allow_overwrite=True)
        self.assertEqual(result.positions[0], (4.,5.,-6.))
        self.assertEqual(result.normals[0], (0.,1.,0.))

    def test_limb_uses_cat_orientation_and_body_axis_offsets(self):
        from doa3_neck import bind_matrices
        pairs = ((1,0),(0,2),(3,7),(8,0),(4,8),(7,6),(6,2),
                 (9,13),(14,0),(10,14),(13,12),(12,2))
        axes = [0.] * 40
        for i in range(3):
            axes[8*i+i] = axes[8*i+4+i] = 1.
        rows = {pair:(0,struct.pack('<40f', *axes),b'') for pair in pairs}
        axes[4:7], axes[20:23] = (0,0,-1), (1,0,0)
        rows[8,0] = 0, struct.pack('<40f', *axes), b''
        offsets = [(0,0,0)] * 17
        offsets[8], offsets[4] = (1,2,0), (3,0,0)
        worlds = bind_matrices(offsets, rows)
        self.assertEqual(worlds[4][12:15], [4.,2.,0.])
        self.assertEqual(worlds[4][8:11], [1.,0.,0.])
