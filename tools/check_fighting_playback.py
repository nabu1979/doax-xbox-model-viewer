"""Compare the live skin at a frame to a textured static GLB, in indexed triangle order."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from check_reference import Glb
from viewer_session import open_session


def values(glb, idx):
    a = glb.doc['accessors'][idx]
    return np.frombuffer(glb.view(a['bufferView']), dtype={5126:'<f4',5123:'<u2'}[a['componentType']]).reshape(a['count'], -1)


def triangles(glb, matrices=None, chest_weight=0., blink=0.):
    nodes = glb.doc['nodes']
    worlds = {}
    def visit(i, parent):
        local = np.asarray(nodes[i].get('matrix', np.eye(4).ravel()), dtype=float).reshape(4,4)
        worlds[i] = local @ parent
        for child in nodes[i].get('children', []):
            visit(child, worlds[i])
    visit(0, np.eye(4))
    for i, node in enumerate(nodes):
        if 'mesh' not in node:
            continue
        for prim in glb.doc['meshes'][node['mesh']]['primitives']:
            attr = prim['attributes']
            p, n, uv = (values(glb,attr[k]) for k in ('POSITION','NORMAL','TEXCOORD_0'))
            if matrices is None:
                m = worlds[i][None]
                if 'targets' in prim:
                    n = np.array(list(glb.static_normals(glb.doc['meshes'][node['mesh']], prim)))

            else:
                if targets := prim.get('targets'):
                    assert len(targets) in (1, 2) and all(set(t) == {'POSITION'} for t in targets)
                    weight = blink if len(targets) == 1 else chest_weight
                    selected = targets[0 if weight >= 0. else 1]
                    p = p + abs(weight)*values(glb, selected['POSITION'])
                joint_nodes = glb.doc['skins'][node['skin']]['joints']
                palette = np.array([int(nodes[j]['name'].removeprefix('joint_')) for j in joint_nodes])
                ids = palette[values(glb,attr['JOINTS_0'])]
                weights = values(glb,attr['WEIGHTS_0'])
                m = (matrices[ids] * weights[:,:,None,None]).sum(axis=1)
            pos = np.einsum('vi,vij->vj',p,m[:,:3,:3]) + m[:,3,:3]
            normal = np.einsum('vi,vij->vj',n,m[:,:3,:3])
            lengths = np.linalg.norm(normal, axis=1)[:,None]
            idx = values(glb,prim['indices']).ravel()
            material = glb.doc['materials'][prim['material']]
            lit_corners = ('KHR_materials_unlit' in material.get('extensions', {})
                           and '_corner_' in material.get('name', ''))
            if lit_corners:
                assert len(idx) == 3 and material.get('alphaMode') == 'OPAQUE'
                # Independent evaluation of the studio diffuse term in glTF coordinates.
                light = np.array([.45, .85, -.65]) / np.linalg.norm([.45, .85, -.65])
                brightness = .25 + .75 * np.clip(normal[idx] @ light, 0., 1.)
                if matrices is None:
                    stored = values(glb, attr['COLOR_0'])[idx]
                    assert np.max(np.abs(stored - brightness[:, None])) < 1e-5
                else:
                    corners = prim['extras']['clothLighting']
                    assert {v for v, _, _ in corners} == set(idx)
                    assert all(weights[v, 0] == 1 and ids[v, 0] == j
                               and np.array_equal(np.asarray(original, dtype='<f4'), n[v])
                               for v, j, original in corners)
            if matrices is None and (lengths == 0.).any():
                assert prim.get('targets'), 'An unexplained zero normal was stored in the frozen mesh'
                faces = idx.reshape(-1, 3)
                collapsed = faces[(lengths[faces, 0] == 0.).any(axis=1)]
                points = pos[collapsed]
                if not lit_corners:
                    assert not np.cross(points[:,1]-points[:,0], points[:,2]-points[:,0]).any()
            np.divide(normal, lengths, out=normal, where=lengths != 0.)
            yield node['name'], prim['material'], pos[idx], normal[idx], uv[idx]


def compare(live, packet, reference, *, blink=0.):
    assert 0. <= blink <= 1.
    if blink:
        assert any(len(mesh.get('weights', ())) == 1 for mesh in live.doc['meshes'])
    matrices = np.frombuffer(packet[:-4], dtype='<f4').reshape(-1,4,4)
    errors = [0., 0., 0.]
    chest_weight, = np.frombuffer(packet[-4:], dtype='<f4')
    def grouped(glb, pose):
        out = {}
        for name,mat,*channels in triangles(glb,pose,chest_weight,blink):
            out.setdefault((name,mat),[]).append(channels)
        return {key:[np.concatenate(arrays) for arrays in zip(*rows)] for key,rows in out.items()}
    cpu, gpu = grouped(reference,None), grouped(live,matrices)
    assert cpu.keys() == gpu.keys()
    for key, channels in cpu.items():
        for i,(a,b) in enumerate(zip(channels,gpu[key], strict=True)):
            assert a.shape == b.shape
            delta = float(np.linalg.norm(a-b,axis=1).max())
            assert np.isfinite(delta), (key, i)
            errors[i] = max(errors[i],delta)
    assert all(np.isfinite(x) and x < 1e-5 for x in errors) and errors[2] == 0, errors
    assert live.doc['materials'] == reference.doc['materials']
    assert len(live.doc['images']) == len(reference.doc['images'])
    assert all(live.bitmap(i) == reference.bitmap(i) for i in range(len(live.doc['images'])))
    return sum(len(v[0])//3 for v in cpu.values()), errors


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso',type=Path)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('glb',nargs='?',type=Path, help='Reference GLB or GLB saved by Android')
    source.add_argument('--check-blink', action='store_true',
                        help='Freeze one body frame, save open/half/closed lids, then seek back and repeat')
    source.add_argument('--sample-clips',action='store_true',
                        help='Compare the end, start and midpoint of every registered clip with the static exporter')
    parser.add_argument('--character',default='kasumi')
    parser.add_argument('--costume',default=0,type=int)
    parser.add_argument('--motion',default=12,type=int)
    parser.add_argument('--tick',default=17,type=int,help='Zero-based')
    parser.add_argument('--blink', type=float, default=0., help='Saved eyelid weight (0=open, 1=closed)')
    args = parser.parse_args()
    with args.iso.open('rb') as f:
        session = open_session(f.fileno(),args.character,-1,args.costume,args.character)
    live = Glb(session.live_preview(0,0))
    if args.check_blink:
        assert session.eyelids is not None
        with TemporaryDirectory() as tmp:
            out = Path(tmp)/'paused.glb'
            snapshots = {}
            for tick, blink in [(args.tick, 0.), (args.tick, .5), (args.tick, 1.), (args.tick, .5),
                                (0, 0.), (args.tick, 1.)]:
                packet = session.frame(args.motion, tick)
                session.save(args.motion, tick, out, blink)
                blob = out.read_bytes()
                key = (tick, blink)
                assert snapshots.setdefault(key, blob) == blob
                print(tick, blink, *compare(live, packet, Glb(blob), blink=blink))
            assert len({snapshots[args.tick, blink] for blink in (0., .5, 1.)}) == 3
    elif args.sample_clips:
        with TemporaryDirectory() as tmp:
            out = Path(tmp)/'pose.glb'
            for slot, clip in session.clips.items():
                for tick in dict.fromkeys((clip.count-1, 0, clip.count//2)):
                    packet = session.frame(slot,tick)
                    session.save(slot,tick,out, args.blink)
                    print(slot,tick,*compare(live,packet,Glb(out.read_bytes()), blink=args.blink),flush=True)
    else:
        print(compare(live,session.frame(args.motion,args.tick),Glb(args.glb.read_bytes()), blink=args.blink))
