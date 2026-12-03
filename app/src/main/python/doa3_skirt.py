"""Keep the verified DOA3 skirt rings outside the animated thigh meshes."""
import math
import struct

from joints import inverse_affine, xyz
from model_skeleton import multiply
from playback import mirror


class SkirtContact:
    stems = {'kas06', 'kas07', 'kas08', 'kas11', 'kas12', 'kas13', 'kas14', 'kas15', 'kas16'}

    @classmethod
    def for_costume(cls, model, cat, draws, read_mesh, select, stem):
        if select == 5 and stem.lower() in cls.stems:
            return cls(model, cat, draws, read_mesh)
        if select == 14 and stem.lower() == 'kor09':
            return cls(model, cat, draws, read_mesh, expected_object=3)
        return None

    def __init__(self, model, cat, draws, read_mesh, *, expected_object=6):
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
        if (mode, space, self.parent, separate, self.obj, columns, flags) != (0,1,2,0,expected_object,16,255) or levels not in (5,6):
            raise ValueError('Unexpected skirt layout')
        _, dest, contacts = struct.unpack_from('<3I', data, offset+64)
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
        self.copies = {}
        for _ in range(columns):
            for _ in range(levels):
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
        # Capture the complete original fabric draws. The six-level skirt
        # includes a fixed waistband whose upper vertices are outside the CAT
        # destination table. Torso materials only meet it at the sewn seam.
        moving = self.copies.keys()
        fabric = [indices for _, indices in mesh.subsets if any(v in moving for v in indices)]
        positions = list(map(mirror, mesh.positions))
        canonical = {positions[v]: key for v,key in self.copies.items()}
        for indices in fabric:
            for vertex in indices:
                canonical.setdefault(positions[vertex], vertex)
        self.copies = {i: canonical[p] for i,p in enumerate(positions) if p in canonical}
        self.rest = {key: p for p,key in canonical.items()}
        limits = {}
        for indices in fabric:
            for i in range(0,len(indices),3):
                vertices = [self.copies[v] for v in indices[i:i+3]]
                pts = [self.rest[v] for v in vertices]
                angle = math.atan2(sum(p[2] for p in pts), sum(p[0] for p in pts))
                # Neighboring faces can reuse a direction and height range.
                # Round heights outward so the complete face stays in range.
                sector = round(angle * 32 / math.tau) % 32
                low = math.floor(min(p[1] for p in pts)*100)
                high = math.ceil(max(p[1] for p in pts)*100)
                limits.setdefault((low,high,sector), set()).update(vertices)
        self.heights = sorted({h for low,high,_ in limits for h in (low,high)})
        self.bands = {}
        for (low,high,sector),vertices in limits.items():
            dx, dz = math.cos(sector*math.tau/32), math.sin(sector*math.tau/32)
            radii = [(v,dx*self.rest[v][0]+dz*self.rest[v][2]) for v in vertices]
            if any(r <= 0 for _,r in radii):
                raise ValueError('Cloth triangle spans both sides of the pelvis')
            self.bands.setdefault((low,high), []).append((dx,dz,radii))

    def points(self, worlds):
        inverse = inverse_affine(worlds[self.parent])
        cuts = {h: [] for h in self.heights}
        vertices = []
        for bone, points, edges in self.thighs:
            matrix = multiply(worlds[bone], inverse)
            posed = [xyz(matrix, p, True) for p in points]
            vertices.extend(posed)
            for a,b in edges:
                ax,ay,az = posed[a]
                bx,by,bz = posed[b]
                if ay > by:
                    ax,ay,az,bx,by,bz = bx,by,bz,ax,ay,az
                if by == ay:
                    continue  # Both endpoints are already in the closed slab.
                for h in self.heights:
                    y = h/100
                    if ay < y < by:
                        t = (y-ay)/(by-ay)
                        cuts[h].append((ax+t*(bx-ax), az+t*(bz-az)))

        scales = dict.fromkeys(self.rest, 1.)
        for (low,high), planes in self.bands.items():
            # Vertices of triangles clipped by both height planes suffice to
            # find their maximum projection in any horizontal direction.
            section = cuts[low] + cuts[high]
            section.extend((x,z) for x,y,z in vertices if low/100 <= y <= high/100)
            if not section:
                continue
            for dx,dz,radii in planes:
                limit = max(dx*x + dz*z for x,z in section) + .004
                for v,r in radii:
                    scales[v] = max(scales[v], limit/r)
        return {v: (x*scales[v], y, z*scales[v]) for v,(x,y,z) in self.rest.items()}
