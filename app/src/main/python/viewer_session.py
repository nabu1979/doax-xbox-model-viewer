"""Open the selected Android file descriptor; retain only the current actor's resources."""
import json
from pathlib import Path
import struct

from afs_extract import read_entries
from disc import Disc
from playback import Playback


def open_session(fd, character, outfit):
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
    return FightingPose(disc, executable, edition)


class FightingPose:
    """A selected, fully baked pose of Kasumi's kas00 costume."""
    def __init__(self, disc, executable, edition):
        from doa2u_head import restore_member
        from doa3_motion import read_clip
        from inspect_title import ArchiveView
        from rig import Rig

        self.edition = edition
        self.ultimate = executable == b'doa2.xbe'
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
            index, = (i for i,e in enumerate(dvd[1]) if e.name.lower() == 'kas00.xpr')
            self.model = restore_member(read(dvd, index, 'kas00.xpr'), companion=False)
            self.cat = restore_member(read(dvd, index+1, 'kas00.cat'), companion=True)
            bank = read(archive(b'doa2/datahdd.afs'), 25, 'kasumi.mot')
        else:
            dvd = archive(b'loadfile.afs')
            cat, model = struct.unpack_from('<2H', self.rig.data, self.rig.pos(0x301640 + 10*5))
            self.model = read(dvd, model, 'kas00.xpr')
            self.cat = read(dvd, cat, 'kas00.cat')
            bank = read(dvd, 311, 'kasumi.mot')
        self.clips = {slot: read_clip(bank, slot) for slot in (0, 1, 12, 60, 61)}
        self.frozen = self.frame_key = None

    def info(self):
        return json.dumps(dict(edition=self.edition, clips=[(k,c.count) for k,c in self.clips.items()],
                               slot=12, tick=17, joints=0))

    def preview(self, slot, tick):
        from doa2u_head import head_glb
        from doa3_object import body_glb
        from fighting_hair import sample_hair

        clip = self.clips[slot]
        pose = clip.sample(tick)
        hair = sample_hair(self.model, self.cat, self.rig, clip, tick, ultimate=self.ultimate)
        if self.ultimate:
            blob = head_glb(self.model, self.cat, self.rig, torso=True, angles=pose[9:12],
                            chest_angles=pose[6:9], hair_positions=hair)
        else:
            blob = body_glb(self.model, 'kas00', self.cat, self.rig, 5, pose, hair_positions=hair)
        self.frame_key, self.frozen = (slot, tick), blob
        return blob

    def save(self, slot, tick, filename, blink=0.):
        if (slot, tick) != self.frame_key:
            raise ValueError("表示中のフレームを確定できません。")
        Path(filename).write_bytes(self.frozen)
