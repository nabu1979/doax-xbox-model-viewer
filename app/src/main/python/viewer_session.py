"""Open the selected Android file descriptor; retain only the current actor's resources."""
import json
from pathlib import Path

from afs_extract import read_entries
from disc import Disc
from playback import Playback


# Personal banks retain the original engine names, including bayman.mot for Leon.
PERSONAL_BANKS = {"ein": "karate", "leon": "bayman", "hitomi": "koryu",
                  "hayate": "ninja", "brad": "suiken", "christie": "gokei", "bayman": "sambo"}


# Selector 14 starts at 05 and has no 00 entry on the Japanese DOA3 disc.
DOA3_DEFAULT_OUTFITS = {"hitomi": 5}


# Personal MOT slot and zero-based frame used when a fighter is first selected.
# These are standing moments from the original animations on each supported disc.
STANDING_POSES = {
    "ayane": (650, 12), "bass": (65, 66), "bayman": (650, 12), "brad": (284, 18),
    "christie": (654, 12), "ein": (40, 18), "genfu": (600, 12), "hayate": (650, 12),
    "hika": (600, 12), "hitomi": (48, 144), "janlee": (48, 204), "kasumi": (650, 12),
    "leifan": (69, 192), "leon": (63, 264), "ryu": (616, 324), "tina": (602, 12),
    "zack": (41, 132),
}
DOA2U_STANDING_POSES = {
    **STANDING_POSES, "bass": (65, 12), "hitomi": (48, 150),
    "janlee": (48, 228), "leon": (63, 324), "zack": (41, 156),
}


# Disc 2 personal motions with a sampled pelvis rotation verified against the XBE.
DOA2U_PACKED_MOTIONS = {
    "kasumi": (105, 498), "ayane": (105, 456), "genfu": (493, 650, 801),
    "ryu": (650,), "janlee": (650,), "zack": (650,), "ein": (650,),
    "leifan": (650,), "leon": (650,), "hika": (650,), "hitomi": (902,),
}


# Verified Disc 2 wardrobe IDs, intersected with the original character menu.
DOA2U_OUTFITS = {
    "ayane": range(20),
    "bass": range(8),
    "bayman": (0, 1, 2, 3, 5, 6),
    "ein": range(7),
    "genfu": range(8),
    "hika": (*range(9), *range(10, 14)),
    "hitomi": (*range(12), 14, 15),
    "janlee": range(8),
    "kasumi": range(80),
    "leifan": range(47),
    "leon": range(7),
    "ryu": range(9),
    "tina": (*range(11), *range(12, 17)),
    "zack": range(8),
}


