"""Offline pronunciation and emotion tests for the shared speech queue."""
import importlib.util
from email.message import Message
from io import BytesIO
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import uuid
import wave


class Speech(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        spec = importlib.util.spec_from_file_location('studio',Path(__file__).resolve().parents[1]/'server.py')
        self.app = app = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, NEUSTIMME_DATA=folder):
            spec.loader.exec_module(app)
        app.CLIPS.mkdir()
        app.VOICES.mkdir()
        self.speech = app.speech
        app.installed = lambda _: True

    def save(self, *pairs):
        draft = self.speech.load_dictionary(self.app.DATA)
        draft['entries'] = [dict(word=word,say=say) for word,say in pairs]
        return self.speech.save_dictionary(self.app.DATA,draft)

    def request(self, data=None, token=True):
        handler = self.app.Handler.__new__(self.app.Handler)
        handler.command = 'GET' if data is None else 'POST'
        handler.path = '/api/pronunciations'
        handler.headers = Message()
        handler.headers['Host'] = f'localhost:{self.app.PORT}'
        if token:
            handler.headers['X-Neustimme'] = '1'
        body = json.dumps(data).encode()
        handler.headers['Content-Type'] = 'application/json'
        handler.headers['Content-Length'] = str(len(body))
        handler.rfile = BytesIO(body)
        handler.connection = Mock()
        handler.send = Mock()
        handler.handle_request()
        status, content, _ = handler.send.call_args.args
        return status, json.loads(content)

    def test_api_checks_writes_and_returns_the_new_dictionary(self):
        status, draft = self.request()
        self.assertEqual(status,200)
        draft['entries'] = [dict(word='CPU',say='Zeh Peh Uh')]
        self.assertEqual(self.request(draft,token=False)[0],403)
        self.assertEqual(self.request()[1]['entries'],[])
        status, saved = self.request(draft)
        self.assertEqual(status,200)
        self.assertEqual(self.request()[1],saved)
        self.assertEqual(self.request(draft)[0],409)
        self.assertEqual(self.request(dict(saved,entries=[None]))[0],400)

    def test_persistence_and_concurrent_edit(self):
        data = self.app.DATA
        initial = self.speech.load_dictionary(data)
        self.assertEqual(initial['entries'], [])
        saved = self.save(('  René ', ' Rehnee '))
        self.assertEqual(saved, self.speech.load_dictionary(data))
        self.assertEqual(saved['entries'], [dict(word='René',say='Rehnee')])
        with self.assertRaises(self.speech.SpeechError) as caught:
            self.speech.save_dictionary(data,initial)
        self.assertEqual(caught.exception.status,409)
        self.assertEqual(saved,self.speech.load_dictionary(data))
        self.save()
        self.assertEqual(self.speech.load_dictionary(data)['entries'], [])

    def test_invalid_entries_and_failed_writes_preserve_dictionary(self):
        original = self.save(('Ada','Äida'))
        for entries in [[(' A ', 'a'),('a','new')], [('a','[whisper]')], [('[foo]','a')],
                        [('a','a\nb')], [('a',' ')], [('a',True)], [('a','a'*101)],
                        [('a'*61,'a')], [(str(i),'a') for i in range(201)]]:
            with self.assertRaises(self.speech.SpeechError):
                self.save(*entries)
        with patch.object(Path,'replace',side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                self.save(('T','new'))
        self.assertEqual(original,self.speech.load_dictionary(self.app.DATA))

    def test_queue_snapshot_protects_tags_and_original(self):
        self.save(('René','Rehnee'),('René Lac','Rehnee Lack'),('Lack','Lac'),
                  ('whisper','flüstern'),('C++','C plus plus'))
        app = self.app
        key = uuid.uuid4().hex
        original = '[whisper] RENÉ LAC, René! Renéshaus C++ whisper.'
        with app.LOCK:
            app.generate(dict(mode='auto',text=original,emotion='sad'),key)
            self.save(('René','neu'))
            job = app.PENDING[key]
            self.assertEqual(job['text'],original)
            self.assertEqual(job['parts'],[('[whisper] Rehnee Lack, Rehnee! Renéshaus C plus plus flüstern.',0,'sad')])

    def test_invalid_ranges(self):
        text = 'Hallo [pause] Welt!'
        for rows in [None, [{}], [dict(start=0,end=5,emotion='invalid')],
                     [dict(start=0,end=5,emotion='')]*2, [dict(start=0,end=5,emotion='')]*25,
                     *[[dict(start=a,end=b,emotion='sad')] for a,b in
                       [(True,5),(-1,5),(0,56),(0,3),(0,8),(5,6),(6,13),(14,14),(14,5),(18,19)]]]:
            with self.assertRaises(self.speech.SpeechError):
                self.app.generate(dict(mode='cpu',text=text,emotion_ranges=rows))

    def test_long_expansion_rejected(self):
        self.save(('x','long'*25))
        with self.assertRaisesRegex(self.speech.SpeechError,'too long'):
            self.app.generate(dict(mode='auto',text='x '*100))

    def test_inline_tags_stay_with_their_words(self):
        app = self.app
        text = 'Hallo. [whisper] Abend!'
        rows = [dict(start=text.index('Abend'),end=len(text)-1,emotion='whisper')]
        key = uuid.uuid4().hex
        with app.LOCK:
            app.generate(dict(mode='auto',text=text,emotion_ranges=rows,settings=dict(sentence_ms=600)),key)
            self.assertEqual(app.PENDING[key]['parts'],[('Hallo.',600,''),('[whisper] Abend!',600,'whisper')])

    def test_voice_prompt_is_separate_from_sample_and_reference(self):
        app = self.app
        self.save(('Ada','Äida'),('warm','changed'))
        app.ready = lambda: True
        app.RESIDENT.options = lambda *args: [('cpu',0,'')]
        app.convert = self.fake_pcm
        voice = app.upload(dict(name='Example', transcript='Original.', file=b'test'))
        for key, playback in [('', 'standard'), (voice['id'], 'turbo')]:
            app.render = app.render_resident = Mock(return_value=True)
            result = app.generate(dict(mode='auto',playback=playback,voice=key,
                                       text='Hallo Ada!',voice_prompt='  warm,\nruhig  '))
            tagged, reference, *_ = app.render.call_args.args
            self.assertEqual(tagged,'[warm, ruhig] Hallo Äida!')
            if key:
                self.assertEqual(reference[1],key)
                self.assertEqual(reference[3],'Original.')
            else:
                self.assertIsNone(reference)
            self.assertEqual(result['voice_prompt'],'warm, ruhig')
            self.assertEqual(result['text'],'Hallo Ada!')
            self.assertEqual(result['voice_id'],key)
            self.assertIn(result,app.entries(app.CLIPS))
        self.assertEqual(app.entries(app.VOICES),[voice])

    def test_invalid_voice_prompts_do_not_enter_queue(self):
        app = self.app
        self.save(('expand','x'*100))
        with app.LOCK:
            for prompt, text in [(None,'Hallo'),('   ','Hallo'),('a'*161,'Hallo'),
                                 ('warm] [pause','Hallo'),('warm','[pause] Hallo'),
                                 ('warm','...'),('warm','a'*161),('warm','expand '*4)]:
                with self.assertRaises(app.Problem):
                    app.generate(dict(mode='auto',text=text,voice_prompt=prompt),uuid.uuid4().hex)
            self.assertFalse(app.PENDING)

    def test_all_modes_pass_each_mood_and_store_original(self):
        app = self.app
        self.save(('Ada','Äida'))
        text = '🎙 Hallo Ada. Schön, dich zu sehen!'
        rows = [dict(start=8,end=11,emotion='sad'),dict(start=13,end=18,emotion='')]
        app.ready = lambda: True
        app.RESIDENT.options = lambda *args: [('cpu',0,'')]
        app.convert = self.fake_pcm
        for playback in ('standard','turbo','live'):
            calls = []
            def capture(tagged,*args):
                calls.append(tagged)
                return True
            app.render = app.render_resident = capture
            result = app.generate(dict(mode='cpu',playback=playback,text=text,emotion='excited',
                                       emotion_ranges=rows,settings=dict(sentence_ms=250)))
            self.assertEqual(calls,['[excited] 🎙 Hallo','[sad] Äida.','Schön,','[excited] dich zu sehen!'])
            self.assertEqual(result['text'],text)
            self.assertEqual(result['emotion_ranges'],rows)
            self.assertEqual(result['emotion'],'excited')
            self.assertAlmostEqual(result['seconds'],0.65)
            self.assertEqual(app.entries(app.CLIPS)[0]['text'],text)

    @staticmethod
    def fake_pcm(_raw,path,_kind):
        with wave.open(str(path),'wb') as out:
            out.setparams((1,2,44100,0,'NONE','not compressed'))
            out.writeframes(bytes(4410*2))
        return 0.1


if __name__ == '__main__':
    unittest.main()
