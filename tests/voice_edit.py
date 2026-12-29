"""Edit synthetic voices in an isolated folder. No speech engine or server required."""
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import wave


def reference(seconds):
    data = io.BytesIO()
    with wave.open(data,'wb') as audio:
        audio.setparams((1,2,16000,0,'NONE',''))
        audio.writeframes(b'\x00\x20\x00\xe0' * (8000 * seconds))
    return data.getvalue()


class EditVoice(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        source = Path(__file__).resolve().parents[1]/'server.py'
        spec = importlib.util.spec_from_file_location('studio',source)
        self.studio = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ,NEUSTIMME_DATA=folder.name):
            spec.loader.exec_module(self.studio)
        self.studio.VOICES.mkdir()
        self.fields = dict(name='Test',transcript='Guten Morgen.')
        self.voice = self.studio.upload(dict(self.fields,file=reference(2)))
        self.key = self.voice['id']
        self.profile = self.studio.VOICES/(self.key+'.s2voice')
        self.profile.write_bytes(b'cached')
        self.wav = self.profile.with_suffix('.wav')

    def test_metadata(self):
        renamed = self.studio.upload(dict(self.fields,name='Test 2'),self.key)
        self.assertEqual(self.voice['url'],renamed['url'])
        self.assertEqual(self.profile.read_bytes(),b'cached')
        updated = self.studio.upload(dict(self.fields,transcript='Morgen!'),self.key)
        self.assertFalse(self.profile.exists())
        self.assertEqual(updated['transcript'],'Morgen!')
        self.assertEqual(self.studio.entries(self.studio.VOICES),[updated])

    def test_replace(self):
        updated = self.studio.upload(dict(self.fields,file=reference(3)),self.key)
        self.assertFalse(self.profile.exists())
        self.assertEqual(updated['seconds'],3)
        with wave.open(str(self.wav)) as audio:
            self.assertEqual(audio.getnframes(),48000)

    def test_failed_edit_preserves_voice(self):
        before = self.wav.read_bytes()
        with self.assertRaises(self.studio.Problem):
            self.studio.upload(dict(self.fields,file=b'broken'),self.key)
        with self.studio.LOCK,self.assertRaises(self.studio.Problem) as failure:
            self.studio.upload(dict(self.fields,transcript='New'),self.key)
        self.assertEqual(failure.exception.status,409)
        with patch.dict(self.studio.PENDING,{'job':{'key':self.key}}),self.assertRaises(self.studio.Problem) as queued:
            self.studio.upload(dict(self.fields,transcript='New'),self.key)
        self.assertEqual(queued.exception.status,409)
        self.assertEqual(before,self.wav.read_bytes())
        self.assertEqual(json.loads(self.profile.with_suffix('.json').read_text(encoding='utf-8')),self.voice)
        self.assertTrue(self.profile.exists())


if __name__=='__main__':
    unittest.main()
