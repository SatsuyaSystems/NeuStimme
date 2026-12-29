"""Offline Windows/Linux runtime and resumable model download tests."""
import hashlib
import io
from pathlib import Path
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import sfx_setup as setup


def digest(data):
    return hashlib.sha256(data).hexdigest()


def response(data, offset=0):
    stream = io.BytesIO(data[offset:])
    stream.status = 206 if offset else 200
    stream.headers = {'Content-Length':len(data)-offset,
                      'Content-Range':f'bytes {offset}-{len(data)-1}/{len(data)}'}
    return stream


def package(windows):
    out = io.BytesIO()
    if windows:
        with zipfile.ZipFile(out,'w') as archive:
            for name in ('audiocpp_cli.exe','audiocpp_server.exe','ggml.dll','ggml-vulkan.dll',
                         'tools/ggml-plugin.dll','../ggml-plugin.dll','unneeded.exe'):
                archive.writestr(name,b'test')
    else:
        with tarfile.open(fileobj=out,mode='w:gz') as archive:
            for name in ('./audiocpp_cli','./audiocpp_server','./libggml.so.0','./libggml-vulkan.so',
                         './tools/libggml.so','../libggml.so','unneeded'):
                info = tarfile.TarInfo(name)
                info.size = 4
                archive.addfile(info,io.BytesIO(b'test'))
            link = tarfile.TarInfo('./libggml-linked.so')
            link.type = tarfile.SYMTYPE
            link.linkname = '../other'
            archive.addfile(link)
    return out.getvalue()


