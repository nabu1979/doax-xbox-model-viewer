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


def compare_pose(live, matrices, baked, chest_weight=None, blink=0.):
    errors = {'POSITION': 0., 'NORMAL': 0.}
    nodes = live.doc['nodes']
    palettes = [[int(nodes[j]['name'].removeprefix('joint_')) for j in skin['joints']] for skin in live.doc['skins']]
    mesh_skins = {node['mesh']: palettes[node['skin']] for node in nodes if 'mesh' in node}
    for mesh_index, (source, static) in enumerate(zip(live.doc['meshes'], baked.doc['meshes'], strict=True)):
        for a,b in zip(source['primitives'], static['primitives'], strict=True):
            assert a['material'] == b['material']
            assert rows(live,a['indices'],'H') == rows(baked,b['indices'],'H')
        attrs = source['primitives'][0]['attributes']
        expected = static['primitives'][0]['attributes']
        assert rows(live,attrs['TEXCOORD_0'],'2f') == rows(baked,expected['TEXCOORD_0'],'2f')
        ids = rows(live,attrs['JOINTS_0'],'4H')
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
                        m = matrices[mesh_skins[mesh_index][bone]]
                        for k in range(3):
                            out[k] += weight*(v[0]*m[k]+v[1]*m[k+4]+v[2]*m[k+8]+
                                              (m[k+12] if name=='POSITION' else 0))
                if name == 'NORMAL':
                    length = math.hypot(*out)
                    out = [x/length for x in out]
                errors[name] = max(errors[name], *(abs(x-y) for x,y in zip(out,target)))
    assert live.doc['materials'] == baked.doc['materials']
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
