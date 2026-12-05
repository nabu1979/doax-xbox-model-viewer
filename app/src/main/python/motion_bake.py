"""Compile one selected motion for the Android player, entirely before it is played."""
import struct
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile


def compile_clip(session, slot, frames, joints, filename, cancelled):
    counts = session.catalog if hasattr(session, 'catalog') else session.clips.frame_counts
    if counts.get(slot) != frames or frames < 1 or joints < 1:
        raise ValueError('Motion does not match the loaded model')
    stride = 64*joints + 4
    block = max(1, min(32, (512 * 1024) // stride))
    with ZipFile(filename, 'w', compression=ZIP_DEFLATED, compresslevel=1) as clip:
        for first in range(0, frames, block):
            data = bytearray()
            for tick in range(first, min(first+block, frames)):
                if cancelled.get():
                    return False
                packet = session.frame(slot, tick)
                if len(packet) != stride:
                    raise ValueError('Unexpected skin matrix count')
                data.extend(packet)
            clip.writestr(str(first // block), data)
        clip.writestr('header', struct.pack('<4s4I', b'DVP1', slot, frames, joints, block), ZIP_STORED)
    return True
