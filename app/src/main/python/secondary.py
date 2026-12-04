"""DOAX CAT chains for secondary vertex motion in the isolated viewer."""
import math
import struct
from array import array
from dataclasses import dataclass
from joints import inverse_affine
from model_format import companion_header, read_mesh
from model_skeleton import f32, identity, multiply, rotate, sine_cosine


def add(a, b):
    return tuple(x+y for x,y in zip(a,b))


def sub(a, b):
    return tuple(x-y for x,y in zip(a,b))


def scale(a, k):
    return tuple(x*k for x in a)


def lengthen(v, length):
    norm = math.hypot(*v)
    return scale(v,length/norm) if norm else v


def clamp(x, lo, hi):
    return max(lo, min(hi, x))


def transform(m, v, point=True):
    x,y,z = v
    return (x*m[0]+y*m[4]+z*m[8]+(m[12] if point else 0.),
            x*m[1]+y*m[5]+z*m[9]+(m[13] if point else 0.),
            x*m[2]+y*m[6]+z*m[10]+(m[14] if point else 0.))


@dataclass
class Strand:
    bone: int
    length: float
    gravity: float
    follow: float
    damping: float
    root: tuple
    bias: tuple
    decay: float
    rest_blend: float
    nodes: list
    contacts: list
    fixed: dict
    anchored_draw: bool = False
    rigid_objects: tuple = ()

    @property
    def draw_root(self):
        return (0., 0., 0.) if self.anchored_draw else self.root


def read_strands(model, cat, ordinals, selector, object_id, parent):
    _, _, section, end, _ = companion_header(cat)
    data = memoryview(cat)[section:end]
    obj, = struct.unpack_from('<I',model,40+4*object_id)
    weights, = struct.unpack_from('<I',model,obj+4)
    vertices, = struct.unpack_from('<I',model,obj+32)
    stride = 32 + 4*weights
    result = []
    for ordinal in ordinals:
        kind, p = struct.unpack_from('<2I',data,ordinal*8)
        count, bone, flags, mode = struct.unpack_from('<4B',data,p)
        contacts, resource, coords, copies = struct.unpack_from('<4I',data,p+72)
        selected = struct.unpack_from('<2H',data,resource)
        if (kind,bone,selected,mode) != (1,parent,(selector,object_id),1):
            raise ValueError('Unexpected CAT strand binding')
        nodes = []
        rigid = selector == 0xffd7
        if rigid and (coords or copies):
            raise ValueError('Unexpected rigid strand vertices')
        for _ in range(0 if rigid else count + (selector == 0xfff8)):
            rows = {}
            while True:
                point = struct.unpack_from('<3f',data,coords)
                coords += 16
                if point[0] == 999.:
                    break
                while True:
                    dst, = struct.unpack_from('<I',data,copies)
                    copies += 4
                    if dst == 0xffffffff:
                        break
                    vertex, remainder = divmod(dst & ~1, stride)
                    if remainder or vertex >= vertices:
                        raise ValueError('CAT strand destination outside vertex stream')
                    rows[vertex] = point
                    if not dst & 1:
                        break
            nodes.append(rows)
        shapes = []
        while data[contacts+1] != 255:
            joint, typ, _, _, *args = struct.unpack_from('<4B6f',data,contacts)
            if typ not in (1,3,4,7) or joint >= 32:
                raise ValueError('Unsupported strand contact')
            shapes.append((joint,typ,args))
            contacts += 28
        params = struct.unpack_from('<15f',data,p+4)
        fixed = nodes.pop(0) if selector == 0xfff8 else {}
        objects = struct.unpack_from(f'<{count}H',data,resource+2) if rigid else ()
        if rigid:
            nodes = [{} for _ in objects]
        result.append(Strand(bone,*params[:4],params[4:7],params[8:11],params[12],params[13],nodes,shapes,fixed,rigid_objects=objects))
    return result


def helena_strands(model, cat, ordinals=(8, 9, 10)):
    return read_strands(model, cat, ordinals, 0xfffe, 2, 1)


def spica_strands(model, cat):
    _, _, section, _, _ = companion_header(cat)
    count = 14
    if cat[section+8*count] != 0xff:
        raise ValueError('Unexpected Spica chain directory')
    return read_strands(model, cat, range(count), 0xfff9, 1, 0)


