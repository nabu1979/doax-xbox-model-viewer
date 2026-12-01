"""Bounded random reads on the user's seekable Storage Access Framework file."""
import hashlib
import os
import struct

SECTOR = 2048
MAGIC = b"MICROSOFT*XBOX*MEDIA"
SUPPORTED_XBE = "053d44e885fa33c1d15d909a533f39dfbd976e97eeaf67e4fdef8438ea7e5c54"


class Disc:
    def __init__(self, fd):
        self.fd = fd
        try:
            self.length = os.lseek(fd, 0, os.SEEK_END)
        except OSError as error:
            raise ValueError("端末内に保存した、範囲読み取り可能なISOを選んでください。") from error
        self.root = self._root_files()

    def read(self, offset, size):
        if offset < 0 or size < 0 or offset + size > self.length or size > 32 << 20:
            raise ValueError("ISO内のファイル範囲が不正です。")
        data = bytearray()
        while len(data) < size:
            part = os.pread(self.fd, size - len(data), offset + len(data))
            if not part:
                raise ValueError("ISOが途中で終了しました。")
            data.extend(part)
        return bytes(data)

    def _root_files(self):
        for base in (0, 0x18300000, 0x0FD90000, 0x02080000):
            offset = base + 32 * SECTOR
            if offset + SECTOR <= self.length:
                header = self.read(offset, SECTOR)
                if header[:20] == header[-20:] == MAGIC:
                    break
        else:
            raise ValueError("Xboxのゲームパーティションが見つかりません。")
        sector, length = struct.unpack_from("<II", header, 20)
        if not 14 <= length <= 2 << 20:
            raise ValueError("ISOのルートディレクトリ長が不正です。")
        directory = self.read(base + sector * SECTOR, length)
        result, seen, pending = {}, set(), [0]
        while pending:
            p = pending.pop()
            if p in seen or p + 14 > length:
                raise ValueError("ISOのディレクトリ索引が不正です。")
            seen.add(p)
            left, right, sector, size, flags, n = struct.unpack_from("<HHIIBB", directory, p)
            if not n or p + 14 + n > length:
                raise ValueError("ISOのファイル名が不正です。")
            if not flags & 16:
                name = directory[p+14:p+14+n].lower()
                if name in result:
                    raise ValueError("ISOにファイル名の重複があります。")
                result[name] = base + sector * SECTOR, size
            pending.extend(k*4 for k in (left, right) if k)
        return result

    def executable(self):
        blob = self.read(*self.root.get(b"default.xbe", (0, 0)))
        if hashlib.sha256(blob).hexdigest() != SUPPORTED_XBE:
            raise ValueError("この版は未対応です。対応する北米版のISOを選んでください。")
        return blob

    def member(self, archive, ordinal, expected):
        start, size = self.root[archive]
        magic, count = struct.unpack("<4sI", self.read(start, 8))
        if magic != b"AFS\0" or not 0 <= ordinal < count or 8 + count * 8 > size:
            raise ValueError("AFSの索引が不正です。")
        offset, length = struct.unpack("<II", self.read(start + 8 + ordinal * 8, 8))
        if length != expected["bytes"] or offset < 8+8*count or offset + length > size:
            raise ValueError("対応版の資産サイズと一致しません。")
        blob = self.read(start + offset, length)
        if hashlib.sha256(blob).hexdigest() != expected["sha256"]:
            raise ValueError("対応版の資産と一致しません: " + expected["name"])
        return blob
