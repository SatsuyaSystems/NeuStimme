"""Local multitrack projects. Call under server.WRITE to serialize with clip deletion."""
from datetime import datetime, timezone
import json
import logging
from math import inf
from pathlib import Path
import re
import tempfile
import wave

from music import TRACKS


class ProjectError(Exception):
    def __init__(self, message='Invalid project.', status=400):
        self.status = status
        super().__init__(message)


ID = re.compile(r'[0-9a-f]{32}')
META = ('id', 'revision', 'name', 'updated')
TIMES = ('start', 'offset', 'length', 'fadeIn', 'fadeOut')
MISSING = 'A recording in this project is missing or unreadable.'


def _check(condition):
    if not condition:
        raise ProjectError()


def _name(value, limit):
    _check(isinstance(value, str) and value.strip() and len(value) <= limit and '\0' not in value)
    try:
        value.encode('utf-8')
    except UnicodeError as exc:
        raise ProjectError() from exc


def _path(data, key):
    _check(isinstance(key, str) and ID.fullmatch(key))
    return data/'projects'/(key+'.json')


def _clips(project):
    for track in project['tracks']:
        yield from track['clips']


def _validate(project):
    _check(isinstance(project, dict) and set(project) == {*META, 'duck', 'tracks'})
    _check(type(project['revision']) is int and project['revision'] > 0)
    _check(type(project['duck']) is bool)
    _name(project['name'], 80)
    _name(project['updated'], 48)
    tracks = project['tracks']
    _check(isinstance(tracks, list) and 1 <= len(tracks) <= 12)
    for track in tracks:
        _check(isinstance(track, dict) and set(track) - {'effect'} ==
               {'name', 'kind', 'volume', 'mute', 'solo', 'pan', 'clips'})
        _name(track['name'], 40)
        _check(track['kind'] in ('speech', 'music', 'other'))
        _check(track.get('effect', 'none') in ('none', 'warm', 'bright'))
        _check(type(track['volume']) is int and 0 <= track['volume'] <= 150)
        _check(type(track['pan']) is int and -100 <= track['pan'] <= 100)
        _check(type(track['mute']) is bool and type(track['solo']) is bool)
        _check(isinstance(track['clips'], list))
    _check(sum(len(track['clips']) for track in tracks) <= 120)
    for clip in _clips(project):
        _check(isinstance(clip, dict) and set(clip) == {'source', *TIMES})
        _check(isinstance(clip['source'], str))
        key, dot, stem = clip['source'].partition('.')
        _check(ID.fullmatch(key) and (not dot or stem in TRACKS))
        _check(all(type(clip[k]) in (int, float) and 0 <= clip[k] < inf for k in TIMES))
        length = clip['length']
        _check(0 < length <= 1800 and clip['start'] <= 1800 - length + 1e-8)
        _check(max(clip['fadeIn'], clip['fadeOut']) <= length)


def _duration(folder, source):
    key = source.partition('.')[0]
    path = folder/(source+'.wav')
    if not (folder/(key+'.json')).is_file() or path.is_symlink():
        raise ProjectError(MISSING, 409)
    try:
        with wave.open(str(path), 'rb') as audio:
            frames = audio.getnframes()
            audio.setpos(frames-1)
            if len(audio.readframes(1)) != audio.getsampwidth() * audio.getnchannels():
                raise ProjectError(MISSING, 409)
            return frames / audio.getframerate()
    except (OSError, EOFError, wave.Error, ZeroDivisionError) as exc:
        raise ProjectError(MISSING, 409) from exc


def get_project(data, key):
    path = _path(data, key)
    try:
        _check(not path.is_symlink())
        project = json.loads(path.read_text(encoding='utf-8'))
        _validate(project)
        _check(project['id'] == key)
        return project
    except FileNotFoundError as exc:
        raise ProjectError('Project not found.', 404) from exc
    except (OSError, ValueError, RecursionError, ProjectError) as exc:
        raise ProjectError('Project file is unreadable.', 422) from exc


def _projects(data, *, skip_invalid=False):
    for path in (data/'projects').glob('*.json'):
        if ID.fullmatch(path.stem):
            try:
                yield get_project(data, path.stem)
            except ProjectError:
                # Only listing can skip unreadable files. On deletion we must
                # be able to confirm no saved project needs the recording.
                if not skip_invalid:
                    raise
                logging.warning('Cannot read project %s', path.name)


def list_projects(data):
    rows = [{k: p[k] for k in META} for p in _projects(data, skip_invalid=True)]
    return {'projects': sorted(rows, key=lambda row: row['updated'], reverse=True)}


def uses_clip(data, clip_id):
    return any(c['source'].partition('.')[0] == clip_id for p in _projects(data) for c in _clips(p))


def save_project(data, fields):
    _check(isinstance(fields, dict))
    path = _path(data, fields.get('id'))
    revision = fields.get('revision')
    _check(type(revision) is int and revision >= 0)
    project = dict(fields, revision=revision+1, updated=datetime.now(timezone.utc).isoformat())
    _validate(project)
    current = get_project(data, project['id'])['revision'] if path.exists() else 0
    if revision != current:
        raise ProjectError('Project changed. Reopen it or save a copy.', 409)
    durations = {}
    for clip in _clips(project):
        source = clip['source']
        if source not in durations:
            durations[source] = _duration(data/'clips', source)
        # History and browser decoders can round the duration slightly differently.
        _check(clip['offset'] < durations[source] and
               clip['offset'] + clip['length'] <= durations[source] + .02)

    path.parent.mkdir(exist_ok=True)
    # Close before replacing on Windows. The old revision survives failed writes.
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        draft = Path(tmp)/path.name
        draft.write_text(json.dumps(project, ensure_ascii=False), encoding='utf-8')
        draft.replace(path)
    return project


def delete_project(data, key):
    try:
        _path(data, key).unlink()
    except FileNotFoundError as exc:
        raise ProjectError('Project not found.', 404) from exc
    return {'ok': True}
