"""Open the selected Android file descriptor; retain only the current actor's resources."""
import json
from pathlib import Path

from afs_extract import read_entries
from disc import Disc
from playback import Playback


def open_session(fd, character, outfit, fighting_outfit=0, fighter="kasumi"):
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


class FightingPose:
    """Keep one fighter and costume loaded for playback and frozen-pose export."""
    def __init__(self, disc, executable, edition, fighting_outfit=0, fighter="kasumi"):
        from doa2u_head import restore_member
        from doa3_motion import read_clip
        from fighting_costumes import wardrobe
        from inspect_title import ArchiveView
        from rig import Rig

        self.edition = edition
        self.ultimate = executable == b'doa2.xbe'
        supported = {
            "kasumi": (5, "kas", "かすみ"), "ayane": (13, "aya", "あやね"),
            "ryu": (4, "ryu", "リュウ・ハヤブサ"), "zack": (0, "zac", "ザック"),
            "janlee": (2, "jan", "ジャン・リー"), "genfu": (6, "gen", "ゲン・フー"),
            "bass": (9, "bas", "バース"), "leifan": (12, "lei", "レイファン"),
        }
        self.select, prefix, _ = supported[fighter]
        self.fighter = fighter
        self.has_hair = fighter == "kasumi"
        self.rig = Rig(disc.read(*disc.root[executable]))
        paths = {name: (offset, size) for name, offset, size in disc.files()}
        def archive(path):
            offset, size = paths[path]
            return offset, read_entries(ArchiveView(disc, offset, size))
        def read(archive, idx, name):
            base, entries = archive
            if not 0 <= idx < len(entries) or entries[idx].name.lower() != name or not entries[idx].size:
                raise ValueError(f"ISOに必要な資産がありません ({name})")
            item = entries[idx]
            return disc.read(base + item.offset, item.size)
        if self.ultimate:
            dvd = archive(b'doa2/datadvd.afs')
            hdd = archive(b'doa2/datahdd2.afs')
            archives = {'doa2/datadvd.afs':dvd, 'doa2/datahdd2.afs':hdd}
            mot_archive = archive(b'doa2/datahdd.afs')
            names = {path:{i:{'name':e.name} for i,e in enumerate(data[1])} for path,data in archives.items()}
            actor, = wardrobe(self.rig, names, edition, only_select=self.select)
            # kas00 has DVD/HDD namesakes. The other verified costumes have a unique pair.
            choices = {}
            for variant in actor['variants']:
                idx = variant['costume']
                if idx not in ((0, 1, 2, 3) if fighter == 'kasumi' else (0,)):
                    continue
                stem = f'{prefix}{idx:02d}'
                eligible = ('doa2/datadvd.afs',) if fighter == 'kasumi' and idx == 0 else tuple(archives)
                candidates = [dict(archive=path,xpr=i,cat=i+1) for path in eligible
                              for i,e in enumerate(archives[path][1][:-1])
                              if e.name.lower() == stem+'.xpr' and archives[path][1][i+1].name.lower() == stem+'.cat']
                if len(candidates) != 1:
                    continue
                v, = candidates
                entries = archives[v['archive']][1]
                if entries[v['xpr']].size >= 40 and entries[v['cat']].size >= 20:
                    choices[idx] = v
            self.outfits = [(i, '初期衣装' if i == 0 else f'衣装{i:02d}') for i in sorted(choices)]
            if fighting_outfit not in choices:
                raise ValueError("この衣装はまだ表示できません。")
            chosen = choices[fighting_outfit]
            self.outfit = fighting_outfit
            self.stem = f'{prefix}{self.outfit:02d}'
            archive_data = archives[chosen['archive']]
            self.model = restore_member(read(archive_data, chosen['xpr'], self.stem+'.xpr'), companion=False)
            self.cat = restore_member(read(archive_data, chosen['cat'], self.stem+'.cat'), companion=True)
        else:
            from doa3_object import KASUMI_BODY_COSTUMES
            from doa3_neck import normalize_companion
            dvd = archive(b'loadfile.afs')
            members = {i: {'name': item.name} for i, item in enumerate(dvd[1])}
            actor, = wardrobe(self.rig, {'loadfile.afs': members}, edition, only_select=self.select)
            choices = {v['costume']: v for v in actor['variants']}
            self.outfits = [(i, '初期衣装' if i == 0 else f'衣装{i:02d}') for i, v in choices.items()
                           if i in (KASUMI_BODY_COSTUMES if fighter == 'kasumi' else {0}) and dvd[1][v['xpr']].size >= 40
                           and dvd[1][v['cat']].size >= 20]
            if fighting_outfit not in dict(self.outfits):
                raise ValueError("この衣装はまだ表示できません。")
            chosen = choices[fighting_outfit]
            self.outfit = chosen['costume']
            self.stem = chosen['stem'].lower()
            self.model = read(dvd, chosen['xpr'], self.stem + '.xpr')
            self.cat = normalize_companion(read(dvd, chosen['cat'], self.stem + '.cat'))
            archives = {'loadfile.afs': dvd}
            mot_archive = dvd
        banks = {e.name.lower(): i for i,e in enumerate(mot_archive[1]) if e.size >= 176}
        pairs = {a.name.lower()[:-4] for _,entries in archives.values() for a,b in zip(entries, entries[1:])
                 if a.size >= 40 and b.size >= 20 and a.name.lower().endswith('.xpr')
                 and b.name.lower() == a.name.lower()[:-4]+'.cat'}
        self.characters = [(key, label) for key, (_, stem, label) in supported.items()
                           if stem+'00' in pairs and key+'.mot' in banks]
        filename = fighter+'.mot'
        if filename not in banks:
            raise ValueError(f"ISOに必要な資産がありません ({filename})")
        bank = read(mot_archive, banks[filename], filename)
        self.clips = {slot: read_clip(bank, slot, ultimate=self.ultimate) for slot in (0, 1, 12, 60, 61)}
        self.frozen = self.frame_key = None
        self.skin = None

    def info(self):
        return json.dumps(dict(edition=self.edition, characters=self.characters, character=self.fighter, clips=[(k,c.count) for k,c in self.clips.items()],
                               slot=0, tick=0, joints=len(self.skin.bones) if self.skin else 0, outfit=self.outfit, outfits=self.outfits))

    def live_preview(self, slot, tick):
        from fighting_playback import FightingSkin
        self.skin = FightingSkin(self)
        return self.skin.preview(slot, tick)

    def frame(self, slot, tick):
        return self.skin.frame(slot, tick)

    def preview(self, slot, tick):
        from doa2u_head import posed_body_glb
        from doa3_object import body_glb
        from fighting_hair import sample_hair

        clip = self.clips[slot]
        if self.ultimate:
            blob = posed_body_glb(self.model, self.cat, self.rig, clip, tick, hair=self.has_hair, stem=self.stem, select=self.select)
        else:
            pose = clip.sample(tick)
            hair = sample_hair(self.model, self.cat, self.rig, clip, tick, ultimate=False) if self.has_hair else None
            blob = body_glb(self.model, self.stem, self.cat, self.rig, self.select, pose, hair_positions=hair)
        self.frame_key, self.frozen = (slot, tick), blob
        return blob

    def save(self, slot, tick, filename, blink=0.):
        if self.skin is not None and (slot, tick) != self.frame_key:
            self.preview(slot, tick)
        if (slot, tick) != self.frame_key:
            raise ValueError("表示中のフレームを確定できません。")
        Path(filename).write_bytes(self.frozen)
