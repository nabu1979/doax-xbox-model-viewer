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
        self.base, self.directory = self._partition()
        self._root = self._directory(*self.directory)
        self.root = {name: (offset, size) for name, offset, size, folder in self._root if not folder}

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

    def _partition(self):
        for base in (0, 0x18300000, 0x0FD90000, 0x02080000):
            offset = base + 32 * SECTOR
            if offset + SECTOR <= self.length:
                header = self.read(offset, SECTOR)
                if header[:20] == header[-20:] == MAGIC:
                    break
        else:
            raise ValueError("Xboxのゲームパーティションが見つかりません。")
        sector, length = struct.unpack_from("<II", header, 20)
        return base, (base + sector * SECTOR, length)

    def _directory(self, offset, length):
        if not 14 <= length <= 2 << 20:
            raise ValueError("ISOのディレクトリ長が不正です。")
        directory = self.read(offset, length)
        result, seen, names, pending = [], set(), set(), [0]
        while pending:
            p = pending.pop()
            if p in seen or p + 14 > length:
                raise ValueError("ISOのディレクトリ索引が不正です。")
            seen.add(p)
            left, right, sector, size, flags, n = struct.unpack_from("<HHIIBB", directory, p)
            name = directory[p+14:p+14+n].lower()
            if not n or len(name) != n or name in (b".", b"..") or any(c in name for c in (b"/", b"\\", b"\0")):
                raise ValueError("ISOのファイル名が不正です。")
            if name in names:
                raise ValueError("ISOにファイル名の重複があります。")
            names.add(name)
            start = self.base + sector * SECTOR
            if start + size > self.length:
                raise ValueError("ISO内のファイル範囲が不正です。")
            result.append((name, start, size, bool(flags & 16)))
            pending.extend(k*4 for k in (left, right) if k)
        return result

    def files(self):
        """Yield paths and extents while reading directory indexes only."""
        pending = [(b"", self._root)]
        seen = {self.directory[0]}
        while pending:
            prefix, entries = pending.pop()
            for name, offset, size, folder in entries:
                path = prefix + name
                if not folder:
                    yield path, offset, size
                elif size:
                    if offset in seen or len(seen) >= 65536 or len(path) > 4096:
                        raise ValueError("ISOのサブディレクトリ索引が不正です。")
                    seen.add(offset)
                    pending.append((path+b"/", self._directory(offset, size)))

    def identity(self, name=b"default.xbe"):
        """Read the XBE certificate and digest without executing the game."""
        offset, size = self.root.get(name, (0, 0))
        header = self.read(offset, min(0x11c, size))
        if len(header) < 0x11c or header[:4] != b"XBEH":
            raise ValueError("XBEヘッダーが不正です。")
        base, headers = struct.unpack_from("<II", header, 0x104)
        cert = struct.unpack_from("<I", header, 0x118)[0] - base
        if not 0x11c <= cert <= min(headers, size) - 0xb0:
            raise ValueError("XBE証明書が範囲外です。")
        certificate = self.read(offset+cert, 0xb0)
        cert_size, _, title_id = struct.unpack_from("<3I", certificate)
        if not 0xb0 <= cert_size <= min(headers, size) - cert:
            raise ValueError("XBE証明書のサイズが不正です。")
        title = certificate[12:92].decode("utf-16-le").split(chr(0), 1)[0]
        region, _, disc, version = struct.unpack_from("<4I", certificate, 0xa0)
        digest = hashlib.sha256()
        block = 1 << 20
        for pos in range(0, size, block):
            digest.update(self.read(offset+pos, min(block, size-pos)))
        return dict(title=title, title_id=f"{title_id:08X}", region=region, disc=disc,
                    version=version, sha256=digest.hexdigest())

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
