"""Track both sides of all 52 Kasumi neck boundary edges across exported poses."""
import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
from itertools import product
import math
from pathlib import Path
import struct

from check_reference import Glb
from joints import xyz
from model_pose import identity, multiply, translation


@dataclass
class Geometry:
    vertices: list
    indices: tuple


def read_geometry(path):
    model = Glb(path.read_bytes())
    meshes = {}

    def visit(index, parent):
        node = model.doc['nodes'][index]
        local = node.get('matrix') or translation(node.get('translation', (0, 0, 0)))
        world = multiply(local, parent)
        if 'mesh' in node:
            obj = int(node['name'].removeprefix('kas00_obj_'))
            primitives = model.doc['meshes'][node['mesh']]['primitives']
            positions, = {p['attributes']['POSITION'] for p in primitives}
            view = model.doc['accessors'][positions]['bufferView']
            vertices = [xyz(world, v, True) for v in struct.iter_unpack('<3f', model.view(view))]
            indices = tuple(i for p in primitives for i, in model.values(p['indices']))
            meshes[obj] = Geometry(vertices, indices)
        for child in node.get('children', []):
            visit(child, world)

    for node in model.doc['scenes'][model.doc['scene']]['nodes']:
        visit(node, identity())
    return meshes


def read_bust(path, *, torso=False):
    meshes = read_geometry(path)
    expected = {1, 2, 3, 11, 30} | ({4, 44} if torso else set())
    if set(meshes) != expected:
        raise ValueError("Expected a kas00 bust with head, eyes, chest and neck")
    return meshes


def boundary(geometry):
    # Weld coincident material/UV splits only for topology. Keep every original
    # index so a duplicate that separates in a later pose is still measured.
    groups = defaultdict(list)
    keys = [tuple(round(x, 6) for x in point) for point in geometry.vertices]
    for i, key in enumerate(keys):
        groups[key].append(i)
    uses = Counter()
    for start in range(0, len(geometry.indices), 3):
        i, j, k = geometry.indices[start:start+3]
        a, b, c = keys[i], keys[j], keys[k]
        if len({a, b, c}) == 3:
            uses.update(tuple(sorted(pair)) for pair in ((a, b), (b, c), (c, a)))
    edges = {e for e, count in uses.items() if count == 1}
    return edges, {key: groups[key] for edge in edges for key in edge}


def bind_seams(neutral):
    edges, groups = boundary(neutral[30])
    matched = Counter()
    links = set()
    for part, expected in ((1, 24), (11, 28)):
        neighbors, vertices = boundary(neutral[part])
        nearest = {}
        for key in groups:
            neighbor = min(vertices, key=lambda point: math.dist(key, point))
            if math.dist(key, neighbor) < 1e-5:
                nearest[key] = neighbor
        matched_here = 0
        for edge in edges:
            if all(key in nearest for key in edge) and tuple(sorted(nearest[k] for k in edge)) in neighbors:
                matched[edge] += 1
                matched_here += 1
                for key in edge:
                    links.update((i, part, j) for i, j in product(groups[key], vertices[nearest[key]]))
        if matched_here != expected:
            raise ValueError(f"OBJ {part}: expected {expected} neck seam edges, found {matched_here}")
    if len(edges) != 52 or any(matched[edge] != 1 for edge in edges):
        raise ValueError("Missing or ambiguous open neck edge")
    return sorted(links)


def bind_waist(neutral):
    edges, groups = boundary(neutral[44])
    # All waist boundary vertices land on torso or pelvis vertices. Four
    # original edges have no matching open edge, so track their endpoints too.
    covered, matched, links = set(), set(), set()
    for part, expected in ((11, 28), (4, 42)):
        neighbors, _ = boundary(neutral[part])
        points = neutral[part].vertices
        near = {key: [j for j, v in enumerate(points) if math.dist(key, v) < 1e-5]
                for key in groups}
        adjacent = set()
        for edge in edges:
            if all(near[key] for key in edge):
                covered.add(edge)
                coords = [tuple(round(v, 6) for v in points[near[key][0]]) for key in edge]
                if tuple(sorted(coords)) in neighbors:
                    adjacent.add(edge)
                for key in edge:
                    links.update((i, part, j) for i, j in product(groups[key], near[key]))
        if len(adjacent) != expected:
            raise ValueError(f"OBJ {part}: expected {expected} adjacent waist edges, found {len(adjacent)}")
        matched.update(adjacent)
    if len(edges) != 74 or covered != edges or len(matched) != 70 or len(links) != 88:
        raise ValueError("Unexpected kas00 waist boundary")
    return sorted(links)


def check_pose(neutral, links, pose, *, joint=30):
    for obj in neutral:
        if (len(neutral[obj].vertices) != len(pose[obj].vertices)
                or neutral[obj].indices != pose[obj].indices):
            raise ValueError(f"OBJ {obj}: topology changed")
    distances = [math.dist(pose[joint].vertices[i], pose[part].vertices[j]) for i, part, j in links]
    if not all(d < 1e-5 for d in distances):
        raise ValueError(f"OBJ {joint} seam exceeds 1e-5 model units")
    return max(distances)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('neutral', type=Path)
    parser.add_argument('poses', nargs='*', type=Path)
    parser.add_argument('--torso', action='store_true', help='Check the waist along with the neck')
    args = parser.parse_args()
    neutral = read_bust(args.neutral, torso=args.torso)
    links = bind_seams(neutral)
    waist_links = bind_waist(neutral) if args.torso else []
    for path in [args.neutral, *args.poses]:
        pose = read_bust(path, torso=args.torso)
        error = check_pose(neutral, links, pose)
        if args.torso:
            waist = check_pose(neutral, waist_links, pose, joint=44)
            print(f'{path.name}  waist 70 shared edges, 4 edges measured at their endpoints, max distance {waist:.9g}')
        print(f'{path.name}  head 24 edges  chest 28 edges  max distance {error:.9g}')
