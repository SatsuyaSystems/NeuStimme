"""Local ACE generation with a single, time-limited, reusable engine."""
import atexit
from contextlib import contextmanager, suppress
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import subprocess as sp
import tempfile
import threading
import time
import wave

import music_setup as setup
import music_tools as tools

STEMS = ('vocals', 'drums', 'bass', 'other')
TRACKS = (*STEMS, 'converted', 'original')
FAILED = 'ACE Music failed. Check the model, available memory and graphics driver.'
INVALID = 'Check the music settings.'
BAD_SOURCE = 'Choose a valid music reference.'
RATE = 48000
MIN_STEP_SECONDS = 10
IDLE = {'eco': 0, 'standard': 120, 'turbo': 600}


class MusicError(Exception):
    pass


def state():
    return dict(setup.state(), stems=tools.installed(), singing=tools.installed(voice=True),
                resident=RESIDENT.status(), tool_weights={key: tools.tool_files(key)[1].is_file() for key in setup.TOOLS})


def options(fields):
    """Build fresh settings. No user-provided flags, paths or arbitrary ACE options."""
    profile = fields.get('model', 'flash')
    if not isinstance(profile, str) or profile not in setup.PROFILES:
        raise ValueError('Unknown music profile.')
    opts = fields.get('settings', {})
    if not isinstance(opts, dict) or opts.keys() - {
        'lyrics','writer','name','duration','seed','bpm','depth','staged','stems','performance','task','source'
    }:
        raise ValueError(INVALID)
    mode = opts.get('performance', 'standard')
    if not isinstance(mode, str) or mode not in IDLE:
        raise ValueError(INVALID)
    result = dict(performance=mode)
    task = opts.get('task', 'generate')
    if task not in ('generate', 'extend', 'remix', 'hum'):
        raise ValueError(INVALID)
    if task != 'generate':
        if profile != 'step-turbo':
            raise ValueError('Audio references require ACE-Step 1.5 Turbo.')
        source = opts.get('source')
        if not isinstance(source, str) or not re.fullmatch('[a-f0-9]{32}', source):
            raise ValueError(BAD_SOURCE)
        if task == 'extend' and opts.get('stems'):
            raise ValueError('Track separation is unavailable for song extensions.')
        result.update(task=task, source=source)
    elif 'source' in opts:
        raise ValueError(INVALID)
    for key in ('name', 'lyrics'):
        value = opts.get(key, '')
        if not isinstance(value, str) or '\0' in value:
            raise ValueError(INVALID)
        value.encode('utf-8')
        result[key] = value.strip()
    if len(result['name']) > 80:
        raise ValueError(INVALID)
    for key, default in [('staged', True), ('stems', False)]:
        result[key] = opts.get(key, default)
        if type(result[key]) is not bool:
            raise ValueError(INVALID)
    if mode == 'eco':
        result['staged'] = True
    minimum = MIN_STEP_SECONDS if profile == 'step-turbo' else 1
    for key, lo, hi, default in [('depth', 1, 3, 1 if mode=='turbo' else 2),
                                 ('duration', minimum, setup.PROFILES[profile]['max_duration'], 60),
                                 ('bpm', 30, 300, None), ('seed', 0, 2**32-1, None)]:
        value = opts.get(key, default)
        if value is None and default is None:
            continue
        if type(value) is not int or not lo <= value <= hi:
            raise ValueError(INVALID)
        result[key] = value
    lyrics = result['lyrics']
    if lyrics and not re.sub(r'\[[^\]]*\]', '', lyrics).strip():
        raise ValueError('Enter lyrics with words or choose Instrumental.')
    writer = opts.get('writer', '')
    if writer not in ('', 'de', 'en') or (writer and lyrics):
        raise ValueError(INVALID)
    if writer:
        result['writer'] = writer
    if fields.get('voice') and not ((lyrics or writer) and result['stems']):
        raise ValueError('Choose vocals and separate tracks to convert a voice.')
    # Flash counts its caption and lyric headings. YuE2 takes tempo in the caption.
    payload = song_request(profile, fields['text'].strip(), result)
    if len(payload['caption']) + len(lyrics or '[Instrumental]') + 21 > 4096:
        raise ValueError('Shorten the description or lyrics.')
    return result