class SoundEffectSetup(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))/'Geräusche mit Leerzeichen'
        self.root.mkdir()
        runtime = self.root/'runtime'
        self.data = b'GGUF-verified-weights'
        self.archive = package(setup.WINDOWS)
        self.profile = 'small-q8'
        profiles = {self.profile:dict(name='Test',path='folder/model.gguf',
                                     size=len(self.data),sha256=digest(self.data))}
        self.enterContext(patch.multiple(setup,CLI=runtime/setup.VERSION/setup.CLI.name,
                                         RUNTIME=runtime,MODELS=self.root/'models',PROFILES=profiles,
                                         SUPPORTED=True,_STOP=threading.Event(),_worker=None,_STATUS={}))
        self.enterContext(patch.dict(setup.PACKAGES,{sys.platform:('asset',len(self.archive),digest(self.archive))}))
        self.open = self.enterContext(patch.object(setup.urllib.request,'urlopen'))
        self.model = setup.weights(self.profile)
        self.part = self.model.with_suffix('.gguf.part')
        self.addCleanup(self.stop)

    def stop(self):
        setup.stop()
        if setup._worker:
            setup._worker.join(5)

    def finish(self):
        setup._worker.join(5)
        self.assertFalse(setup._worker.is_alive())
        return setup.state()['setup']

    def test_extract_only_flat_regular_cli_and_libraries(self):
        for windows in (True,False):
            archive = self.root/('windows.zip.part' if windows else 'linux.tar.gz.part')
            archive.write_bytes(package(windows))
            target = self.root/str(windows)
            setup._extract(archive,target)
            expected = (['audiocpp_cli.exe','ggml.dll','ggml-vulkan.dll'] if windows else
                        ['audiocpp_cli','libggml.so.0','libggml-vulkan.so'])
            self.assertEqual({p.name for p in target.iterdir()},set(expected+['runtime.json']))
        self.assertFalse((self.root/'ggml-plugin.dll').exists())
        self.assertFalse((self.root/'libggml.so').exists())

    def test_only_user_initiated_verified_installs(self):
        for value in (None, [], 'custom', '../model'):
            with self.assertRaises(ValueError):
                setup.start(value)
        self.assertFalse(setup.installed(None))
        self.assertFalse(setup.state()['profiles'][0]['installed'])
        self.open.assert_not_called()
        self.open.side_effect = [response(self.archive),response(self.data)]
        setup.start(self.profile)
        self.assertIsNone(self.finish())
        self.assertTrue(setup.installed(self.profile))
        self.assertTrue(setup.state()['profiles'][0]['installed'])
        self.assertEqual(self.model.read_bytes(),self.data)
        self.assertFalse(self.part.exists())
        self.model.write_bytes(b'other')
        self.assertFalse(setup.installed(self.profile))
        setup.start(self.profile)
        self.assertEqual(self.finish()['error'],setup.CONFLICT)
        self.assertEqual(self.model.read_bytes(),b'other')
        self.assertEqual(self.open.call_count,2)

    def test_bad_archive_and_bad_model_never_published(self):
        bad = bytes(len(self.archive))
        self.open.side_effect = [response(bad),response(self.archive),response(bytes(len(self.data)))]
        setup.start(self.profile)
        self.assertEqual(self.finish()['error'],setup.INVALID)
        self.assertFalse(setup.CLI.exists())
        setup.start(self.profile)
        self.assertEqual(self.finish()['error'],setup.INVALID)
        self.assertFalse(self.part.exists())
        self.assertFalse(self.model.exists())
        self.assertFalse(setup.installed(self.profile))

    def test_valid_existing_model_is_verified_without_download(self):
        setup.MODELS.mkdir()
        self.model.write_bytes(self.data)
        self.open.return_value = response(self.archive)
        setup.start(self.profile)
        self.assertIsNone(self.finish())
        self.assertTrue(setup.installed(self.profile))
        self.open.assert_called_once()
        (setup.CLI.parent/('ggml.dll' if setup.WINDOWS else 'libggml.so.0')).unlink()
        self.assertFalse(setup.installed(self.profile))

    def test_partial_resume_checks_content_range_and_handles_full_response(self):
        for full in (False, True):
            with self.subTest(full=full):
                self.part.parent.mkdir(exist_ok=True)
                self.part.write_bytes(self.data[:4])
                bad = response(self.data,3)
                replies = [bad,response(self.data,0 if full else 4)]
                self.open.side_effect = replies if full else [response(self.archive), *replies]
                setup.start(self.profile)
                self.assertEqual(self.finish()['error'],setup.FAILED)
                self.assertEqual(self.part.read_bytes(),self.data[:4])
                setup.start(self.profile)
                self.assertIsNone(self.finish())
                self.assertEqual(self.open.call_args.args[0].get_header('Range'),'bytes=4-')
                self.assertEqual(self.model.read_bytes(),self.data)
                self.model.unlink()

    def test_pause_resume_and_exclusion(self):
        started,release = threading.Event(),threading.Event()

        def begin(req,timeout):
            if req.full_url.startswith(setup.RELEASE):
                return response(self.archive)
            started.set()
            release.wait(3)
            return response(self.data)

        self.open.side_effect = begin
        setup.start(self.profile)
        self.assertTrue(started.wait(5))
        with self.assertRaises(RuntimeError):
            setup.start(self.profile)
        step = setup.state()['setup']
        self.assertEqual((step['status'],step['stage'],step['total']),('installing','model',len(self.data)))
        setup.stop()
        release.set()
        self.assertEqual(self.finish()['status'],'paused')
        self.assertFalse(setup.installed(self.profile))
        setup.start(self.profile)
        self.assertIsNone(self.finish())
        self.assertTrue(setup.installed(self.profile))

    def test_conflicting_files_do_not_get_overwritten(self):
        setup.MODELS.mkdir()
        custom = setup.MODELS/'small-q8.verified'
        custom.write_bytes(b'unknown')
        self.open.return_value = response(self.archive)
        setup.start(self.profile)
        self.assertEqual(self.finish()['error'],setup.CONFLICT)
        self.assertEqual(custom.read_bytes(),b'unknown')
        custom.unlink()
        alias = self.root/'custom.gguf'
        alias.write_bytes(b'data')
        self.part.hardlink_to(alias)
        setup.start(self.profile)
        self.assertEqual(self.finish()['error'],setup.CONFLICT)
        self.assertEqual(alias.read_bytes(),b'data')
        self.open.assert_called_once()

    def test_checks_disk_space_before_network(self):
        with patch.object(setup.shutil,'disk_usage') as usage:
            usage.return_value.free = 0
            setup.start(self.profile)
            self.assertEqual(self.finish()['error'],'Not enough disk space.')
        self.open.assert_not_called()


if __name__ == '__main__':
    unittest.main()
