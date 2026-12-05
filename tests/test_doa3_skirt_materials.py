import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from doa3_object import cull_skirt_backfaces, lined_skirt_mesh
from model_format import Mesh


class SkirtMaterialsTest(unittest.TestCase):
    def test_lining_uses_opposite_winding_across_uv_seams_and_different_diagonals(self):
        square = ((0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0))
        outside = (17, (0, 1, 2, 2, 3, 0))
        # The second lining triangle already faces inward.
        inside = (46, (4, 5, 7, 5, 7, 6))
        mesh = Mesh(square + square, (), (), (), (outside, inside))
        result = lined_skirt_mesh(mesh, 'lei03', 2)
        self.assertEqual(result.subsets, (outside, (46, (4, 7, 5, 5, 7, 6))))
        self.assertIs(lined_skirt_mesh(mesh, 'lei03', 1), mesh)
        self.assertIs(lined_skirt_mesh(mesh, 'lei04', 2), mesh)

    def test_culling_is_local_to_skirt_even_when_torso_shares_texture(self):
        sources = [{'doubleSided': True, 'texture': i} for i in (17, 18, 46)]
        doc = SimpleNamespace(json={
            'nodes': [{'name': 'lei03_obj_1', 'mesh': 0}, {'name': 'lei03_obj_2', 'mesh': 1}],
            'meshes': [{'primitives': [{'material': 0}]},
                       {'primitives': [{'material': 0}, {'material': 2}]}],
            'materials': list(sources),
        })
        cull_skirt_backfaces(doc, 'lei03', {17: 0, 18: 1, 46: 2})
        self.assertEqual(doc.json['materials'][:3], sources)
        self.assertEqual(doc.json['meshes'][0]['primitives'], [{'material': 0}])
        for primitive, texture in zip(doc.json['meshes'][1]['primitives'], (17, 46)):
            mat = doc.json['materials'][primitive['material']]
            self.assertEqual(mat, {'doubleSided': False, 'texture': texture})

    def test_ultimate_pelvis_and_doa3_pelvis_use_separate_material_sets(self):
        textures = (13, 15, 23, 19, 20, 48)
        materials = {texture: i for i, texture in enumerate(textures)}
        for ultimate, pelvis, exterior_and_lining in ((True, 1, textures[:3]), (False, 2, textures[3:])):
            doc = SimpleNamespace(json={
                'nodes': [{'name': f'lei00_obj_{obj}', 'mesh': obj} for obj in range(3)],
                'meshes': [{'primitives': [{'material': materials[t]} for t in textures]} for _ in range(3)],
                'materials': [{'doubleSided': True, 'texture': t} for t in textures],
            })
            cull_skirt_backfaces(doc, 'lei00', materials, ultimate=ultimate)
            for obj, mesh in enumerate(doc.json['meshes']):
                for primitive, t in zip(mesh['primitives'], textures):
                    result = doc.json['materials'][primitive['material']]
                    self.assertEqual(result['texture'], t)
                    self.assertEqual(result['doubleSided'], obj != pelvis or t not in exterior_and_lining)
