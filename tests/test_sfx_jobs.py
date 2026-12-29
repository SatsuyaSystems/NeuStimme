"""Test sound rendering, queueing and history without model downloads."""
from contextlib import nullcontext
import importlib.util
import json
import os
from pathlib import Path
import signal
import struct
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
import uuid
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import sfx


class EffectsRenderer(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))/'Töne für Tests'
        self.folder.mkdir()
        self.gpu = dict(backend='vulkan', index=2, type='gpu', description='NVIDIA GeForce RTX 5070 Laptop GPU',
                        memory={'total_bytes': 8151*2**20, 'free_bytes': 6*2**30})

    def test_defaults_choose_a_seed_and_keep_explicit_zero(self):
        with patch.object(sfx.secrets, 'randbits', return_value=123):
            settings = sfx.options(dict(text='Crackle'))
            self.assertEqual(settings, dict(name='', duration=5, steps=8, device='auto', loop=False, seed=123))
            self.assertEqual(sfx.options(dict(text='Crackle', settings={'seed': 0}))['seed'], 0)
        with self.assertRaises(ValueError):
            sfx.options(dict(text='Crackle', settings={'name': 'rain\0storm'}))

    def test_choose_dedicated_card_by_free_memory_with_cpu_fallback(self):
        integrated = dict(self.gpu, index=0, type='igpu', memory={'free_bytes': 28*2**30})
        large = dict(self.gpu, index=3, memory={'free_bytes': 20*2**30})
        devices = [integrated, self.gpu, large]
        info = json.dumps(dict(devices=[dict(large, backend='cpu'), *devices])).encode()
        with patch.object(sfx.sp, 'check_output', return_value=info):
            self.assertEqual(sfx.devices(), devices)
        with patch.object(sfx.sp, 'check_output', side_effect=OSError):
            self.assertEqual(sfx.devices(), [])
        self.assertEqual(sfx.select_gpu('medium-f16', 'auto', devices), large)
        self.assertIsNone(sfx.select_gpu('medium-f16', 'auto', [integrated]))
        self.assertEqual(sfx.select_gpu('medium-f16', 'auto', devices[:2]), self.gpu)
        self.assertEqual(sfx.select_gpu('small-q8', 'auto', devices[:2]), self.gpu)
        self.assertIsNone(sfx.select_gpu('small-q8', 'cpu', devices))
        with self.assertRaises(sfx.SfxError):
            sfx.select_gpu('small-q8', 'vulkan', [])

    def test_auto_uses_the_minimum_free_memory_advertised_for_each_profile(self):
        expected = {'small-q8': (3, 2048), 'small-f16': (4, 2560),
                    'medium-q8': (6, 4096), 'medium-f16': (8, 5888)}
        with patch.object(sfx, 'graphics_card', return_value=None):
            profiles = sfx.state()['profiles']
        self.assertEqual({p['id']: (p['target_gib'], p['min_free_mib']) for p in profiles}, expected)
        for model, (_, minimum) in expected.items():
            with self.subTest(model=model):
                memory = self.gpu['memory']
                exact = dict(self.gpu, memory=dict(memory, free_bytes=minimum*2**20))
                below = dict(self.gpu, memory=dict(memory, free_bytes=minimum*2**20-1))
                self.assertEqual(sfx.select_gpu(model, 'auto', [exact]), exact)
                self.assertIsNone(sfx.select_gpu(model, 'auto', [below]))
                self.assertEqual(sfx.select_gpu(model, 'vulkan', [below]), below)

    def test_recommend_using_largest_dedicated_card_and_ignore_shared_memory(self):
        integrated = dict(self.gpu, type='igpu', memory={'total_bytes': 32*2**30})
        dedicated = dict(self.gpu, description='Radeon', memory={'total_bytes': 16*2**30})
        smaller = dict(self.gpu, description='GeForce', memory={'total_bytes': 8*2**30})
        sfx.graphics_card.cache_clear()
        self.addCleanup(sfx.graphics_card.cache_clear)
        with patch.object(sfx, 'devices', return_value=[integrated, smaller, dedicated]) as scan:
            for _ in range(2):
                self.assertEqual(sfx.graphics_card(), {'name':'Radeon', 'total_mb':16384})
            scan.assert_called_once()

    def test_command_is_one_effect_with_explicit_device_and_seed(self):
        text = 'Thunder, "close" & loud --out elsewhere.wav'
        options = sfx.options(dict(text=text, settings=dict(duration=8, loop=True, steps=16, seed=42)))
        args = sfx.command(self.folder, 'medium-q8', text, options, self.gpu)
        self.assertEqual(args[0], sfx.setup.CLI)
        for flag, value in [('--model', sfx.setup.weights('medium-q8')), ('--backend', 'vulkan'),
                            ('--device', '2'), ('--text', 'TrackType: SFX. '+text),
                            ('--num-inference-steps', '16'), ('--seed', '42'),
                            ('--out', self.folder/'effect.wav')]:
            self.assertEqual(args.count(flag), 1)
            self.assertEqual(args[args.index(flag)+1], value)
        self.assertGreater(float(args[args.index('--duration-seconds')+1]), 8)
        self.assertIn('stable_audio.mem_saver=true', args)
        roomy = dict(self.gpu, memory={'free_bytes': 22*2**30})
        self.assertNotIn('stable_audio.mem_saver=true', sfx.command(self.folder, 'medium-q8', text, options, roomy))

    def raw(self, data, channels=2):
        with wave.open(str(self.folder/'effect.wav'), 'wb') as audio:
            audio.setparams((channels, 2, 44100, 0, 'NONE', ''))
            audio.writeframes(data)

    def test_stereo_loop_joins_tail_to_head_without_changing_duration(self):
        head, tail = struct.pack('<hh', 2000, -4000), struct.pack('<hh', -1000, 1000)
        self.raw(head*44100 + tail*11025)
        for loop in (False, True):
            sfx.finish(self.folder, dict(duration=1, loop=loop))
            with wave.open(str(self.folder/'result.wav')) as audio:
                self.assertEqual(audio.getparams()[:4], (2, 2, 44100, 44100))
                data = audio.readframes(44100)
            if loop:
                self.assertEqual(data[:4], tail)
                self.assertEqual(struct.unpack_from('<hh', data, 5512*4), (500, -1500))
                self.assertEqual(data[11024*4:], head*(44100-11024))
            else:
                self.assertEqual(data, head*44100)

    def test_reject_empty_short_mono_and_missing_loop_tail(self):
        frame = struct.pack('<hh', 150, -150)
        for data, channels, loop in [(bytes(44100*4), 2, False), (frame*44099, 2, False),
                                     (frame*22050, 1, False), (frame*44100, 2, True)]:
            self.raw(data, channels)
            with self.assertRaises(sfx.SfxError):
                sfx.finish(self.folder, dict(duration=1, loop=loop))
            self.assertFalse((self.folder/'result.wav').exists())

    def test_medium_f16_on_windows_laptop_retries_failed_vulkan_only_in_auto(self):
        def launch(args, **kwargs):
            backend = args[args.index('--backend')+1]
            status = int(backend != 'cpu')
            if backend == 'vulkan':
                self.assertEqual(args[args.index('--device')+1], '2')
                self.assertIn('stable_audio.mem_saver=true', args)
                self.assertIn('--log', args)
                self.assertEqual(kwargs['stdout'], sfx.sp.DEVNULL)
            else:
                self.assertEqual(backend, 'cpu')
                self.assertNotIn('--device', args)
                self.assertNotIn('--log', args)
                self.assertNotIn('stable_audio.mem_saver=true', args)
                self.raw(struct.pack('<hh', 50, -20)*44100)
            return nullcontext(Mock(returncode=status, poll=Mock(return_value=status)))

        integrated = dict(backend='vulkan', index=0, type='igpu', description='Intel(R) Graphics',
                          memory={'total_bytes': 32*2**30, 'free_bytes': 22*2**30})
        info = json.dumps(dict(devices=[dict(backend='cpu'), integrated, self.gpu])).encode()+b'\r\n'
        self.enterContext(patch.object(sfx.setup, 'installed', return_value=True))
        self.enterContext(patch.object(sfx.sp, 'check_output', return_value=info))
        self.enterContext(patch.object(sfx.sp, 'Popen', side_effect=launch))
        opts = sfx.options(dict(text='rain', settings=dict(duration=1)))
        stages = []
        result = sfx.render(self.folder, 'medium-f16', 'rain', opts, threading.Event(), stages.append)
        self.assertEqual(result['device'], 'cpu')
        self.assertEqual(stages, ['loading', 'vulkan', 'cpu', 'export'])
        stages.clear()
        with self.assertRaises(sfx.SfxError):
            sfx.render(self.folder, 'medium-f16', 'rain', dict(opts, device='vulkan'), threading.Event(), stages.append)
        self.assertEqual(stages, ['loading', 'vulkan'])

    def test_auto_rechecks_memory_on_driver_crash_and_limits_retries(self):
        opts = sfx.options(dict(text='rain', settings=dict(duration=1)))
        self.enterContext(patch.object(sfx.setup, 'installed', return_value=True))
        low = dict(self.gpu, memory={'free_bytes': 5*2**30})
        for failures, second_card, expected in [
                ([-signal.SIGSEGV], self.gpu, ['vulkan','vulkan']),
                ([0xc0000005], low, ['vulkan','cpu']),
                ([-1073741819, 0xc0000005], self.gpu, ['vulkan','vulkan','cpu'])]:
            with self.subTest(failures=failures, expected=expected):
                attempts = []
                statuses = iter([*failures, 0])
                def launch(args, **kwargs):
                    attempts.append(args[args.index('--backend')+1])
                    code = next(statuses)
                    if not code:
                        self.raw(struct.pack('<hh', 50, -20)*44100)
                    return nullcontext(Mock(returncode=code, poll=Mock(return_value=code)))

                with patch.object(sfx, 'devices', side_effect=[[self.gpu],[second_card]]) as probe, \
                        patch.object(sfx.sp, 'Popen', side_effect=launch):
                    result = sfx.render(self.folder, 'medium-f16', 'rain', opts, threading.Event(), lambda _:None)
                self.assertEqual(probe.call_count, 2)
                self.assertEqual(attempts, expected)
                self.assertEqual(result['device'], expected[-1])


