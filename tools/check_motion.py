"""Verify live skinning against static export at two frames plus the standing pose."""
import argparse
import math
from pathlib import Path
import struct
from tempfile import TemporaryDirectory

from check_reference import Glb, roster
from playback import Playback


def rows(glb, index, fmt):
    return list(struct.iter_unpack('<'+fmt, glb.view(glb.doc['accessors'][index]['bufferView'])))


def logical_meshes(live):
    """Recover original draw order and global joint IDs across Filament palettes."""
    nodes = live.doc['nodes']
    palettes = [[int(nodes[j]['name'].removeprefix('joint_')) for j in s['joints']] for s in live.doc['skins']]
    assert all(0 < len(p) <= 256 for p in palettes)
    skin = {n['mesh']: palettes[n['skin']] for n in nodes if 'mesh' in n}
    groups = {}
    for i, part in enumerate(live.doc['meshes']):
        source = part.get('extras', {}).get('sourceMesh', i)
        assert source == i or source in groups
        groups.setdefault(source, []).append((part, skin[i]))
    for group in groups.values():
        first = group[0][0]
        base = first['primitives'][0]
        attrs = base['attributes']
        count = live.doc['accessors'][attrs['POSITION']]['count']
        ids = [None] * count
        primitives = []
        for part, palette in group:
            drawers = part['primitives']
            local = rows(live, drawers[0]['attributes']['JOINTS_0'], '4H')
            assert len(local) == count and part.get('weights') == first.get('weights')
            used = set()
            for draw in drawers:
                assert draw['attributes'] == drawers[0]['attributes']
                assert all(draw['attributes'][k] == v for k,v in attrs.items() if k != 'JOINTS_0')
                assert draw.get('targets') == base.get('targets')
                if len(group) > 1:
                    used.update(v for v, in rows(live, draw['indices'], 'H'))
            for v in (used if len(group) > 1 else range(count)):
                global_ids = tuple(palette[j] for j in local[v])
                assert ids[v] is None or ids[v] == global_ids
                ids[v] = global_ids
            primitives.extend(drawers)
        assert all(row is not None for row in ids)
        yield first, primitives, ids


def compare_pose(live, matrices, baked, chest_weight=None, blink=0.):
    errors = {'POSITION': 0., 'NORMAL': 0.}
    for (source, primitives, ids), static in zip(logical_meshes(live), baked.doc['meshes'], strict=True):
        for a,b in zip(primitives, static['primitives'], strict=True):
            assert a['material'] == b['material']
            assert rows(live,a['indices'],'H') == rows(baked,b['indices'],'H')
        attrs = source['primitives'][0]['attributes']
        expected = static['primitives'][0]['attributes']
        assert rows(live,attrs['TEXCOORD_0'],'2f') == rows(baked,expected['TEXCOORD_0'],'2f')
        weights = rows(live,attrs['WEIGHTS_0'],'4f')
        for name in errors:
            vertices = rows(live,attrs[name],'3f')
            targets = source['primitives'][0].get('targets')
            if name == 'POSITION' and targets:
                if len(targets) == 1:
                    amounts = [blink]
                elif chest_weight is None:
                    amounts = source['weights']
                else:
                    amounts = [max(0., chest_weight), max(0., -chest_weight)]
                for target, amount in zip(targets, amounts, strict=True):
                    delta = rows(live,target['POSITION'],'3f')
                    vertices = [tuple(x + amount*d for x,d in zip(v,row))
                                for v,row in zip(vertices,delta,strict=True)]
            for v,bones,w,target in zip(vertices, ids, weights,
                                         rows(baked,expected[name],'3f'), strict=True):
                out = [0.,0.,0.]
                for bone, weight in zip(bones,w):
                    if weight:
                        m = matrices[bone]
                        for k in range(3):
                            out[k] += weight*(v[0]*m[k]+v[1]*m[k+4]+v[2]*m[k+8]+
                                              (m[k+12] if name=='POSITION' else 0))
                if name == 'NORMAL':
                    length = math.hypot(*out)
                    out = [x/length for x in out]
                errors[name] = max(errors[name], *(abs(x-y) for x,y in zip(out,target)))
    assert live.doc['materials'] == baked.doc['materials']
    assert len(live.doc['images']) == len(baked.doc['images'])
    for i in range(len(live.doc['images'])):
        assert live.bitmap(i) == baked.bitmap(i)
    assert max(errors.values()) < 1e-5, errors
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    args = parser.parse_args()
    with args.iso.open('rb') as iso, TemporaryDirectory() as tmp:
        for key in roster():
            session = Playback(iso.fileno(),key)
            standing = session.char['slot'],session.char['tick']
            live = Glb(session.preview(*standing))
            # Also exercise the first, middle, and last samples of every listed clip.
            for slot, count in session.catalog.items():
                for tick in {0,count//2,count-1}:
                    pose = session.matrices(slot,tick)
                    assert all(math.isfinite(x[0]) for x in struct.iter_unpack('<f',pose))
            other = next(s for s,n in session.catalog.items() if s != standing[0] and n >= 15)
            poses = [standing, (other,0), (other,session.catalog[other]//2)]
            path = Path(tmp)/'sample.glb'
            for slot,tick in poses:
                frame = session.frame(slot,tick)
                matrices = list(struct.iter_unpack('<16f',frame[:-4]))
                signed, = struct.unpack_from('<f',frame,len(frame)-4)
                session.save(slot,tick,path)
                errors = compare_pose(live,matrices,Glb(path.read_bytes()),signed)
                print(key,slot,tick,errors,flush=True)


if __name__ == '__main__':
    main()
