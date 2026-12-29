"""Offline tests for ACE setup, including cancellation of an actual subprocess."""
import hashlib
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import music_setup as setup


class MusicSetup(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))/'music with spaces'
        root.mkdir()
        self.enterContext(patch.multiple(setup, CLI=root/setup.CLI.name, ROOT=root, LOG=root/'test.log',
                                         MODELS=root/'models', SUPPORTED=True, _STATUS={}))
        self.addCleanup(setup.stop)

    def finish(self):
        setup._worker.join(5)
        self.assertFalse(setup._worker.is_alive())
        return setup.state()['setup']

    def test_isolation_and_validation(self):
        with patch.dict(setup.os.environ, ACEMUSIC_HOST='external', ACE_API_KEY='no', VIRTUAL_ENV='other'):
            env = setup.environment()
            self.assertFalse({'ACEMUSIC_HOST', 'ACE_API_KEY', 'VIRTUAL_ENV'} & env.keys())
            self.assertEqual(env['VLLM_NO_USAGE_STATS'], '1')
            self.assertEqual(env['HF_HUB_DISABLE_TELEMETRY'], '1')
            self.assertTrue(Path(env['XDG_CONFIG_HOME']).is_relative_to(setup.RUNTIME))
        for value in ('../../../file', '--help', 'acemusic-api', None, []):
            with self.assertRaises(ValueError):
                setup.start(value)

    def test_slow_download_defaults_are_scoped_to_installer(self):
        names = ('UV_CONCURRENT_DOWNLOADS', 'UV_HTTP_CONNECT_TIMEOUT', 'UV_HTTP_TIMEOUT', 'UV_HTTP_RETRIES')
        with patch.dict(setup.os.environ, {}, clear=True):
            settings = setup._install_environment()
            self.assertEqual([settings[k] for k in names], ['2', '60', '300', '5'])
            self.assertTrue(set(names).isdisjoint(setup.environment()))
            setup.os.environ.update(UV_HTTP_TIMEOUT='600', UV_CONCURRENT_DOWNLOADS='1')
            settings = setup._install_environment()
            self.assertEqual([settings[k] for k in names], ['1', '60', '600', '5'])

    def test_timeout_and_disk_errors_do_not_expose_raw_logs(self):
        for reason, hint in [('client error (Connect)\n  cause: operation timed out', 'Download timed out'),
                             ('No space left on device', 'Not enough disk space'),
                             ('unexpected error', 'Music setup failed')]:
            def fail(args, log, report):
                if args[1] == 'hardware':
                    return {'recommended': {'runtime': 'vllm', 'supported': True}}
                log.write(b' ' * 9000 + reason.encode())
                raise setup.sp.CalledProcessError(1, ['setup', 'private-path'])
            with self.subTest(reason=reason), patch.object(setup, '_ensure_cli'), patch.object(setup, '_run', side_effect=fail):
                setup.start('flash')
                status = self.finish()
                self.assertEqual((status['status'], status['stage']), ('error', 'runtime'))
                self.assertIn(hint, status['error'])
                self.assertNotIn('private-path', status['error'])
                self.assertIn('private-path', setup.LOG.read_text())

    def test_flash_and_yue_downloads(self):
        setup.CLI.write_bytes(b'fake')
        setup.CLI.chmod(0o700)

        def fake(args, log, report):
            self.assertEqual(args[0], setup.CLI)
            self.assertIn('--json', args)
            if args[1] == 'hardware':
                return {'recommended': {'runtime': 'vllm', 'supported': True}}
            self.assertIn(setup.MODELS, args)
            if 'yue2' in args:
                self.assertEqual(setup.state()['setup']['stage'], 'models')
                files = ['yue2/model.safetensors', 'yue2/vae/model.safetensors']
            else:
                self.assertEqual(setup.state()['setup']['stage'], 'weights' if args[1]=='download' else 'runtime')
                self.assertIn('int4', args)
                files = ['lm-int4/model.safetensors', 'dit/weights.safetensors', 'decoder/weights.safetensors']
            for name in files:
                path = setup.MODELS/name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b'weights')
            return {'python': sys.executable, 'folders': ['lm-int4', 'dit', 'decoder']}

        with patch.object(setup, '_ensure_cli'), patch.object(setup, '_run', side_effect=fake) as run:
            for key, commands in [('flash-int4', ['hardware', 'setup', 'download']), ('yue2', ['hardware', 'setup'])]:
                setup.start(key)
                self.assertIsNone(self.finish())
                self.assertEqual([call.args[0][1] for call in run.call_args_list], commands)
                self.assertTrue(setup.installed(key))
                run.reset_mock()
            (setup.MODELS/'dit/weights.safetensors').write_bytes(b'cut')
            self.assertFalse(setup.installed('flash-int4'))
            self.assertTrue(setup.installed('yue2'))
            self.assertEqual(setup.PROFILES['yue2']['max_duration'], 360)

    def test_corrupt_archive_never_executes(self):
        def bad_download(args, log):
            Path(args[args.index('--output')+1]).write_bytes(b'bad')
        with patch.object(setup, '_run', side_effect=bad_download) as run:
            setup.start('flash')
            status = self.finish()
            self.assertEqual((status['status'], status['stage']), ('error', 'cli'))
            self.assertFalse(setup.CLI.exists())
            run.assert_called_once()

    def test_native_archives_publish_only_verified_executable(self):
        source = setup.ROOT/'source'
        source.write_bytes(b'engine')
        binary_sha = hashlib.sha256(source.read_bytes()).hexdigest()
        for system, name in [('win32', 'acemusic.exe'), ('linux', 'acemusic')]:
            asset = setup.PACKAGES[system][0]
            archive = setup.ROOT/asset
            if system == 'win32':
                with zipfile.ZipFile(archive, 'w') as package:
                    package.write(source, name)
                    package.write(source, 'unrelated')
            else:
                with tarfile.open(archive, 'w:gz') as package:
                    package.add(source, name)
                    package.add(source, 'unrelated')
            def download(args, log):
                shutil.copyfile(archive, args[args.index('--output')+1])
            package_info = asset, hashlib.sha256(archive.read_bytes()).hexdigest(), binary_sha
            with (patch.object(sys, 'platform', system),
                  patch.dict(setup.PACKAGES, {system: package_info}),
                  patch.multiple(setup, CLI=setup.ROOT/name, WINDOWS=system == 'win32'),
                  patch.object(setup, '_run', side_effect=download)):
                setup._ensure_cli(None)
                self.assertEqual(setup.CLI.read_bytes(), b'engine')
                self.assertFalse((setup.ROOT/'unrelated').exists())

    def test_unsupported_gpu_stops_before_models(self):
        with patch.object(setup, '_ensure_cli'), patch.object(setup, '_run', return_value={'recommended': None}) as run:
            setup.start('step-turbo')
            self.assertIn('GPU', self.finish()['error'])
            run.assert_called_once()
            self.assertFalse(setup.MODELS.exists())

    def test_tools_do_not_require_cli(self):
        with patch.object(setup, '_run') as run:
            for key in ('stems', 'singing'):
                setup.start(key)
                self.assertIsNone(self.finish())
                args = run.call_args.args[0]
                self.assertEqual(args[:3], [sys.executable, '-I', setup.ROOT/'music_tools.py'])
                self.assertEqual('--voice' in args, key == 'singing')
        self.assertFalse(setup.CLI.exists())

    def test_cancel_and_exclusion(self):
        (setup.ROOT/'music_tools.py').write_text('import time\ntime.sleep(30)\n')
        started = threading.Event()
        popen = setup.sp.Popen
        processes = []

        def launch(*args, **kwargs):
            processes.append(popen(*args, **kwargs))
            started.set()
            return processes[-1]

        with patch.object(setup.sp, 'Popen', side_effect=launch):
            setup.start('stems')
            self.assertTrue(started.wait(5))
            with self.assertRaises(RuntimeError):
                setup.start('flash')
            setup.stop()
            self.assertIsNotNone(processes[0].poll())
            self.assertIsNone(self.finish())


if __name__ == '__main__':
    unittest.main()
