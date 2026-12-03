"""Compare rigid costume accessory draws with the DOA3 Japan 3.1 renderer."""
import argparse
import math
from pathlib import Path
import struct

from unicorn import UC_HOOK_CODE
from unicorn.x86_const import UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDX, UC_X86_REG_EDI

from check_fighting_hair import Replay
from check_reference import Glb
from doa3_motion import pose_matrices
from fighting_hair import upper_offsets
from playback import gl_matrix
from viewer_session import open_session


def check(session, slot, tick, glb):
    native = Replay(False, session.rig, session.model, session.cat, register_hair=False)
    start, end = struct.unpack_from('<2I', session.cat, 8)
    section = session.cat[start:end]
    offsets = upper_offsets(False, session.rig, 17, session.select)
    worlds = pose_matrices(session.rig, offsets, session.clips[slot].sample(tick))
    for i, matrix in enumerate(worlds):
        native.cpu.mem_write(native.worlds+64*i, struct.pack('<16f', *matrix))
    draws = []
    def capture(cpu, ip, size, user):
        draws.append((cpu.reg_read(UC_X86_REG_EAX), struct.unpack('<16f', cpu.mem_read(0xa49220,64))))
    native.cpu.mem_write(0x17d900,b'\xc3')
    native.cpu.hook_add(UC_HOOK_CODE, capture, begin=0x17d900, end=0x17d900)
    record, state = 0x1100000, 0x1101000
    for at in range(0,len(section)-7,8):
        tag, p = struct.unpack_from('<2I', section, at)
        if tag == 255:
            break
        if tag != 3 or section[p+2] != 1:
            continue
        obj, = struct.unpack_from('<H', section, p)
        native.install_buffer(session.model,obj)
        native.cpu.mem_write(record, section[p:p+28])
        native.cpu.reg_write(UC_X86_REG_ECX,record)
        native.cpu.reg_write(UC_X86_REG_EDX,state)
        native.call(0x43740)
        native.cpu.reg_write(UC_X86_REG_EDI,state)
        native.call(0x437a0)
        pointer, matrix = draws[-1]
        assert pointer == native.read(native.objects+4*obj)
        node, = (n for n in glb.doc['nodes'] if n['name']==f'{session.stem}_obj_{obj}')
        assert max(abs(a-b) for a,b in zip(node['matrix'],gl_matrix(matrix),strict=True)) < 1e-5
        attr = glb.doc['meshes'][node['mesh']]['primitives'][0]['attributes']['POSITION']
        actual = struct.iter_unpack('<3f',glb.view(glb.doc['accessors'][attr]['bufferView']))
        raw = native.cpu.mem_read(native.buffers[obj],native.vertex_counts[obj]*32)
        for (x,y,z), point in zip(struct.iter_unpack('<3f20x',raw),actual,strict=True):
            assert math.dist((x,y,-z),point) < 1e-6
    assert draws


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso',type=Path)
    parser.add_argument('glb',type=Path)
    parser.add_argument('--character',default='kasumi')
    parser.add_argument('--costume',type=int,required=True)
    parser.add_argument('--motion',type=int,default=12)
    parser.add_argument('--tick',type=int,default=17)
    args=parser.parse_args()
    with args.iso.open('rb') as f:
        session=open_session(f.fileno(),args.character,-1,args.costume,args.character)
    check(session,args.motion,args.tick,Glb(args.glb.read_bytes()))