def project(p, kind, a):
    if kind == 7:
        # This CAT volume contains the link endpoint in the joint's local box.
        bounded = tuple(clamp(v, a[2*i], a[2*i+1]) for i, v in enumerate(p))
        return p if bounded == p else bounded
    if kind == 4:
        center, radius = a[:3],a[3]
    elif kind == 3:
        major = int(a[0])
        side, up = ((2,1),(0,2),(0,1))[major]
        center = list(p)
        center[major] = clamp(p[major],a[4],a[5])
        center[side], center[up], radius = a[1:4]
    else:
        if any(not a[2*k] < v < a[2*k+1] for k,v in enumerate(p)):
            return p
        radius = (a[5]-a[4])*.5
        center = (clamp(p[0], a[0]+radius,a[1]-radius),
                  clamp(p[1], a[2]+radius,a[3]-radius), (a[4]+a[5])*.5)
    delta = sub(p,center)
    size = math.hypot(*delta)
    if 0. < size < radius:
        return add(center,scale(delta,radius/size))
    return p


def collide(anchor, direction, length, contacts, worlds, inverses):
    end = add(anchor,direction)
    for joint,kind,args in contacts:
        local = transform(inverses[joint],end)
        moved = project(local,kind,args)
        if moved is not local:
            end = transform(worlds[joint],moved)
    direction = lengthen(sub(end,anchor),length)
    # Isolated viewer's flat floor, with the native stage clearance.
    if anchor[1]+direction[1] < .003:
        y = clamp(.003-anchor[1],-length,length)
        x,_,z = lengthen((direction[0],0.,direction[2]),math.sqrt(max(0.,length*length-y*y)))
        return (x,y,z)
    return direction


class Chain:
    def __init__(self, strand):
        self.strand = strand
        self.previous = []

    def step(self, worlds, inverses):
        s = self.strand
        matrix = worlds[s.bone]
        anchor = transform(matrix,s.root)
        bias = transform(matrix,s.bias,False)
        gravity = .5*s.gravity
        directions = []
        updated = []
        for i in range(len(s.nodes)):
            if self.previous:
                old_anchor, old_dir, old_velocity, old_shift = self.previous[i]
                shift = sub(old_anchor,anchor)
                velocity = scale(sub(add(old_velocity,shift),old_shift),s.damping)
                velocity = (velocity[0],velocity[1]-gravity,velocity[2])
                candidate = add(add(old_dir,scale(shift,s.follow)),add(velocity,bias))
            else:
                shift = (0.,0.,0.)
                velocity = (0.,-gravity/(1.-s.damping) if 0. <= s.damping < 1. else -gravity,0.)
                initial = add(bias,velocity)
                before = directions[-1] if directions else bias
                candidate = add(initial,scale(sub(before,initial),s.rest_blend))
            direct = collide(anchor,lengthen(candidate,s.length),s.length,s.contacts,worlds,inverses)
            updated.append((anchor,direct,velocity,shift))
            directions.append(direct)
            anchor = add(anchor,direct)
            bias = scale(bias,s.decay)
        self.previous = updated
        return directions


def local_frames(strand, directions, inverse):
    origin = strand.draw_root
    if strand.rigid_objects:
        from doax_rigid import bone_vector, xbox_length
        inverse = tuple(map(f32, inverse))
        to_turns, to_radians = f32(65536/math.tau), f32(math.tau/65536)
        for direction in directions:
            x, y, z = bone_vector(inverse, direction)
            angle_x = 32768 - int(math.atan2(z, y) * -to_turns)
            angle_z = int(math.atan2(x, xbox_length((y, z))) * to_turns)
            matrix = rotate(identity(), 0, f32(angle_x*to_radians))
            matrix = rotate(matrix, 2, f32(angle_z*to_radians))
            matrix[12:15] = origin
            yield matrix
            origin = transform(matrix, (0., -strand.length, 0.))
        return
    dirs = [transform(inverse, d, False) for d in directions]
    for i, d in enumerate(dirs):
        origin = add(origin,d)
        tangent = add(d,dirs[i+1]) if i+1<len(dirs) else d
        y = lengthen(tangent,-1.)
        z = lengthen((0.,-y[2],y[1]),1.)
        x = (y[1]*z[2]-y[2]*z[1], y[2]*z[0]-y[0]*z[2], y[0]*z[1]-y[1]*z[0])
        yield [*x,0.,*y,0.,*z,0.,*origin,1.]


