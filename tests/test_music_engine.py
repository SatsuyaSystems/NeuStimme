"""Verify NeuStimme's ACE protocol with local silence and no model process."""
from collections import deque
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, call, patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import music


class MusicOptions(unittest.TestCase):
    def test_flash_depth_precision_and_memory(self):
        defaults = music.options(dict(text='Piano'))
        self.assertTrue(defaults['staged'])
        self.assertEqual(defaults['depth'], 2)
        folder = Path('song directory')
        for precision in (None, 'int4', 'int8', 'bf16'):
            model = f'flash-{precision}' if precision else 'flash'
            for depth in (1, 2, 3):
                for staged in (False, True):
                    with self.subTest(model=model, depth=depth, staged=staged):
                        opts = music.options(dict(model=model, text='Piano',
                                                  settings=dict(staged=staged, depth=depth)))
                        expected = [music.setup.CLI, 'serve', '--port', '0', '--models',
                                    music.setup.MODELS, '--out', folder/'songs', '--model', 'flash']
                        if precision:
                            expected.extend(['--precision', precision])
                        expected.extend(['--loop-depth', str(depth)])
                        if staged:
                            expected.append('--staged')
                        self.assertEqual(music.launch_args(model, opts, folder), expected)

    def test_other_models_use_their_own_tempo_and_memory_controls(self):
        for staged in (False, True):
            for model in ('yue2', 'step-turbo'):
                with self.subTest(model=model, staged=staged):
                    opts = music.options(dict(model=model, text='Drums',
                                              settings=dict(staged=staged, bpm=140, duration=30, seed=0)))
                    args = music.launch_args(model, opts, Path('output'))
                    flags = args[args.index('--model'):]
                    payload = music.song_request(model, 'Drums', opts)
                    if model == 'yue2':
                        self.assertEqual(flags, ['--model', 'yue2'])
                        self.assertEqual(payload, dict(caption='Drums, 140 BPM', lyrics='', duration=30, seed=0))
                    else:
                        turbo = ['--model', 'ace-step-1.5', '--step-lm', '0.6B', '--step-dit', 'turbo']
                        self.assertEqual(flags, turbo + (['--staged'] if staged else []))
                        self.assertEqual(payload, dict(caption='Drums', lyrics='', duration=30, seed=0, bpm=140))

    def test_duration_limits(self):
        for model, low, high in [('flash', 1, 600), ('step-turbo', 10, 600), ('yue2', 1, 360)]:
            for duration in (low-1, low, high, high+1):
                fields = dict(model=model, text='Piano', settings=dict(duration=duration))
                with self.subTest(model=model, duration=duration):
                    if low <= duration <= high:
                        self.assertEqual(music.options(fields)['duration'], duration)
                    else:
                        with self.assertRaises(ValueError):
                            music.options(fields)

    def test_reject_invalid_settings_before_launch(self):
        for settings in ([], {'host':'localhost'}, {'depth':0}, {'depth':4}, {'staged':1},
                         {'stems':'yes'}, {'seed':-1}, {'seed':2**32}, {'seed':False},
                         {'bpm':29}, {'bpm':301}, {'duration':4.5}, {'duration':True},
                         {'lyrics':1}, {'lyrics':'[Verse]\n[Outro]'}, {'lyrics':'a\0b'},
                         {'lyrics':'a'*4090}, {'name':'x'*81}):
            with self.subTest(settings=str(settings)[:50]), self.assertRaises(ValueError):
                music.options(dict(text='Piano', settings=settings))
        for fields in (dict(model='acemusic-api'), dict(model=[]), dict(voice='id', settings=dict(stems=True)),
                       dict(voice='id', settings=dict(lyrics='Test'))):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                music.options(dict(text='Piano', **fields))


def silence(width=3):
    data = io.BytesIO()
    with wave.open(data, 'wb') as wav:
        wav.setparams((2, width, 48000, 0, 'NONE', 'not compressed'))
        wav.writeframes(bytes(4800*2*width))
    return data.getvalue()