class SoundEffectJobs(unittest.TestCase):
    def setUp(self):
        data = self.enterContext(tempfile.TemporaryDirectory())
        spec = importlib.util.spec_from_file_location('studio', ROOT/'server.py')
        self.app = app = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, NEUSTIMME_DATA=data):
            spec.loader.exec_module(app)
        app.CLIPS.mkdir()
        app.VOICES.mkdir()
        self.installed = self.enterContext(patch.object(app.sfx_setup, 'installed', return_value=True))
        self.render = self.enterContext(patch.object(app.sfx, 'render'))
        self.key = uuid.uuid4().hex
        self.request = dict(kind='sfx', model='small-q8', text='Wind through trees',
                            settings=dict(name='Blätter', duration=1, device='auto', steps=8, seed=0, loop=True))

    def finished(self):
        app = self.app
        with app.QUEUE_CHANGED:
            self.assertTrue(app.QUEUE_CHANGED.wait_for(lambda: self.key in app.FINISHED, timeout=5))
            self.assertFalse(app.LOCK.locked())
            self.assertFalse(app.CURRENT)
            return app.job_state(self.key)

    def test_requires_installed_model(self):
        app = self.app
        self.installed.return_value = False
        with self.assertRaises(app.Problem) as failure:
            app.generate(self.request, self.key)
        self.assertEqual(failure.exception.status, 409)
        self.installed.assert_called_with('small-q8')
        self.assertFalse(app.queue_state()['items'])
        self.render.assert_not_called()

    def test_reject_invalid_effects_before_enqueue(self):
        app = self.app
        invalid = [dict(model='../small-q8'), dict(model='flash'), dict(model=[]), dict(text='  '),
                   dict(text='wind|rain'),
                   dict(voice='a'*32), dict(settings=[])]
        for key, values in [('name', ['x'*81, None]), ('duration', [0, 121, True, 1.5]),
                            ('seed', [-1, 2**31, False]), ('device', ['unknown', []]),
                            ('steps', [0, 5, '8']), ('loop', [0, 'true']), ('args', ['--help'])]:
            invalid.extend(dict(settings={key: value}) for value in values)
        with app.LOCK:
            for override in invalid:
                with self.subTest(override=override), self.assertRaises(app.Problem) as failure:
                    app.generate(dict(self.request, **override), self.key)
                self.assertEqual(failure.exception.status, 400)
        self.assertFalse(app.PENDING)
        self.render.assert_not_called()

    def test_speech_effects_and_music_share_queue_without_duplicate_submissions(self):
        app = self.app
        speech, song = uuid.uuid4().hex, uuid.uuid4().hex
        with app.LOCK, patch.object(app, 'installed', return_value=True), \
                patch.object(app.music_setup, 'installed', return_value=True):
            app.generate(dict(mode='auto', text='Hello'), speech)
            for _ in range(2):
                reply = app.generate(self.request, self.key)
                self.assertEqual(reply['status'], 'queued')
                self.assertEqual(reply['name'], 'Blätter')
            app.generate(dict(kind='music', text='Test', model='flash'), song)
            jobs = app.queue_state()['items']
            self.assertEqual([j['playback'] for j in jobs], ['standard', 'sfx', 'music'])
            self.assertEqual(jobs[1]['model'], 'small-q8')
            app.cancel_job({'id': self.key})
            self.assertEqual(app.job_state(self.key)['error'], 'Generation cancelled.')
            self.assertEqual(list(app.PENDING), [speech, song])
            self.assertFalse(app.CANCEL.is_set())
        self.render.assert_not_called()

    def test_all_profiles_accept_boundary_settings(self):
        app = self.app
        with app.LOCK:
            for model, device, steps in [('small-q8', 'auto', 4), ('small-f16', 'vulkan', 8),
                                         ('medium-q8', 'cpu', 16), ('medium-f16', 'auto', 8)]:
                settings = dict(duration=120, seed=2147483647, device=device, steps=steps)
                reply = app.generate(dict(self.request, model=model, settings=settings), uuid.uuid4().hex)
                self.assertEqual(reply['model'], model)
        self.assertEqual(len(app.PENDING), 4)

    @staticmethod
    def write_audio(folder):
        with wave.open(str(folder/'result.wav'), 'wb') as audio:
            audio.setparams((2, 2, 44100, 0, 'NONE', ''))
            audio.writeframes(bytes(44100*4))
        return dict(seconds=1, bits=16, device='cpu')

    def test_release_resident_models_render_once_and_restore_metadata(self):
        app = self.app
        speech = self.enterContext(patch.object(app.RESIDENT, 'stop'))
        music = self.enterContext(patch.object(app.music.RESIDENT, 'stop'))
        observed = {}

        def render(folder, model, text, opts, cancel, progress):
            progress('cpu')
            observed.update(speech_off=speech.called, music_off=music.called, state=app.job_state(self.key))
            return self.write_audio(folder)

        self.render.side_effect = render
        with patch.object(app, 'installed', return_value=False):
            app.generate(self.request, self.key)
            reply = self.finished()
            self.assertEqual(reply['status'], 'done', reply)
            self.assertEqual(app.generate(self.request, self.key), reply)
        self.render.assert_called_once()
        self.assertTrue(observed['speech_off'] and observed['music_off'])
        self.assertEqual(observed['state']['stage'], 'cpu')
        self.assertEqual(self.render.call_args.args[1:4], ('small-q8', self.request['text'], self.request['settings']))
        clip = reply['result']
        self.assertEqual((clip['mode'], clip['playback'], clip['device']), ('sfx', 'sfx', 'cpu'))
        self.assertEqual(clip['name'], 'Blätter')
        self.assertEqual(clip['settings'], self.request['settings'])
        self.assertEqual(app.entries(app.CLIPS), [clip])
        with app.open_audio('clips', clip['id']) as stream, wave.open(stream) as wav:
            self.assertEqual(wav.getparams()[:4], (2, 2, 44100, 44100))
        with self.assertRaises(app.Problem) as failure:
            app.join_dialog(dict(name='Dialog', lines=[dict(clip=clip['id'])]))
        self.assertEqual(failure.exception.status, 400)
        app.remove('clips', clip['id'])
        self.assertFalse(list(app.CLIPS.iterdir()))

    def test_cancel_during_render_does_not_publish_partial_output(self):
        app = self.app
        started = threading.Event()

        def render(folder, model, text, opts, cancel, progress):
            result = self.write_audio(folder)
            started.set()
            cancel.wait(3)
            return result

        self.render.side_effect = render
        app.generate(self.request, self.key)
        self.assertTrue(started.wait(3))
        app.cancel_job({'id': self.key})
        self.assertEqual(self.finished()['error'], 'Generation cancelled.')
        self.assertFalse(list(app.CLIPS.iterdir()))

    def test_render_error_releases_queue(self):
        app = self.app
        self.render.side_effect = app.sfx.SfxError('Sound effect generation failed.')
        app.generate(self.request, self.key)
        reply = self.finished()
        self.assertEqual(reply['status'], 'failed')
        self.assertEqual(reply['error'], 'Sound effect generation failed.')
        self.assertFalse(app.queue_state()['items'])
        self.assertFalse(list(app.CLIPS.iterdir()))


if __name__ == '__main__':
    unittest.main()
