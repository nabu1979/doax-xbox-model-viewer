"""Static bend of CAT section four, in the local coordinates of bone A.

Based on the format and algorithms documented in doaxvb-re/docs/body-joints.md.
Callers authenticate both buffers before interpreting their offsets.
"""
import math
import struct
from model_skeleton import multiply

END = 0xffffffff


def xyz(m, v, point=False):
    return [sum(v[i] * m[4*i+k] for i in range(3)) + (m[12+k] if point else 0.)
            for k in range(3)]


def unit(v):
    length = math.hypot(*v)
    return [x/length for x in v] if length else v


def orthogonal(v, axis):
    dot = sum(a*b for a, b in zip(v, axis))
    return [x-dot*y for x, y in zip(v, axis)]


def inverse_affine(m):
    # The game's approximate rotations are not exactly orthonormal.
    a,b,c = m[:3]
    d,e,f = m[4:7]
    g,h,i = m[8:11]
    det = a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g)
    inv = [v/det for v in (e*i-f*h, c*h-b*i, b*f-c*e, 0,
                            f*g-d*i, a*i-c*g, c*d-a*f, 0,
                            d*h-e*g, b*g-a*h, a*e-b*d, 0)] + [0.,0.,0.,1.]
    inv[12:15] = xyz(inv, [-x for x in m[12:15]])
    return inv


def frames(relative, data):
    axes = []
    for i in range(3):
        a = data[8*i:8*i+3]
        b = xyz(relative, data[8*i+4:8*i+7])
        axes.append((a, b, unit([x+y for x,y in zip(a,b)])))
    origin = xyz(relative, data[32:35], True)
    axes.append((data[24:27], xyz(relative, data[28:31], True),
                 [(a+b)*0.5 for a,b in zip(origin, data[36:39])]))
    return axes


def blended(axes, step):
    t = step/16.
    weights = ((1-t)*(1-2*t), t*(2*t-1), 4*t*(1-t))
    x,y,z,o = [[sum(a*w for a,w in zip(values,weights)) for values in zip(*row)]
               for row in axes]
    z = unit(z)
    y = unit(orthogonal(y,z))
    x = unit(orthogonal(orthogonal(x,z),y))
    return [*x,0.,*y,0.,*z,0.,*o,1.]


def bend(model, cat, world):
    buf = bytearray(model)
    attachments = []
    def word(p):
        return struct.unpack_from('<I', cat, p)[0]
    def words(p):
        while True:
            yield word(p)
            p += 4
    def vertices(obj):
        obj_pos = struct.unpack_from('<I', buf, 40+obj*4)[0]
        return struct.unpack_from('<I', buf, obj_pos+36)[0]

    salt = (word(0)//43)*2537//67
    for _ in range(3):
        salt = salt*59//67
    base = (word(16)-salt) & END
    for entry in words(base):
        if entry == 0:
            break
        if entry == 1:
            continue
        p = base+entry
        interior, frame, obj, a, b, flags = struct.unpack_from('<2I4B',cat,p)
        if a in (3,9) and flags & 8:
            continue
        attachments.append(dict(object=obj,bone=a))
        b = {(4,8):30, (10,14):31}.get((a,b),b)
        relative = multiply(world[b], inverse_affine(world[a]))
        for i,flag in enumerate((16,32)):
            link = word(p+12+i*4) if flags & flag else 0
            if not link:
                continue
            base_v = vertices(word(base+link))
            stream = words(base+link+4)
            for source in stream:
                if source == END:
                    break
                src = base_v + (source & ~1)
                n = 3 if source & 1 else 6
                if flag == 16:
                    values = struct.unpack_from('<'+str(n)+'f',buf,src)
                else:
                    values = xyz(relative,struct.unpack_from('<3f',buf,src),True)
                    if n == 6:
                        values += xyz(relative,struct.unpack_from('<3f',buf,src+24))
                for target in stream:
                    if target == END:
                        break
                    struct.pack_into('<'+str(n)+'f',buf,base_v+target,*values)
        axes = frames(relative, struct.unpack_from('<40f',cat,base+frame))
        source = base+frame+160
        stream = words(base+interior)
        target_base = vertices(obj)
        matrix = relative
        for step in stream:
            if step == 0:
                break
            if step < 16:
                matrix = blended(axes,step)
            for target in stream:
                if target == END:
                    break
                v = struct.unpack_from('<8f',cat,source)
                source += 32
                output = xyz(matrix,v,True) + xyz(matrix,v[4:])
                while target != END:
                    struct.pack_into('<6f',buf,target_base+target,*output)
                    target = next(stream)
    return buf, attachments