# Additional directly drawn costume objects, indexed by the model stem.
BODY_STRANDS = {
    False: {
        "aya03": (15, 31),
        "aya04": (15, 31),
        "bas00": (5,),
        "bas04": (3,),
        "gen00": (18, 19),
        "gen01": (29, 30, 4, 3, 6, 5, 12),
        "gen02": (18, 19),
        "hik03": (20, 38, 7, 2, 25),
        "kas00": (18, 19, 33, 34, 9, 10),
        "kas01": (18, 19, 33, 34, 9, 10),
        "kas02": (18, 19, 35, 36, 9, 10),
        "kas03": (20, 21, 37, 38, 11, 12, 10),
        "kas04": (18, 19, 33, 34, 9, 10),
        "kas05": (20, 21, 35, 36, 11, 12, 10),
        "kor09": (19,),
        "kte00": (4,),
        "kte02": (0,),
        "lei00": (12, 13, 32, 33, 17, 37),
        "lei01": (12, 13, 32, 33, 17, 37),
        "lei02": (12, 13, 32, 33, 17, 37),
        "lei03": (12, 13, 32, 33, 17, 37),
        "lei04": (11, 12, 30, 31),
        "lei06": (11, 12, 29, 30),
        "nin00": (21,),
        "nin02": (21,),
        "ryu00": (14, 26),
        "ryu01": (21,),
        "ryu02": (22,),
        "sam01": (35, 36),
        "sui00": (4, 5, 6, 7, 23, 24, 25, 26, 3),
        "sui01": (1, 0, 2, 5, 3, 6, 10),
        "sui02": (1, 0, 2, 5, 3, 6, 10),
        "sui03": (3,),
        "sui04": (3,),
        "tin03": (17, 33),
        "zac02": (1,),
        "zac03": (10, 25),
    },
    True: {
        "aya02": (1,),
        "aya06": (24, 25, 9, 10, 2),
        "aya16": (8, 22),
        "aya19": (0, 10, 25, 14, 29),
        "bas00": (3,),
        "bas01": (4,),
        "bas02": (14, 30),
        "bas03": (8, 9, 10, 11, 47, 48, 49, 50, 0, 1, 2, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76),
        "bay03": (11, 12, 30, 31, 16, 17, 35, 36),
        "ein02": (24, 9, 6),
        "ein03": (5,),
        "gen00": (17, 18),
        "gen01": (32, 33),
        "gen02": (68, 67, 69, 70),
        "gen04": (31, 32),
        "gen07": (36, 37, 38, 39, 0, 1, 2, 3),
        "hel02": (71, 72, 75, 76, 69, 70, 73, 74),
        "hel05": (9, 24),
        "hel06": (69, 70),
        "hel07": (9, 24),
        "hel10": (1, 2),
        "hel12": (2,),
        "jan04": (32,),
        "jan06": (11, 12, 30, 31, 16, 17, 35, 36),
        "jan07": (33,),
        "kas00": (25, 26, 37, 38, 17, 18),
        "kas01": (25, 26, 38, 39, 15, 16),
        "kas02": (16, 17, 32, 33),
        "kas03": (32, 33, 37, 38),
        "kas04": (32, 33),
        "kas05": (35, 36),
        "kas07": (13, 14),
        "kas18": (3, 5, 36),
        "kas20": (26, 27, 38, 39, 18, 19),
        "kas21": (26, 27, 39, 40, 16, 17),
        "kas22": (19, 20, 35, 36),
        "kas23": (33, 34, 38, 39),
        "kas24": (33, 34),
        "kas25": (36, 37),
        "kas27": (14, 15),
        "kas38": (3, 5, 36),
        "kas40": (26, 27, 38, 39, 18, 19),
        "kas41": (26, 27, 39, 40, 16, 17),
        "kas42": (19, 20, 35, 36),
        "kas43": (33, 34, 38, 39),
        "kas44": (33, 34),
        "kas45": (36, 37),
        "kas47": (14, 15),
        "kas60": (26, 27, 38, 39, 18, 19),
        "kas61": (26, 27, 39, 40, 16, 17),
        "kas62": (19, 20, 35, 36),
        "kas63": (33, 34, 38, 39),
        "kas64": (33, 34),
        "kas65": (36, 37),
        "kas67": (14, 15),
        "kor07": (15, 29),
        "kor09": (14, 15, 29, 30, 2, 3, 4, 5),
        "kor10": (3, 4, 5, 6),
        "kor11": (2, 3, 4, 5),
        "lei00": (24, 25, 8, 9, 13, 29),
        "lei01": (24, 25, 8, 9, 13, 29),
        "lei03": (23, 24, 8, 9),
        "lei05": (28, 29),
        "lei06": (0, 1),
        "lei07": (8, 9, 15, 16, 25, 26, 32, 33),
        "lei10": (28, 29),
        "lei13": (8, 9, 23, 24),
        "lei17": (24, 25, 8, 9, 13, 29),
        "lei18": (24, 25, 8, 9, 13, 29),
        "lei19": (24, 25, 8, 9, 13, 29),
        "lei20": (24, 25, 8, 9, 13, 29),
        "lei21": (24, 25, 8, 9, 13, 29),
        "lei23": (23, 24, 8, 9),
        "lei25": (28, 29),
        "lei26": (0, 1),
        "lei27": (8, 9, 15, 16, 25, 26, 32, 33),
        "lei30": (28, 29),
        "lei33": (8, 9, 23, 24),
        "lei37": (24, 25, 8, 9, 13, 29),
        "lei38": (24, 25, 8, 9, 13, 29),
        "lei39": (24, 25, 8, 9, 13, 29),
        "lei43": (23, 24, 8, 9),
        "lei45": (28, 29),
        "lei46": (0, 1),
        "lei50": (28, 29),
        "lei65": (28, 29),
        "lei66": (0, 1),
        "lei70": (28, 29),
        "tin01": (21, 7),
        "tin06": (0,),
        "tin07": (0, 1, 2, 3, 4, 5, 6, 7),
        "tin08": (24, 25),
        "tin10": (24, 25),
        "tin12": (13, 27),
        "tin13": (32,),
        "tin14": (3, 4, 6, 7, 19, 33),
        "zac02": (1,),
        "zac03": (9, 10, 26, 27, 14, 15, 31, 32),
        "zac06": (1,),
    },
}


