"""Verify the optional audio.cpp setup with tiny local files only."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import music_tools as tools


class MusicTools(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.multiple(tools, DIRECTORY=root/'model files',
                                         SERVER=root/'runtime'/tools.SERVER.name))
        self.enterContext(patch.object(tools, 'SUPPORTED', True))
        self.files = {}
        checksum = hashlib.sha256(b'engine').hexdigest()
        system = 'windows' if sys.platform == 'win32' else 'linux'
        self.enterContext(patch.dict(tools.ENGINES, {sys.platform: (system, checksum)}))
        self.files[tools.RELEASE + f'audio-cpu-{system}-x64-{checksum}.gz'] = gzip.compress(b'engine')
        for name, item in tools.CATALOG.items():
            contents = name.encode()
            self.files[item['url']] = contents
            self.enterContext(patch.dict(item, size=len(contents), sha256=hashlib.sha256(contents).hexdigest()))
        self.download = self.enterContext(patch.object(
            tools.urllib.request, 'urlopen', side_effect=lambda url, timeout: io.BytesIO(self.files[url])))

    def test_separation_then_voice_reuses_verified_files(self):
        self.assertFalse(tools.installed())
        tools.install()
        self.assertTrue(tools.installed())
        self.assertFalse(tools.installed(voice=True))
        self.assertEqual(tools.SERVER.read_bytes(), b'engine')
        tools.install(voice=True)
        self.assertTrue(tools.installed(voice=True))
        self.assertEqual(self.download.call_count, 3)
        config = json.loads((tools.DIRECTORY/'soulx-svc.json').read_text(encoding='utf-8'))
        self.assertEqual(config, dict(kind='svc', family='soulx_singer', backend='cpu',
                                      license='Apache-2.0', path='soulx-singer-svc-q8_0.gguf'))

    def test_checksum_error_never_publishes_weights_or_recipe(self):
        self.files[tools.CATALOG['htdemucs']['url']] = b'WRONG!!!'
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            tools.install()
        self.assertFalse(tools.installed())
        self.assertEqual(list(tools.DIRECTORY.iterdir()), [])

    def test_bad_engine_is_never_executable(self):
        self.files[next(url for url in self.files if url.endswith('.gz'))] = gzip.compress(b'wrong')
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            tools.install()
        self.assertFalse(tools.SERVER.exists())
        self.assertEqual(self.download.call_count, 1)

    def test_preserves_custom_recipe(self):
        tools.DIRECTORY.mkdir()
        config = tools.DIRECTORY/'htdemucs.json'
        config.write_bytes(b'{}')
        with self.assertRaisesRegex(ValueError, 'custom recipe'):
            tools.install()
        self.assertEqual(config.read_bytes(), b'{}')
        self.assertFalse(tools.installed())


if __name__ == '__main__':
    unittest.main()
