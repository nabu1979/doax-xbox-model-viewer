import struct
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from fighting_costumes import kasumi_pairs
from doa3_object import read_object


def two_strip_model():
    obj = 44
    words = 41
    index_offset = obj + 96 + words * 4 + 8
    indices = (0, 1, 2, 2, 3, 3, 4, 5)
    header = index_offset + 2 * len(indices)
    model = bytearray(header + 6 * 32)
    struct.pack_into("<4sII", model, 0, b"XPR0", len(model), header)
    struct.pack_into("<4sII", model, 20, b"MDL\0", 1, 1)
    struct.pack_into("<I4s", model, 40, obj, b"OBJ\0")
    struct.pack_into("<4I", model, obj+16, 6, header, len(indices), index_offset)
    mat = obj + 96
    struct.pack_into("<II", model, mat, 0x80000000, words)
    struct.pack_into("<I", model, mat+26*4, 1)
    struct.pack_into("<10I", model, mat+31*4, 2, 0, 96, 0, 1, 0, 96, 3, 1, 0)
    struct.pack_into("<II8H", model, index_offset-8, 0, 0x12345678, *indices)
    coords = [(0,0), (1,0), (0,1), (2,0), (2,1), (3,0)]
    for i, (x,y) in enumerate(coords):
        struct.pack_into("<8f", model, header+i*32, x,y,0, 0,0,1, x,y)
    return model, index_offset, mat


class FightingModelsTest(unittest.TestCase):
    def test_second_strip_skips_two_join_indices_and_preserves_normal_direction(self):
        model, _, _ = two_strip_model()
        mesh = read_object(model, 0)
        self.assertEqual(mesh.subsets, ((0, (0, 1, 2, 4, 3, 5)),))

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