# Garment chains that update vertices inside an existing (bone, object) draw.
BODY_MESH_STRANDS = {
    False: {
        "aya00": ((0, 1),),
        "aya01": ((0, 1),),
        "aya02": ((0, 1),),
        "gok00": ((2, 3),),
        "gok01": ((0, 0),),
        "gok02": ((0, 0),),
        "gok03": ((0, 0),),
        "gok04": ((0, 0),),
        "hik00": ((0, 2),),
        "hik01": ((0, 1),),
        "hik02": ((0, 1),),
        "kas00": ((2, 6), (4, 16), (10, 31), (7, 23), (13, 38)),
        "kas01": ((2, 6), (4, 16), (10, 31), (7, 23), (13, 38)),
        "kas02": ((2, 6), (4, 16), (10, 33), (7, 23), (13, 40)),
        "kas03": ((2, 6), (4, 18), (10, 35), (7, 25), (13, 42)),
        "kas04": ((2, 6), (4, 16), (10, 31), (7, 23), (13, 38)),
        "kas05": ((2, 6), (4, 18), (10, 33), (7, 25), (13, 40)),
        "kas11": ((0, 1),),
        "kas12": ((0, 1),),
        "kas13": ((0, 1),),
        "kas14": ((0, 1),),
        "kas15": ((0, 1),),
        "kas16": ((0, 1),),
        "kor02": ((2, 3),),
        "kor09": ((0, 1),),
        "kor10": ((0, 1),),
        "kte00": ((2, 3),),
        "kte01": ((2, 3),),
        "lei04": ((7, 16), (13, 35)),
        "lei06": ((7, 16), (13, 34)),
        "nin00": ((2, 6),),
        "nin01": ((2, 6), (3, 11), (9, 27)),
        "ryu01": ((2, 2),),
        "ryu02": ((2, 3),),
        "sam00": ((0, 0),),
        "sam03": ((3, 7), (9, 22)),
        "sui00": ((2, 2),),
        "tin00": ((4, 9), (10, 23), (2, 3)),
        "tin01": ((2, 3),),
        "tin02": ((2, 3),),
        "tin03": ((0, 0),),
    },
    True: {
        "aya00": ((0, 0),),
        "aya01": ((0, 0),),
        "aya02": ((2, 2),),
        "aya06": ((13, 29), (7, 14)),
        "aya09": ((13, 24),),
        "aya10": ((2, 1),),
        "aya12": ((2, 1),),
        "aya16": ((7, 12), (13, 26), (0, 0)),
        "bay00": ((0, 0),),
        "bay02": ((0, 0),),
        "bay05": ((3, 7), (9, 22)),
        "ein04": ((2, 5),),
        "jan06": ((2, 2),),
        "kas00": ((2, 4),),
        "kas01": ((2, 4),),
        "kas07": ((0, 11),),
        "kas13": ((2, 4),),
        "kas15": ((0, 10), (8, 19), (14, 29), (3, 15), (9, 25)),
        "kas17": ((0, 11), (7, 18), (13, 28)),
        "kas18": ((7, 19), (13, 33)),
        "kas20": ((2, 5),),
        "kas21": ((2, 5),),
        "kas27": ((0, 12),),
        "kas33": ((2, 6),),
        "kas35": ((0, 11), (8, 20), (14, 30), (3, 16), (9, 26)),
        "kas37": ((0, 12), (7, 19), (13, 29)),
        "kas38": ((7, 19), (13, 33)),
        "kas40": ((2, 5),),
        "kas41": ((2, 5),),
        "kas47": ((0, 12),),
        "kas53": ((2, 6),),
        "kas55": ((0, 11), (8, 20), (14, 30), (3, 16), (9, 26)),
        "kas57": ((0, 12), (7, 19), (13, 29)),
        "kas60": ((2, 5),),
        "kas61": ((2, 5),),
        "kas67": ((0, 12),),
        "kas73": ((2, 6),),
        "kas75": ((0, 11), (8, 20), (14, 30), (3, 16), (9, 26)),
        "kas77": ((0, 12), (7, 19), (13, 29)),
        "kor02": ((2, 3),),
        "kor03": ((0, 2),),
        "kor04": ((0, 2),),
        "kor08": ((3, 7), (9, 20)),
        "kor09": ((2, 7), (0, 6)),
        "kor10": ((3, 11), (9, 24), (0, 2)),
        "kor11": ((0, 6),),
        "kor14": ((3, 7), (9, 20)),
        "kor15": ((3, 7), (9, 20)),
        "lei15": ((3, 5), (9, 18)),
        "lei35": ((3, 4), (9, 17)),
        "ryu02": ((0, 3),),
        "ryu03": ((0, 3),),
        "ryu06": ((0, 0),),
        "tin00": ((4, 8), (10, 21), (2, 3)),
        "tin02": ((2, 3),),
        "tin03": ((2, 5),),
        "tin13": ((2, 5),),
        "tin14": ((0, 2), (2, 5)),
    },
}


