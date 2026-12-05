"""Check all standing samples against the private reference ZIP. Python 3.11+."""
import argparse
import json
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app/src/main/python"))
from exporter import export_fd, roster


class Glb:
    def __init__(self, blob):
        magic, version, length, json_length, kind = struct.unpack_from("<4sIII4s", blob)
        assert (magic, version, length, kind) == (b"glTF", 2, len(blob), b"JSON")
        self.doc = json.loads(blob[20:20+json_length])
        self.binary = blob[28+json_length:]

    def view(self, index):
        v = self.doc["bufferViews"][index]
        start = v.get("byteOffset", 0)
        return self.binary[start:start+v["byteLength"]]

    def values(self, index):
        a = self.doc["accessors"][index]
        return struct.iter_unpack({5123:"<H",5126:"<f"}[a["componentType"]], self.view(a["bufferView"]))

    def static_normals(self, mesh, primitive):
        """Evaluate the default pose of a static normal morph."""
        def vectors(index):
            accessor = self.doc['accessors'][index]
            assert accessor['componentType'] == 5126 and accessor['type'] == 'VEC3'
            return struct.iter_unpack('<3f', self.view(accessor['bufferView']))
        base = vectors(primitive['attributes']['NORMAL'])
        targets = primitive.get('targets', [])
        if not targets:
            return base
        assert mesh['weights'] == [1.] and len(targets) == 1 and set(targets[0]) == {'NORMAL'}
        def effective():
            for normal, delta in zip(base, vectors(targets[0]['NORMAL']), strict=True):
                if any(delta):
                    assert abs(sum(n*n for n in normal)-1.) < 1e-5
                    assert all(d == -n for d, n in zip(delta, normal))
                yield tuple(a+b for a,b in zip(normal, delta))
        return effective()

    def bitmap(self, index):
        png = self.view(self.doc["images"][index]["bufferView"])
        assert png.startswith(b"\x89PNG\r\n\x1a\n")
        p, payload = 8, bytearray()
        while p < len(png):
            n, tag = struct.unpack_from(">I4s", png, p)
            if tag == b"IDAT":
                payload.extend(png[p+8:p+8+n])
            p += 12+n
        return png[16:29], zlib.decompress(payload)


def compare(actual, reference):
    for key in ("meshes","nodes","materials","textures","images"):
        assert actual.doc[key] == reference.doc[key], key
    for i in range(len(actual.doc["images"])):
        assert actual.bitmap(i) == reference.bitmap(i), ("bitmap", i)
    errors = {}
    for mesh in actual.doc["meshes"]:
        for prim in mesh["primitives"]:
            for semantic, index in (prim["attributes"] | {"indices":prim["indices"]}).items():
                diff = max(abs(x[0]-y[0]) for x,y in zip(actual.values(index),reference.values(index),strict=True))
                errors[semantic] = max(errors.get(semantic,0), diff)
    assert errors["indices"] == errors["TEXCOORD_0"] == 0, errors
    assert errors["POSITION"] < 1e-5 and errors["NORMAL"] < 1e-5, errors
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("iso", type=Path)
    parser.add_argument("reference_zip", type=Path)
    args = parser.parse_args()
    with args.iso.open("rb") as iso, ZipFile(args.reference_zip) as archive, TemporaryDirectory() as tmp:
        for key in roster():
            names = [n for n in archive.namelist() if n.startswith(key+"-") and n.endswith(".glb")]
            assert len(names) == 1, names
            output = Path(tmp) / (key+".glb")
            export_fd(iso.fileno(),key,str(output))
            print(key, compare(Glb(output.read_bytes()),Glb(archive.read(names[0]))))


if __name__ == "__main__":
    main()
