"""Exercise the music worker protocol and residency policy without model downloads."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import music


def silent_worker():
    """Stand in for the ACE interpreter. Use real pipes, processes and WAV files."""
    for line in sys.stdin.buffer:
        request = json.loads(line)
        folder = Path(request['folder'])
        request.update(depth=os.environ['ACEMUSIC_LOOP_DEPTH'], staged='--staged' in sys.argv)
        (folder/'request.json').write_text(json.dumps(request), encoding='utf-8')
        print(json.dumps(dict(stage='audio', percent=45)), flush=True)
        if request['song']['caption'] == 'crash':
            return
        if request['song']['caption'] == 'block':
            time.sleep(8)  # Bound the test even if cancellation stops working.
            (folder.parent/'expired').touch()
            return
        with wave.open(str(folder/'result.wav'), 'wb') as audio:
            audio.setparams((2, 3, 48000, 0, 'NONE', ''))
            audio.writeframes(bytes(4800*6))
        print(json.dumps(dict(done=True)), flush=True)


class MusicModes(unittest.TestCase):
    def test_settings_and_turbo_recipe(self):
        opts = music.options(dict(text='Piano'))
        self.assertEqual((opts['performance'], opts['depth'], opts['staged']), ('standard', 2, True))
        self.assertEqual(music.IDLE, dict(eco=0, standard=120, turbo=600))
        for invalid in ('', 'fast', 'Turbo', [], None, True):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                music.options(dict(text='Piano', settings=dict(performance=invalid)))
        for profile in music.setup.PROFILES:
            opts = music.options(dict(text='Piano', model=profile, settings=dict(performance='turbo')))
            payload = music.song_request(profile, 'Piano', opts)
            self.assertNotIn('performance', payload)
            if profile.startswith('flash'):
                self.assertEqual(opts['depth'], 1)
                self.assertEqual(payload['sampler'], 'ab3')
                self.assertFalse(payload['abc'])
            else:
                self.assertNotIn('sampler', payload)
                self.assertNotIn('abc', payload)


class FlashLifecycle(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))/'Studio für Tests'
        self.root.mkdir()
        self.resident = music.Resident()
        self.enterContext(patch.object(music, 'RESIDENT', self.resident))
        self.enterContext(patch.multiple(music.setup, CLI=self.root/'acemusic', RUNTIME=self.root,
                                         MODELS=self.root/'models'))
        self.children = []
        python = self.root/'python'/'test'/'python.exe'
        for name, lm in [('flash', 'lm-mxfp8'), ('flash-int4', 'lm-int4')]:
            marker = dict(python=str(python), weights={lm+'/model.safetensors': 123})
            (self.root/(name+'.json')).write_text(json.dumps(marker), encoding='utf-8')
        plan = dict(runtime='vllm', low_vram=True, split_vocab=True, decoder_half=True, staged=False,
                    audio_vram_gib=3.5, kv_cache_memory_bytes=536870912, gpu_memory_utilization=.3)
        self.enterContext(patch.object(subprocess, 'check_output', return_value=json.dumps(dict(recommended=plan))))
        popen = subprocess.Popen

        def launch(args, **kw):
            # Keep the real worker's flags and child environment. Leave taskkill alone on Windows.
            if args[0] != python:
                return popen(args, **kw)
            script = args.index(ROOT/'music_flash.py')
            child = popen([sys.executable, *args[1:script], Path(__file__).resolve(), '--stub',
                           *args[script+1:]], **kw)
            self.children.append(child)
            return child

        self.enterContext(patch.object(subprocess, 'Popen', launch))
        self.addCleanup(self.resident.stop)

    def render(self, caption='Piano', profile='flash', cancel=None, progress=None, **settings):
        opts = music.options(dict(text=caption, model=profile, settings=settings))
        with tempfile.TemporaryDirectory(dir=self.root) as directory:
            folder = Path(directory)
            result = music.render(folder, profile, caption, opts, None, cancel or threading.Event(),
                                  progress or Mock())
            self.assertEqual(result, dict(seconds=.1, bits=24, tracks=[]))
            return json.loads((folder/'request.json').read_bytes())

    def assert_released(self, worker):
        self.assertIsNotNone(worker.proc.poll())
        self.assertFalse(worker.folder.exists())

    def test_standard_reuses_worker_with_new_job_and_timer(self):
        previous = threading.Event()
        first = self.render(cancel=previous, seed=0)
        worker, timer = self.resident.idle, self.resident.timer
        self.assertFalse(first['prime'])
        self.assertNotIn('abc', first['song'])
        self.assertEqual(first['song']['seed'], 0)
        previous.set()
        progress = Mock()
        second = self.render('Klavier', progress=progress, lyrics='Grüße', seed=7)
        self.assertEqual(second['song']['lyrics'], 'Grüße')
        self.assertEqual(second['song']['seed'], 7)
        progress.assert_any_call('audio', 45)
        self.assertIs(self.resident.idle, worker)
        self.assertEqual(len(self.children), 1)
        self.assertIsNot(timer, self.resident.timer)
        self.assertTrue(timer.finished.is_set())
        status = self.resident.status()
        self.assertEqual((status['model'], status['performance']), ('flash', 'standard'))
        self.assertAlmostEqual(status['expires'] - time.time(), 120, delta=5)
        self.resident.stop()
        self.resident.stop()
        self.assertIsNone(self.resident.status())
        self.assert_released(worker)

    def test_turbo_primes_and_eco_forces_staging_then_exits(self):
        turbo = self.render(performance='turbo')
        self.assertEqual(turbo['depth'], '1')
        self.assertTrue(turbo['prime'])
        self.assertEqual(self.resident.timer.interval, 600)
        worker = self.resident.idle
        eco = self.render(performance='eco', staged=False, depth=1)
        self.assertTrue(eco['staged'])
        self.assertFalse(eco['prime'])
        self.assert_released(worker)
        self.assertEqual(len(self.children), 2)
        self.assertIsNotNone(self.children[-1].poll())
        self.assertIsNone(self.resident.status())

    def test_incompatible_settings_replace_worker(self):
        self.render()
        for profile, depth, staged in [('flash', 3, True), ('flash', 3, False), ('flash-int4', 3, False)]:
            previous = self.resident.idle
            request = self.render(profile=profile, depth=depth, staged=staged)
            self.assertEqual((request['depth'], request['staged']), (str(depth), staged))
            self.assert_released(previous)
            self.assertEqual(self.resident.status()['model'], profile)

    def test_idle_expiry_closes_child(self):
        with patch.dict(music.IDLE, standard=.05):
            self.render()
            self.resident.timer.join(timeout=6)
        self.assertIsNone(self.resident.status())
        self.assertIsNotNone(self.children[0].poll())

    def test_dead_idle_worker_is_replaced(self):
        self.render()
        worker = self.resident.idle
        worker.proc.stdin.close()
        worker.proc.wait(timeout=5)
        self.assertIsNone(self.resident.status())
        self.render()
        self.assert_released(worker)
        self.assertEqual(len(self.children), 2)

    def test_cancel_during_blocked_read_and_crash_discard_worker(self):
        for caption in ('block', 'crash'):
            with self.subTest(caption=caption):
                self.render()
                worker = self.resident.idle
                cancel = threading.Event()

                def progress(stage, percent=None):
                    if stage == 'audio' and caption == 'block':
                        cancel.set()

                with self.assertRaises(music.MusicError):
                    self.render(caption, cancel=cancel, progress=progress)
                self.assertIsNone(self.resident.status())
                self.assert_released(worker)
                if caption == 'block':
                    self.assertTrue(cancel.is_set())
                    self.assertFalse((self.root/'expired').exists())

    def test_writer_is_unloaded_before_flash_and_prevents_priming(self):
        def finish_writing(profile, text, opts):
            del opts['writer']
            opts['lyrics'] = 'Test'

        with patch.object(music, 'Service') as service:
            writer = service.return_value
            writer.proc.poll.return_value = None
            writer.write_lyrics.side_effect = finish_writing
            request = self.render(writer='de', performance='turbo')
            writer.close.assert_called_once()
            self.assertFalse(writer.folder.exists())
        self.assertEqual(request['song']['lyrics'], 'Test')
        self.assertFalse(request['prime'])
        self.assertIsNotNone(self.children[0].poll())
        self.assertIsNone(self.resident.status())

    def test_voice_and_lyric_services_never_stay_resident(self):
        for profile, settings, voice in [('flash', dict(lyrics='Test', stems=True), self.root/'voice.wav'),
                                         ('step-turbo', dict(writer='de'), None)]:
            self.render()
            worker = self.resident.idle
            opts = music.options(dict(text='Piano', model=profile, settings=settings, voice=voice))
            with patch.object(music, 'Service') as service:
                service.return_value.proc.poll.return_value = None
                music.render(self.root, profile, 'Piano', opts, voice, threading.Event(), Mock())
                service.return_value.render.assert_called_once()
                service.return_value.close.assert_called_once()
            self.assert_released(worker)
            self.assertIsNone(self.resident.status())


if __name__ == '__main__':
    if sys.argv[1:2] == ['--stub']:
        silent_worker()
    else:
        unittest.main()