class MusicService(unittest.TestCase):
    song = '/sessions/' + 'a'*32
    stems = song + '/stems'

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.announcement = self.folder/'acemusic'/'service.json'
        self.announcement.parent.mkdir()
        self.announcement.write_text('{"pid":123,"port":43210}', encoding='utf-8')
        self.cancel = threading.Event()
        self.cancel.wait = Mock(side_effect=[False]*8)  # Bound retries even on a bad announcement.
        self.progress = Mock()
        self.service = music.Service(self.cancel, self.progress)
        self.service.proc = Mock(pid=123)
        self.service.proc.poll.return_value = None
        self.steps = deque()
        network = patch.object(music.http.client, 'HTTPConnection')
        self.connection = network.start()
        self.addCleanup(network.stop)
        self.connection.return_value.request.side_effect = self.request
        self.voice = self.folder/'reference.wav'
        self.voice.write_bytes(silence(2))
        self.opts = music.options(dict(text='Piano', voice='id',
                                       settings=dict(lyrics='  [Verse]\nGrüße  ', stems=True)))

    def request(self, method, url, body, headers):
        path, expected, reply = self.steps.popleft()
        self.assertEqual(self.connection.call_args.args, ('127.0.0.1', 43210))
        self.assertEqual((method, url), ('GET' if expected is None else 'POST', '/api'+path))
        if isinstance(expected, bytes):
            self.assertEqual(headers['Content-Type'], 'audio/wav')
            self.assertEqual(body, expected)
        else:
            self.assertEqual(json.loads(body) if body is not None else None, expected)
        response = io.BytesIO(reply if isinstance(reply, bytes) else json.dumps(reply).encode())
        response.status = 200
        self.connection.return_value.getresponse.return_value = response

    def song_steps(self, audio):
        self.steps.extend([
            ('/info', None, {'readiness':'warming'}),
            ('/info', None, {'readiness':'ready'}),
            ('/sessions', dict(caption='Piano', lyrics='[Verse]\nGrüße', duration=60),
             dict(id='a'*32, options=dict(seed=42))),
            (self.song+'/events?since=0&progress=1', None,
             dict(status='running', events=[{'seq':1}, {'seq':7}], progress=dict(current=2, total=5))),
            (self.song+'/events?since=7&progress=1', None, dict(status='complete')),
            (self.song+'/wav', None, audio),
        ])

    def render(self):
        return self.service.render(self.folder, 'flash', 'Piano', self.opts, self.voice)

    def test_auto_lyrics_pins_local_step_and_keeps_words_for_reuse(self):
        opts = music.options(dict(text='Piano',settings=dict(writer='de')))
        choice = dict(server='song-model', model='ace-step-1.5')
        self.steps.extend([
            ('/info', None, {'readiness':'ready'}),
            ('/language', choice, dict(chosen=choice)),
            ('/assistant', dict(place='write',want='lyrics',text='Piano',locale='de'), dict(state='thinking')),
            ('/assistant?place=write', None, dict(state='',messages=[dict(role='assistant',text='Test')])),
            ('/sessions', dict(caption='Piano',lyrics='Test',duration=60),dict(id='a'*32)),
            (self.song+'/events?since=0&progress=1', None, dict(status='complete')),
            (self.song+'/wav', None, silence()),
        ])
        self.service.render(self.folder,'step-turbo','Piano',opts,None)
        self.assertNotIn('writer',opts)
        self.assertEqual(opts['lyrics'],'Test')
        self.assertFalse(self.steps)

    def test_refuse_another_service_for_lyrics(self):
        self.service.port = 43210
        self.steps.append(('/language', dict(server='song-model', model='ace-step-1.5'),
                           dict(chosen={'server':'other'})))
        with self.assertRaises(music.MusicError):
            self.service.write_lyrics('flash','Piano',dict(writer='en'))

    def test_instrumental_needs_no_voice_or_additional_models(self):
        opts = music.options(dict(text='Piano', settings=dict(bpm=120, duration=20, seed=7)))
        self.steps.extend([
            ('/info', None, {'readiness':'ready'}),
            ('/sessions', dict(caption='Piano', lyrics='', duration=20, bpm=120, seed=7), dict(id='a'*32)),
            (self.song+'/events?since=0&progress=1', None, dict(status='complete')),
            (self.song+'/wav', None, silence()),
        ])
        info = self.service.render(self.folder, 'flash', 'Piano', opts, None)
        self.assertFalse(self.steps)
        self.assertEqual(info, dict(seconds=0.1, bits=24, tracks=[]))
        self.assertEqual((self.folder/'result.wav').read_bytes(), silence())

    def test_song_stems_voice_conversion_and_remix(self):
        original, mix = silence(), silence(2)
        self.song_steps(original)
        self.steps.extend([
            (self.stems, {'model':'htdemucs'}, {}),
            (self.stems, None, dict(status='running', progress=dict(fraction=0.25))),
            (self.stems, None, dict(status='complete')),
        ])
        for name in ('vocals', 'drums', 'bass', 'other'):
            self.steps.append((f'{self.stems}/{name}/audio.wav', None, original))
        converted = 'vocals-soulx-singer'
        self.steps.extend([
            (self.stems+'/references', self.voice.read_bytes(), {'upload':'ref-123'}),
            (self.stems+'/vocals/convert',
             dict(model='soulx-svc', reference={'upload':'ref-123'}, pitch_shift=0), {}),
            (self.stems, None, dict(status='complete', job=dict(status='running', progress=dict(fraction=0.5)))),
            (self.stems, None, dict(status='complete', job=dict(status='complete', output=converted))),
            (self.stems+'/'+converted+'/audio.wav', None, mix),
            (self.stems+'/save', {'tracks':[{'name':name} for name in (converted, 'drums', 'bass', 'other')]},
             dict(id='b'*32)),
            ('/sessions/'+'b'*32+'/wav', None, mix),
        ])
        info = self.render()
        self.assertFalse(self.steps)
        self.assertEqual(self.opts['seed'], 42)
        self.assertEqual(info, dict(seconds=0.1, bits=16,
                                    tracks=['vocals','drums','bass','other','converted','original']))
        for name in info['tracks']+['result']:
            expected = mix if name in ('converted', 'result') else original
            self.assertEqual((self.folder/f'{name}.wav').read_bytes(), expected)
        self.progress.assert_has_calls([call('music', 40), call('separate', 25), call('convert', 50)],
                                       any_order=True)

    def test_incomplete_song_cannot_be_exported(self):
        self.song_steps(silence()[:-6])
        with self.assertRaises(music.MusicError):
            self.render()
        self.assertFalse(self.steps)

    def test_failed_or_stopped_songs_are_never_downloaded(self):
        for status in ('failed', 'stopped', 'paused'):
            self.steps.append((self.song+'/events?since=0&progress=1', None, dict(status=status)))
            self.service.port = 43210
            with self.subTest(status=status), self.assertRaises(music.MusicError):
                self.service.wait(self.song)
            self.assertFalse(self.steps)

    def test_failed_track_preserves_original(self):
        self.song_steps(silence())
        self.steps.extend([(self.stems, {'model':'htdemucs'}, {}),
                           (self.stems, None, dict(status='complete')),
                           (self.stems+'/vocals/audio.wav', None, silence()[:-1])])
        info = self.render()
        self.assertFalse(self.steps)
        self.assertTrue(info['warning'])
        self.assertEqual(info['tracks'], [])
        self.assertEqual((self.folder/'result.wav').read_bytes(), silence())

    def test_cancel_during_separation_is_not_a_partial_success(self):
        self.song_steps(silence())
        self.steps.extend([(self.stems, {'model':'htdemucs'}, {}),
                           (self.stems, None, dict(status='running', progress=dict(fraction=0.2)))])
        self.progress.side_effect = lambda stage, percent=None: self.cancel.set() if percent == 20 else None
        with self.assertRaisesRegex(music.MusicError, 'cancelled'):
            self.render()
        self.assertFalse(self.steps)

    def test_ignore_unrelated_service(self):
        self.announcement.write_text('{"pid":456,"port":43210}', encoding='utf-8')
        with self.assertRaises(music.MusicError):
            self.render()
        self.connection.assert_not_called()


if __name__ == '__main__':
    unittest.main()
