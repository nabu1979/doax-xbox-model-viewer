"""Keep the verified DOA3 skirt rings outside the animated thigh meshes."""
import math
import struct

from joints import inverse_affine, xyz
from model_skeleton import multiply
from playback import mirror


class SkirtContact:
    stems = {'kas06', 'kas08'}

    def __init__(self, model, cat, draws, read_mesh):
        start, end = struct.unpack_from('<2I', cat, 8)
        data = memoryview(cat)[start:end]
        for at in range(0, len(data)-7, 8):
            kind, offset = struct.unpack_from('<2I', data, at)
            if kind == 255:
                raise ValueError('Missing skirt')
            if kind == 2:
                break
        else:
            raise ValueError('Unterminated cloth directory')
        mode, space, self.parent, separate, self.obj, columns, levels, flags = struct.unpack_from('<8B', data, offset)
        if (mode, space, self.parent, separate, self.obj, columns, levels, flags) != (0,1,2,0,6,16,5,255):
            raise ValueError('Unexpected skirt layout')
        roots, dest, contacts = struct.unpack_from('<3I', data, offset+64)
        legs = []
        while data[contacts+1] != 255:
            bone, shape = struct.unpack_from('<2B', data, contacts)
            if shape == 7:
                legs.append(bone)
            contacts += 28
        if legs != [6,12] or (self.parent,self.obj) not in draws:
            raise ValueError('Unexpected skirt attachment or thigh contacts')
        self.thighs = []
        for bone in legs:
            obj, = (obj for slot,obj in draws if slot == bone)
            mesh = read_mesh(model, obj, base_color_only=True)
            # Duplicate vertices at UV seams describe the same collision surface.
            points = list(dict.fromkeys(mesh.positions))
            lookup = {p: i for i,p in enumerate(points)}
            ids = [lookup[p] for p in mesh.positions]
            edges = set()
            for _, indices in mesh.subsets:
                for i in range(0,len(indices),3):
                    a,b,c = (ids[v] for v in indices[i:i+3])
                    edges.update(tuple(sorted(pair)) for pair in ((a,b),(b,c),(c,a)) if pair[0] != pair[1])
            self.thighs.append((bone, [mirror(p) for p in points], sorted(edges)))

        mesh = read_mesh(model, self.obj, base_color_only=True)
        rings = [[] for _ in range(levels)]
        self.copies = {}
        for column in range(columns):
            for ring in rings:
                copies = []
                while True:
                    encoded, = struct.unpack_from('<I', data, dest)
                    dest += 4
                    vertex, flag = divmod(encoded, 32)
                    if flag not in (0,1) or vertex >= len(mesh.positions) or vertex in self.copies:
                        raise ValueError('Invalid skirt vertex destination')
                    copies.append(vertex)
                    self.copies[vertex] = copies[0]
                    if not flag:
                        break
                point = mesh.positions[copies[0]]
                if any(mesh.positions[v] != point for v in copies):
                    raise ValueError('Skirt seam copies do not coincide')
                ring.append((copies[0], mirror(point)))
        # Include the sewn upper edge in the contact envelope. Its corners
        # share positions with the neighbouring waist surface in this mesh.
        waist = []
        for column in range(columns):
            anchor = struct.unpack_from('<3f', data, roots+16*column)
            vertices = [v for v,p in enumerate(mesh.positions) if math.dist(mirror(p),anchor) < 2e-6]
            if not vertices:
                raise ValueError('Missing skirt waist seam')
            waist.append((vertices[0], mirror(mesh.positions[vertices[0]])))
            for vertex in vertices:
                self.copies[vertex] = vertices[0]
        rings.insert(0, waist)
        self.rings = []
        self.heights = {}
        for ring in rings:
            level = max(p[1] for _,p in ring)
            self.heights.update((v,p[1]) for v,p in ring)
            planes = []
            for i, (_, (x,y,z)) in enumerate(ring):
                _, (bx,_,bz) = ring[(i+1)%columns]
                nx,nz = bz-z, x-bx
                length = math.hypot(nx,nz)
                nx,nz = nx/length, nz/length
                if nx*x+nz*z <= 0:
                    raise ValueError('Unexpected skirt ring winding or height')
                planes.append((nx, nz, nx*x+nz*z))
            self.rings.append((level, [v for v,_ in ring], planes))

    def points(self, worlds):
        # In pelvis space, intersect both moving thighs with each hem level.
        # The support line of each panel keeps its original position until a
        # thigh would cross it. Adjacent panels share their corrected corner.
        inverse = inverse_affine(worlds[self.parent])
        sections = [[] for _ in self.rings]
        bands = [[] for _ in self.rings[1:]]
        for bone, points, edges in self.thighs:
            matrix = multiply(worlds[bone], inverse)
            posed = [xyz(matrix, p, True) for p in points]
            for band, upper, lower in zip(bands, self.rings, self.rings[1:]):
                band.extend((x,z) for x,y,z in posed if lower[0] <= y <= upper[0])
            for a,b in edges:
                ax,ay,az = posed[a]
                bx,by,bz = posed[b]
                if ay > by:
                    ax,ay,az,bx,by,bz = bx,by,bz,ax,ay,az
                for (y,_,_), sample in zip(self.rings, sections):
                    if ay <= y <= by:
                        if ay == by:
                            sample.extend(((ax,az),(bx,bz)))
                        else:
                            t = (y-ay)/(by-ay)
                            sample.append((ax+t*(bx-ax), az+t*(bz-az)))
        # A thigh triangle may bulge between two rings. Its clipped polygon
        # is bounded by the cuts at both heights and vertices inside the slab.
        for i, band in enumerate(bands):
            band.extend(sections[i])
            band.extend(sections[i+1])
        result = {}
        for j, (y, ids, planes) in enumerate(self.rings):
            sample = [p for band in bands[max(0,j-1):j+1] for p in band]
            supports = [max(base, max((nx*x+nz*z + .004 for x,z in sample), default=base))
                        for nx,nz,base in planes]
            for i,vertex in enumerate(ids):
                ax,az,_ = planes[i-1]
                bx,bz,_ = planes[i]
                d,e = supports[i-1], supports[i]
                det = ax*bz-az*bx
                result[vertex] = ((d*bz-az*e)/det, self.heights[vertex], (ax*e-d*bx)/det)
        return result
