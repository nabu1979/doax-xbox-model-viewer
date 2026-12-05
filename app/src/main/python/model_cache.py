"""App-private, disposable cache for the pose-independent part of a skinned model."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
from time import time
from zipfile import BadZipFile, ZipFile

from exporter import Document


MAX_BYTES = 192 * 1024 * 1024


def tuple_key(value):
    return tuple(map(tuple_key, value)) if isinstance(value, list) else value


def trim(directory):
    files = []
    for path in directory.iterdir():
        try:
            stat = path.stat()
            if path.suffix == '.model':
                files.append((stat.st_mtime_ns, stat.st_size, path))
            elif path.suffix == '.part' and stat.st_mtime < time() - 86400:
                path.unlink(missing_ok=True)
        except FileNotFoundError:
            continue
    total = sum(size for _, size, _ in files)
    for _, size, path in sorted(files):
        if total <= MAX_BYTES:
            break
        path.unlink(missing_ok=True)
        total -= size


def prepared_model(directory, revision, identity, sources, build):
    if not directory:
        doc, state = build()
        return doc, state, False
    digest = hashlib.sha256(json.dumps([1, revision, identity]).encode())
    for source in sources:
        digest.update(len(source).to_bytes(8, 'little'))
        digest.update(source)
    directory = Path(directory)
    path = directory / (digest.hexdigest() + '.model')
    try:
        with ZipFile(path) as archive:
            doc = Document()
            doc.json = json.loads(archive.read('geometry'))
            doc.binary = bytearray(archive.read('buffers'))
            state = json.loads(archive.read('bindings'))
        os.utime(path, None)
        return doc, state, True
    except (OSError, BadZipFile, KeyError, ValueError, EOFError):
        pass

    doc, state = build()
    tmp = None
    try:
        directory.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=directory, suffix='.part', delete=False) as f:
            tmp = Path(f.name)
            with ZipFile(f, 'w') as archive:
                archive.writestr('geometry', json.dumps(doc.json, separators=(',', ':')))
                archive.writestr('buffers', doc.binary)
                archive.writestr('bindings', json.dumps(state, separators=(',', ':')))
        os.replace(tmp, path)
        trim(directory)
    except OSError:
        pass  # Low storage or Android eviction must not prevent viewing the model.
    finally:
        if tmp is not None:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass
    return doc, state, False