class StrandTimeline:
    """Retain world-space link directions for a single clip; regenerate skin frames on demand."""
    def __init__(self, strands):
        from doax_rigid import RigidChain
        self.chains = [RigidChain(s) if s.rigid_objects else Chain(s) for s in strands]
        self.contact_bones = {s.bone for s in strands} | {j for s in strands for j,_,_ in s.contacts}
        self.samples = []
        self.strands = strands

    def at(self, tick, world_at, current):
        while len(self.samples) <= tick:
            frame = len(self.samples)
            world = current if frame == tick else world_at(frame)
            inverses = {i:inverse_affine(world[i]) for i in self.contact_bones}
            sample = array('f')
            for chain in self.chains:
                for d in chain.step(world,inverses):
                    sample.extend(d)
            self.samples.append(sample)
        sample = iter(self.samples[tick])
        matrices = []
        for s in self.strands:
            dirs = [tuple(next(sample) for _ in range(3)) for node in s.nodes]
            matrices.extend(local_frames(s,dirs,inverse_affine(current[s.bone])))
        return matrices


def translation_corners(span):
    # Every source point inside [-span, span]³ fits in this tetrahedron.
    return ((-span, -span, -span), (5*span, -span, -span),
            (-span, 5*span, -span), (-span, -span, 5*span))


def translation_weights(point, span):
    weights = tuple((v+span)/(6*span) for v in point)
    return (1.-sum(weights), *weights)


class HeadHair:
    """The native FFFE draw updates positions only; keep the head transform for normals."""
    object_id = 2

    def __init__(self, body, strands, compact=False):
        self.strands = strands
        obj, = struct.unpack_from('<I', body, 40 + 4*self.object_id)
        self.buffer, = struct.unpack_from('<I', body, obj+36)
        nodes = [row for strand in self.strands for row in strand.nodes]
        self.direct_nodes = {node for node, rows in enumerate(nodes)
                             if compact and len(set(rows.values())) < 4}
        span = max(abs(v) for rows in nodes for p in rows.values() for v in p)
        # Four translations interpolate each link's affine displacement while retaining
        # the game's undeformed normals. All authored source points lie in this tetrahedron.
        self.corners = translation_corners(span)
        self.vertices = {}
        for node, rows in enumerate(nodes):
            for vertex, point in rows.items():
                # The head draw submits CAT chains in order to one position buffer.
                # A later chain owns a shared vertex at reset and on every update.
                self.vertices[vertex] = node, point, translation_weights(point, span)

    def skin_matrix(self, head, link, corner):
        offset = sub(transform(link, corner), corner)
        matrix = list(head)
        matrix[12:15] = transform(head, offset)
        return matrix

    def bake(self, body, matrices):
        result = bytearray(body)
        for vertex, (node, point, _) in self.vertices.items():
            struct.pack_into('<3f', result, self.buffer+32*vertex, *transform(matrices[node],point))
        return result


