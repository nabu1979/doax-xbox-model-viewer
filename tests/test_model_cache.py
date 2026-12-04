import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app/src/main/python'))
from exporter import Document
from model_cache import prepared_model, trim


class ModelCacheTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.build = Mock(side_effect=lambda: (Document(), {'bones': [['world', 1]]}))

    def load(self, model='lei19', sources=(b'xbe', b'xpr', b'cat'), revision='build-a'):
        return prepared_model(self.folder, revision, model, sources, self.build)

    def test_reopening_preserves_only_the_unposed_document(self):
        doc, state, hit = self.load()
        self.assertFalse(hit)
        doc.json['nodes'][0]['matrix'] = [1] * 16
        doc.binary.extend(b'frame data')
        state['bones'].clear()
        doc, state, hit = self.load()
        self.assertTrue(hit)
        self.assertEqual(doc.binary, b'')
        self.assertNotIn('matrix', doc.json['nodes'][0])
        self.assertEqual(state['bones'], [['world', 1]])
        self.assertEqual(self.build.call_count, 1)
        self.assertFalse(self.load(model='lei39')[2])
        self.assertFalse(self.load(sources=(b'xbe', b'xp', b'rcat'))[2])
        self.assertFalse(self.load(revision='build-b')[2])

    def test_missing_or_damaged_entry_is_rebuilt(self):
        self.load()
        path, = self.folder.glob('*.model')
        path.write_bytes(path.read_bytes()[:20])
        self.assertFalse(self.load()[2])
        self.assertTrue(self.load()[2])
        path.unlink()
        self.assertFalse(self.load()[2])
        self.assertFalse(list(self.folder.glob('*.part')))

    def test_least_recently_used_entry_is_evicted_first(self):
        self.load('first')
        first, = self.folder.glob('*.model')
        self.load('second')
        second, = set(self.folder.glob('*.model')) - {first}
        os.utime(first, (1, 1))
        os.utime(second, (2, 2))
        self.assertTrue(self.load('first')[2])
        with patch('model_cache.MAX_BYTES', first.stat().st_size):
            trim(self.folder)
        self.assertTrue(first.exists())
        self.assertFalse(second.exists())

    def test_unwritable_cache_still_returns_the_model(self):
        self.folder = self.folder / 'regular-file'
        self.folder.touch()
        self.assertFalse(self.load()[2])
        self.assertEqual(self.build.call_count, 1)
