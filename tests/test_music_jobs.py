"""Integration with NeuStimme's speech queue, saved voices and clip storage."""
import importlib.util
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
import uuid
import wave


class MusicJobs(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        spec = importlib.util.spec_from_file_location('studio',Path(__file__).resolve().parents[1]/'server.py')
        self.app = app = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, NEUSTIMME_DATA=folder):
            spec.loader.exec_module(app)
        app.CLIPS.mkdir()
        app.VOICES.mkdir()
        self.installed = self.enterContext(patch.object(app.music_setup,'installed',return_value=True))
        self.tools = self.enterContext(patch.object(app.music_tools,'installed',return_value=True))
        self.job = uuid.uuid4().hex
        self.request = dict(kind='music',model='flash',text='Piano',settings=dict(name='Title',depth=3))

    def test_require_setup_and_reject_bad_voice(self):
        app = self.app
        self.installed.return_value = False
        with self.assertRaisesRegex(app.Problem,'Install this music model'):
            app.generate(self.request,self.job)
        self.installed.return_value = True
        self.request['settings'].update(lyrics='Test',stems=True)
        self.tools.return_value = False
        with self.assertRaisesRegex(app.Problem,'Install the selected track tools'):
            app.generate(self.request,self.job)
        self.tools.return_value = True
        with self.assertRaisesRegex(app.Problem,'Voice not found'):
            app.generate(dict(self.request,voice=uuid.uuid4().hex), self.job)
        self.assertFalse(app.LOCK.locked())

    def test_queued_music_and_speech(self):
        app = self.app
        speech = uuid.uuid4().hex
        with app.LOCK, patch.object(app,'installed',return_value=True):
            for _ in range(2):
                self.assertEqual(app.generate(self.request,self.job)['status'],'queued')
            app.generate(dict(text='speech',mode='auto'),speech)
            self.assertEqual([job['playback'] for job in app.queue_state()['items']],['music','standard'])
            app.cancel_job({'id':self.job})
            self.assertEqual(app.job_state(self.job)['error'],'Generation cancelled.')
            self.assertEqual(app.job_state(speech)['status'],'queued')
            self.assertFalse(app.CANCEL.is_set())

    def test_reference_resolution_and_deletion_during_render(self):
        app = self.app
        key = app.save(app.CLIPS,self.silence('song'),mode='music')['id']
        other = app.save(app.CLIPS,self.silence('other'),mode='sfx')['id']
        request = dict(kind='music',model='step-turbo',text='Test',settings=dict(task='extend',duration=10))
        for invalid in ('../../test', other, uuid.uuid4().hex):
            request['settings']['source'] = invalid
            with self.assertRaises(app.Problem):
                app.generate(request,self.job)
        request['settings']['source'] = key
        with app.LOCK:
            waiting = uuid.uuid4().hex
            app.generate(request,waiting)
            with self.assertRaisesRegex(app.Problem,'music queue'):
                app.remove('clips', key)
            app.cancel_job({'id':waiting})

        def render(folder, *args, source):
            self.assertEqual(source,app.CLIPS/(key+'.wav'))
            with self.assertRaisesRegex(app.Problem,'music queue'):
                app.remove('clips', key)
            self.silence('result',folder)
            return dict(seconds=.1,bits=24,tracks=[])

        with patch.object(app.music,'render',side_effect=render):
            app.generate(request,self.job)
            self.assertEqual(self.finished()['result']['settings']['source'], key)
        app.remove('clips',key)

    def test_converted_song_published_and_deleted_with_tracks(self):
        app = self.app
        key = app.save(app.VOICES,self.silence('voice'),name='Test',transcript='Test')['id']
        self.request.update(voice=key)
        self.request['settings'].update(lyrics='Test',stems=True)

        def render(folder, model, text, opts, voice, cancel, progress):
            self.assertEqual(voice,app.VOICES/(key+'.wav'))
            self.assertEqual(opts['depth'],3)
            self.assertEqual(model,'flash')
            progress('separate',50)
            self.assertEqual(app.job_state(self.job)['percent'],50)
            for track in (*app.music.TRACKS,'result'):
                self.silence(track,folder)
            return dict(seconds=.1,bits=24,tracks=list(app.music.TRACKS))

        with patch.object(app.music,'render',side_effect=render) as compute, patch.object(app.RESIDENT,'stop') as stop:
            app.generate(self.request,self.job)
            result = self.finished()
            self.assertEqual(app.generate(self.request,self.job),result)
            compute.assert_called_once()
            stop.assert_called_once()
        song = result['result']
        self.assertEqual(song['mode'],'music')
        self.assertEqual(song['voice'],'Test')
        self.assertEqual(app.entries(app.CLIPS),[song])
        for track in app.music.TRACKS:
            path = app.CLIPS/f"{song['id']}.{track}.wav"
            with wave.open(str(path)) as wav:
                self.assertEqual(wav.getparams()[:3],(2,3,48000))
        with self.assertRaises(app.Problem):
            app.join_dialog(dict(name='Dialog',lines=[dict(clip=song['id'])]))
        with patch.object(app,'WINDOWS',True), app.open_audio('clips',song['id']+'.bass'):
            with self.assertRaises(app.Problem) as failure:
                app.remove('clips',song['id'])
            self.assertEqual(failure.exception.status,409)
            self.assertTrue((app.CLIPS/(song['id']+'.vocals.wav')).is_file())
        self.assertFalse(app.READERS)
        app.remove('clips',song['id'])
        self.assertFalse(list(app.CLIPS.iterdir()))
        self.assertTrue((app.VOICES/(key+'.wav')).is_file())

    def silence(self, name, folder=None):
        path = (folder or self.app.DATA)/(name+'.wav')
        with wave.open(str(path),'wb') as wav:
            wav.setparams((2,3,48000,0,'NONE',''))
            wav.writeframes(bytes(4800*6))
        return path

    def finished(self):
        app = self.app
        with app.QUEUE_CHANGED:
            self.assertTrue(app.QUEUE_CHANGED.wait_for(lambda:self.job in app.FINISHED,timeout=5))
            self.assertFalse(app.LOCK.locked())
            return app.job_state(self.job)

    def test_cancel_during_inference_releases_queue(self):
        app = self.app
        started = threading.Event()

        def run(*args):
            started.set()
            self.assertTrue(app.CANCEL.wait(3))
            raise app.music.MusicError(app.music.FAILED)

        with patch.object(app.music,'render',side_effect=run):
            app.generate(self.request,self.job)
            self.assertTrue(started.wait(3))
            app.cancel_job({'id':self.job})
            self.assertEqual(self.finished()['error'],'Generation cancelled.')
        self.assertFalse(app.entries(app.CLIPS))
        self.assertFalse(app.queue_state()['items'])


if __name__=='__main__':
    unittest.main()
