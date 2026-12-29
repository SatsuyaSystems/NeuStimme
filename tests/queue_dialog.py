"""Regression tests for the local queue and sample-accurate WAV export."""
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid
import wave


class QueueAndDialogue(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        spec = importlib.util.spec_from_file_location('studio',Path(__file__).resolve().parents[1]/'server.py')
        self.app = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ,NEUSTIMME_DATA=temporary.name):
            spec.loader.exec_module(self.app)
        self.app.CLIPS.mkdir()
        self.app.VOICES.mkdir()
        self.app.installed = lambda _: True

    def test_fifo_duplicate_and_cancel(self):
        app = self.app
        keys = [uuid.uuid4().hex for _ in range(3)]
        with app.LOCK:
            for index,key in enumerate(keys):
                payload = dict(mode='auto',text=str(index),playback='live')
                self.assertEqual(app.generate(payload,key)['status'],'queued')
                self.assertEqual(app.generate(payload,key)['status'],'queued')
            app.cancel_job({'id':keys[1]})
            self.assertEqual(app.job_state(keys[1])['status'],'failed')
            self.assertFalse(app.CANCEL.is_set())
            self.assertEqual([row['id'] for row in app.queue_state()['items']],keys[::2])
            self.assertFalse(app.FEEDS)
            with self.assertRaises(app.Problem):
                app.generate(payload)

    def test_whisper_reserves_next_turn(self):
        app = self.app
        with app.WHISPER_LOCK:
            key = uuid.uuid4().hex
            self.assertEqual(app.generate(dict(mode='auto',text='Test'),key)['status'],'queued')
            self.assertFalse(app.LOCK.locked())
            self.assertFalse(app.CURRENT)

    def clip(self, samples):
        app = self.app
        audio = app.DATA/'line.wav'
        with wave.open(str(audio),'wb') as out:
            out.setparams((1,2,44100,0,'NONE','not compressed'))
            out.writeframes(samples)
        return app.save(app.CLIPS,audio,text='Test',mode='cpu')['id']

    def test_exact_pause_and_standalone_export(self):
        app = self.app
        a, b = b'\x11\x11'*50000, b'\x22\x22'*100
        first, last = self.clip(a), self.clip(b)
        dialogue = app.join_dialog(dict(name='Example',lines=[
            dict(clip=first,pause_ms=500),dict(clip=last,pause_ms=0)]))
        app.remove('clips',first)
        with wave.open(str(app.CLIPS/(dialogue['id']+'.wav'))) as wav:
            self.assertEqual(wav.readframes(wav.getnframes()),a+bytes(44100)+b)
        with self.assertRaises(app.Problem):
            app.join_dialog(dict(name='Recursive',lines=[dict(clip=dialogue['id'])]))

    def test_invalid_export_leaves_no_partial_clip(self):
        app = self.app
        key = self.clip(b'\x22\x22'*100)
        for line in (dict(clip='../file'),dict(clip=key,pause_ms=-1),dict(clip=key,pause_ms=True),
                     dict(clip=key,pause_ms=5001),dict(clip=uuid.uuid4().hex)):
            with self.subTest(line=line), self.assertRaises(app.Problem):
                app.join_dialog(dict(name='Bad input',lines=[dict(clip=key),line]))
        self.assertEqual(len(app.entries(app.CLIPS)),1)
        self.assertEqual(len(list(app.CLIPS.glob('*.wav'))),1)


if __name__=='__main__':
    unittest.main()