def source_duration(source, opts):
    """Validate a server-resolved PCM source and return total seconds, rounded up."""
    try:
        with wave.open(str(source), 'rb') as wav:
            frames, width = wav.getnframes(), wav.getsampwidth()
            if not frames or wav.getframerate() != RATE or wav.getnchannels() != 2 or width not in (2, 3):
                raise ValueError(BAD_SOURCE)
            wav.setpos(frames-1)
            if len(wav.readframes(1)) != 2*width:
                raise ValueError(BAD_SOURCE)
    except (OSError, EOFError, wave.Error) as exc:
        raise ValueError(BAD_SOURCE) from exc
    seconds = (frames+RATE-1)//RATE
    if opts['task'] == 'extend':
        seconds += opts['duration']
    if seconds > 600:
        raise ValueError('The complete song cannot exceed 600 seconds.')
    return max(MIN_STEP_SECONDS, seconds)


def repeat_motif(audio, length):
    """Soften the loop edges with a 5 ms ramp for abruptly stopped microphones."""
    frames, width = audio.getnframes(), audio.getsampwidth()
    motif = bytearray(audio.readframes(frames))
    if not frames or len(motif) != frames*width*2:
        raise MusicError(BAD_SOURCE)
    fade = min(RATE//200, frames//4)
    for i in range(fade):
        for frame in (i, frames-1-i):
            for channel in (0, 1):
                offset = (2*frame+channel)*width
                sample = int.from_bytes(motif[offset:offset+width], 'little', signed=True)
                motif[offset:offset+width] = (sample*i//fade).to_bytes(width, 'little', signed=True)
    return (motif*((length+frames-1)//frames))[:length*width*2]


def reference_path(source, task, folder):
    """Fill Step's 10-second minimum with a short motif instead of trailing silence."""
    length = MIN_STEP_SECONDS*RATE
    if task == 'hum':
        with wave.open(str(source), 'rb') as audio:
            if audio.getnframes() < length:
                path = folder / 'motif.wav'
                with wave.open(str(path), 'wb') as out:
                    out.setparams(audio.getparams())
                    out.writeframes(repeat_motif(audio, length))
                return path
    return source


def song_request(profile, text, opts):
    data = {k:opts[k] for k in ('lyrics','duration','bpm','seed') if k in opts}
    if opts.get('task') == 'hum':
        arrangement = 'Vocal' if opts.get('lyrics') or opts.get('writer') else 'Instrumental'
        text = f'{arrangement} arrangement following the hummed melody and rhythm. {text}'
    if profile == 'yue2' and 'bpm' in data:
        text += f", {data.pop('bpm')} BPM"
    if profile.startswith('flash') and opts.get('performance') == 'turbo':
        data.update(abc=False, sampler='ab3')
    return dict(data, caption=text)


def launch_args(profile, opts, folder):
    args = [setup.CLI, 'serve', '--port', '0', '--models', setup.MODELS, '--out', folder/'songs',
            *setup.PROFILES[profile]['args']]
    if profile.startswith('flash'):
        args.extend(['--loop-depth', str(opts['depth'])])
    if opts['staged'] and profile != 'yue2':
        args.append('--staged')
    return args


def session_id(reply):
    key = reply.get('id')
    if not isinstance(key, str) or not re.fullmatch('[a-f0-9]{32}', key):
        raise MusicError(FAILED)
    return key


def session_path(reply):
    return '/sessions/' + session_id(reply)


class Service:
    def __init__(self, cancel, progress):
        self.cancel = cancel
        self.progress = progress
        self.port = None
        self.deadline = time.monotonic() + 6*3600
        self.proc = None
        self.temp = self.folder = None
        self.reusable = False

    def start(self, folder, profile, opts, env):
        if opts['stems']:
            env['ACEMUSIC_AUDIOCPP_SERVER'] = str(tools.SERVER)
        self.proc = sp.Popen(launch_args(profile,opts,folder), env=env, cwd=folder,
                             stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=sp.DEVNULL,
                             start_new_session=os.name!='nt')

    def close(self):
        if self.port and self.proc.poll() is None:
            with suppress(OSError, MusicError, http.client.HTTPException, ValueError, sp.TimeoutExpired):
                self.api('/shutdown', {}, timeout=2)
                self.proc.wait(timeout=5)
        setup.terminate_tree(self.proc)

    def check(self):
        if self.cancel.is_set():
            raise MusicError('Generation cancelled.')
        if time.monotonic() > self.deadline or self.proc.poll() is not None:
            raise MusicError(FAILED)

    @contextmanager
    def request(self, path, body=None, timeout=30):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=timeout)
        headers = {'Content-Type':'application/json'}
        if path == '/library/upload':
            # Stream large stereo WAVs without copying an entire song into server memory.
            headers = {'Content-Type':'audio/wav', 'X-Filename':'reference.wav',
                       'Content-Length':str(os.fstat(body.fileno()).st_size)}
        elif isinstance(body, bytes):
            headers['Content-Type'] = 'audio/wav'
        elif body is not None:
            body = json.dumps(body, ensure_ascii=False).encode()
        try:
            conn.request('GET' if body is None else 'POST', '/api'+path, body, headers)
            with conn.getresponse() as response:
                if not 200 <= response.status < 300:
                    raise MusicError(FAILED)
                yield response
        finally:
            conn.close()

    def api(self, path, body=None, timeout=30):
        with self.request(path, body, timeout) as reply:
            result = json.loads(reply.read(4*1024**2))
        if not isinstance(result, dict):
            raise MusicError(FAILED)
        return result

    def ready(self, folder):
        # --port 0 lets the OS allocate a loopback port. Read only this child's announcement.
        announcement = folder/'acemusic'/'service.json'
        until = time.monotonic() + 1200
        while time.monotonic() < until:
            self.check()
            try:
                if not self.port:
                    data = json.loads(announcement.read_bytes())
                    if data['pid'] != self.proc.pid or not 1 <= data['port'] <= 65535:
                        raise MusicError(FAILED)
                    self.port = data['port']
                status = self.api('/info', timeout=5).get('readiness')
                if status == 'ready':
                    return
                if status == 'failed':
                    break
            except (OSError, ValueError, http.client.HTTPException):
                pass  # The worker may still be starting.
            self.cancel.wait(.5)
        raise MusicError(FAILED)

    def wait(self, song):
        cursor = 0
        while True:
            self.check()
            page = self.api(f'{song}/events?since={cursor}&progress=1')
            if page['status'] == 'complete':
                return
            if page['status'] in ('stopped','failed','paused','cancelled'):
                raise MusicError(FAILED)
            for event in page.get('events', []):
                cursor = event['seq']
            progress = page.get('progress') or {}
            current, total = progress.get('current'), progress.get('total')
            if total and current is not None:
                self.progress('music', min(100, max(0, round(current*100/total))))
            self.cancel.wait(.75)

    def wav(self, path, target):
        self.check()
        with self.request(path, timeout=180) as reply, target.open('wb') as out:
            while block := reply.read(256*1024):
                self.check()
                out.write(block)
                if out.tell() > 200*1024**2:
                    raise MusicError(FAILED)
        return self.inspect_wav(target)

    @staticmethod
    def inspect_wav(target):
        with wave.open(str(target)) as wav:
            size = wav.getnframes()*wav.getsampwidth()*2
            if (wav.getframerate()!=RATE or wav.getnchannels()!=2 or wav.getsampwidth() not in (2,3)
                    or not size or target.stat().st_size != 44+size):
                raise MusicError(FAILED)
            return dict(seconds=round(wav.getnframes()/RATE,3), bits=8*wav.getsampwidth())

    def wait_tracks(self, path, convert=False):
        while True:
            self.check()
            status = self.api(path)
            if convert:
                status = status['job']
            if status['status'] == 'complete':
                return status
            if status['status'] != 'running':
                raise MusicError(FAILED)
            fraction = (status.get('progress') or {}).get('fraction')
            if fraction is not None:
                self.progress('convert' if convert else 'separate', round(100*fraction))
            self.cancel.wait(.75)

    def tracks(self, song, folder, voice, info):
        path = song+'/stems'
        self.progress('separate')
        self.api(path, {'model':'htdemucs'})
        self.wait_tracks(path)
        for name in STEMS:
            self.wav(f'{path}/{name}/audio.wav', folder/(name+'.wav'))
            info['tracks'].append(name)
        if not voice:
            return
        self.progress('convert')
        upload = self.api(path+'/references', voice.read_bytes())['upload']
        self.api(path+'/vocals/convert', dict(model='soulx-svc',reference={'upload':upload},pitch_shift=0))
        output = self.wait_tracks(path, convert=True)['output']
        if not re.fullmatch(r'[\w-]+', output):
            raise MusicError(FAILED)
        self.wav(f'{path}/{output}/audio.wav',folder/'converted.wav')
        info['tracks'].append('converted')
        mix = self.api(path+'/save', {'tracks':[{'name':name} for name in (output,*STEMS[1:])]}, timeout=180)
        details = self.wav(session_path(mix)+'/wav',folder/'mix.wav')
        (folder/'result.wav').replace(folder/'original.wav')
        (folder/'mix.wav').replace(folder/'result.wav')
        info['tracks'].append('original')
        info.update(details)

    def write_lyrics(self, profile, text, opts):
        self.progress('lyrics')
        # Pin the built-in Step LM even if other local writing services are running.
        choice = dict(server='song-model', model='ace-step-1.5')
        selected = self.api('/language',choice).get('chosen') or {}
        error = 'ACE-Step could not write lyrics. Try a shorter prompt or enter your own lyrics.'
        if not choice.items() <= selected.items():
            raise MusicError(error)
        reply = self.api('/assistant',dict(place='write',want='lyrics',text=text,locale=opts['writer']))
        while reply.get('state'):
            self.check()
            self.cancel.wait(.75)
            reply = self.api('/assistant?place=write')
        messages = reply.get('messages')
        if reply.get('error') or not messages or messages[-1].get('role')!='assistant':
            raise MusicError(error)
        lyrics = messages[-1]['text'].strip()
        if not lyrics:
            raise MusicError(error)
        # Store the finished words so a history entry can be edited and reused as-is.
        del opts['writer']
        opts['lyrics'] = lyrics
        try:
            options(dict(model=profile,text=text,settings=opts))
        except ValueError as exc:
            raise MusicError(error) from exc

    def upload(self, path):
        with path.open('rb') as wav:
            reference = self.api('/library/upload', wav, timeout=180)
        return session_id(reference)

    def render(self, folder, profile, text, opts, voice, source=None):
        self.ready(self.folder or folder)
        if opts.get('writer'):
            self.write_lyrics(profile,text,opts)
        self.progress('music')
        request = song_request(profile,text,opts)
        if source is not None:
            request['reference_id'] = self.upload(source)
        reply = self.api('/sessions',request)
        song = session_path(reply)
        if 'seed' in reply.get('options', {}):
            opts['seed'] = reply['options']['seed']
        self.wait(song)
        self.progress('export')
        info = dict(self.wav(song+'/wav', folder/'result.wav'), tracks=[])
        if opts['stems']:
            try:
                self.tracks(song,folder,voice,info)
            except (OSError, MusicError, ValueError, KeyError, http.client.HTTPException, wave.Error, EOFError):
                if self.cancel.is_set():
                    raise MusicError('Generation cancelled.')
                info['warning'] = 'Track processing failed. The original song was saved.'
        if self.reusable:
            try:
                self.api('/library', dict(action='delete_song', id=reply['id']))
                if source is not None:
                    self.api('/library', dict(action='delete_song', id=request['reference_id']))
            except (OSError, MusicError, ValueError, http.client.HTTPException):
                self.reusable = False
        return info


class PythonWorker(Service):
    """Use the verified model environment, keeping its dependencies out of the web server."""
    def start(self, folder, profile, opts, env):
        marker = json.loads((setup.CLI.parent/f'{profile}.json').read_bytes())
        python = Path(marker['python'])
        if not python.is_relative_to(setup.RUNTIME/'python') or '..' in python.parts:
            raise MusicError(FAILED)
        args = [python, '-I', '-X', 'utf8', *self.command(marker, opts, env)]
        with (folder/'worker.log').open('wb') as log:
            self.proc = sp.Popen(args, cwd=folder, env=env, stdin=sp.PIPE, stdout=sp.PIPE,
                                 stderr=log, start_new_session=os.name!='nt',
                                 creationflags=getattr(sp, 'CREATE_NO_WINDOW', 0))

    def render(self, folder, profile, text, opts, voice, source=None):
        self.check()
        opts.setdefault('seed', secrets.randbits(32))
        request = dict(folder=str(folder.resolve()), song=song_request(profile,text,opts),
                       prime=self.reusable and opts['performance']=='turbo')
        if source is not None:
            request['source'] = str(source.resolve())
            request['task'] = opts['task']
        self.proc.stdin.write(json.dumps(request).encode()+b'\n')
        self.proc.stdin.flush()
        for line in self.proc.stdout:
            self.check()
            msg = json.loads(line)
            if msg.get('done'):
                return self.inspect_wav(folder/'result.wav') | dict(tracks=[])
            self.progress(msg['stage'], msg.get('percent'))
        raise MusicError(FAILED)

    def close(self):
        with suppress(OSError, sp.TimeoutExpired):
            self.proc.stdin.close()
            self.proc.wait(timeout=3)
        setup.terminate_tree(self.proc)
        self.proc.stdout.close()


class Flash(PythonWorker):
    def __init__(self, cancel, progress, plan):
        super().__init__(cancel, progress)
        self.plan = plan

    def command(self, marker, opts, env):
        target = next((Path(k).parent for k in marker['weights'] if k.endswith('/model.safetensors')), None)
        if not target or not re.fullmatch('lm(?:-int4|-int8|-mxfp8|-fp8)?', str(target)):
            raise MusicError(FAILED)
        plan = self.plan
        args = [setup.ROOT/'music_flash.py', '--models', setup.MODELS,
                '--target', setup.MODELS/target, '--backend', 'pytorch', '--lm-backend', 'vllm',
                '--kv-cache-memory-bytes', str(plan['kv_cache_memory_bytes']),
                '--gpu-memory-utilization', str(plan['gpu_memory_utilization'])]
        if opts['staged'] or plan['staged']:
            args.append('--staged')
        env['ACEMUSIC_LOOP_DEPTH'] = str(opts['depth'])
        for key in ('low_vram','split_vocab','decoder_half'):
            env['ACEMUSIC_'+key.upper()] = '1' if plan[key] else '0'
        if plan.get('audio_vram_gib'):
            env['ACEMUSIC_AUDIO_VRAM_GIB'] = str(plan['audio_vram_gib'])
        env.update(VLLM_USE_FLASHINFER_SAMPLER='0', ACEMUSIC_COMPILE='0')
        return args


class Extension(PythonWorker):
    def command(self, marker, opts, env):
        args = [setup.ROOT/'music_extend.py', '--models', setup.MODELS]
        if opts['staged']:
            args.append('--staged')
        return args


class Resident:
    """Only idle workers are available for reuse. The studio serializes active GPU jobs."""
    def __init__(self):
        self.lock = threading.Lock()
        self.idle = None
        self.timer = None

    def status(self):
        with self.lock:
            if self.idle and self.idle.proc.poll() is None:
                return dict(model=self.idle.key[0], performance=self.idle.mode, expires=self.expires)

    def _stop(self):
        if self.idle:
            self.timer.cancel()
            old, self.idle = self.idle, None
            self.dispose(old)

    @staticmethod
    def dispose(service):
        try:
            if service.proc is not None:
                service.close()
        finally:
            service.temp.cleanup()

    def stop(self):
        with self.lock:
            self._stop()

    def expire(self):
        with self.lock:
            if self.timer is threading.current_thread():
                self._stop()

    def take(self, key, reuse):
        with self.lock:
            if self.idle and reuse and self.idle.key == key and self.idle.proc.poll() is None:
                self.timer.cancel()
                service, self.idle = self.idle, None
                return service
            self._stop()

    def keep(self, service):
        with self.lock:
            self._stop()
            seconds = IDLE[service.mode]
            self.expires = time.time() + seconds
            self.idle = service
            self.timer = threading.Timer(seconds, self.expire)
            self.timer.daemon = True
            self.timer.start()


RESIDENT = Resident()
atexit.register(RESIDENT.stop)


def reference_worker(opts):
    # The standard cover pipeline loads all its encoders and the DiT onto
    # the GPU together, even with --staged. Use the private worker on 8 GB.
    return opts.get('task') == 'extend' or (opts.get('task') in ('remix','hum') and opts['staged'])


def new_service(profile, opts, cancel, progress):
    if reference_worker(opts):
        return Extension(cancel, progress)
    # Stems and voice conversion use ACE's HTTP library. For other GPUs,
    # leave backend selection and memory planning to the native service.
    if profile.startswith('flash') and not opts['stems']:
        report = sp.check_output([setup.CLI, 'hardware', '--json'], env=setup.environment(),
                                 stderr=sp.DEVNULL, timeout=15)
        plan = json.loads(report).get('recommended') or {}
        if plan.get('runtime') == 'vllm':
            return Flash(cancel, progress, plan)
    return Service(cancel, progress)


@contextmanager
def running(folder, profile, opts, cancel, progress, *, reuse=False):
    if cancel.is_set():
        raise MusicError('Generation cancelled.')
    mode = opts['performance']
    reuse = reuse and bool(IDLE[mode]) and not opts['stems']
    key = (profile, opts['staged'], opts['depth'] if profile.startswith('flash') else None,
           reference_worker(opts))
    service = RESIDENT.take(key, reuse)
    keep = False
    try:
        if service is None:
            progress('loading')
            service = new_service(profile, opts, cancel, progress)
            service.temp = tempfile.TemporaryDirectory(dir=folder.parent, ignore_cleanup_errors=True)
            service.folder = Path(service.temp.name)
            env = setup.environment()
            env['XDG_CONFIG_HOME'] = str(service.folder)
            service.start(service.folder,profile,opts,env)
        else:
            service.cancel, service.progress = cancel, progress
            service.deadline = time.monotonic() + 6*3600
            progress('music')
        service.key, service.mode, service.reusable = key, mode, reuse
        finished = threading.Event()

        def watch():
            while not finished.wait(.25):
                if cancel.is_set() or time.monotonic() > service.deadline:
                    setup.terminate_tree(service.proc)
                    return

        watcher = threading.Thread(target=watch,daemon=True)
        watcher.start()
        try:
            yield service
            service.check()
            keep = service.reusable
        finally:
            finished.set()
            watcher.join()
    except (OSError, ValueError, KeyError, http.client.HTTPException, wave.Error, EOFError, sp.SubprocessError) as e:
        raise MusicError(FAILED) from e
    finally:
        if service is not None and service.temp is not None:
            if keep and not cancel.is_set():
                service.progress = None
                RESIDENT.keep(service)
            else:
                RESIDENT.dispose(service)


def render(folder, profile, text, opts, voice, cancel, progress, *, source=None):
    task = opts.get('task', 'generate')
    if (task != 'generate') != (source is not None):
        raise MusicError(BAD_SOURCE)
    if source is not None:
        try:
            seconds = source_duration(source, opts)
        except ValueError as exc:
            raise MusicError(str(exc)) from exc
        if task != 'extend':
            opts['duration'] = seconds
        source = reference_path(source, task, folder)
    worker = reference_worker(opts)
    reuse = not opts.get('writer')
    if opts.get('writer') and (profile!='step-turbo' or worker):
        writer_opts = dict(opts, task='generate') if worker else opts
        with running(folder,'step-turbo',writer_opts,cancel,progress) as step:
            step.ready(step.folder)
            step.write_lyrics(profile,text,opts)
    with running(folder,profile,opts,cancel,progress,reuse=reuse) as service:
        if source is None:
            return service.render(folder,profile,text,opts,voice)
        info = service.render(folder,profile,text,opts,voice,source=source)
    if worker and opts['stems']:
        # Only launch the track tools after the GPU worker has exited.
        try:
            with running(folder,profile,dict(opts,task='generate'),cancel,progress) as step:
                step.ready(step.folder)
                key = step.upload(folder/'result.wav')
                step.tracks('/sessions/'+key,folder,voice,info)
        except (OSError, MusicError, ValueError, KeyError, http.client.HTTPException, wave.Error, EOFError):
            if cancel.is_set():
                raise MusicError('Generation cancelled.')
            info['warning'] = 'Track processing failed. The original song was saved.'
    return info
