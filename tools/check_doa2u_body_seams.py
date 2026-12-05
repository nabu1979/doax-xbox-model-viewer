"""Track coincident full-body boundary vertices from the initial guard pose to other frames."""
import argparse
from collections import defaultdict
from itertools import product
import math
from pathlib import Path

from check_doa2u_bust import boundary, read_geometry

TOLERANCE = 1e-5


def boundary_vertices(mesh):
    _, groups = boundary(mesh)
    return {i: mesh.vertices[i] for indices in groups.values() for i in indices}


def cell(point):
    return tuple(math.floor(v / TOLERANCE) for v in point)


def bind(guard):
    candidates = {obj: boundary_vertices(mesh) for obj, mesh in guard.items()}
    buckets = defaultdict(list)
    for obj, points in candidates.items():
        for index, point in points.items():
            buckets[cell(point)].append((obj, index, point))
    neighbors = list(product((-1, 0, 1), repeat=3))
    links = defaultdict(list)
    for obj, points in candidates.items():
        for index, point in points.items():
            x, y, z = cell(point)
            for dx, dy, dz in neighbors:
                for other, j, candidate in buckets.get((x + dx, y + dy, z + dz), ()):
                    if other > obj and math.dist(point, candidate) < TOLERANCE:
                        links[obj, other].append((index, j))
    # A seam must have at least four paired original vertices in the reference guard pose.
    links = {pair: rows for pair, rows in links.items() if len(rows) >= 4}
    if len(guard) != 31 or len(links) != 26 or sum(map(len, links.values())) != 580:
        raise ValueError("Expected the full kas00 motion 0, frame 1 reference pose")
    return links


def check(guard, links, pose):
    if guard.keys() != pose.keys() or any(
        guard[obj].indices != mesh.indices or len(guard[obj].vertices) != len(mesh.vertices)
        for obj, mesh in pose.items()
    ):
        raise ValueError("Full-body topology changed")
    worst = 0.0
    for (a, b), rows in links.items():
        dist = max(math.dist(pose[a].vertices[i], pose[b].vertices[j]) for i, j in rows)
        if dist >= TOLERANCE:
            raise ValueError(f"Seam between OBJ {a} and {b} opened by {dist:.9g}")
        worst = max(worst, dist)
    return worst


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('guard', type=Path, help='DOA2U kas00, motion 0, first frame')
    parser.add_argument('poses', nargs='+', type=Path)
    args = parser.parse_args()
    guard = read_geometry(args.guard)
    links = bind(guard)
    for path in [args.guard, *args.poses]:
        print(path.name, '26 part pairs, 580 vertex pairs, maximum gap',
              check(guard, links, read_geometry(path)))
