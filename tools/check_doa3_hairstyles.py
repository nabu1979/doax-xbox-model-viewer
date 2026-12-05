"""Check Japan 3.1 wardrobe grouping against body materials and the original saved-pose signatures."""
import argparse
from collections import defaultdict
import csv
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from check_fighting_catalog import static_signature
from check_fighting_playback import Glb, compare
from doa3_object import rigid_draws
from fighting_costumes import catalog_from_iso
from viewer_session import open_session


def body_materials(session, glb):
    """Compare colors and image contents by body bone, independent of per-model object and texture IDs."""
    doc = glb.doc
    materials = []
    for item in doc['materials']:
        material = dict(item)
        material.pop('name', None)
        pbr = dict(material['pbrMetallicRoughness'])
        material['pbrMetallicRoughness'] = pbr
        if 'baseColorTexture' in pbr:
            image = doc['textures'][pbr['baseColorTexture']['index']]['source']
            pbr['baseColorTexture'] = hashlib.sha256(b''.join(glb.bitmap(image))).hexdigest()
        materials.append(json.dumps(material, sort_keys=True))
    meshes = {node['name']: doc['meshes'][node['mesh']] for node in doc['nodes'] if 'mesh' in node}
    body = []
    for bone, obj in rigid_draws(session.cat):
        if bone == 1 or bone >= 15:  # The head, eyes and extra draw slots are outside the body comparison.
            continue
        mesh = meshes[f'{session.stem}_obj_{obj}']
        body.append((bone, tuple(sorted(materials[p['material']] for p in mesh['primitives']))))
    return tuple(body)


def check(iso):
    def load(fighter, model):
        with iso.open('rb') as source:
            return open_session(source.fileno(), fighter, -1, model, fighter)

    first = load('kasumi', 0)
    assert first.edition == 'DOA3 Japan 3.1'
    _, catalog, _ = catalog_from_iso(iso)
    kasumi = next(actor for actor in catalog if actor['select'] == first.select)
    menu = defaultdict(list)
    labels = ('ポニーテール', '三つ編み', '髪を下ろす')
    for variant in kasumi['variants']:
        menu[variant['row']].append([variant['costume'], labels[variant['column']]])
    assert json.loads(first.info())['hairGroups'] == [[row, styles] for row, styles in menu.items()]
    reference = Path(__file__).resolve().parents[1] / 'docs/research/fighting-wardrobe-verification.csv'
    with reference.open() as table:
        signatures = {(r['character'], int(r['costume'])): r['frame_signature_sha256']
                      for r in csv.DictReader(table) if r['title'] == 'DOA3'}
    checked = set()
    total_groups = 0
    with TemporaryDirectory() as tmp:
        output = Path(tmp) / 'pose.glb'
        for fighter, _ in first.characters:
            actor = load(fighter, -1)
            outfits = [model for model, _ in actor.outfits]
            groups = [[model for model, _ in styles] for _, styles in actor.hair_groups]
            if not groups:
                groups = [[model] for model in outfits]
            assert sorted(model for group in groups for model in group) == sorted(outfits)
            same_body = defaultdict(list)
            for model in outfits:
                session = load(fighter, model)
                assert session.outfit == model and session.hair_groups == actor.hair_groups
                live = Glb(session.live_preview(0, 0))
                packet = session.frame(12, 17)
                session.save(12, 17, output)
                frozen = Glb(output.read_bytes())
                compare(live, packet, frozen)
                key = fighter, model
                assert static_signature(frozen) == signatures[key], key
                checked.add(key)
                same_body[body_materials(session, frozen)].append(model)
            assert {frozenset(ids) for ids in groups} == {frozenset(ids) for ids in same_body.values()}, fighter
            total_groups += len(groups)
            print(f'{fighter}: {len(groups)} outfits, {len(outfits)} models', flush=True)
    assert checked == signatures.keys() and (total_groups, len(checked)) == (78, 88)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('iso', type=Path)
    check(parser.parse_args().iso)
