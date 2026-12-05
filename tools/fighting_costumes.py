"""Read the disc costume menu's rows and variant columns on two verified Xbox editions."""
import argparse
import json
from pathlib import Path
import struct

from inspect_title import Disc, EDITIONS, inspect
from rig import Rig


def bytes_at(exe, va, count):
    """An uninitialized XBE section has no on-disc contents to inspect."""
    for _, start, memory_size, offset, disk_size in exe.sections:
        if start <= va and va + count <= start + memory_size:
            if va + count > start + disk_size:
                return None
            return exe.data[offset+va-start:offset+va-start+count]
    raise ValueError(f"Invalid costume table address {va:#x}")


def kasumi_pairs(archives):
    """Index DOA2U's same-stem candidates; several ordinals have identical names."""
    result = {}
    for archive in ("doa2/datahdd2.afs", "doa2/datadvd.afs"):
        members = archives[archive]
        for index, member in members.items():
            name = member["name"].lower()
            if len(name) != 9 or not name.startswith("kas") or not name.endswith(".xpr"):
                continue
            suffix = name[3:5]
            if not suffix.isdigit():
                continue
            if members.get(index+1, {}).get("name", "").lower() == name[:5]+".cat":
                result.setdefault(int(suffix), []).append(dict(archive=archive, xpr=index, cat=index+1))
    return result


def ultimate_pair(exe, select, costume):
    # Disc 2's 0xd3570 returns two global file IDs. 0xf6f10 and 0xf6f20
    # resolve each to an archive number and a member within that archive.
    table = exe.word(exe.pos(0x693b54 + 8 * select))
    model, companion = struct.unpack_from("<2H", exe.data, exe.pos(table + 4 * costume))
    def member(file_id):
        return struct.unpack_from("<BxH", exe.data, exe.pos(0x69f120 + 4 * file_id))
    archive, xpr = member(model)
    cat_archive, cat = member(companion)
    if archive != cat_archive or archive not in (0, 2):
        raise ValueError("Unexpected Disc 2 costume archive")
    return ("doa2/datadvd.afs" if archive == 0 else "doa2/datahdd2.afs"), xpr, cat


def wardrobe(exe, archives, edition, *, only_select=None):
    if edition == "DOA3 Japan 3.1":
        selects = 25
        counts, groups, ids, widths = 0x29c660, 0x29c70c, 0x29c728, 0x29c790
    elif edition == "DOA2 Ultimate Disc 2":
        selects = 29
        counts, groups, ids, widths = 0x6e0ee8, 0x6e0f08, 0x6e0f28, 0x6e0fa0
    else:
        raise ValueError("Unknown costume tables for this executable")
    candidates = kasumi_pairs(archives) if edition == "DOA2 Ultimate Disc 2" else {}
    catalog = []
    if only_select is not None and not 0 <= only_select < selects:
        raise ValueError("Invalid fighter selection")
    selected = range(selects) if only_select is None else (only_select,)
    for select in selected:
        count = exe.data[exe.pos(counts+select)]
        group_count = exe.data[exe.pos(groups+select)]
        if not group_count:
            continue
        shape = bytes_at(exe, exe.word(exe.pos(widths+4*select)), group_count)
        # A few special selectors reserve more ID storage than the rows use.
        # Others have columns beyond the ID limit; the guest returns zero there.
        if shape is None:
            catalog.append(dict(select=select, variants=[], unresolved="Row widths have no file-backed bytes"))
            continue
        values = bytes_at(exe, exe.word(exe.pos(ids+4*select)), min(count, sum(shape)))
        entry = dict(select=select, widths=list(shape), variants=[])
        catalog.append(entry)
        if values is None:
            entry["unresolved"] = "ID table has no file-backed bytes"
            continue
        position = 0
        for row, width in enumerate(shape):
            for column in range(width):
                if position >= count:
                    continue
                costume = values[position]
                position += 1
                variant = dict(row=row, column=column, costume=costume)
                entry["variants"].append(variant)
                if edition == "DOA3 Japan 3.1":
                    if costume >= 0x40:
                        raise ValueError("Expected a disc costume ID")
                    table = exe.pos(0x301640 + 10*(25*costume + select))
                    cat, xpr = struct.unpack_from("<2H", exe.data, table)
                    members = archives["loadfile.afs"]
                    names = [members.get(i, {}).get("name", "") for i in (xpr, cat)]
                    if not names[0].lower().endswith(".xpr") or names[1].lower() != names[0][:-4].lower()+".cat":
                        raise ValueError(f"Costume {select}/{costume} has unexpected asset references")
                    variant.update(archive="loadfile.afs", xpr=xpr, cat=cat, stem=names[0][:-4])
                elif select in (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13, 21, 24):
                    path, xpr, cat = ultimate_pair(exe, select, costume)
                    member = archives.get(path, {}).get(xpr, {})
                    variant.update(archive=path, xpr=xpr, cat=cat, stem=member.get('name', '')[:-4])
                    if select == 5:
                        variant["filename_candidates"] = candidates.get(costume, [])
        if sum(shape) > count:
            entry["fallback_columns"] = sum(shape) - count
    return catalog


def catalog_from_iso(path):
    report = inspect(path)
    recognized = [e for e in report["executables"] if EDITIONS.get(e['sha256']) in
                  ("DOA2 Ultimate Disc 2", "DOA3 Japan 3.1")]
    if len(recognized) != 1:
        raise ValueError("A supported DOA2 Ultimate or DOA3 game executable is required")
    game, = recognized
    archives = {a["path"]:{m["index"]:m for m in a["members"]}
                for a in report["archives"] if "members" in a}
    with path.open("rb") as file:
        disc = Disc(file.fileno())
        exe = Rig(disc.read(*disc.root[game["path"].encode("ascii")]))
    return game["edition"], wardrobe(exe, archives, game["edition"]), archives


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("iso", type=Path)
    edition, entries, _ = catalog_from_iso(parser.parse_args().iso)
    print(json.dumps(dict(edition=edition, characters=entries), indent=2))
