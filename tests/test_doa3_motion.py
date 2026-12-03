import struct
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "app/src/main/python")]
from doa3_motion import (FighterMotions, PersonalMotionBank, opening_motion, paired_tag_slots,
                         read_clip, scalar_track, sparse_directory, timed_action)


def key(value, duration=0, kind=0):
    return struct.pack('<HH', ((value >> 16) & 15) << 12 | duration << 2 | kind,
                       value & 0xffff)


def action_bank(first, second):
    base = 0x88
    start = base + 4098
    sections = [0] * 34
    sections[21] = base
    index = [start] + [start + 2 * len(first)] * 1023
    return (struct.pack('<34I1024IH', *sections, *index, 0xffff)
            + struct.pack(f'<{len(first) + len(second)}H', *first, *second))


class FightingMotionTest(unittest.TestCase):
    def test_disc2_limb_length_and_translation_round_like_retail(self):
        from doa2u_pose import limb_length, move
        from model_skeleton import identity
        self.assertEqual(limb_length((0., 0., 0.43700000643730164)), 0.437000036239624)
        basis = identity()
        basis[0] = basis[4] = basis[8] = 1.
        basis[12] = 1.
        # Each SSE addition rounds before the next one; translation is last.
        self.assertEqual(move(basis, (16777216., 1., -16777216.))[12], 1.)

    def test_disc2_rounds_interpolation_before_converting_a_rotation_to_integer_units(self):
        from doa2u_pose import motion_angle
        track = key(23741, 7, 1) + key(23832)
        self.assertEqual(motion_angle(scalar_track(track, ultimate=True)[0].sample(4)), 24816)
        self.assertEqual(motion_angle(scalar_track(track)[0].sample(4)), 24817)

    def test_all_four_interpolations_with_signed_values(self):
        # Move from -1 to +1 in four ticks. Compare with the midpoint of
        # each polynomial, including a signed 24-bit tangent at either end.
        cases = (
            (0, struct.pack('<HbbH', 100000 & 65535, 1, -2, -100000 & 65535), .1),
            (1, b'', 0.),
            (2, struct.pack('<h', -4096), -.5),
            (3, struct.pack('<hh', -16384, 16384), -.125),
        )
        for kind, extra, midpoint in cases:
            with self.subTest(kind=kind):
                segment, terminal = scalar_track(key(-10000, 4, kind) + extra + key(10000))
                self.assertAlmostEqual(segment.sample(2), midpoint)
                self.assertEqual((segment.sample(0), terminal.start, terminal.value), (-1, 4, 1))

    def test_personal_banks_with_different_directory_lengths(self):
        for slots in (1000, 1100):
            with self.subTest(slots=slots):
                first = (slots+1)*4
                starts = [first+4*i for i in range(44)]
                table = first+44*4
                bank = struct.pack(f'<{slots+1}I', *([table]*slots), 0) + key(10000)*44 + struct.pack('<44I', *starts)
                self.assertEqual(read_clip(bank, slots-1).sample(0), [1.]*44)
                with self.assertRaises(ValueError):
                    read_clip(bank, slots)

    def test_disc2_packed_pelvis_rotation_preserves_native_angle_units(self):
        from doa2u_pose import motion_angle
        scalar = key(0, 2, 1) + key(0)
        start = 8
        packed = start + 41 * len(scalar)
        rotations = [(65535, 32768, 0), (24681, 17, 39), (7, 19, 65000)]
        data = b''.join(struct.pack('<3H', *row) for row in rotations)
        starts = [start+i*len(scalar) for i in range(41)]
        starts[3:3] = [packed]*3
        def bank(data):
            table = packed+len(data)
            return struct.pack('<II', table, 0) + 41*scalar + data + struct.pack('<44I', *starts)
        valid = bank(data+b'\0\0')
        clip = read_clip(valid, 0, ultimate=True)
        for tick in (2, 0, 1):
            self.assertEqual(tuple(map(motion_angle, clip.sample(tick)[3:6])), rotations[tick])
        with self.assertRaisesRegex(ValueError, 'rotation span'):
            read_clip(bank(data[:-2]), 0, ultimate=True)
        with self.assertRaisesRegex(ValueError, 'scalar track table'):
            read_clip(valid, 0)

    def test_scalar_directory_aliases_stay_in_bounds(self):
        track = key(0, 2, 1) + key(10000)
        base = 4020
        starts = [base + i * len(track) for i in range(44)]
        table = base + 44 * len(track)
        bank = bytearray(struct.pack('<1004II', *([table] * 1004), 0) +
                         track * 44 + struct.pack('<44I', *starts))
        index = PersonalMotionBank(bank, ultimate=False)
        self.assertEqual(index.frame_counts, {slot: 3 for slot in (0, 1, 12, 60, 61)})
        self.assertIsNone(index.active_clip)
        self.assertIs(index[0], index[60])
        common = PersonalMotionBank(bank, ultimate=False, keep_aliases=())
        combined = FighterMotions(index, common)
        self.assertEqual(combined.frame_counts, {**index.frame_counts, 0x2000: 3})
        self.assertIs(combined[0x2000], common[0])
        self.assertIs(combined[0], index[0])
        with self.assertRaises(KeyError):
            combined[0x2001]
        with self.assertRaises(KeyError):
            FighterMotions(index)[0x2000]
        clip = read_clip(bank, 1003)
        self.assertEqual(clip.sample(1), [.5] * 44)
        self.assertEqual(clip.sample(2), [1.] * 44)
        with self.assertRaises(ValueError):
            clip.sample(3)
        struct.pack_into('<I', bank, table, starts[1])
        with self.assertRaisesRegex(ValueError, 'scalar track table'):
            read_clip(bank, 0)
        with self.assertRaises(ValueError):
            scalar_track(key(0, 4, 3) + b'\0\0')

    def test_personal_action_uses_its_opening_and_one_based_start(self):
        bank = action_bank((0, 11, 3), (0x6666, 0x7777, 0x1e, 77, 9, 1))
        self.assertEqual(opening_motion(bank, 0), (11, 2))
        self.assertEqual(opening_motion(bank, 1023), (9, 0))

    def test_sparse_partner_directory_can_be_read_without_partner_tracks(self):
        header = struct.pack('<6I', 665, 200, 660, 376, 0xffffffff, 0)
        self.assertEqual(sparse_directory(header, member_size=552), sparse_directory(header.ljust(552, b'\0')))
        for truncated, size in ((header, 551), (header[:-8], 552)):
            with self.assertRaises(ValueError):
                sparse_directory(truncated, member_size=size)

    def test_paired_actions_need_two_present_unambiguous_tag_starts(self):
        def with_rows(header_words, first, second):
            start = header_words*4
            directory = start + 16
            sections = [0]*header_words
            sections[0], sections[2], sections[21] = start, directory, directory
            records = directory + 4098
            index = [records] + [records+6]*1023
            return (struct.pack(f'<{header_words}I', *sections) + struct.pack('<H6xH6x', 0, 1)
                    + struct.pack('<1024IH6H', *index, 0xffff, 0, *first, 0, *second))
        actor = with_rows(33, (660, 1), (661, 2))
        partner = with_rows(34, (663, 1), (665, 1))
        def pairs(rows, opposite=(663, 665)):
            return paired_tag_slots(rows, actor, partner, {660, 661}, opposite)
        self.assertEqual(pairs([(0, 1), (1, 0), (55, 0)]), {660: 665})
        self.assertEqual(pairs([(0, 1)], opposite={663}), {})
        self.assertEqual(pairs([(0, 0), (0, 1)]), {})

    def test_chain_events_and_intermediate_wait_preserve_source_time(self):
        personal = SimpleNamespace(ultimate=False, frame_counts={5: 9, 7: 8})
        def decode(words):
            data = struct.pack(f'<{len(words)}H', *words)
            return timed_action(data, 0, len(data), personal)
        pick = [0, 5, 2, 2, 10, 1, 4]
        tail = [0, 7, 3, 1, 9, 15, 0xffff]
        self.assertEqual(decode(pick + [76, 0, 1, 15, 1, 7] + tail), ((5, 1, 5), (7, 2, 6)))
        for invalid in ([1, 3], [2, 9], [116, 1, 2], [0x6666], [1, 11]):
            self.assertIsNone(decode(pick + invalid + tail))
        self.assertIsNone(decode(pick + [76, 0, 1]))
        self.assertIsNone(decode(pick + tail[:-2] + [0xffff]))

    def test_action_end_distinguishes_held_motion_from_a_final_switch(self):
        from doa3_motion import action_chains
        personal = SimpleNamespace(ultimate=False, frame_counts={5: 9, 7: 8})
        common = (0, 5, 2, 2, 10, 1, 7, 0, 7, 3)
        bank = action_bank(common + (1, 9, 0xffff), common + (0xffff,))
        switches = set()
        self.assertEqual(action_chains(bank, personal, switches=switches),
                         {0: ((5, 1, 5), (7, 2, 6)), 1: ((5, 1, 5), (7, 2, 1))})
        self.assertEqual(switches, {1})
        for bad in [common[:-1] + (9, 0xffff), common + (0x4444, 0xffff), common]:
            with self.subTest(bad=bad):
                self.assertNotIn(0, action_chains(action_bank(bad, (0xffff,)), personal))

    def test_action_does_not_cross_into_next_record_or_substitute_common_motion(self):
        bank = action_bank((0x7777, 0, 3), (0, 0x2100, 1))
        with self.assertRaisesRegex(ValueError, 'Truncated'):
            opening_motion(bank, 0)
        with self.assertRaisesRegex(ValueError, 'common MOT'):
            opening_motion(bank, 1)
        self.assertEqual(opening_motion(bank, 1, include_common=True), (0x2100, 0))

    def test_posed_limbs_meet_at_both_ends(self):
        from doa3_motion import pose_matrices
        from model_skeleton import translate

        limbs = [(11,14,10,0,1), (5,8,4,0,0), (9,12,13,2,1), (3,6,7,2,0)]

        class TestRig:
            data = b''.join(bytes(row) for row in limbs) + bytes(
                channel for base in (12, 20, 28, 36) for channel in (base, base+3, base+6))

            def pos(self, address):
                return address - 0x2da7c4 if address < 0x2da884 else address - 0x2da884 + 20

        offsets = [(0., 0., 0.)] * 17
        pose = [0.] * 44
        for i, (end, _, lower, _, _) in enumerate(limbs):
            offsets[lower] = offsets[end] = (.3, 0., 0.)
            pose[12+8*i:15+8*i] = (.04, .05, .45)
        matrices = pose_matrices(TestRig(), offsets, pose)
        for end, upper, lower, _, _ in limbs:
            pairs = [(translate(matrices[upper], (0,0,.3))[12:15], matrices[lower][12:15]),
                     (translate(matrices[lower], (0,0,-.3))[12:15], matrices[end][12:15]),
                     (matrices[end][12:15], (.04, .05, .45))]
            for actual, expected in pairs:
                for a, b in zip(actual, expected):
                    # The shared float32 IK uses polynomial sine/cosine.
                    self.assertAlmostEqual(a, b, delta=1e-4)
