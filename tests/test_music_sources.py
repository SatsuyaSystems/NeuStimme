"""Local reference admission and ACE protocol tests. No downloads or GPU required."""
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import MagicMock, Mock, patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import music


def signal(path, frames, width=2, rate=48000, channels=2):
    with wave.open(str(path), 'wb') as audio:
        audio.setparams((channels, width, rate, 0, 'NONE', ''))
        pulse = (1024).to_bytes(width, 'little')*channels
        audio.writeframes((pulse+bytes(width*channels))*(frames//2) + pulse*(frames%2))


class MusicSources(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.source = self.folder/'Vorlage für Tests.wav'
        self.cancel = threading.Event()
        self.progress = Mock()

    def options(self, task='remix', **changes):
        settings = dict(task=task, source='b'*32, duration=12)
        settings.update(changes)
        return music.options(dict(text='Piano', model='step-turbo', settings=settings))

    def render(self, opts):
        return music.render(self.folder, 'step-turbo', 'Piano', opts, None,
                            self.cancel, self.progress, source=self.source)

    def test_only_declared_reference_tasks_and_opaque_ids(self):
        for task in ('extend', 'hum', 'remix'):
            self.assertEqual(self.options(task)['source'], 'b'*32)
        for task in ('generate', 'cover', 'path', None, []):
            with self.subTest(task=task), self.assertRaises(ValueError):
                self.options(task)
        for key in ('b'*31, 'B'*32, '../file.wav', '', 1, None):
            with self.subTest(source=key), self.assertRaises(ValueError):
                self.options(source=key)
        with self.assertRaisesRegex(ValueError, 'ACE-Step'):
            music.options(dict(text='Piano', model='flash', settings=dict(task='hum', source='a'*32)))
        with self.assertRaisesRegex(ValueError, 'Track separation'):
            self.options('extend', stems=True)
        with self.assertRaises(music.MusicError):
            music.render(self.folder, 'step-turbo', 'Piano', self.options(), None, self.cancel, self.progress)

    def test_whole_seconds_and_validation_before_model_start(self):
        signal(self.source, 480001, 3)
        self.assertEqual(music.source_duration(self.source, self.options()), 11)
        self.assertEqual(music.source_duration(self.source, self.options('extend', duration=589)), 600)
        with patch.object(music, 'new_service') as launch:
            with self.assertRaisesRegex(music.MusicError, '600'):
                self.render(self.options('extend', duration=590))
            for args in [(0,), (100, 4), (100, 2, 44100), (100, 2, 48000, 1)]:
                signal(self.source, *args)
                with self.subTest(args=args), self.assertRaises(music.MusicError):
                    self.render(self.options())
            signal(self.source, 400)
            self.source.write_bytes(self.source.read_bytes()[:-1])
            with self.assertRaises(music.MusicError):
                self.render(self.options())
            launch.assert_not_called()

    def test_short_hum_repeats_to_ten_seconds_and_respects_vocal_choice(self):
        for width in (2, 3):
            frames = 129600  # 2.7 s
            signal(self.source, frames, width)
            before = self.source.read_bytes()
            with self.subTest(width=width):
                reference = music.reference_path(self.source, 'hum', self.folder)
                with wave.open(str(reference), 'rb') as loop:
                    self.assertEqual(loop.getparams()[:4], (2, width, 48000, 480000))
                    take = loop.readframes(frames)
                    self.assertTrue(any(take))
                    self.assertEqual(take, loop.readframes(frames))
                    self.assertEqual(loop.readframes(480000), take + take[:(480000-3*frames)*width*2])
            self.assertEqual(self.source.read_bytes(), before)
            self.assertEqual(music.source_duration(self.source, self.options('hum')), 10)
        for fields, prefix in (({}, 'Instrumental'), ({'lyrics':'La'}, 'Vocal'), ({'writer':'de'}, 'Vocal')):
            opts = self.options('hum', **fields)
            request = music.song_request('step-turbo', 'Piano', opts)
            self.assertTrue(request['caption'].startswith(prefix+' arrangement following the hummed'))
            self.assertTrue(request['caption'].endswith('Piano'))

    def test_remix_streams_wav_uses_service_id_and_removes_source(self):
        signal(self.source, 480001, 3)
        opts = self.options(staged=False)
        service = music.Service(self.cancel, self.progress)
        service.port, service.reusable = 43210, True
        service.ready = service.wait = service.wav = Mock(return_value={})
        calls = []
        replies = iter([{'id':'c'*32}, {'id':'a'*32, 'options':{'seed':0}}, {}, {}])
        with patch.object(music, 'running') as running, patch('http.client.HTTPConnection') as conn:
            running.return_value.__enter__.return_value = service

            def post(method, path, body, headers):
                self.assertEqual(method, 'POST')
                if path == '/api/library/upload':
                    self.assertEqual(headers['X-Filename'], 'reference.wav')
                    self.assertEqual(int(headers['Content-Length']), self.source.stat().st_size)
                    self.assertEqual(body.read(), self.source.read_bytes())
                    payload = 'WAV'
                else:
                    payload = json.loads(body)
                calls.append((path, payload))
                reply = io.BytesIO(json.dumps(next(replies)).encode())
                reply.status = 200
                conn.return_value.getresponse.return_value = reply

            conn.return_value.request.side_effect = post
            self.render(opts)
        self.assertEqual(calls, [
            ('/api/library/upload', 'WAV'),
            ('/api/sessions', dict(caption='Piano', lyrics='', duration=11, reference_id='c'*32)),
            ('/api/library', dict(action='delete_song', id='a'*32)),
            ('/api/library', dict(action='delete_song', id='c'*32)),
        ])
        self.assertEqual((opts['duration'], opts['seed'], opts['source']), (11, 0, 'b'*32))

    def test_extension_keeps_added_duration_and_separate_worker(self):
        signal(self.source, 1000)
        opts = self.options('extend', seed=11)
        service = music.new_service('step-turbo', opts, self.cancel, self.progress)
        self.assertIsInstance(service, music.Extension)
        self.assertIn('--staged', service.command({}, opts, {}))
        self.assertNotIn('--staged', service.command({}, self.options('extend', staged=False), {}))
        service.proc = Mock(stdin=io.BytesIO(), stdout=io.BytesIO(b'{"done":true}\n'))
        service.proc.poll.return_value = None
        signal(self.folder/'result.wav', 1000+12*48000)
        with patch.object(music, 'running') as running:
            running.return_value.__enter__.return_value = service
            info = self.render(opts)
        request = json.loads(service.proc.stdin.getvalue())
        self.assertEqual(request['task'], 'extend')
        self.assertEqual(request['source'], str(self.source.resolve()))
        self.assertEqual(request['song'], dict(caption='Piano', lyrics='', duration=12, seed=11))
        self.assertEqual(info, dict(seconds=12.021, bits=16, tracks=[]))
        self.cancel.set()
        with self.assertRaisesRegex(music.MusicError, 'cancelled'):
            self.render(opts)

    def test_low_memory_reference_worker_and_tracks_run_separately(self):
        signal(self.source, 12000)
        opts = self.options('hum', writer='de', stems=True)
        worker = music.new_service('step-turbo', opts, self.cancel, self.progress)
        self.assertIsInstance(worker, music.Extension)
        self.assertNotIsInstance(music.new_service('step-turbo', self.options(staged=False),
                                                   self.cancel, self.progress), music.Extension)
        worker.proc = Mock(stdin=io.BytesIO(), stdout=io.BytesIO(b'{"done":true}\n'))
        worker.proc.poll.return_value = None
        signal(self.folder/'result.wav', 480000)
        writer, renderer, tools = MagicMock(), MagicMock(), MagicMock()
        renderer.__enter__.return_value = worker
        writer.__enter__.return_value.write_lyrics.side_effect = lambda *a: opts.update(lyrics='Worte')
        api = tools.__enter__.return_value
        api.upload.return_value = 'a'*32
        with patch.object(music, 'running', side_effect=[writer,renderer,tools]) as run:
            info = self.render(opts)
        self.assertEqual([c.args[2]['task'] for c in run.call_args_list], ['generate','hum','generate'])
        request = json.loads(worker.proc.stdin.getvalue())
        self.assertEqual(request['task'], 'hum')
        self.assertEqual(request['song']['lyrics'], 'Worte')
        with wave.open(request['source'], 'rb') as audio:
            self.assertEqual(audio.getnframes(), 480000)
        api.upload.assert_called_once_with(self.folder/'result.wav')
        api.tracks.assert_called_once_with('/sessions/'+'a'*32, self.folder, None, info)

    def test_staged_remix_preserves_result_on_tool_failure(self):
        signal(self.source, 48000*10)
        opts = self.options('remix', stems=True)
        first = MagicMock()
        first.__enter__.return_value.render.return_value = dict(seconds=10,bits=24,tracks=[])
        with patch.object(music,'running',side_effect=[first,music.MusicError('offline')]):
            info = self.render(opts)
        self.assertEqual(info['seconds'], 10)
        self.assertIn('original song', info['warning'])


if __name__ == '__main__':
    unittest.main()