# CAT models with per-vertex hair updates checked against the original program.
DOA2U_HAIR_MODELS = {
    "ayane": (*range(18), 19),
    "bass": (1, 6, 7),
    "ein": range(7),
    "genfu": range(8),
    "hika": (*range(9), *range(10, 14)),
    "hitomi": (*range(12), 14, 15),
    "janlee": (2,),
    "leifan": range(47),
    "leon": (0, 1, 5),
    "ryu": (0, 1, 4, 5),
    "tina": (*range(11), *range(12, 17)),
    "zack": (1, 2, 5, 6),
}
DOA3_HAIR_MODELS = {
    "ayane": range(5),
    "bass": (0,),
    "brad": range(5),
    "christie": range(5),
    "ein": (0, 1, 2),
    "genfu": (*range(4),),
    "hayate": (*range(4),),
    "hika": (*range(4),),
    "hitomi": (2, 4, 5, 9, 10, 11),
    "leifan": range(7),
    "ryu": (*range(4),),
    "tina": (*range(4),),
    "zack": (1, 2),
}


def disc2_hairstyles(fighter, variants, available):
    """Group registered model IDs by the game's costume menu row."""
    if fighter not in ("kasumi", "leifan"):
        return []
    rows = {}
    for v in variants:
        rows.setdefault(v["row"], []).append(v["costume"])
    result = []
    for models in rows.values():
        styles = []
        for model in dict.fromkeys(models):
            if model not in available:
                continue
            if fighter == "kasumi":
                label = ("髪を下ろす", "ポニーテール", "低いひとつ結び", "三つ編み")[model//20]
                if model in (18, 38):
                    label = "三つ編み" if model == 18 else "低いひとつ結び"
            elif model in (5, 6, 10):
                label = "お団子・髪飾り"
            elif model in (3, 44, 45, 46):
                label = "お団子"
            elif model in (23, 25, 26, 30) or model < 20:
                label = "左右の編み込み"
            else:
                label = "髪を下ろす"
            styles.append((model, label))
        if styles:
            result.append((models[0], styles))
    return result


def disc3_hairstyles(fighter, variants, available):
    """Only Kasumi's Japan 3.1 columns select hair. Other rows include different garments and colors."""
    if fighter != "kasumi":
        return []
    labels = ("ポニーテール", "三つ編み", "髪を下ろす")
    rows = {}
    for variant in variants:
        model = variant["costume"]
        if model in available:
            rows.setdefault(variant["row"], []).append((model, labels[variant["column"]]))
    return list(rows.items())


def personal_bank(fighter):
    return PERSONAL_BANKS.get(fighter, fighter) + ".mot"


def action_bank(fighter):
    # Both fighting discs spell Lei Fang's action and motion filenames differently.
    stem = "leifang" if fighter == "leifan" else PERSONAL_BANKS.get(fighter, fighter)
    return stem + ".bin"


def personal_bank_entries(entries, *, ultimate):
    by_name = {}
    for i, entry in enumerate(entries):
        name = entry.name.lower()
        if name.endswith(".mot"):
            by_name.setdefault(name, []).append(i)
    banks = {}
    for name, matches in by_name.items():
        if len(matches) > 1 and not ultimate:
            # Both suiken.bin and chin.bin have a bank named suiken.mot.
            matches = [i for i in matches if i and entries[i-1].name.lower() == name[:-4]+".bin"]
        if len(matches) == 1 and entries[matches[0]].size >= 176:
            banks[name] = matches[0]
    return banks


def open_session(fd, character, outfit, fighting_outfit=-1, fighter="kasumi"):
    disc = Disc(fd)
    if b'doa2.xbe' in disc.root:
        executable = b'doa2.xbe'
        edition = 'DOA2 Ultimate Disc 2'
    elif b'loadfile.afs' in disc.root:
        executable = b'default.xbe'
        edition = 'DOA3 Japan 3.1'
    else:
        return Playback(fd, character, outfit)
    from inspect_title import EDITIONS
    if EDITIONS.get(disc.identity(executable)['sha256']) != edition:
        raise ValueError("この版の対戦タイトルにはまだ対応していません。")
    return FightingPose(disc, executable, edition, fighting_outfit, fighter)


DOA2U_CHEST_MODELS = (
    'aya00', 'aya01', 'aya02', 'aya03', 'aya04', 'aya05', 'aya06', 'aya07', 'aya08', 'aya09',
    'aya10', 'aya11', 'aya12', 'aya13', 'aya14', 'aya15', 'aya16', 'aya17', 'aya18', 'aya19',
    'hel00', 'hel01', 'hel02', 'hel03', 'hel04', 'hel05', 'hel06', 'hel07', 'hel08', 'hel10',
    'hel11', 'hel12', 'hel13',
    'kas00', 'kas01', 'kas02', 'kas03', 'kas04', 'kas05', 'kas06', 'kas07', 'kas08', 'kas09',
    'kas10', 'kas11', 'kas12', 'kas13', 'kas14', 'kas15', 'kas16', 'kas17', 'kas18', 'kas19',
    'kas20', 'kas21', 'kas22', 'kas23', 'kas24', 'kas25', 'kas26', 'kas27', 'kas28', 'kas29',
    'kas30', 'kas31', 'kas33', 'kas34', 'kas35', 'kas36', 'kas37', 'kas38', 'kas39', 'kas40',
    'kas41', 'kas42', 'kas43', 'kas44', 'kas45', 'kas46', 'kas47', 'kas48', 'kas49', 'kas50',
    'kas51', 'kas52', 'kas53', 'kas54', 'kas55', 'kas56', 'kas57', 'kas59', 'kas60', 'kas61',
    'kas62', 'kas63', 'kas64', 'kas65', 'kas66', 'kas67', 'kas68', 'kas69', 'kas70', 'kas71',
    'kas72', 'kas73', 'kas74', 'kas75', 'kas76', 'kas77', 'kas79',
    'kor00', 'kor01', 'kor02', 'kor03', 'kor04', 'kor05', 'kor06', 'kor07', 'kor08', 'kor09',
    'kor10', 'kor11', 'kor14', 'kor15',
    'lei00', 'lei01', 'lei02', 'lei03', 'lei04', 'lei05', 'lei06', 'lei07', 'lei08', 'lei09',
    'lei10', 'lei11', 'lei12', 'lei13', 'lei14', 'lei15', 'lei16', 'lei17', 'lei18', 'lei19',
    'lei20', 'lei21', 'lei22', 'lei23', 'lei24', 'lei25', 'lei26', 'lei27', 'lei28', 'lei29',
    'lei30', 'lei31', 'lei32', 'lei33', 'lei34', 'lei35', 'lei36', 'lei37', 'lei38', 'lei39',
    'lei43', 'lei45', 'lei46', 'lei50', 'lei65', 'lei66', 'lei70',
    'tin00', 'tin01', 'tin02', 'tin03', 'tin04', 'tin05', 'tin06', 'tin07', 'tin08', 'tin09',
    'tin10', 'tin12', 'tin13', 'tin14', 'tin15', 'tin16',
)


DOA3_CHEST_MODELS = (
    'aya00', 'aya01', 'aya02', 'aya03', 'aya04',
    'gok00', 'gok01', 'gok02', 'gok03', 'gok04',
    'hik00', 'hik01', 'hik02', 'hik03',
    'kas00', 'kas01', 'kas02', 'kas03', 'kas04', 'kas05', 'kas06', 'kas07', 'kas08', 'kas11',
    'kas12', 'kas13', 'kas14', 'kas15', 'kas16',
    'kor02', 'kor04', 'kor05', 'kor09', 'kor10', 'kor11',
    'lei00', 'lei01', 'lei02', 'lei03', 'lei04', 'lei05', 'lei06',
    'tin00', 'tin01', 'tin02', 'tin03',
)


class FightingPose:
    """Keep one fighter and costume loaded for playback and frozen-pose export."""
    def __init__(self, disc, executable, edition, fighting_outfit=-1, fighter="kasumi"):
        from doa2u_head import restore_member
        from doa3_motion import FighterMotions, PersonalMotionBank, paired_action_rows, paired_tag_slots, sparse_directory, tag_member
        from fighting_costumes import wardrobe
        from inspect_title import ArchiveView
        from rig import Rig

        self.edition = edition
        self.hair_groups = []
        self.ultimate = executable == b'doa2.xbe'
        supported = {
            "kasumi": (5, "kas", "かすみ"), "ayane": (13, "aya", "あやね"),
            "ryu": (4, "ryu", "リュウ・ハヤブサ"), "zack": (0, "zac", "ザック"),
            "janlee": (2, "jan", "ジャン・リー"), "genfu": (6, "gen", "ゲン・フー"),
            "bass": (9, "bas", "バース"), "leifan": (12, "lei", "レイファン"),
        }
        supported["ein"] = (3, "ein" if self.ultimate else "kte", "アイン")
        supported["leon"] = (8, "leo" if self.ultimate else "bay", "レオン")
        supported.update(tina=(1, "tin", "ティナ"), hika=(7, "hel" if self.ultimate else "hik", "エレナ"))
        supported["bayman"] = (24, "bay" if self.ultimate else "sam", "バイマン")
        supported["hitomi"] = (21 if self.ultimate else 14, "kor", "ヒトミ")
        if not self.ultimate:
            supported["hayate"] = (11, "nin", "ハヤテ")
            supported.update(brad=(19, "sui", "ブラッド・ウォン"), christie=(20, "gok", "クリスティ"))
        self.select, prefix, _ = supported[fighter]
        self.fighter = fighter

        self.rig = Rig(disc.read(*disc.root[executable]))
        paths = {name: (offset, size) for name, offset, size in disc.files()}
        def archive(path):
            offset, size = paths[path]
            return offset, read_entries(ArchiveView(disc, offset, size))
        def read(archive, idx, name, limit=None):
            base, entries = archive
            if not 0 <= idx < len(entries) or entries[idx].name.lower() != name or not entries[idx].size:
                raise ValueError(f"ISOに必要な資産がありません ({name})")
            item = entries[idx]
            return disc.read(base + item.offset, item.size if limit is None else min(limit, item.size))
        if fighting_outfit == -1:
            fighting_outfit = 0 if self.ultimate else DOA3_DEFAULT_OUTFITS.get(fighter, 0)
        if self.ultimate:
            dvd = archive(b'doa2/datadvd.afs')
            hdd = archive(b'doa2/datahdd2.afs')
            archives = {'doa2/datadvd.afs':dvd, 'doa2/datahdd2.afs':hdd}
            mot_archive = archive(b'doa2/datahdd.afs')
            names = {path:{i:{'name':e.name} for i,e in enumerate(data[1])} for path,data in archives.items()}
            actor, = wardrobe(self.rig, names, edition, only_select=self.select)
            base_stems = {key: stem + '00' for key, (_, stem, _) in supported.items()}
            choices = {}
            for variant in actor['variants']:
                idx = variant['costume']
                if idx not in DOA2U_OUTFITS[fighter] or idx in choices:
                    continue
                path, xpr, cat = variant['archive'], variant['xpr'], variant['cat']
                entries = archives[path][1]
                if max(xpr, cat) >= len(entries):
                    continue
                if fighter == 'kasumi' and idx == 0 and (entries[xpr].size < 40 or entries[cat].size < 20):
                    # Earlier partial test discs keep only the byte-identical DVD copy of kas00.
                    path, xpr, cat = 'doa2/datadvd.afs', 24, 25
                    entries = archives[path][1]
                    if cat >= len(entries):
                        continue
                model, companion = entries[xpr], entries[cat]
                name = model.name.lower()
                if (model.size >= 40 and companion.size >= 20 and name.startswith(prefix)
                        and name.endswith('.xpr') and companion.name.lower() == name[:-4]+'.cat'):
                    choices[idx] = dict(archive=path, xpr=xpr, cat=cat, stem=name[:-4])
            self.hair_groups = disc2_hairstyles(fighter, actor['variants'], choices)
            self.outfits = [(i, '初期衣装' if i == 0 else f'衣装{i:02d}') for i in sorted(choices)]
            if fighting_outfit not in choices:
                raise ValueError("この衣装はまだ表示できません。")
            chosen = choices[fighting_outfit]
            self.outfit = fighting_outfit
            self.stem = chosen['stem']
            archive_data = archives[chosen['archive']]
            self.model = restore_member(read(archive_data, chosen['xpr'], self.stem+'.xpr'), companion=False)
            self.cat = restore_member(read(archive_data, chosen['cat'], self.stem+'.cat'), companion=True)
        else:
            from doa3_object import KASUMI_BODY_COSTUMES
            from doa3_neck import normalize_companion
            dvd = archive(b'loadfile.afs')
            members = {i: {'name': item.name} for i, item in enumerate(dvd[1])}
            catalog = {a['select']: a for a in wardrobe(self.rig, {'loadfile.afs': members}, edition)}
            actor = catalog[self.select]
            base_stems = {key: v['stem'].lower() for key, (select, _, _) in supported.items()
                          for v in catalog[select]['variants'] if v['costume'] == DOA3_DEFAULT_OUTFITS.get(key, 0)}
            choices = {v['costume']: v for v in actor['variants']}
            allowed = KASUMI_BODY_COSTUMES if fighter == "kasumi" else choices
            self.outfits = [(i, '初期衣装' if i == 0 else f'衣装{i:02d}') for i, v in choices.items()
                           if i in allowed and dvd[1][v['xpr']].size >= 40
                           and dvd[1][v['cat']].size >= 20]
            available = dict(self.outfits)
            self.hair_groups = disc3_hairstyles(fighter, actor['variants'], available)
            if fighting_outfit not in available:
                raise ValueError("この衣装はまだ表示できません。")
            chosen = choices[fighting_outfit]
            self.outfit = chosen['costume']
            self.stem = chosen['stem'].lower()
            self.model = read(dvd, chosen['xpr'], self.stem + '.xpr')
            self.cat = normalize_companion(read(dvd, chosen['cat'], self.stem + '.cat'))
            archives = {'loadfile.afs': dvd}
            mot_archive = dvd
        hair_models = DOA2U_HAIR_MODELS if self.ultimate else DOA3_HAIR_MODELS
        self.body_strands = (BODY_STRANDS[self.ultimate].get(self.stem, ())
                             + BODY_MESH_STRANDS[self.ultimate].get(self.stem, ()))
        self.has_hair = bool(self.body_strands) or fighter == 'kasumi' or self.outfit in hair_models.get(fighter, ())
        banks = personal_bank_entries(mot_archive[1], ultimate=self.ultimate)
        pairs = {a.name.lower()[:-4] for _,entries in archives.values() for a,b in zip(entries, entries[1:])
                 if a.size >= 40 and b.size >= 20 and a.name.lower().endswith('.xpr')
                 and b.name.lower() == a.name.lower()[:-4]+'.cat'}
        self.characters = [(key, label) for key, (_, stem, label) in supported.items()
                           if base_stems.get(key) in pairs and personal_bank(key) in banks]
        filename = personal_bank(fighter)
        if filename not in banks:
            raise ValueError(f"ISOに必要な資産がありません ({filename})")
        bank = read(mot_archive, banks[filename], filename)
        personal = PersonalMotionBank(bank, self.ultimate)
        common = None
        if 'comon.mot' in banks:
            data = read(mot_archive, banks['comon.mot'], 'comon.mot')
            common = PersonalMotionBank(data, self.ultimate, keep_aliases=())
        def read_actions(who):
            index = banks.get(personal_bank(who), 0) - 1
            if index < 0:
                return None
            entry = mot_archive[1][index]
            name = action_bank(who)
            if entry.name.lower() == name and entry.size >= 0x88:
                return read(mot_archive, index, name)
            return None

        actions = read_actions(fighter)
        tags = {}
        self.tag_partners = {}
        self.paired_tags = {}
        for other_name, (partner, _, label) in supported.items():
            member = tag_member(self.rig, self.select, partner, self.ultimate)
            if member is None or member >= len(mot_archive[1]):
                continue
            entry = mot_archive[1][member]
            if entry.size < 192:  # A slot, terminator and 44-track table need at least 192 bytes.
                continue
            name = entry.name.lower()
            if not name.startswith('t_') or not name.endswith('.mot'):
                raise ValueError("タッグモーションの参照先が一致しません。")
            tags[partner] = PersonalMotionBank(read(mot_archive, member, name), self.ultimate, sparse=True)
            self.tag_partners[partner] = label
            rows = paired_action_rows(self.rig, self.select, partner, self.ultimate) if actions else ()
            if not rows:
                continue
            opposite = tag_member(self.rig, partner, self.select, self.ultimate)
            if opposite is None or opposite >= len(mot_archive[1]):
                continue
            reverse = mot_archive[1][opposite]
            reverse_name = reverse.name.lower()
            if reverse.size < 192 or not (reverse_name.startswith('t_') and reverse_name.endswith('.mot')):
                continue
            other_actions = read_actions(other_name)
            if other_actions is not None:
                # Only the opposite MOT's original slot directory is needed for the label.
                header = read(mot_archive, opposite, reverse_name, (1024 + 1)*8)
                opposite_slots, _ = sparse_directory(header, member_size=reverse.size)
                paired = paired_tag_slots(rows, actions, other_actions, tags[partner].tables, opposite_slots)
                for slot, other_slot in paired.items():
                    key = FighterMotions.TAG_BASE + partner*FighterMotions.TAG_SLOTS + slot
                    self.paired_tags[key] = other_slot
        self.chest = None
        if self.ultimate and self.stem in DOA2U_CHEST_MODELS:
            from doa2u_chest import Disc2Chest
            self.chest = Disc2Chest(self.model, self.cat, self.rig, self.select)
        elif not self.ultimate and self.stem in DOA3_CHEST_MODELS:
            from doa3_chest import Disc3Chest
            from doa3_object import read_object
            self.chest = Disc3Chest(self.model, self.cat, self.rig, self.select)
            self.chest_rest_mesh = read_object(self.model, self.chest.obj, base_color_only=True)
        self.clips = FighterMotions(personal, common, actions, tags)
        self.frozen = self.frame_key = None
        self.skin = None

    def info(self):
        poses = DOA2U_STANDING_POSES if self.ultimate else STANDING_POSES
        slot, tick = poses[self.fighter]
        if tick >= self.clips.frame_counts.get(slot, 0):
            slot, tick = 0, 0
        return json.dumps(dict(edition=self.edition, characters=self.characters, character=self.fighter, clips=list(self.clips.frame_counts.items()),
                               commonMotionBase=self.clips.COMMON_BASE, actionMotionBase=self.clips.ACTION_BASE,
                               actionSwitches=sorted(self.clips.switches),
                               tagMotionBase=self.clips.TAG_BASE, tagSlots=self.clips.TAG_SLOTS, tagPartners=self.tag_partners, pairedTags=self.paired_tags,
                               slot=slot, tick=tick, joints=len(self.skin.bones) if self.skin else 0, outfit=self.outfit, outfits=self.outfits, hairGroups=self.hair_groups))

    def live_preview(self, slot, tick):
        from fighting_playback import FightingSkin
        self.skin = FightingSkin(self)
        return self.skin.preview(slot, tick)

    def frame(self, slot, tick):
        return self.skin.frame(slot, tick)

    def preview(self, slot, tick):
        from doa2u_head import posed_body_glb
        from doa3_object import body_glb
        from doa3_cloth import Disc3Skirt
        from doa3_motion import pose_matrices
        from fighting_hair import sample_hair_pose, upper_offsets

        clip = self.clips[slot]
        if self.ultimate:
            blob = posed_body_glb(self.model, self.cat, self.rig, clip, tick, hair=self.has_hair,
                                  stem=self.stem, select=self.select, body_objects=self.body_strands, chest=self.chest)
        else:
            model = self.chest.bake(self.model, self.chest.weight(clip, tick)) if self.chest else self.model
            pose = clip.sample(tick)
            hair_normals = {}
            hair, matrices = (sample_hair_pose(self.model, self.cat, self.rig, clip, tick, ultimate=False,
                                               all_objects=True, select=self.select, normals_out=hair_normals, body_objects=self.body_strands) if self.has_hair else (None, None))
            cloths = Disc3Skirt.for_actor(model, self.cat, self.stem)
            surfaces = {}
            if cloths:
                offsets = upper_offsets(False, self.rig, 17, self.select)
                for frame in range(tick+1):
                    worlds = pose_matrices(self.rig, offsets, clip.sample(frame))
                    for cloth in cloths.values():
                        cloth.step(worlds)
                surfaces = {obj: cloth.vertices(worlds) for obj, cloth in cloths.items()}
            blob = body_glb(model, self.stem, self.cat, self.rig, self.select, pose,
                            hair_objects=hair, hair_matrices=matrices, hair_normals=hair_normals, body_objects=self.body_strands, cloth_surfaces=surfaces,
                            authored_meshes={self.chest.obj: self.chest_rest_mesh} if self.chest else None)
        self.frame_key, self.frozen = (slot, tick), blob
        return blob

    def save(self, slot, tick, filename, blink=0.):
        if self.skin is not None and (slot, tick) != self.frame_key:
            self.preview(slot, tick)
        if (slot, tick) != self.frame_key:
            raise ValueError("表示中のフレームを確定できません。")
        Path(filename).write_bytes(self.frozen)
