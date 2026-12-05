"""Diffuse lighting for Disc 2 cloth triangles which can acquire a zero corner normal."""
from dataclasses import dataclass, replace
import math

# glTF coordinates. Use the studio key direction, with a neutral ambient term.
LIGHT = tuple(x/math.hypot(.45, .85, .65) for x in (.45, .85, -.65))


@dataclass(frozen=True)
class ClothFace:
    texture: object
    vertices: tuple


# OBJ number, original triangle-strip corners before the export winding change.
_SMALL = ((755, 877, 878),)
_LARGE = ((779, 807, 808), (780, 819, 816), (950, 1072, 1073))
FACES = {
    'kas09': (2, _LARGE), 'kas29': (5, _LARGE), 'kas49': (5, _LARGE), 'kas69': (5, _LARGE),
    'kas10': (3, _SMALL), 'kas30': (6, _SMALL), 'kas50': (6, _SMALL), 'kas70': (6, _SMALL),
    'aya11': (1, _SMALL),
}


def split_faces(mesh, stem, obj):
    layout = FACES.get(stem)
    if not layout or layout[0] != obj:
        return mesh
    needed = set(layout[1])
    output = []
    for material, indices in mesh.subsets:
        start = 0
        for at in range(0, len(indices), 3):
            corners = tuple(indices[at:at+3])
            if corners not in needed:
                continue
            if start < at:
                output.append((material, indices[start:at]))
            output.append((ClothFace(material, corners), corners))
            needed.remove(corners)
            start = at + 3
        if start < len(indices):
            output.append((material, indices[start:]))
    if needed:
        raise ValueError('Missing verified cloth triangle')
    return replace(mesh, subsets=tuple(output))


def diffuse(normal):
    cosine = sum(x*y for x, y in zip(normal, LIGHT))
    return .25 + .75*max(0., min(1., cosine))


def add_colors(doc, primitive, count, samples):
    colors = [(1., 1., 1.)]*count
    for vertex, normal in samples:
        colors[vertex] = (diffuse(normal),)*3
    primitive['attributes'] = dict(primitive['attributes'], COLOR_0=doc.accessor(colors, 'VEC3', target=34962))
