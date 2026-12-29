"""Local project storage tests with generated silent WAV files."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import mix_projects as projects
import server


class Projects(unittest.TestCase):
    def setUp(self):
        self.data = Path(self.enterContext(tempfile.TemporaryDirectory()))/'Übung mit Leerzeichen'
        self.clips = self.data/'clips'
        self.clips.mkdir(parents=True)
        self.key = '1'*32
        self.song = '2'*32
        for key, width, rate, channels in [(self.key, 2, 44100, 1), (self.song, 3, 48000, 2)]:
            (self.clips/(key+'.json')).write_text(json.dumps({'id': key}), encoding='utf-8')
            for name in ([key] if key == self.key else [key, key+'.drums']):
                with wave.open(str(self.clips/(name+'.wav')), 'wb') as out:
                    out.setparams((channels, width, rate, 0, 'NONE', ''))
                    out.writeframes(bytes(channels*width*rate))
        self.clip = dict(source=self.key, offset=.25, start=1, length=.75, fadeIn=.1, fadeOut=.2)
        self.track = dict(name='Sprache', kind='speech', volume=100, mute=False, solo=True,
                          pan=-25, clips=[self.clip])
        self.project = dict(id='a'*32, revision=0, name='Über den See', duck=True, tracks=[self.track])

    def test_roundtrip_rename_copy_delete_and_guard_sources(self):
        self.assertEqual(projects.list_projects(self.data), {'projects': []})
        self.project['tracks'].append(dict(self.track, kind='music', name='Musik', effect='warm',
                                          clips=[dict(self.clip, source=self.song+'.drums')]))
        first = projects.save_project(self.data, self.project)
        self.assertEqual(first['revision'], 1)
        self.assertEqual(projects.get_project(self.data, first['id']), first)
        self.assertEqual(first['tracks'], self.project['tracks'])
        second = projects.save_project(self.data, dict(first, name='Nacht', tracks=[self.track]))
        self.assertEqual(second['revision'], 2)
        self.assertFalse(projects.uses_clip(self.data, self.song))
        copy = projects.save_project(self.data, dict(first, name='Kopie', id='b'*32, revision=0))
        rows = projects.list_projects(self.data)['projects']
        self.assertEqual({row['name'] for row in rows}, {'Nacht', 'Kopie'})
        self.assertEqual(set(rows[0]), {'id', 'revision', 'name', 'updated'})
        self.assertGreaterEqual(rows[0]['updated'], rows[1]['updated'])
        with patch.multiple(server, DATA=self.data, CLIPS=self.clips):
            for key in (self.key, self.song):
                with self.assertRaises(server.Problem) as failure:
                    server.remove('clips', key)
                self.assertEqual(failure.exception.status, 409)
            self.assertTrue(projects.delete_project(self.data, copy['id'])['ok'])
            self.assertTrue((self.clips/(self.song+'.drums.wav')).is_file())
            self.assertTrue(server.remove('clips', self.song)['ok'])
            self.assertTrue(projects.uses_clip(self.data, self.key))
            projects.delete_project(self.data, second['id'])
            self.assertTrue(server.remove('clips', self.key)['ok'])

    def test_optimistic_revision_including_deleted_project(self):
        first = projects.save_project(self.data, self.project)
        second = projects.save_project(self.data, dict(first, tracks=[dict(self.track, clips=[])]))
        for old in (self.project, first):
            with self.assertRaises(projects.ProjectError) as failure:
                projects.save_project(self.data, old)
            self.assertEqual(failure.exception.status, 409)
        self.assertEqual(projects.get_project(self.data, first['id']), second)
        projects.delete_project(self.data, first['id'])
        with self.assertRaises(projects.ProjectError) as failure:
            projects.save_project(self.data, second)
        self.assertEqual(failure.exception.status, 409)
        for operation in (projects.get_project, projects.delete_project):
            with self.assertRaises(projects.ProjectError) as failure:
                operation(self.data, first['id'])
            self.assertEqual(failure.exception.status, 404)

    def test_failed_replace_and_corrupt_file_leave_other_projects_available(self):
        first = projects.save_project(self.data, self.project)
        with patch.object(Path, 'replace', side_effect=OSError), self.assertRaises(OSError):
            projects.save_project(self.data, dict(first, name='New'))
        self.assertEqual(projects.get_project(self.data, first['id']), first)
        bad = self.data/'projects'/('c'*32+'.json')
        bad.write_text('{}', encoding='utf-8')
        with self.assertRaises(projects.ProjectError) as failure:
            projects.get_project(self.data, bad.stem)
        self.assertEqual(failure.exception.status, 422)
        with self.assertLogs(level='WARNING'):
            self.assertEqual(len(projects.list_projects(self.data)['projects']), 1)
        with self.assertRaises(projects.ProjectError):
            projects.uses_clip(self.data, self.song)

    def test_sources_checked_against_wav_and_cached_for_repeated_clips(self):
        self.track['clips'] = [dict(self.clip, length=.76)]*120
        with patch.object(wave, 'open', wraps=wave.open) as reader:
            first = projects.save_project(self.data, self.project)
            reader.assert_called_once()
        path = self.clips/(self.key+'.wav')
        for invalid in (path.read_bytes()[:64], b'bad header', None):
            if invalid is None:
                path.unlink()
            else:
                path.write_bytes(invalid)
            with self.assertRaises(projects.ProjectError) as failure:
                projects.save_project(self.data, first)
            self.assertEqual(failure.exception.status, 409)
            self.assertEqual(projects.get_project(self.data, first['id']), first)

    def test_reject_unsafe_keys_unknown_settings_and_out_of_range_times(self):
        for key in ('../clips/'+self.key, self.key+'.drums', '', [], None):
            for operation in (projects.delete_project, projects.get_project):
                with self.assertRaises(projects.ProjectError):
                    operation(self.data, key)
            with self.assertRaises(projects.ProjectError):
                projects.save_project(self.data, dict(self.project, id=key))
        self.assertTrue((self.clips/(self.key+'.json')).is_file())
        changes = [dict(name=' '), dict(name='x'*81), dict(duck=1), dict(extra=1), dict(revision=True),
                   dict(tracks=[]), dict(tracks=[self.track]*13)]
        for values in (dict(mute=0), dict(solo=1), dict(pan=101), dict(volume=151), dict(effect='plugin'),
                       dict(name='x'*41), dict(kind='not a track'), dict(clips=[self.clip]*121)):
            changes.append(dict(tracks=[dict(self.track, **values)]))
        for values in (dict(source='../'+self.key), dict(source=self.song+'.custom'), dict(source='x'),
                       dict(source=self.song+'.drums/..'), dict(offset=.28), dict(fadeOut=.8),
                       dict(start=1800), dict(start=float('nan')), dict(offset=float('inf')),
                       dict(length=0), dict(length=True), dict(fadeIn=-1)):
            changes.append(dict(tracks=[dict(self.track, clips=[dict(self.clip, **values)])]))
        for values in changes:
            with self.subTest(values=values), self.assertRaises(projects.ProjectError) as failure:
                projects.save_project(self.data, dict(self.project, **values))
            self.assertEqual(failure.exception.status, 400)
        self.assertFalse((self.data/'projects').exists())


if __name__ == '__main__':
    unittest.main()
