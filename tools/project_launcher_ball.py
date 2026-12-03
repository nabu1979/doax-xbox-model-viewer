"""Project the visible triangles of the verified DOAX USA volleyball into an Android vector."""
import argparse
from collections import defaultdict
from hashlib import sha256
import math
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app/src/main/python'))
from model_format import read_mesh

BALL_A_SHA256 = 'e815abe145bb41b7a7b26c7c2cbc8875c2049c18b1c82a44bed6602820acd6bd'


def dot(a, b):
    return sum(x*y for x, y in zip(a, b))


def cross(a, b):
    return (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])


def unit(v):
    length = math.hypot(*v)
    return tuple(x/length for x in v)


def visible_edges(mesh):
    # Attribute seams duplicate positions across the six panels. Weld before
    # classifying edges so a UV split doesn't produce an extra silhouette.
    front = unit((.77, .42, .54))
    right = unit(cross((0., 1., 0.), front))
    up = cross(front, right)
    positions = [tuple(round(value, 5) for value in p) for p in mesh.positions]
    sides = defaultdict(list)
    triangles = 0
    visible = 0
    for _, indices in mesh.subsets:
        for i in range(0, len(indices), 3):
            a, b, c = (positions[v] for v in indices[i:i+3])
            ab = tuple(y-x for x, y in zip(a, b))
            ac = tuple(y-x for x, y in zip(a, c))
            normal = cross(ab, ac)
            # Orient outward, independent of the Xbox strip's winding convention.
            facing = dot(normal, a)*dot(normal, front) > 0
            triangles += 1
            visible += facing
            for edge in ((a, b), (b, c), (c, a)):
                sides[tuple(sorted(edge))].append(facing)
    if triangles != 768 or any(len(pair) != 2 for pair in sides.values()):
        raise ValueError('Unexpected volleyball mesh topology')
    radius = max(math.hypot(dot(p, right), dot(p, up)) for p in positions)
    border_width = 1.35
    scale = (31 - border_width/2) / radius

    def vertex(p):
        return f'{54+scale*dot(p,right):.2f},{54-scale*dot(p,up):.2f}'

    interior, outline = [], []
    for (a, b), pair in sorted(sides.items()):
        if any(pair):
            lines = interior if all(pair) else outline
            lines.append(f'M{vertex(a)} L{vertex(b)}')
    return [(interior, .58), (outline, border_width)], triangles, visible


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ball', type=Path, help='mdBll_a.xpr, DOAX USA datahdd.afs entry 4799')
    parser.add_argument('vector', type=Path)
    args = parser.parse_args()
    data = args.ball.read_bytes()
    if sha256(data).hexdigest() != BALL_A_SHA256:
        raise ValueError('Expected the original DOAX USA ball A model')
    layers, triangles, visible = visible_edges(read_mesh(data, 0))
    xml = ['<!-- Generated from DOAX USA ball A, OBJ 0, by tools/project_launcher_ball.py. -->',
           '<vector xmlns:android="http://schemas.android.com/apk/res/android"',
           '    android:width="108dp" android:height="108dp"',
           '    android:viewportWidth="108" android:viewportHeight="108">']
    for segments, width in layers:
        xml.extend(['    <path android:fillColor="@android:color/transparent"',
                    f'        android:strokeColor="#F2F7FA" android:strokeWidth="{width}"',
                    '        android:strokeLineCap="round" android:strokeLineJoin="round"',
                    '        android:pathData="'])
        for start in range(0, len(segments), 4):
            xml.append('            ' + ' '.join(segments[start:start+4]))
        xml[-1] += '" />'
    xml.append('</vector>')
    args.vector.write_text('\n'.join(xml)+'\n')
    print(f'{visible}/{triangles} front-facing triangles, {sum(len(s) for s,_ in layers)} visible edges')


if __name__ == '__main__':
    main()
