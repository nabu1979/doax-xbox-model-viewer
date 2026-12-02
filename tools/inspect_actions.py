"""Report authored DOAX action records from the supported disc, without running them."""
import argparse
from bisect import bisect_right
import json
from pathlib import Path
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app/src/main/python"))
from disc import Disc
from exporter import roster
from rig import Rig


def read_actions(bank, widths):
    """Decode command operands; preserve aliases, branches and repeats in the report."""
    if len(bank) < 8:
        raise ValueError("Missing action bank")
    index, = struct.unpack_from("<I", bank)
    if index < 4 or index % 4 or index > len(bank) - 4:
        raise ValueError("Invalid action index")
    offsets = []
    for i in range(1001):
        pos = index + i * 4
        # The retail banks end with 1000 offsets and a 16-bit zero.
        if i == 1000 and bank[pos:] == b"\0\0":
            break
        if pos + 4 > len(bank):
            raise ValueError("Truncated action index")
        offset, = struct.unpack_from("<I", bank, pos)
        if offset == 0:
            break
        if offset < 4 or offset % 2 or offset >= len(bank):
            raise ValueError("Invalid action offset")
        offsets.append(offset)
    else:
        raise ValueError("Missing action index terminator")
    end_index = pos + 4
    aliases = {}
    for slot, offset in enumerate(offsets):
        if index <= offset < end_index:
            raise ValueError("Action overlaps index")
        aliases.setdefault(offset, []).append(slot)
    boundaries = sorted({*aliases, index, len(bank)})
    for offset, ids in aliases.items():
        end = boundaries[bisect_right(boundaries, offset)]
        pos = offset
        commands = []
        while pos + 2 <= end:
            op, = struct.unpack_from("<H", bank, pos)
            if op not in widths:
                break
            size = 2 + 2 * widths[op]
            if pos + size > end:
                break
            args = struct.unpack_from(f"<{widths[op]}h", bank, pos+2)
            commands.append([op, *args])
            pos += size
            if op == 0xff:
                break
        # The list is physical command order. Branch predicates and waits decide execution.
        yield dict(ids=ids, offset=offset, commands=commands,
                   terminated=bool(commands and commands[-1][0] == 0xff))


def inspect(path, character):
    with path.open("rb") as source:
        disc = Disc(source.fileno())
        rig = Rig(disc.executable())
        widths = {}
        for i in range(75):
            opcode, arguments = struct.unpack_from("<HB", rig.data, rig.pos(0x2cf888 + 6*i))
            widths[opcode] = arguments
        char = roster()[character]
        address = rig.word(rig.pos(0x2fb200 + 8 * char["cid"]))
        action_id, motion_id = struct.unpack_from("<HH", rig.data, rig.pos(address))
        if motion_id != char["motion"]:
            raise ValueError("Unexpected default motion bank")
        start, length = disc.root[b"datadvd.afs"]
        magic, count = struct.unpack("<4sI", disc.read(start, 8))
        if magic != b"AFS\0" or not action_id < count or 8+count*8 > length:
            raise ValueError("Invalid action archive index")
        off, size = struct.unpack("<II", disc.read(start+8+8*action_id, 8))
        if not size or off < 8+count*8 or off+size > length:
            raise ValueError("Action bank missing from this image")
        records = list(read_actions(disc.read(start+off, size), widths))
        return dict(character=character, action_entry=action_id, motion_entry=motion_id, records=records)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("iso", type=Path)
    parser.add_argument("character", choices=roster())
    args = parser.parse_args()
    print(json.dumps(inspect(args.iso, args.character), indent=2))