class HelenaHair(HeadHair):
    head_slots = tuple(range(11))

    def __init__(self, body, cat):
        strands = helena_strands(body, cat, self.head_slots)
        super().__init__(body, strands, compact=True)
        # Only records 8–10 draw the ponytail and bow which need extra clearance.
        self.ponytail_start = sum(len(s.nodes) for s in strands[:8])
        self.ponytail = strands[8]
        nodes = [row for strand in strands[8:] for row in strand.nodes]
        self.clearance_shapes = [s for s in self.ponytail.contacts if s[0] != 1]
        # The primary CAT contacts stop at the arms. Include the two visible distal
        # hand meshes when a motion brings the hand behind the actor.
        for obj, bone in ((18,30),(36,31)):
            axes = zip(*read_mesh(body,obj).positions)
            bounds = tuple(v for axis in axes for v in (min(axis),max(axis)))
            self.clearance_shapes.append((bone, None, bounds))
        self.sections = [tuple(set(rows.values())) for rows in nodes]
        self.section_radii = [max(math.hypot(*point) for point in points) for points in self.sections]

    def clear_body(self, links, world):
        # Native contacts keep the link center out of the body. The authored ponytail and
        # bow have width. Use their forward extent and the original body contact volumes.
        back = transform(world[0], (0.,0.,-1.), False)
        head_back = transform(inverse_affine(world[1]), back, False)
        contacts = []
        for bone, kind, args in self.clearance_shapes:
            inverse = inverse_affine(world[bone])
            contacts.append((inverse, transform(inverse, back, False), kind, args))
        for link, points, section_radius in zip(links[self.ponytail_start:], self.sections, self.section_radii, strict=True):
            center = transform(world[1], link[12:15])
            # Project onto the actor's back axis before testing the link section.
            axes = [transform(world[1], link[k:k+3], False) for k in (0,4,8)]
            forward = [-sum(a*b for a,b in zip(axis,back)) for axis in axes]
            thickness = max(0., max(x*forward[0]+y*forward[1]+z*forward[2] for x,y,z in points))
            clearance = 0.
            for inverse, direction, kind, args in contacts:
                local = transform(inverse, center)
                padding = (thickness if kind is not None else section_radius + .5*self.ponytail.length) + .012
                if inside_contact(add(local,scale(direction,clearance)), kind, args, padding):
                    low, high = clearance, clearance+.5
                    for _ in range(10):
                        mid = (low+high)*.5
                        if inside_contact(add(local,scale(direction,mid)), kind, args, padding):
                            low = mid
                        else:
                            high = mid
                    clearance = high
            link[12:15] = add(link[12:15], scale(head_back,clearance))
        return links



def inside_contact(point, kind, args, padding):
    x,y,z = point
    if kind is None:
        return sum((v-clamp(v,args[2*i],args[2*i+1]))**2 for i,v in enumerate(point)) < padding*padding
    if kind == 1:
        xmin,xmax,ymin,ymax,zmin,zmax = args
        radius = (zmax-zmin)*.5
        delta = (x-clamp(x,xmin+radius,xmax-radius), y-clamp(y,ymin+radius,ymax-radius), z-(zmin+zmax)*.5)
    elif kind == 3:
        major = int(args[0])
        side, up = ((2,1),(0,2),(0,1))[major]
        delta = (point[major]-clamp(point[major],args[4],args[5]),point[side]-args[1],point[up]-args[2])
        radius = args[3]
    else:
        delta = (x-args[0], y-args[1], z-args[2])
        radius = args[3]
    return math.hypot(*delta) < radius+padding


@dataclass
class GarmentStream:
    buffer: int
    stride: int
    vertices: dict


# The native initial attachment draw evaluates its three zero-angle rotations.
# Each axis is multiplied by the game's approximate cos(0) twice.
SEED_SCALE = sine_cosine(0.)[1] ** 2


def tie_attachments(data, objects, parent=0, chains_per_object=4):
    """Read ordered draws from an object layout or a uniform group of attachments."""
    layout = objects if isinstance(objects, dict) else dict.fromkeys(objects, (parent, chains_per_object))
    for oid, slots, _ in attachment_records(data, layout):
        yield oid, slots


