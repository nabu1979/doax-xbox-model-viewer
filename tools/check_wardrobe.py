"""Audit every registered costume against a supported original disc image."""
import argparse
import json
import math
from pathlib import Path
import struct
from tempfile import TemporaryDirectory

from check_motion import compare_pose
from chest import bindings, vertex_shapes
from check_reference import Glb, roster
from disc import Disc
from exporter import Document, add_materials, draw_palette
from model_format import companion_draws, read_mesh
from playback import Playback
from rig import Rig
from wardrobe import suits


def audit(disc, exe):
    manifest = json.loads((Path(__file__).resolve().parents[1] /
                          'app/src/main/python/characters/outfit_hashes.json').read_text())
    seen, items = set(), set()
    totals = dict(selections=0, layered=0, meshes=0)
    rig = Rig(exe)
    for key, char in roster().items():
        catalog = suits(exe,char['cid'])
        items.update(catalog)
        totals['selections'] += len(catalog)
        for outfit in catalog.values():
            pair = outfit['model'],outfit['cat']
            if pair in seen:
                continue
            seen.add(pair)
            blobs = []
            for ordinal in pair:
                size, digest = manifest[str(ordinal)]
                blobs.append(disc.member(b'datahdd.afs',ordinal,dict(bytes=size,sha256=digest,name=str(ordinal))))
            model, cat = blobs
            draws, skipped = companion_draws(cat)
            assert draws and not skipped, pair
            bound = bindings(model, cat)
            materials = {}
            for draw in draws:
                oid = draw['object']
                mesh = read_mesh(model,oid)
                assert all(0.98 < math.hypot(*n) < 1.02 for n in mesh.normals), pair
                assert all(abs(sum(w)-1.) < 1e-6 and min(w)>=0 for w in mesh.weights), pair
                if oid in bound:
                    resolved = list(vertex_shapes(mesh, bound[oid]))
                    assert len(resolved) == len(bound[oid]), (pair, oid, 'unresolved APV vertices')
                if 'palette' in draw:
                    draw_palette(rig,model,draw,mesh)
                for mat,faces in mesh.subsets:
                    assert faces and max(faces)<len(mesh.positions) and len(faces)%3==0, pair
                    materials.setdefault(mat,len(materials))
                    totals['layered'] += isinstance(mat,tuple)
                totals['meshes'] += 1
            # Exercise the same texture decoding and glTF material path as playback and export.
            doc = Document()
            doc.json['materials'] = [None]*len(materials)
            add_materials(doc,outfit['title'],model,materials)
            assert all(doc.json['materials']), pair
        print(key,len(catalog),'wearable;',len(seen),'distinct pairs checked so far',flush=True)
    assert set(manifest) == {str(i) for pair in seen for i in pair}
    print(len(items),'items',len(seen),'pairs',totals,flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso',type=Path)
    args = parser.parse_args()
    with args.iso.open('rb') as f, TemporaryDirectory() as tmp:
        disc = Disc(f.fileno())
        audit(disc,disc.executable())
        # Include layered cloth, a secondary vertex stream, and character-specific last ID.
        for key, item in [('hitomi',40),('kasumi',40),('kasumi',48),('helena',88),
                          ('lisa',259),('christie',299),('christie',328)]:
            s = Playback(f.fileno(),key,item)
            slot,tick = s.char['slot'],s.char['tick']
            live = Glb(s.preview(slot,tick))
            path = Path(tmp)/'pose.glb'
            s.save(slot,tick,path)
            bones = list(struct.iter_unpack('<16f',s.matrices(slot,tick)))
            print(key,item,s.char['title'],compare_pose(live,bones,Glb(path.read_bytes())),flush=True)


if __name__ == '__main__':
    main()