def attachment_records(data, layout, rigid_slots=()):
    count = sum(1+chains for parent, chains in layout.values())
    # Skirted Carnation models register their cloth before the accessory.
    first = int(struct.unpack_from('<I', data)[0] in (2, 0xf8))
    records = list(struct.iter_unpack('<2I', data[:8*(first+count+len(rigid_slots))]))
    attachments = [p for kind, p in records if kind == 0]
    chains = [slot for slot, (kind, _) in enumerate(records) if kind == 1 and slot not in rigid_slots]
    if (len(attachments) != len(layout) or len(chains) != count-len(layout)
            or data[8*(first+count+len(rigid_slots))] != 0xff):
        raise ValueError('Unexpected costume attachment directory')
    chains_by_object = {oid: [] for oid in layout}
    for slot in chains:
        resource, = struct.unpack_from('<I', data, records[slot][1]+76)
        selector, oid = struct.unpack_from('<2H', data, resource)
        if selector != 0xfff8 or oid not in chains_by_object:
            raise ValueError('Unexpected costume strand target')
        chains_by_object[oid].append(slot)
    if {data[p+5] for p in attachments} != set(layout) or any(
            len(slots) != layout[oid][1] for oid, slots in chains_by_object.items()):
        raise ValueError('Unexpected costume attachment objects')
    for p in attachments:
        oid = data[p+5]
        parent, _ = layout[oid]
        offset = struct.unpack_from('<3f', data, p+52)
        valid_attachment = (
            bytes(data[p:p+12]) == bytes((0,parent,0,0,0xfd,oid,0,0,0,0,0,0))
            and struct.unpack_from('<3f', data, p+36) == ((.5, .5, .5) if parent == 239 else (1., 1., 1.))
            and (offset == (0.,0.,0.) or ((not chains_by_object[oid] or parent == 239) and all(map(math.isfinite, offset)))))
        if not valid_attachment:
            raise ValueError('Unexpected costume attachment transform')
        yield oid, chains_by_object[oid], offset


class GarmentStrands:
    def __init__(self, model, cat, outfit, single=False, *, objects=None, parent=0, chains_per_object=4, compact_skin=False, layout=None, vertex_update=False, rigid=False):
        self.compact_skin = compact_skin
        self.strands = []
        self.streams = {}
        self.extra_draws = []
        self.anchor_shapes = None
        self.anchored_objects = {}

        self.rigid_draws = []
        if vertex_update:
            self.add_stream(model, 0, read_strands(model, cat, (0,), 0xfff9, 0, 2))
            return
        if outfit in (18, 19, 20):
            self.add_stream(model, 1, spica_strands(model, cat))
            return
        _, _, section, end, _ = companion_header(cat)
        data = memoryview(cat)[section:end]
        if layout is None:
            if objects is None:
                objects = (2,) if single else (2, 3)
            layout = dict.fromkeys(objects, (parent, chains_per_object))
        if struct.unpack_from('<I', data)[0] == 0xf8:
            from chest import bindings
            anchor, = struct.unpack_from('<I', data, 4)
            self.anchor_offset = struct.unpack_from('<3f', data, anchor+20)
            resource, copies = (struct.unpack_from('<I', data, anchor+i)[0] for i in (76,84))
            selector, source = struct.unpack_from('<2H', data, resource)
            (_, start, stride, size), = read_mesh(model, source).streams
            offset, = struct.unpack_from('<I', data, copies)
            vertex, flag = divmod(offset,stride)
            if selector != 0xfff8 or vertex >= size or flag > 1:
                raise ValueError('Unexpected wardrobe anchor')
            self.anchor_shapes = bindings(model,cat)[source][start+vertex*stride]
        rigid_slots = []
        if rigid:
            for slot, (kind, pos) in enumerate(struct.iter_unpack('<II', data[:len(data)//8*8])):
                if kind == 255:
                    break
                if kind == 1:
                    resource, = struct.unpack_from('<I',data,pos+76)
                    if struct.unpack_from('<H',data,resource)[0] == 0xffd7:
                        rigid_slots.append(slot)
        for oid, slots, offset in attachment_records(data, layout, rigid_slots):
            parent, _ = layout[oid]
            draw = dict(object=oid, bone=0 if parent == 239 else parent)
            if parent == 239:
                draw['scale'] = .5
            if any(offset):
                draw['local_offset'] = offset
            self.extra_draws.append(draw)
            if slots:
                chain_parent = data[struct.unpack_from('<I',data,8*slots[0]+4)[0]+1]
                strands = read_strands(model, cat, slots, 0xfff8, oid, chain_parent)
                if chain_parent == 239:
                    for strand in strands:
                        strand.bone, strand.anchored_draw = 0, True
                if chain_parent == 239 or parent == 239:
                    if self.anchor_shapes is None:
                        raise ValueError('Missing wardrobe anchor')
                    self.anchored_objects[oid] = parent == 239
                self.add_stream(model, oid, strands)
                if chain_parent == 239 and len(self.streams[oid].vertices) != len(read_mesh(model,oid).positions):
                    raise ValueError('Partial anchored costume draw')

        for slot in rigid_slots:
            pos, = struct.unpack_from('<I',data,8*slot+4)
            resource, = struct.unpack_from('<I',data,pos+76)
            oid, = struct.unpack_from('<H',data,resource+2)
            parent = data[pos+1]
            strand, = read_strands(model,cat,[slot],0xffd7,oid,parent)
            if parent in (238,239):
                strand.bone, strand.anchored_draw = 0, True
            start = sum(len(s.nodes) for s in self.strands)
            for i, obj in enumerate(strand.rigid_objects):
                self.rigid_draws.append(dict(object=obj, bone=strand.bone, link=start+i, anchor=parent))
            self.strands.append(strand)

    def rigid_at(self, links, world, weight):
        anchor = self.anchor_at(weight) if self.anchor_shapes else None
        result = []
        for draw in self.rigid_draws:
            local = links[draw['link']]
            if draw['anchor'] in (238,239):
                shift = self.anchor_offset if draw['anchor'] == 239 else (.002,-.005,-.002)
                local = list(local)
                local[12:15] = add(local[12:15],add(anchor,shift))
            result.append(multiply(local,world[draw['bone']]))
        return result

    def anchor_at(self, weight):
        from chest import posed_positions
        point, = posed_positions([self.anchor_shapes[0]], [(0, self.anchor_shapes)], weight)
        return point

    def draws_at(self, tick, weight):
        if not self.anchored_objects:
            return self.extra_draws
        point = add(self.anchor_at(weight), self.anchor_offset)
        return [dict(draw,local_offset=scale(point, SEED_SCALE) if tick == 0 else point)
                if draw['object'] in self.anchored_objects and (tick or not self.anchored_objects[draw['object']])
                else draw for draw in self.extra_draws]

    def add_stream(self, model, oid, strands):
        obj, = struct.unpack_from('<I', model, 40+4*oid)
        weights, = struct.unpack_from('<I', model, obj+4)
        address, = struct.unpack_from('<I', model, obj+36)
        vertices = {}
        node = sum(len(s.nodes) for s in self.strands)
        for strand in strands:
            # The native vertex writer processes CAT records in directory order.
            # A later strand can own a destination also present in an earlier ring.
            for v, point in strand.fixed.items():
                vertices[v] = None, add(strand.draw_root, point)
            for rows in strand.nodes:
                for v, point in rows.items():
                    vertices[v] = node, point
                node += 1
        self.strands.extend(strands)
        self.streams[oid] = GarmentStream(address, 32+4*weights, vertices)

    def bake(self, model, matrices):
        result = bytearray(model)
        for stream in self.streams.values():
            for vertex, (node, point) in stream.vertices.items():
                position = point if node is None else transform(matrices[node], point)
                struct.pack_into('<3f', result, stream.buffer + stream.stride*vertex, *position)
        return result


# Every wearer of these registered US outfits has the two rigid tie draws and
# eight chains verified against the XBE. Each load uses the wearer's own CAT.
TIE_OUTFITS = frozenset((*range(1, 10), 11, 12, *range(24, 31), *range(106, 109),
                         *range(121, 124), *range(130, 133), *range(231, 238),
                         *range(242, 245), *range(292, 295), *range(313, 323)))


def paired_ties(wearer):
    return TIE_OUTFITS | {299, 308} if wearer == 'christie' else TIE_OUTFITS


# Single rigid attachment and four CAT chains, verified on each wearer.
COMMON_SINGLE_TIES = frozenset((*range(53, 58), *range(112, 115), *range(214, 218),
                                *range(238, 242), *range(255, 259), 326, 327))
SINGLE_TIES = {
    "hitomi": COMMON_SINGLE_TIES,
    "ayane": COMMON_SINGLE_TIES,
    "kasumi": COMMON_SINGLE_TIES,
    "tina": COMMON_SINGLE_TIES,
    "helena": COMMON_SINGLE_TIES,
    "leifang": COMMON_SINGLE_TIES | {124},
    "lisa": COMMON_SINGLE_TIES,
    "christie": COMMON_SINGLE_TIES,
}


def tie_objects(outfit, wearer):
    if outfit in SINGLE_TIES.get(wearer, ()):
        return (2,)
    if outfit in paired_ties(wearer):
        return (2, 3)
    if outfit in (21, 22, 23):
        return (3, 4)
    if outfit == 85 and wearer == "leifang":
        return (0,)
    if outfit in (84, 85, 86, 87) or (outfit == 266 and wearer == "lisa"):
        return (3,)
    if outfit in (305, 306, 307, 323, 324, 325):
        return (4,)
    return ()


# Both hip draws are bound to bone 2 and have matching chain counts.
HIP_TIE_CHAINS = {**dict.fromkeys(range(13, 17), 4), **dict.fromkeys(range(40, 44), 3)}


# Each rigid draw carries five chains on the pelvis. The full-width links use
# four affine translations per link to fit the Filament palette.
WIDE_HIP_TIES = {
    **dict.fromkeys((*range(116, 121), *range(194, 199)), (2, 3)),
    **dict.fromkeys((174, 175), (2,)),
    **dict.fromkeys(range(223, 228), (3,)),
}


# Upper ties use the root, lower ties use the pelvis. The CAT gives the draw order.
MIXED_TIE_OUTFITS = frozenset((31, 32, *range(205, 214), *range(248, 255),
                              *range(267, 273), 288, 289, 290))
MIXED_TIE_LAYOUT = {2: (0, 4), 3: (0, 4), 4: (2, 5), 5: (2, 5)}


def verified_tie_layout(outfit, wearer):
    if 125 <= outfit <= 129:
        return {2:(0,3), 3:(0,3), 4:(2,5), 5:(2,5)}
    if 81 <= outfit <= 83:
        return {2:(0,3), 3:(2,3), 4:(2,3)}
    if 134 <= outfit <= 137:
        return {3:(0,5)}
    if 167 <= outfit <= 169:
        return {2:(239,5)}
    if wearer == 'ayane' and outfit == 173:
        return {3:(0,5), 4:(0,4)}
    if wearer == 'hitomi' and outfit == 204:
        return dict.fromkeys((2,3,4),(0,5))
    if outfit in MIXED_TIE_OUTFITS:
        return MIXED_TIE_LAYOUT
    if 33 <= outfit <= 38:
        return {6: (0, 0), 7: (2, 5), 8: (2, 5)}
    if outfit in (109, 110, 111):
        first = 1 if wearer == 'christie' else 2
        return {first: (0, 4), first+1: (2, 5), first+2: (2, 5)}
    if 63 <= outfit <= 68:
        return {3 if wearer == 'tina' else 2: (0, 3)}
    if wearer == 'tina' and outfit == 17:
        return {2:(0,4),3:(2,5)}
    if wearer == 'hitomi' and outfit in (218, 245):
        return {4 if outfit == 218 else 3: (0, 3)}
    if wearer == 'kasumi' and outfit == 48:
        return {4: (2, 5), 5: (2, 5)}
    return None


RACCOON_OUTFITS = {'ayane':193, 'tina':39, 'helena':115, 'lisa':291, 'christie':328}


def garment_strands(model, cat, outfit, wearer):
    if RACCOON_OUTFITS.get(wearer) == outfit:
        return GarmentStrands(model,cat,outfit,vertex_update=True)

    if outfit in (75,76,283) or (wearer == 'tina' and outfit == 10):
        return GarmentStrands(model,cat,outfit,layout={2:(0,4)} if outfit == 10 else {},
                             compact_skin=True,rigid=True)
    if outfit in (18, 19, 20):
        return GarmentStrands(model, cat, outfit)
    layout = verified_tie_layout(outfit, wearer)
    if layout:
        return GarmentStrands(model, cat, outfit, layout=layout, compact_skin=True)
    if outfit in WIDE_HIP_TIES:
        return GarmentStrands(model, cat, outfit, objects=WIDE_HIP_TIES[outfit], parent=2,
                              chains_per_object=5, compact_skin=True)
    if outfit in HIP_TIE_CHAINS:
        return GarmentStrands(model, cat, outfit, objects=(2, 3), parent=2,
                              chains_per_object=HIP_TIE_CHAINS[outfit])
    objects = tie_objects(outfit, wearer)
    if objects:
        return GarmentStrands(model, cat, outfit, objects=objects)
    return None
