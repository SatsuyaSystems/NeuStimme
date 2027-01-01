#!/usr/bin/env python3
"""NeuStimme – local, single-user s2.cpp frontend."""
import datetime
import hashlib
import http.client
import signal
import socket
import shutil
import json
import logging
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import tempfile
import threading
import time
import uuid
import wave
from contextlib import contextmanager
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent
# The launchers use python -I. Import siblings only from the actual application folder.
sys.path.insert(0, str(ROOT))
import music
import music_setup
import music_tools
import sfx
import sfx_setup
import mix_encode
import mix_projects
import speech
from model_files import remove_files
from transcribe import MODEL as WHISPER_MODEL

DATA = Path(os.environ.get("NEUSTIMME_DATA", ROOT / "data")).resolve()
VOICES, CLIPS = DATA / 'voices', DATA / 'clips'
PORT = int(os.environ.get("NEUSTIMME_PORT", "7860"))
WINDOWS = sys.platform=='win32'
if WINDOWS:
    import psutil
else:
    import resource
ENGINE = ROOT / ('build/s2.exe' if WINDOWS else 'build/s2')
PROFILE = ROOT / ('build/prepare-profile.exe' if WINDOWS else 'build/prepare-profile')
BACKEND = ROOT/'build/backend.txt'
CPU_ONLY = BACKEND.is_file() and BACKEND.read_text(encoding='ascii').strip()=='cpu'
DEFAULT_MODEL = 'Q4_K_M'
# File bytes, approximate full GPU runtime in GB, SHA-256 from the pinned GGUF release.
MODELS = {
    'Q4_K_M': (3566165088, 7.2, '83963e1b7cec980b41eb2163d617e2b6241bfd1564dd880e5b43fc4834807bd9'),
    'Q5_K_M': (4031183968, 7.7, 'e445b0c8f32ed0ff584b906098f0fe53a67c0691249bfcccde569544f7d72cb9'),
    'Q6_K': (4525266528, 8.2, '84ac904172a2cadb84e8f7f14ea3f1acef0584987635e85f7207fd254eafa235'),
    'Q8_0': (5630037088, 9.3, 'e2043182234786e7b975547d3bbcb23ff02e4ff684b82f7fa851287e4cb4f267'),
    'F16': (9906568704, 13.6, 'd404c8bc0cdcb533fddc02a7d53c1a9697d876b927915604080f3c3afcf8996c'),
}
MODEL_DIR = ROOT/'models'
MODEL_URL = 'https://huggingface.co/rodrigomt/s2-pro-gguf/resolve/a7320690b5585b03b20ed6484b55926f3015f48d/'
DOWNLOAD = {}
STOP_DOWNLOAD = threading.Event()
TOKENIZER = ROOT / 's2.cpp/tokenizer.json'
EMOTIONS = ('', 'angry', 'sad', 'whisper', 'laughing', 'excited', 'sigh', 'screaming')
LOCK = threading.Lock()
WRITE = threading.RLock()
ENCODING = threading.Lock()
CURRENT = {}
PENDING = {}  # FIFO insertion order, one copy of each validated job.
QUEUE_CHANGED = threading.Condition(WRITE)
FINISHED = {}  # Only job IDs, clip IDs and safe errors. No text or audio here.
READERS = {}  # Count open WAV streams, including individual tracks of a song.
CANCEL = threading.Event()
ID = r'[0-9a-f]{32}'
NOT_FOUND = 'Entry not found.'
BUSY = 'Generation is already in progress. Please wait until it finishes.'
MAX_AUDIO = 25 * 1024**2
os.umask(0o077)

class Problem(Exception):
    def __init__(self, message, status=400):
        self.status = status
        super().__init__(message)

def required(fields, key, limit, label):
    value = fields.get(key)
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit or '\0' in value:
        raise Problem(f'{label} must be 1 to {limit} characters long.')
    value.encode('utf-8')
    return value.strip()

def gpu_info():
    try:
        row = sp.check_output(['nvidia-smi','-i','0','--query-gpu=name,memory.free,memory.total',
                               '--format=csv,noheader,nounits'], text=True, timeout=4, stderr=sp.DEVNULL)
        name, free, total = row.strip().rsplit(',', 2)
        return name, int(free), int(total)
    except (OSError, ValueError, sp.SubprocessError):
        return 'CPU', None, None

def gpu():
    return gpu_info()[:2]

# The monitor samples the whole computer once a second while a tab is visible.
# Concurrent tabs share the same sample and the same CPU time baseline.
METRIC_LOCK = threading.Lock()
last_sample = None
last_cpu = None
last_time = 0.0

def cpu_ticks():
    if WINDOWS:
        info=psutil.cpu_times()
        return info.user+info.system+info.idle, info.idle
    with open('/proc/stat') as f:
        counters = [int(x) for x in f.readline().split()[1:9]]
    return sum(counters), counters[3] + counters[4]

def cpu_thermometer():
    for chip in Path('/sys/class/hwmon').glob('hwmon*'):
        try:
            if (chip/'name').read_text().strip() in ('k10temp','coretemp','zenpower'):
                return chip/'temp1_input'
        except OSError:
            pass

THERMOMETER = None if WINDOWS else cpu_thermometer()

def system_sample():
    global last_sample, last_cpu, last_time
    with METRIC_LOCK:
        stamp = time.monotonic()
        if last_sample and stamp-last_time<0.92:
            return last_sample
        if not last_cpu or stamp-last_time>4:
            last_cpu=cpu_ticks()
            time.sleep(0.15)
        current=cpu_ticks()
        delta=current[0]-last_cpu[0]
        used=delta-(current[1]-last_cpu[1])
        last_cpu=current
        if WINDOWS:
            ram=psutil.virtual_memory()
            mem={'MemTotal':ram.total/2**20,'MemAvailable':ram.available/2**20}
        else:
            mem = {}
            for line in Path('/proc/meminfo').read_text().splitlines():
                if line.startswith(('MemTotal:', 'MemAvailable:')):
                    k, val, *_ = line.split()
                    mem[k[:-1]]=int(val)/1024
        stats=dict(cpu=round(max(0,min(100,100*used/delta)),1) if delta else None,
                   ram_total=round(mem['MemTotal']),ram_used=round(mem['MemTotal']-mem['MemAvailable']),
                   cpu_temp=None,gpu=None,gpu_temp=None,watts=None,vram_total=None,vram_used=None,vram_free=None)
        if THERMOMETER:
            try: stats['cpu_temp']=round(int(THERMOMETER.read_text())/1000)
            except (OSError,ValueError): pass
        try:
            fields=('gpu','gpu_temp','watts','vram_total','vram_used','vram_free')
            row=sp.check_output(['nvidia-smi','-i','0','--format=csv,noheader,nounits',
                '--query-gpu=utilization.gpu,temperature.gpu,power.draw,memory.total,memory.used,memory.free'],
                stderr=sp.DEVNULL,text=True,timeout=2)
            for key,number in zip(fields,row.strip().split(',')):
                try: stats[key]=round(float(number))
                except (ValueError,OverflowError): pass
        except (OSError,sp.SubprocessError): pass
        last_time=stamp
        last_sample=dict(stats,t=round(time.time()*1000))
        return last_sample

DEFAULTS = dict(speed=1.0, pitch=0, temperature=0.8, top_p=0.8, top_k=30,
                sentence_ms=0, pause_ms=180, trim=True, dynamic=False)
BOUNDS = dict(speed=(0.7,1.4),pitch=(-6,6),temperature=(0.2,1.2),top_p=(0.4,1),
              top_k=(1,100),sentence_ms=(0,3000),pause_ms=(0,1500))

def read_options(opts):
    if not isinstance(opts,dict) or not opts.keys() <= DEFAULTS.keys():
        raise Problem('Unknown audio setting.')
    result = DEFAULTS | opts
    for key,value in result.items():
        valid = type(value) is bool if key in ('trim','dynamic') else (
            type(value) in (float,int) and BOUNDS[key][0]<=value<=BOUNDS[key][1] and
            (key not in ('top_k','pause_ms','sentence_ms') or type(value) is int))
        if not valid: raise Problem('Check the audio settings.')
    return result


def model_path(name):
    return MODEL_DIR/('s2-pro-'+name.lower()+'.gguf')

def installed(name):
    path=model_path(name)
    return path.is_file() and path.stat().st_size==MODELS[name][0]

def ready():
    return (os.access(ENGINE,os.X_OK) and os.access(PROFILE,os.X_OK)
            and TOKENIZER.is_file() and TOKENIZER.stat().st_size==12217872)

def model_state():
    with WRITE:
        catalog=[dict(name=k,size=v[0],vram=v[1],installed=installed(k)) for k,v in MODELS.items()]
        status=DOWNLOAD.copy()
        if status.get('state')=='downloading':
            part=model_path(status['name']).with_suffix('.gguf.part')
            status['bytes']=part.stat().st_size if part.is_file() else 0
        return dict(models=catalog,download=status,whisper_installed=WHISPER_MODEL.is_file())

def uninstall_model(kind, name):
    catalogs = {'speech': (*MODELS, 'whisper'), 'music': (*music_setup.PROFILES, *music_setup.TOOLS),
                'sfx': tuple(sfx_setup.PROFILES)}
    if not isinstance(name,str) or name not in catalogs[kind]:
        raise Problem('Unknown model.')
    # Serialize deletion with job submission and engine reuse. Do not interrupt
    # an active render, transcription, benchmark or a queued job's dependencies.
    with WRITE:
        if PENDING or WHISPER_LOCK.locked() or not LOCK.acquire(blocking=False):
            raise Problem('Wait for queued jobs and transcription to finish before deleting a model.',409)
        try:
            if kind=='music':
                if (music.RESIDENT.status() or {}).get('model')==name:
                    music.RESIDENT.stop()
                music_setup.uninstall(name)
            elif kind=='sfx':
                sfx_setup.uninstall(name)
            elif name=='whisper':
                remove_files([WHISPER_MODEL])
            else:
                if DOWNLOAD.get('name')==name and DOWNLOAD.get('state') in ('downloading','verifying'):
                    raise Problem('A download is already running.',409)
                if RESIDENT.status()['model']==name:
                    RESIDENT.stop()
                remove_files([model_path(name)])
                if DOWNLOAD.get('name')==name:
                    DOWNLOAD.clear()
        except RuntimeError as exc:
            raise Problem(str(exc),409) from exc
        except (OSError,ValueError,TypeError,KeyError,AttributeError) as exc:
            raise Problem('Could not delete the model. Check the model files and permissions.',409) from exc
        finally:
            LOCK.release()

def start_download(name):
    if not isinstance(name,str) or name not in MODELS: raise Problem('Unknown model.')
    with WRITE:
        if DOWNLOAD.get('state') in ('downloading','verifying'): raise Problem('A download is already running.',409)
        if installed(name): return model_state()
        path=model_path(name)
        if path.exists(): raise Problem('Unexpected model size. Check the models folder.',409)
        MODEL_DIR.mkdir(exist_ok=True)
        part=path.with_suffix('.gguf.part')
        if part.is_symlink(): raise Problem('Invalid partial file.')
        size=MODELS[name][0]
        if shutil.disk_usage(MODEL_DIR).free < max(0,size-(part.stat().st_size if part.exists() else 0))+256*1024**2:
            raise Problem('Not enough disk space.',507)
        STOP_DOWNLOAD.clear()
        DOWNLOAD.clear()
        DOWNLOAD.update(name=name,state='downloading')
        threading.Thread(target=download_model,args=(name,path,part),daemon=True).start()
        return model_state()

def download_model(name,path,part):
    size,_,expected=MODELS[name]
    try:
        if not part.exists() or part.stat().st_size<size:
            args=['curl.exe' if WINDOWS else 'curl','-q','--fail','--location','--silent',
                  '--retry','3','--connect-timeout','20','--speed-time','90','--speed-limit','1024',
                  '--proto','=https','--proto-redir','=https','--continue-at','-',
                  '--output',part,MODEL_URL+path.name+'?download=true']
            with sp.Popen(args,stdin=sp.DEVNULL,stdout=sp.DEVNULL,stderr=sp.DEVNULL) as proc:
                while proc.poll() is None:
                    if STOP_DOWNLOAD.wait(.25):
                        proc.kill()
                        proc.wait()
                        with WRITE: DOWNLOAD.update(state='paused')
                        return
                if proc.returncode: raise OSError('download failed')
        with WRITE: DOWNLOAD.update(state='verifying')
        with part.open('rb') as f:
            valid=part.stat().st_size==size and hashlib.file_digest(f,'sha256').hexdigest()==expected
        if not valid:
            part.unlink()
            with WRITE: DOWNLOAD.update(state='invalid')
            return
        with WRITE:
            part.replace(path)
            DOWNLOAD.update(state='done')
    except OSError:
        logging.warning('Model download failed (%s)',name)
        with WRITE: DOWNLOAD.update(state='failed')

def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds')

def entries(folder):
    with WRITE:
        rows = []
        for path in folder.glob('*.json'):
            if not path.with_suffix('.wav').is_file(): continue
            try:
                rows.append(json.loads(path.read_text(encoding='utf-8')))
            except (OSError, ValueError):
                logging.warning("Metadaten unlesbar: %s", path.name)
        return sorted(rows, key=lambda x:x['created'], reverse=True)

def save(folder, audio, **fields):
    key = uuid.uuid4().hex
    record = dict(id=key, created=now(), url=f'/audio/{folder.name}/{key}.wav', **fields)
    draft = audio.with_suffix('.json')
    draft.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding='utf-8')
    with WRITE:
        # Publish metadata last, so a partially saved mix is never visible.
        files = [(audio.parent/(track+'.wav'), folder/f'{key}.{track}.wav')
                 for track in fields.get('tracks', [])]
        files.append((audio, folder / (key+'.wav')))
        try:
            for source, target in files:
                source.replace(target)
            draft.replace(folder / (key+'.json'))
        except OSError:
            for _, target in files: target.unlink(missing_ok=True)
            raise
    return record

@contextmanager
def open_audio(kind, key):
    entry = (kind, key.partition('.')[0])
    with WRITE:
        path = DATA / kind / (key+'.wav')
        if not path.is_file(): raise Problem(NOT_FOUND,404)
        audio = path.open('rb')
        READERS[entry] = READERS.get(entry,0)+1
    try:
        with audio:
            yield audio
    finally:
        with WRITE:
            READERS[entry] -= 1
            if not READERS[entry]: del READERS[entry]

def song_path(key):
    # Called under WRITE. The client can only reference a song from this library.
    if not isinstance(key, str) or not re.fullmatch(ID, key):
        raise Problem('Choose a valid music reference.')
    path = CLIPS / (key+'.wav')
    meta = path.with_suffix('.json')
    if (not path.is_file() or path.is_symlink() or not meta.is_file() or meta.is_symlink()
            or json.loads(meta.read_text(encoding='utf-8')).get('mode') != 'music'):
        raise Problem('Choose a valid music reference.', 404)
    return path


def remove(kind, key):
    with WRITE:
        if kind == 'voices' and (LOCK.locked() or any(task['key']==key for task in PENDING.values())):
            raise Problem(BUSY, 409)
        folder = DATA / kind
        if not (folder / (key+'.json')).is_file(): raise Problem(NOT_FOUND,404)
        if WINDOWS and (kind,key) in READERS:
            raise Problem('Finish playback or downloads before deleting this recording.',409)
        if kind == 'clips':
            if CURRENT.get('source') == key or any(task['opts'].get('source') == key for task in PENDING.values()):
                raise Problem('This recording is in the music queue.', 409)
            if mix_projects.uses_clip(DATA, key):
                raise Problem('This recording is in a saved Studio project. Remove it from the project and save first.',409)
            for track in music.TRACKS:
                (folder / f'{key}.{track}.wav').unlink(missing_ok=True)
        for ext in ('.wav', '.s2voice', '.json'):
            (folder / (key+ext)).unlink(missing_ok=True)
    return {'ok':True}

def convert(src, dst, kind):
    result = sp.run([sys.executable, '-I', '-X', 'utf8', ROOT/'convert.py', src, dst, kind],
                    capture_output=True, encoding="utf-8", errors="replace", timeout=20)
    if result.returncode:
        reason = result.stderr.strip()
        if kind == 'voice' and reason and len(reason)<128 and '\n' not in reason:
            raise Problem(reason)
        raise Problem('Cannot read the audio file or it is empty. Please try again.', 422)
    return float(result.stdout.strip())

def parse_form(mime, body):
    # Only ordinary browser multipart/form-data with three small, known fields.
    header = Message()
    header['Content-Type'] = mime
    boundary = header.get_boundary()
    if not boundary or len(boundary)>70: raise Problem('Invalid upload.')
    sep = b'--'+boundary.encode('ascii')
    parts = (b'\r\n'+body).split(b'\r\n'+sep, 5)
    if len(parts)!=5 or parts[0] or parts[-1].strip()!=b'--': raise Problem('Incomplete upload.')
    fields = {}
    for part in parts[1:-1]:
        head, split, data = part.partition(b'\r\n\r\n')
        if not split or len(head)>8192: raise Problem('Invalid upload.')
        line = next((h for h in head.split(b'\r\n') if h.lower().startswith(b'content-disposition:')), b'')
        msg = Message()
        msg['Content-Disposition'] = line.partition(b':')[2].strip().decode('latin1')
        name = msg.get_param('name',header='Content-Disposition')
        if name not in ('file','transcript','name') or name in fields: raise Problem('Invalid field.')
        fields[name] = data if name=='file' else data.decode('utf-8')
    return fields

WHISPER_LOCK=threading.Lock()
WHISPER_RAM_MB=int(os.environ.get('NEUSTIMME_WHISPER_RAM_MB','2048'))

def transcribe(raw, language):
    if language not in ('auto','en','de'): raise Problem('Invalid input.')
    if not raw or len(raw)>MAX_AUDIO: raise Problem('Choose a file up to 25 MiB.')
    if not WHISPER_LOCK.acquire(blocking=False):
        raise Problem('Whisper is busy. Please try again shortly.',409)
    try:
        with LOCK:
            try:
                music.RESIDENT.stop()
                RESIDENT.suspend()
                return recognize(raw,language)
            finally:
                if RESIDENT.pending and not RESIDENT.restoring:
                    RESIDENT.restoring = True
                    threading.Thread(target=RESIDENT.resume,daemon=True).start()
    finally:
        WHISPER_LOCK.release()

def recognize(raw, language):
    with tempfile.TemporaryDirectory(dir=DATA) as d:
        src, wav = Path(d)/'upload', Path(d)/'sample.wav'
        src.write_bytes(raw)
        convert(src,wav,'voice')
        def run():
            return sp.run([sys.executable,'-I','-X','utf8',ROOT/'transcribe.py',wav,language],
                          capture_output=True,encoding='utf-8',timeout=480)
        try:
            result=run()
        except OSError:
            if not RESIDENT.config: raise
            RESIDENT.suspend(force=True)
            result=run()
        if result.returncode and RESIDENT.config and result.stderr.strip() not in ('missing','download','checksum','empty'):
            RESIDENT.suspend(force=True)
            result=run()
        if result.returncode:
            messages={
                'missing':'Install whisper-cli on Linux. See the Whisper instructions in the README.',
                'download':'Whisper setup failed. Check your internet connection and disk space.',
                'checksum':'Whisper model checksum mismatch. Check models/ggml-base-q5_1.bin.',
                'empty':'No speech detected. Try selecting the recording language.'
            }
            raise Problem(messages.get(result.stderr.strip(),'Whisper failed. You can enter the transcript manually.'),422)
        return {'transcript':result.stdout.strip()}

def upload(fields, key=None):
    if not isinstance(fields,dict): raise Problem('Invalid input.')
    name = required(fields,'name',60,'Name')
    if name.casefold() in ('zufallsstimme','random voice'):
        raise Problem('Choose a different name for the reference.')
    transcript = required(fields,'transcript',1200,'Transcript')
    raw = fields.get('file')
    if (not key or 'file' in fields) and (not isinstance(raw,bytes) or not 0<len(raw)<=MAX_AUDIO):
        raise Problem('Choose a file up to 25 MiB.')
    with tempfile.TemporaryDirectory(dir=DATA) as d:
        src, dst = Path(d)/'upload', Path(d)/'reference.wav'
        if raw:
            src.write_bytes(raw)
            seconds = convert(src, dst, 'voice')
        with WRITE:
            if any(row['id']!=key and row['name'].casefold()==name.casefold() for row in entries(VOICES)):
                raise Problem('A voice with this name already exists.',409)
            if not key:
                return save(VOICES, dst, name=name, transcript=transcript, seconds=seconds)
            if LOCK.locked() or any(task['key']==key for task in PENDING.values()): raise Problem(BUSY,409)
            meta, audio = VOICES/(key+'.json'), VOICES/(key+'.wav')
            if not meta.is_file() or not audio.is_file(): raise Problem(NOT_FOUND,404)
            previous = json.loads(meta.read_text(encoding='utf-8'))
            record = dict(previous, name=name, transcript=transcript, updated=now())
            if raw: record['seconds'] = seconds
            draft = Path(d)/'voice.json'
            draft.write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
            if raw or previous['transcript']!=transcript:
                (VOICES/(key+'.s2voice')).unlink(missing_ok=True)
            if raw:
                # Restore the old recording if the metadata write fails.
                backup = Path(d)/'original.wav'
                shutil.copyfile(audio, backup)
                dst.replace(audio)
            try: draft.replace(meta)
            except OSError:
                if raw: backup.replace(audio)
                raise
            return record

def chunks(text):
    # Keep one utterance comfortably below the 1024-frame codec budget.
    while len(text)>330:
        n = 190 if len(text)>550 else min(290, len(text)-65)
        cut = 0
        for pattern in (r'(?<=[.!?…])\s+', r'(?<=[,;:])\s+', r'\s+'):
            choices = [m.start() for m in re.finditer(pattern,text[:n+1]) if m.start()>=n//2]
            if choices:
                cut=choices[-1]
                break
        cut = cut or n
        if text.rfind('[', 0, cut)>text.rfind(']', 0, cut):
            start = text.rfind('[', 0, cut)
            if start>0: cut=start
        yield text[:cut].strip()
        text = text[cut:].lstrip()
    if text: yield text

def sentences(text):
    """Split English and German sentences, leaving abbreviations, decimals and inline tags intact."""
    start=0
    endings=r"""\[[^\]\n]+\]|[.!?…]+[”’“»«"')\]]*(?=\s+\S)"""
    for match in re.finditer(endings,text):
        if match[0].startswith('['): continue
        lead=text[start:match.end()]
        rest=text[match.end():].lstrip()
        if match[0]=='.':
            if re.search(r'(?i)\b(?:dr|prof|dipl|ing|med|bzw|ca|nr|mr|mrs|ms|sr|jr|rev|st|vs|e|str|vgl|inkl|exkl|zzgl|ggf|z|u|i|d|usw|etc|evtl|abs|tel|st|fr|hr|geb|bsp|sog)\.$',lead): continue
            if re.search(r'(?i)\b(?:e\.\s*g|i\.\s*e|z\.\s*b|d\.\s*h|u\.\s*a|i\.\s*d\.\s*r|e\.\s*v|u\.\s*ä)\.$',lead): continue
            if re.search(r'\b[A-ZÄÖÜ]\.$',lead) and rest[0].isupper(): continue
            if re.search(r'\b\d{1,2}\.$',lead) and (rest[0].islower() or
                re.match(r'(?i)(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|March|May|June|July|October|December|\d+\.)',rest)): continue
        if not re.sub(r'\[[^\]]+\]','',rest).strip(): continue
        yield lead.strip()
        start=match.end()
    if text[start:].strip(): yield text[start:].strip()

def segments(text, opts):
    groups=sentences(text) if opts['sentence_ms'] else [text]
    for group in groups:
        for index,part in enumerate(chunks(group)):
            yield part,opts['pause_ms'] if index else opts['sentence_ms']


def plans(mode, free, model=DEFAULT_MODEL):
    if CPU_ONLY:
        if mode not in ('auto','cpu'): raise Problem('This installation only supports the CPU.')
        return [('cpu',0,'--codec-cpu')]
    full = ('cuda',36,'--codec-follow-backend')
    split_codec = ('hybrid',36,'--codec-cpu')
    mixed = ('hybrid',18,'--codec-cpu')
    cpu = ('cpu',0,'--codec-cpu')
    if mode=='cpu': return [cpu]
    if mode=='cuda': return [full]
    if mode=='hybrid': return [mixed]
    free = (free or 0) - (MODELS[model][0]-MODELS[DEFAULT_MODEL][0])//(1024**2)
    # Larger quantizations can make the adjusted VRAM budget negative. The CPU
    # path does not use VRAM and must still be available in that case.
    return [plan for minimum,plan in ((5350,full), (3700,split_codec), (2900,mixed))
            if free>=minimum] + [cpu]

def check_cancelled():
    if CANCEL.is_set(): raise Problem('Generation cancelled.',409)

class LiveFeed:
    """One job's PCM, including bytes produced before the browser attaches."""
    def __init__(self):
        self.condition = threading.Condition()
        self.blocks = []
        self.done = False

    def send(self, data=None):
        with self.condition:
            if data is None: self.done = True
            elif data: self.blocks.append(data)
            self.condition.notify_all()

    def read(self):
        index = 0
        while True:
            with self.condition:
                self.condition.wait_for(lambda: index < len(self.blocks) or self.done)
                if index == len(self.blocks): return
                block = self.blocks[index]
                index += 1
            yield block

FEEDS = {}

def engine_env():
    env = dict(os.environ, OMP_NUM_THREADS='8')
    if not WINDOWS:
        env['LD_LIBRARY_PATH']=str(ROOT/'runtime/cuda/lib')+os.pathsep+env.get('LD_LIBRARY_PATH','')
    return env

def memory_free():
    if WINDOWS:
        ram = psutil.virtual_memory().available // 2**20
    else:
        ram = int(next(line.split()[1] for line in Path('/proc/meminfo').read_text().splitlines()
                       if line.startswith('MemAvailable:'))) // 1024
    return ram, None if CPU_ONLY else gpu()[1]

IDLE_FILE = DATA/'idle-minutes.txt'
IDLE_CHOICES = (0,5,15,30,60)

class Resident:
    """Lifecycle changes run under LOCK. Cancellation can interrupt blocking I/O."""
    def __init__(self):
        self.proc = self.config = self.pending = None
        self.port = None
        self.restoring = False
        self.vram_footprint = 0
        self.retry_after = {}
        self.timer = None
        try:
            minutes = int(IDLE_FILE.read_text(encoding='ascii'))
        except (OSError,ValueError):
            minutes = 0
        self.idle_minutes = minutes if minutes in IDLE_CHOICES else 0

    def status(self):
        with WRITE:
            config = self.config or (self.pending and self.pending[0])
            return dict(model=config[0] if config else None, device=config[1][0] if config else None,
                        loaded=bool(self.config and self.proc and self.proc.poll() is None),
                        idle_minutes=self.idle_minutes,
                        restoring=bool(self.pending or self.restoring), whisper=WHISPER_LOCK.locked())

    def set_idle(self, minutes):
        if type(minutes) is not int or minutes not in IDLE_CHOICES: raise Problem('Invalid input.')
        with WRITE:
            tmp = IDLE_FILE.with_suffix('.tmp')
            tmp.write_text(str(minutes),encoding='ascii')
            tmp.replace(IDLE_FILE)
            self.idle_minutes = minutes
            self.arm_idle()
            return self.status()

    def arm_idle(self):
        with WRITE:
            if self.timer: self.timer.cancel()
            self.timer = None
            if self.idle_minutes and self.config:
                self.timer = threading.Timer(self.idle_minutes*60, self.expire)
                self.timer.daemon = True
                self.timer.start()

    def expire(self):
        with WRITE:
            if threading.current_thread() is not self.timer: return
            if WHISPER_LOCK.locked() or PENDING or not LOCK.acquire(blocking=False):
                self.arm_idle()
                return
        try: self.stop()
        finally: LOCK.release()

    def interrupt(self):
        with WRITE:
            if self.proc and self.proc.poll() is None:
                self.proc.kill()

    def stop(self):
        with WRITE:
            if self.timer: self.timer.cancel()
            self.timer = None
            self.interrupt()
            proc = self.proc
            self.config = self.proc = self.pending = None
            self.vram_footprint = 0
        if proc: proc.wait()

    def cooldown(self, model, plan):
        # A failed GPU plan can look feasible immediately after freeing its memory.
        if plan[1]: self.retry_after[model,plan] = time.monotonic() + 45

    def automatic(self, free, model):
        return [plan for plan in plans('auto', free, model)
                if time.monotonic() >= self.retry_after.get((model,plan), 0)]

    def options(self, playback, mode, model, opts):
        with WRITE: self.pending = None
        if playback != 'standard' and self.config and self.proc.poll() is None:
            current, plan, trim, dynamic = self.config
            allowed = plans(mode, 99999, model)
            if (current, trim, dynamic)==(model, opts['trim'], opts['dynamic']) and plan in allowed:
                if mode!='auto' or CPU_ONLY: return [plan]
                free = gpu()[1]
                if plan[1] and free is not None and free < 256:
                    self.cooldown(model, plan)
                else:
                    # Credit estimated worker memory, with extra headroom to
                    # avoid repeated reloads when desktop usage fluctuates.
                    budget = (free or 0) + self.vram_footprint - 384
                    better = self.automatic(budget, model)[0]
                    if free is None or allowed.index(better) >= allowed.index(plan):
                        return allowed[allowed.index(plan):]
        self.stop()
        if mode!='auto' or CPU_ONLY: return plans(mode, None, model)
        return self.automatic(gpu()[1], model)

    def start(self, config):
        if self.config == config and self.proc.poll() is None: return
        self.stop()
        model, (_, layers, codec), trim, dynamic = config
        # Estimate reclaimable VRAM only for hybrid plans that may upgrade.
        before = gpu()[1] if layers and codec=='--codec-cpu' else None
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            self.port = sock.getsockname()[1]
        args = [ENGINE, '--server', '--host', '127.0.0.1', '--port', str(self.port),
                '--model', model_path(model), '--tokenizer', TOKENIZER, '--threads', '8',
                '--stream-decode-stride', '80', '--codec-context-frames', '64',
                '--normalize', '--trim-silence' if trim else '--no-trim-silence',
                '--dynamic-normalize' if dynamic else '--no-dynamic-normalize',
                '--log-level', 'warn', codec]
        if layers: args += ['--cuda','0','--gpu-layers',str(layers)]
        with WRITE:
            check_cancelled()
            self.proc = sp.Popen(args, cwd=ROOT, env=engine_env(), stdin=sp.DEVNULL,
                                 stdout=sp.DEVNULL, stderr=sp.DEVNULL)
        deadline = time.monotonic() + 180
        try:
            while self.proc.poll() is None and time.monotonic() < deadline:
                check_cancelled()
                try:
                    with socket.create_connection(('127.0.0.1', self.port), timeout=.2):
                        if before is not None:
                            after = gpu()[1]
                            if after is not None: self.vram_footprint = max(0, before-after)
                        with WRITE: self.config = config
                        self.arm_idle()
                        return
                except OSError:
                    time.sleep(.08)
            raise OSError('s2 startup failed')
        except BaseException:
            self.stop()
            raise

    def suspend(self, force=False):
        if not self.config or self.proc.poll() is not None: return
        ram, vram = memory_free()
        if not force and ram >= WHISPER_RAM_MB and (vram is None or vram >= 1024): return
        config = self.config
        self.stop()
        after, gpu_after = memory_free()
        # Measure the actual footprint of this offload plan, plus headroom.
        minimum = max(0, after-ram) + 768
        gpu_min = max(0, gpu_after-vram) + 128 if config[1][1] and None not in (gpu_after,vram) else 0
        with WRITE: self.pending = (config, minimum, gpu_min)
        logging.info('s2 paused for Whisper')

    def resume(self):
        # A newer job or explicit unload clears pending under LOCK.
        failures = 0
        while True:
            with LOCK:
                if not self.pending:
                    self.restoring = False
                    return
                if not WHISPER_LOCK.locked() and not PENDING:
                    config, minimum, gpu_min = self.pending
                    ram, vram = memory_free()
                    if ram >= minimum and (vram or 0) >= gpu_min:
                        CANCEL.clear()
                        try:
                            self.start(config)
                            logging.info('s2 restored after Whisper')
                        except (OSError, Problem):
                            failures += 1
                            if failures < 3 and not CANCEL.is_set():
                                with WRITE: self.pending = (config, minimum, gpu_min)
                                logging.info('Retrying s2 restore after Whisper')
                            else:
                                logging.warning('s2 restore failed. Will load on next request.')
                        if not self.pending:
                            self.restoring = False
                            return
            time.sleep(3 * (1 + failures))

RESIDENT = Resident()

def render_resident(text, reference, path, plan, opts, model, feed, gap):
    if reference:
        folder, key, *_ = reference
        if not (folder/(key+'.s2voice')).is_file():
            prepare(reference, path.parent, model)
    with WRITE:
        check_cancelled()
        if CURRENT: CURRENT.update(mode=plan[0])
    live = feed is not None
    params = dict(temperature=opts['temperature'], top_p=opts['top_p'], top_k=opts['top_k'],
                  n_threads=8, max_new_tokens=min(1024, max(192, len(text)*3+100)),
                  codec_follow_backend=plan[2]=='--codec-follow-backend', codec_auto_backend=False,
                  stream=live, chunked=live, stream_decode_stride_frames=20 if live else 80,
                  stream_holdback_frames=4 if live else 0, codec_decode_context_frames=32 if live else 64,
                  stream_start_buffer_ms=0, output_format='pcm_s16le' if live else 'wav')
    fields = dict(text=text, params=json.dumps(params))
    if reference: fields.update(voice=key, voice_dir=str(folder))
    boundary = uuid.uuid4().hex
    body = (''.join(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'
                    for k,v in fields.items()) + f'--{boundary}--\r\n').encode()
    sent = 0
    conn = None
    try:
        RESIDENT.start((model,plan,opts['trim'],opts['dynamic']))
        check_cancelled()
        conn = http.client.HTTPConnection('127.0.0.1', RESIDENT.port, timeout=1200)
        conn.request('POST','/generate',body,{'Content-Type':'multipart/form-data; boundary='+boundary})
        response = conn.getresponse()
        if response.status != 200: raise OSError('s2 request failed')
        if not live:
            data = response.read()
            if len(data)<=44 or data[:4]!=b'RIFF': raise OSError('Invalid WAV')
            path.write_bytes(data)
        else:
            if (response.getheader('X-Audio-Sample-Rate'),response.getheader('X-Audio-Channels'),
                response.getheader('X-Audio-Encoding')) != ('44100','1','pcm_s16le'):
                raise OSError('Unexpected PCM format')
            with wave.open(str(path),'wb') as wav:
                wav.setparams((1,2,44100,0,'NONE','not compressed'))
                while block := response.read1(65536):
                    check_cancelled()
                    if not sent: feed.send(bytes(2*round(44100*gap/1000)))
                    wav.writeframesraw(block)
                    feed.send(block)
                    sent += len(block)
                if sent < 2 or sent%2: raise OSError('Incomplete PCM')
        check_cancelled()
        return True
    except (OSError,http.client.HTTPException):
        RESIDENT.stop()
        check_cancelled()
        RESIDENT.cooldown(model, plan)
        if sent: raise Problem('Live audio was interrupted. Try Turbo.',502)
        return False
    finally:
        if conn: conn.close()
        RESIDENT.arm_idle()

class StreamTiming:
    """Track PCM arrival times without keeping a second copy of the audio."""
    def __init__(self):
        self.started = time.monotonic()
        self.first = None
        self.audio = self.lag = 0.0

    def send(self, block):
        if not block: return
        now = time.monotonic()
        if self.first is None: self.first = now
        self.lag = max(self.lag, now - self.first - self.audio)
        self.audio += len(block) / 88200

    def report(self, model, device, load, turbo, duration):
        elapsed = time.monotonic() - self.started
        if self.first is None or min(duration, self.audio, turbo, elapsed) <= 0:
            raise Problem('Benchmark failed. Try a smaller model.',502)
        # RTF includes the wait for the first chunk. Measure buffer demand
        # separately, from PCM arrivals after the first chunk.
        buffer = min(4.0, max(0.65, self.lag + 0.4))
        live_rtf = elapsed/self.audio
        return dict(model=model,device=device,load_seconds=round(load,3),
                    turbo_seconds=round(turbo,3),turbo_audio=round(duration,3),
                    turbo_rtf=round(turbo/duration,3),live_seconds=round(elapsed,3),
                    live_audio=round(self.audio,3),live_rtf=round(live_rtf,3),
                    first_audio=round(self.first-self.started,3),buffer_seconds=round(buffer,2),
                    playback='live' if live_rtf<=1 and buffer < self.audio else 'turbo')

def measure_model(model):
    # Never use a user's script or voice. Identical text, warm engine and
    # device in both passes. Actual output durations vary, so compare RTF.
    sample = 'The morning sun is shining over the lake.'
    with tempfile.TemporaryDirectory(dir=DATA) as d:
        raw, pcm = Path(d)/'test.wav', Path(d)/'pcm.wav'
        for plan in RESIDENT.options('turbo','auto',model,DEFAULTS):
            check_cancelled()
            started = time.monotonic()
            try:
                RESIDENT.start((model,plan,DEFAULTS['trim'],DEFAULTS['dynamic']))
            except OSError:
                RESIDENT.cooldown(model,plan)
                continue
            ready_at = time.monotonic()
            if not render_resident(sample,None,raw,plan,DEFAULTS,model,None,0): continue
            turbo = time.monotonic()-ready_at
            duration = convert(raw,pcm,'clip')
            timing = StreamTiming()
            if render_resident(sample,None,raw,plan,DEFAULTS,model,timing,0):
                return timing.report(model,plan[0],ready_at-started,turbo,duration)
    raise Problem('Benchmark failed. Try a smaller model.',502)

BENCHMARK = {}

def cancel_benchmark(key):
    with WRITE:
        if BENCHMARK.get('id') != key: return False
        CANCEL.set()
        RESIDENT.interrupt()
        return True

def benchmark(fields):
    if not isinstance(fields,dict): raise Problem('Invalid input.')
    if set(fields)=={'idle_minutes'}: return RESIDENT.set_idle(fields['idle_minutes'])
    if set(fields)=={'cancel'}:
        key=fields['cancel']
        if not isinstance(key,str) or not re.fullmatch(ID,key): raise Problem('Invalid job ID.')
        return {'cancelled':cancel_benchmark(key)}
    if not fields.keys() <= {'id','model'}: raise Problem('Invalid input.')
    key=fields.get('id',uuid.uuid4().hex)
    if not isinstance(key,str) or not re.fullmatch(ID,key): raise Problem('Invalid job ID.')
    model=fields.get('model',DEFAULT_MODEL)
    if not isinstance(model,str) or model not in MODELS: raise Problem('Unknown model.')
    if not installed(model): raise Problem('Download the selected model first.',409)
    if not ready(): raise Problem('Model or program missing. Run the installer again.',503)
    with WRITE:
        if WHISPER_LOCK.locked() or RESIDENT.restoring:
            raise Problem('Whisper is busy. Please try again shortly.',409)
        if PENDING or not LOCK.acquire(blocking=False): raise Problem(BUSY,409)
        CANCEL.clear()
        BENCHMARK['id']=key
    # Whisper may need the memory even in the middle of a long CPU pass.
    finished=threading.Event()
    def yield_to_whisper():
        while not finished.wait(.2):
            if WHISPER_LOCK.locked():
                cancel_benchmark(key)
                return
    previous=None
    try:
        threading.Thread(target=yield_to_whisper,daemon=True).start()
        music.RESIDENT.stop()
        RESIDENT.suspend(force=True)
        previous=RESIDENT.pending
        return measure_model(model)
    finally:
        finished.set()
        with WRITE: BENCHMARK.clear()
        try:
            if not previous or CANCEL.is_set() or previous[0]!=RESIDENT.config:
                RESIDENT.stop()
                if previous:
                    RESIDENT.pending=previous
                    RESIDENT.restoring=True
                    threading.Thread(target=RESIDENT.resume,daemon=True).start()
        finally:
            LOCK.release()

def run_process(args, label, payload=None):
    env = engine_env()
    start = time.monotonic()
    with sp.Popen(args, cwd=ROOT, env=env, stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.STDOUT) as proc:
        try:
            while True:
                check_cancelled()
                try:
                    messages,_ = proc.communicate(input=payload,timeout=0.4)
                    break
                except sp.TimeoutExpired:
                    payload=None
                    if time.monotonic()-start>1200: raise
        finally:
            if proc.poll() is None: proc.kill()
    check_cancelled()
    logging.info('s2 %s: Status %s, %.1f s', label, proc.returncode, time.monotonic()-start)
    return proc.returncode, messages

def prepare(reference, temp, model):
    folder,key,source,transcript = reference
    with WRITE:
        check_cancelled()
        CURRENT.update(mode='profile')
    draft = temp/(key+'.part')
    result,_ = run_process([PROFILE, model_path(model), source, draft],
                           'profile', transcript.encode('utf-8'))
    if result or not draft.is_file() or draft.stat().st_size<44:
        raise Problem('Cannot create the voice profile. Check the recording and available RAM.',502)
    draft.replace(folder/(key+'.s2voice'))

def render(text, reference, path, plan, opts, model):
    label, layers, codec = plan
    with WRITE:
        check_cancelled()
        CURRENT.update(mode=label)
    args = [ENGINE, '--model', model_path(model), '--tokenizer', TOKENIZER, '--output', path,
            '--text', text, '--threads', '8', '--max-tokens', str(min(1024, max(192, len(text)*3+100))),
            '--stream-decode-stride','80', '--codec-context-frames','64',
            '--temperature',str(opts['temperature']),'--top-p',str(opts['top_p']),'--top-k',str(opts['top_k']),
            '--normalize', '--trim-silence' if opts['trim'] else '--no-trim-silence',
            '--dynamic-normalize' if opts['dynamic'] else '--no-dynamic-normalize',
            '--log-level', 'warn', codec]
    if layers: args += ['--cuda','0','--gpu-layers',str(layers)]
    if reference:
        folder,key,source,transcript = reference
        profile = folder/(key+'.s2voice')
        # Keep the encoder's reference-length-dependent scratch space out of VRAM.
        if not profile.is_file():
            with wave.open(str(source),'rb') as wav:
                if wav.getnframes() > 18*wav.getframerate():
                    prepare(reference,path.parent,model)
                    with WRITE: CURRENT.update(mode=label)
        args += ['--voice',key]
        if profile.is_file():
            args += ['--voice-dir',folder]
        else:
            args += ['--prompt-audio',source,'--prompt-text',transcript,'--save-voice','--voice-dir',path.parent]
    cached = bool(reference and profile.is_file())
    status, messages = run_process(args,label)
    failure = (status or any(msg in messages for msg in (
        b'running without reference audio', b'[Generate] step() failed', b'[Generate] fast_decode failed')))
    if reference and not cached:
        built = path.parent/(key+'.s2voice')
        if failure or not built.is_file() or not built.stat().st_size:
            # Never return the random voice that s2.cpp produces on encoding failure.
            prepare(reference,path.parent,model)
            return render(text,reference,path,plan,opts,model)
        if built!=profile: built.replace(profile)
    if failure:
        if b'out of memory' in messages.lower():
            logging.warning('s2 %s: Speicher reicht nicht aus',label)
        return False
    return path.is_file() and path.stat().st_size>44

def job_state(key):
    with WRITE:
        if CURRENT.get('id')==key:
            return dict(CURRENT,status='running')
        if key in PENDING:
            return dict(job_summary(PENDING[key]),status='queued')
        completed=FINISHED.get(key)
        if completed is None:
            raise Problem('Job not found. Check your history.',404)
        if 'error' in completed: return completed
        record=CLIPS/(completed['clip']+'.json')
        if not record.is_file(): raise Problem('The recording has already been deleted.',410)
        return dict(id=key,status='done',result=json.loads(record.read_text(encoding='utf-8')))

def job_summary(task):
    if task['playback'] in ('music','sfx'):
        return dict(id=task['task_id'], mode=task['playback'], playback=task['playback'], model=task['model'],
                    name=task['opts']['name'], text=task['text'][:100], voice_id=task['key'])
    return dict(id=task['task_id'], total=len(task['parts']), mode=task['mode'],
                voice_id=task['key'], model=task['model'], text=task['text'][:100],
                playback=task['playback'])

def queue_state():
    with WRITE:
        active = [dict(CURRENT,status='running')] if CURRENT.get('id') else []
        waiting = [dict(job_summary(task), status='queued') for task in PENDING.values()]
        return dict(items=active+waiting, busy=LOCK.locked(), whisper=WHISPER_LOCK.locked())

def record_outcome(task_id, outcome):
    FINISHED[task_id] = outcome
    while len(FINISHED)>128: FINISHED.pop(next(iter(FINISHED)))

def cancel_job(request):
    key = request.get('id') if isinstance(request,dict) else None
    if not isinstance(key,str) or not re.fullmatch(ID,key): raise Problem('Invalid job ID.')
    with WRITE:
        if key in PENDING:
            del PENDING[key]
            record_outcome(key, dict(id=key,status='failed',error='Generation cancelled.'))
        elif key == CURRENT.get('id'):
            CANCEL.set()
            RESIDENT.interrupt()
        else:
            raise Problem('Generation has already finished.',409)

def begin_job(task):
    CANCEL.clear()
    if task['playback']=='live': FEEDS[task['task_id']]=LiveFeed()
    CURRENT.update(job_summary(task), part=1, started=time.time())
    if task['opts'].get('source'):
        CURRENT['source'] = task['opts']['source']

def process_queue():
    # The worker waits without holding WRITE. A waiting Whisper transcription
    # gets the next turn before any queued synthesis starts.
    while True:
        with QUEUE_CHANGED:
            QUEUE_CHANGED.wait_for(lambda: bool(PENDING))
            if WHISPER_LOCK.locked() or not LOCK.acquire(blocking=False):
                QUEUE_CHANGED.wait(timeout=.25)
                continue
            task = PENDING.pop(next(iter(PENDING)))
            begin_job(task)
        background(**task)

def generate(fields, job_id=None):
    if not isinstance(fields,dict): raise Problem('Invalid input.')
    if fields.get('kind')=='sfx' and job_id:
        text = required(fields,'text',600,'Description')
        try: opts = sfx.options(fields)
        except ValueError as exc: raise Problem(str(exc)) from exc
        return enqueue(dict(task_id=job_id,opts=opts,model=fields.get('model','small-q8'),
                            key='',text=text,playback='sfx'), job_id)
    if fields.get('kind')=='music' and job_id:
        text = required(fields,'text',4096,'Description')
        try: opts = music.options(fields)
        except ValueError as exc: raise Problem(str(exc)) from exc
        return enqueue(dict(task_id=job_id,opts=opts,model=fields.get('model','flash'),
                            key=fields.get('voice',''),text=text,playback='music'), job_id)
    if 'kind' in fields: raise Problem('Invalid input.')
    opts = read_options(fields.get('settings',{}))
    text = required(fields,'text',1200,'Script')
    emotion, key, mode = (fields.get(k, '') for k in ('emotion','voice','mode'))
    if emotion not in EMOTIONS or mode not in ('auto','cuda','hybrid','cpu'):
        raise Problem('Check the selected emotion and compute device.')
    model=fields.get('model',DEFAULT_MODEL)
    if not isinstance(model,str) or model not in MODELS: raise Problem('Unknown model.')
    playback=fields.get('playback','standard')
    if playback not in ('standard','turbo','live'): raise Problem('Invalid input.')
    task_id = job_id or uuid.uuid4().hex
    ranges = speech.validate_ranges(text, fields.get('emotion_ranges', []), EMOTIONS)
    with WRITE: dictionary = speech.load_dictionary(DATA)
    parts = speech.prepare(text, emotion, ranges, dictionary['entries'], opts, segments)
    task = dict(task_id=task_id,parts=parts,opts=opts,mode=mode,key=key,
                emotion=emotion,emotion_ranges=ranges,text=text,model=model,playback=playback)
    if 'voice_prompt' in fields:
        # A single utterance keeps the instruction attached to all the speech.
        # Leave it out of the script, dictionary and future reference transcript.
        prompt = ' '.join(required(fields,'voice_prompt',160,'Voice description').split())
        if (any(c in prompt+text for c in '[]') or not any(c.isalnum() for c in prompt)
                or not any(c.isalnum() for c in text) or len(text)>160
                or ranges or emotion or len(parts)!=1 or len(parts[0][0])+len(prompt)+3>330):
            raise Problem('Use a short description and sample text without square brackets.')
        task['voice_prompt'] = prompt
    return enqueue(task, job_id)

def enqueue(task, job_id):
    task_id, key, model = task['task_id'], task['key'], task['model']
    if not isinstance(key,str) or (key and not re.fullmatch(ID,key)): raise Problem(NOT_FOUND,404)
    with WRITE:
        # A retry after a lost HTTP response must not start a second render.
        if job_id and (job_id in FINISHED or job_id in PENDING or CURRENT.get('id')==job_id):
            return job_state(job_id)
        if task['playback']=='sfx':
            if not sfx_setup.installed(model): raise Problem('Install the sound effect model first.',409)
        elif task['playback']=='music':
            if task['opts'].get('source'):
                path = song_path(task['opts']['source'])
                try: music.source_duration(path, task['opts'])
                except ValueError as exc: raise Problem(str(exc)) from exc
            if (music_setup.state()['setup'] or {}).get('status')=='installing':
                raise Problem('Music setup is already running.',409)
            if not music_setup.installed(model): raise Problem('Install this music model first.',409)
            if task['opts'].get('writer') and not music_setup.installed('step-turbo'):
                raise Problem('Install ACE-Step Turbo to write lyrics automatically.',409)
            if task['opts']['stems'] and not music_tools.installed(voice=bool(key)):
                raise Problem('Install the selected track tools first.',409)
        elif not installed(model): raise Problem('Download the selected model first.',409)
        if key and not (VOICES/(key+'.json')).is_file(): raise Problem('Voice not found.',404)
        if PENDING or WHISPER_LOCK.locked() or not LOCK.acquire(blocking=False):
            if not job_id: raise Problem(BUSY,409)
            if len(PENDING)>=50: raise Problem('Queue full. Try again after a recording finishes.',409)
            PENDING[task_id]=task
            QUEUE_CHANGED.notify()
            return job_state(task_id)
        begin_job(task)
        if job_id:
            try:
                threading.Thread(target=background,kwargs=task,daemon=True).start()
            except Exception:
                CURRENT.clear()
                FEEDS.pop(task_id,None)
                LOCK.release()
                raise
            return dict(CURRENT,status='running')
    return run_job(**task)

def background(**task):
    try:
        run_job(**task)
    except Problem as e:
        logging.warning('Auftrag beendet (Status %d)',e.status)

def render_audio(text, opts, key, model, playback):
    def progress(stage, percent=None):
        with WRITE: CURRENT.update(stage=stage, percent=percent)

    RESIDENT.stop()
    if playback=='sfx':
        music.RESIDENT.stop()
    voice, name = None, ''
    if key:
        voice = VOICES/(key+'.wav')
        name = json.loads(voice.with_suffix('.json').read_text(encoding='utf-8'))['name']
    with tempfile.TemporaryDirectory(dir=DATA) as d:
        folder = Path(d)
        try:
            if playback=='sfx':
                details = sfx.render(folder,model,text,opts,CANCEL,progress)
            elif opts.get('source'):
                details = music.render(folder,model,text,opts,voice,CANCEL,progress,
                                       source=CLIPS/(opts['source']+'.wav'))
            else:
                details = music.render(folder,model,text,opts,voice,CANCEL,progress)
        except (music.MusicError, sfx.SfxError) as exc:
            check_cancelled()
            raise Problem(str(exc),502) from exc
        with WRITE:
            check_cancelled()
            return save(CLIPS,folder/'result.wav',mode=playback,playback=playback,text=text,model=model,
                        name=opts['name'],settings=opts,voice=name,voice_id=key,**details)

def run_job(task_id,opts,key,text,model,playback,parts=None,mode=None,emotion=None,emotion_ranges=None,voice_prompt=None):
    outcome=dict(id=task_id,status='failed',error='Local error. Check disk space and the service.')
    try:
        check_cancelled()
        if playback in ('music','sfx'):
            result = render_audio(text,opts,key,model,playback)
            outcome=dict(id=task_id,status='done',clip=result['id'])
            return result
        music.RESIDENT.stop()
        logging.info('Ausgabe gestartet (%d Teile, %s)',len(parts),mode)
        reference, voice_name = None, 'Random voice'
        if key:
            with WRITE:
                if not (VOICES/(key+'.json')).is_file(): raise Problem('Voice not found.',404)
                voice = json.loads((VOICES/(key+'.json')).read_text(encoding='utf-8'))
                reference = (VOICES, key, VOICES/(key+'.wav'), voice['transcript'])
                voice_name = voice['name']
        if not ready(): raise Problem('Model or program missing. Run the installer again.',503)
        options = RESIDENT.options(playback, mode, model, opts)
        feed = FEEDS.get(task_id)
        with tempfile.TemporaryDirectory(dir=DATA) as d:
            folder = Path(d)
            output = folder/'result.wav'
            with wave.open(str(output),'wb') as out:
                out.setparams((1,2,44100,0,'NONE','not compressed'))
                for i, (part, gap, mood) in enumerate(parts):
                    with WRITE:
                        CURRENT.update(part=i+1)
                    tagged = f'[{mood}] {part}' if mood and not part.startswith(f'[{mood}]') else part
                    if voice_prompt:
                        tagged = f'[{voice_prompt}] {part}'
                    raw, pcm = folder/f'{i}-float.wav', folder/f'{i}.wav'
                    while options:
                        if playback=='standard':
                            success=render(tagged,reference,raw,options[0],opts,model)
                        else:
                            success=render_resident(tagged,reference,raw,options[0],opts,model,feed,gap if i else 0)
                        if success: break
                        options.pop(0)
                    if not options:
                        if mode=='cuda':
                            raise Problem('CUDA could not generate speech. Choose Automatic to allow CPU fallback when VRAM is low.',502)
                        raise Problem('s2.cpp could not generate speech. Try shorter text, a different recording or the CPU.',502)
                    duration = convert(raw,pcm,'clip')
                    if reference is None and 0.35 <= duration <= 60:
                        reference = (folder,'first',pcm,part)
                    if opts['speed']!=1.0 or opts['pitch']!=0:
                        with WRITE: CURRENT.update(mode='audio')
                        adjusted=folder/f'{i}-adjusted.wav'
                        rc,_=run_process([sys.executable,'-I',ROOT/'audio_fx.py',pcm,adjusted,
                                          str(opts['speed']),str(opts['pitch'])],'audio')
                        if rc: raise Problem('Could not change speed or pitch.',502)
                        pcm=adjusted
                    check_cancelled()
                    with wave.open(str(pcm),'rb') as audio:
                        if audio.getframerate()!=44100: raise Problem('Unexpected sample rate.',502)
                        if i: out.writeframesraw(bytes(2*round(44100*gap/1000)))
                        out.writeframesraw(audio.readframes(audio.getnframes()))
                seconds = round(out.getnframes()/44100, 3)
            with WRITE:
                check_cancelled()
                result = save(CLIPS,output,text=text,voice=voice_name,voice_id=key,emotion=emotion,mode=options[0][0],seconds=seconds,
                              settings=opts,requested_mode=mode,model=model,playback=playback,emotion_ranges=emotion_ranges or [],
                              **({'voice_prompt':voice_prompt} if voice_prompt else {}))
                outcome=dict(id=task_id,status='done',clip=result['id'])
                CURRENT.clear()
                record_outcome(task_id,outcome)
                return result
    except Problem as e:
        outcome['error']=str(e)
        raise
    except sp.TimeoutExpired:
        outcome['error']='Time limit reached. Try a shorter script.'
        raise Problem(outcome['error'],504)
    except Exception:
        logging.exception('Fehler bei der Audioerzeugung')
        raise Problem(outcome['error'],500)
    finally:
        with WRITE:
            record_outcome(task_id,outcome)
            if task_id in FEEDS: FEEDS.pop(task_id).send()
            if CANCEL.is_set() and RESIDENT.proc: RESIDENT.stop()
            CURRENT.clear()
            LOCK.release()
            QUEUE_CHANGED.notify()

BLEND = {}

def voice_batch(fields):
    """Validate all rows before reserving the GPU. Keep original source order explicit."""
    spec = dict(text=required(fields,'text',160,'Sample text'))
    if not any(c.isalnum() for c in spec['text']) or any(c in spec['text'] for c in '<>[]'):
        raise Problem('Enter a short sentence without tags.')
    if 'designs' in fields:
        designs = fields['designs']
        if not isinstance(designs,list) or not 1<=len(designs)<=8: raise Problem('Invalid input.')
        instructions = []
        for item in designs:
            if not isinstance(item,dict): raise Problem('Invalid input.')
            tone = required(item,'voice',360,'Voice description')
            style = item.get('style','')
            if (not isinstance(style,str) or len(style)>360 or '\0' in style or not any(c.isalnum() for c in tone)
                    or any(c in tone+style for c in '<>[]')):
                raise Problem('Invalid input.')
            instructions.append(tone + ('. ' if tone[-1].isalnum() else ' ') + style.strip() if style.strip() else tone)
        spec['instructions'] = instructions
        spec['language'] = fields.get('language','Auto')
        if spec['language'] not in ('German','English','Auto'): raise Problem('Invalid input.')
        return spec, [], len(instructions)
    rows = fields.get('sources')
    if not isinstance(rows,list) or len(rows) not in (2,3): raise Problem('Invalid input.')
    sources = {}
    for row in rows:
        if not isinstance(row,dict): raise Problem('Invalid input.')
        uid, kind = row.get('id'), row.get('kind')
        if (not isinstance(uid,str) or not re.fullmatch(ID,uid) or uid in sources
                or kind not in ('clips','voices')):
            raise Problem('Invalid input.')
        sources[uid] = kind
    batches = fields.get('weights',[[r.get('weight') for r in rows]])
    if not isinstance(batches,list) or not 1<=len(batches)<=8: raise Problem('Invalid input.')
    order = sorted(range(len(rows)), key=lambda i:rows[i]['id'])
    spec['weights'] = []
    for amounts in batches:
        if (not isinstance(amounts,list) or len(amounts)!=len(rows)
                or any(type(w) is not int or not 1<=w<100 for w in amounts) or sum(amounts)!=100):
            raise Problem('Invalid input.')
        spec['weights'].append([amounts[i] for i in order])
    return spec, sorted(sources.items()), len(batches)

def blend_reference(fields):
    """Generate an ephemeral batch without adding previews to history."""
    if not isinstance(fields,dict): raise Problem('Invalid input.')
    key = fields.get('id')
    if not isinstance(key,str) or not re.fullmatch(ID,key): raise Problem('Invalid job ID.')
    if fields.get('action')=='cancel':
        with WRITE:
            if BLEND.get('id')==key: CANCEL.set()
        return None
    spec, sources, count = voice_batch(fields)
    from install_blend import REV, DESIGN_REV
    runtime = Path(os.environ.get('LOCALAPPDATA',ROOT/'runtime'))/'NeuStimme'/'blend'
    python = runtime/'env'/('Scripts/python.exe' if WINDOWS else 'bin/python')
    model = runtime/('Qwen3-TTS-1.7B-'+(REV if sources else DESIGN_REV))
    if not python.is_file() or not (model/'speech_tokenizer/model.safetensors').is_file():
        raise Problem('The local voice mixer is not installed.',503)
    with WRITE:
        if PENDING or WHISPER_LOCK.locked() or RESIDENT.restoring or not LOCK.acquire(blocking=False):
            raise Problem(BUSY,409)
        CANCEL.clear()
        BLEND['id'] = key
    try:
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            # Take a stable copy, including when a voice is edited during synthesis.
            with WRITE:
                for i,(uid,kind) in enumerate(sources):
                    path = DATA/kind/(uid+'.wav')
                    if not path.is_file() or path.stat().st_size>MAX_AUDIO:
                        raise Problem('Voice not found.',404)
                    if kind=='clips' and not json.loads(path.with_suffix('.json').read_text('utf-8')).get('voice_prompt'):
                        raise Problem('Voice not found.',404)
                    shutil.copyfile(path,folder/f'{i}.wav')
            check_cancelled()
            music.RESIDENT.stop()
            RESIDENT.stop()
            payload = json.dumps(spec).encode()
            code, _ = run_process([python,'-I','-X','utf8',ROOT/'voice_blend.py',model,folder],
                                  'voice-blend',payload)
            if code:
                raise Problem('Voice mixing failed. Check the recordings and free GPU memory.',502)
            # Keep slot positions intact for the per-take settings in the client.
            paths = [folder/f'out-{i}.wav' for i in range(count)]
            waves = [path.read_bytes() if path.is_file() else b'' for path in paths]
            if not any(waves):
                raise Problem('Cannot play the preview.',502)
            return waves
    finally:
        with WRITE:
            BLEND.clear()
            LOCK.release()
            QUEUE_CHANGED.notify()

def join_dialog(fields):
    """Assemble local mono clips without loading the complete dialogue into RAM."""
    if not isinstance(fields,dict): raise Problem('Invalid input.')
    name = required(fields,'name',80,'Name')
    lines = fields.get('lines')
    if not isinstance(lines,list) or not 1<=len(lines)<=50: raise Problem('Invalid input.')
    segments = []
    for line in lines:
        if not isinstance(line,dict): raise Problem('Invalid input.')
        key, pause = line.get('clip'), line.get('pause_ms',0)
        if (not isinstance(key,str) or not re.fullmatch(ID,key) or
                type(pause) is not int or not 0<=pause<=5000):
            raise Problem('Invalid input.')
        segments.append(dict(clip=key,pause_ms=pause))
    script = []
    with tempfile.TemporaryDirectory(dir=DATA) as d:
        path = Path(d)/'dialog.wav'
        with wave.open(str(path),'wb') as out:
            out.setparams((1,2,44100,0,'NONE','not compressed'))
            for line in segments:
                key = line['clip']
                with WRITE:
                    try:
                        record = json.loads((CLIPS/(key+'.json')).read_text(encoding='utf-8'))
                        if record.get('mode') in ('dialog','music','sfx'): raise Problem('Invalid input.')
                        audio = wave.open(str(CLIPS/(key+'.wav')),'rb')
                    except FileNotFoundError:
                        raise Problem('A line is missing. Generate it again before exporting.',404)
                script.append(record['text'])
                with audio:
                    if audio.getparams()[:3]!=(1,2,44100):
                        raise Problem('Unexpected sample rate.',422)
                    while frames := audio.readframes(32768):
                        out.writeframesraw(frames)
                out.writeframesraw(bytes(2*round(44100*line['pause_ms']/1000)))
            seconds = round(out.getnframes()/44100,3)
        return save(CLIPS,path,name=name,mode='dialog',lines=segments,text='\n'.join(script),
                    seconds=seconds,voice_id='',voice='',emotion='')

STATIC = {
    '/sfx-layers.js': ('sfx-layers.js','text/javascript; charset=utf-8'),
    '/sfx-render.js': ('sfx-render.js','text/javascript; charset=utf-8'),
    '/sfx-layers.css': ('sfx-layers.css','text/css; charset=utf-8'),
    '/master.js': ('master.js','text/javascript; charset=utf-8'),
    '/song-audio.js': ('song-audio.js','text/javascript; charset=utf-8'),
    '/sfx.js': ('sfx.js','text/javascript; charset=utf-8'),
    '/sfx.css': ('sfx.css','text/css; charset=utf-8'),
    '/mix.js': ('mix.js','text/javascript; charset=utf-8'),
    '/mix-audio.js': ('mix-audio.js','text/javascript; charset=utf-8'),
    '/mix.css': ('mix.css','text/css; charset=utf-8'),
    '/music.js': ('music.js','text/javascript; charset=utf-8'),
    '/music.css': ('music.css','text/css; charset=utf-8'),
    '/queue.js': ('queue.js','text/javascript; charset=utf-8'),
    '/voices.js': ('voices.js','text/javascript; charset=utf-8'),
    '/voice-designer.js': ('voice-designer.js','text/javascript; charset=utf-8'),
    '/voice-morph.js': ('voice-morph.js','text/javascript; charset=utf-8'),
    '/dialog.js': ('dialog.js','text/javascript; charset=utf-8'),
    '/dialog.css': ('dialog.css','text/css; charset=utf-8'),
    '/performance.css': ('performance.css','text/css; charset=utf-8'),
    '/voices.css': ('voices.css','text/css; charset=utf-8'),
    '/': ('index.html','text/html; charset=utf-8'),
    '/style.css': ('style.css','text/css; charset=utf-8'),
    '/modes.js': ('modes.js','text/javascript; charset=utf-8'),
    '/studio.js': ('studio.js','text/javascript; charset=utf-8'),
    '/speech.js': ('speech.js','text/javascript; charset=utf-8'),
    '/speech.css': ('speech.css','text/css; charset=utf-8'),
    '/i18n.js': ('i18n.js','text/javascript; charset=utf-8'),
    '/app.js': ('app.js','text/javascript; charset=utf-8'),
}

class Handler(BaseHTTPRequestHandler):
    server_version = 'NeuStimme'
    sys_version = ''
    def log_message(self, fmt, *args):
        pass  # do not log private URLs/text

    def send_error(self, code, message=None, explain=None):
        # BaseHTTPRequestHandler normally emits HTML for protocol errors.
        self.close_connection=True
        self.json({'error':f'HTTP {code} – request could not be processed.'},code)

    def send_metadata(self, code, size, mime, headers=None):
        if code>=400:
            logging.warning('HTTP %s %d', self.command if self.command in ('GET','POST','DELETE','HEAD') else 'request',code)
        self.send_response(code)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(size))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('Referrer-Policy', 'same-origin')
        self.send_header('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'")
        for k,v in (headers or {}).items(): self.send_header(k,v)
        self.end_headers()

    def send(self, code, data, mime, headers=None):
        self.send_metadata(code,len(data),mime,headers)
        if self.command!='HEAD': self.wfile.write(data)

    def json(self, data, code=200):
        self.send(code,json.dumps(data,ensure_ascii=False).encode(), 'application/json; charset=utf-8')

    def body(self, maximum):
        size = self.body_size(maximum)
        body = self.rfile.read(size)
        if len(body)!=size: raise Problem('Incomplete request.')
        return body

    def body_size(self, maximum):
        size = int(self.headers.get('Content-Length','0'))
        if size<=0 or 'Transfer-Encoding' in self.headers: raise Problem('Empty or invalid request.')
        if size>maximum: raise Problem('File or text too large.',413)
        return size

    def receive_audio(self, dst, remaining, header=b''):
        with dst.open('wb') as audio:
            audio.write(header)
            while remaining:
                chunk = self.rfile.read(min(remaining, 256*1024))
                if not chunk: raise Problem('Incomplete request.')
                audio.write(chunk)
                remaining -= len(chunk)

    def save_audio(self, model, original=None):
        layers = model == 'layers'
        limit = 120 if layers else 600
        size = self.body_size(44 + limit * 48000 * (6 if original else 4))
        name = unquote(self.headers.get('X-Neustimme-Name',''), errors='strict').strip()
        if not 1 <= len(name) <= 80 or not name.isprintable():
            raise Problem('Enter a name with up to 80 characters.')
        header = self.rfile.read(min(size,44))
        try:
            seconds, bits = mix_encode.check_pcm(header, size, limit, (44100,48000) if layers else (48000,),
                                                 (16,24) if original else (16,))
        except ValueError as exc:
            raise Problem('Invalid mix audio.') from exc
        mode = 'sfx' if layers else 'music'
        settings = dict(name=name,loop=False) if layers else dict(name=name,duration=seconds,lyrics='')
        with tempfile.TemporaryDirectory(dir=DATA) as d:
            result = Path(d)/'result.wav'
            self.receive_audio(result,size-44,header)
            with WRITE:
                if original:
                    source = song_path(original)
                    with source.open('rb') as audio:
                        if source.stat().st_size != size or audio.read(44) != header:
                            raise Problem('Invalid mix audio.')
                    settings['original'] = original
                return save(CLIPS,result,mode=mode,playback=mode,model=model,settings=settings,
                            name=name,text=name,voice_id='',voice='',seconds=seconds,bits=bits,device='cpu')

    def encode_mix(self, fmt):
        # Spool the browser mix in bounded chunks. No project names or paths enter the codec.
        remaining = self.body_size(mix_encode.MAX_BYTES)
        if not ENCODING.acquire(blocking=False):
            raise Problem('Another export is in progress.', 409)
        try:
            with tempfile.TemporaryDirectory(dir=DATA) as d:
                src, dst = Path(d)/'mix.wav', Path(d)/('mix.'+fmt)
                self.receive_audio(src,remaining)
                result = sp.run([sys.executable, '-I', '-X', 'utf8', ROOT/'mix_encode.py', src, dst, fmt],
                                timeout=240, stderr=sp.DEVNULL)
                if result.returncode == 1: raise Problem('Invalid mix audio.')
                if result.returncode: raise Problem('Encoding failed. Try exporting as WAV.', 422)
                with dst.open('rb') as audio:
                    self.send_metadata(200, os.fstat(audio.fileno()).st_size,
                                       'audio/mpeg' if fmt=='mp3' else 'audio/flac')
                    shutil.copyfileobj(audio, self.wfile, 256*1024)
        finally:
            ENCODING.release()

    def audio(self, kind, key, download):
        # A dialogue can be many minutes long. Stream just the requested
        # range, keeping neither the whole WAV nor the write lock in memory.
        with open_audio(kind,key) as audio:
            size = os.fstat(audio.fileno()).st_size
            headers = {'Accept-Ranges':'bytes'}
            if download:
                # Track slugs come from the fixed allowlist in route().
                suffix = '-'+key.split('.')[1] if '.' in key else ''
                headers['Content-Disposition'] = f'attachment; filename="NeuStimme-{key[:10]}{suffix}.wav"'
            byte_range = self.headers.get('Range')
            start, end = 0, size-1
            if byte_range:
                match = re.fullmatch(r'bytes=(\d{0,16})-(\d{0,16})',byte_range)
                first, last = match.groups() if match else ('','')
                start = int(first) if first else max(size-int(last or 0),0)
                end = min(int(last),size-1) if first and last else size-1
                if end<start:
                    return self.send(416,b'','audio/wav',{'Content-Range':f'bytes */{size}'})
                headers['Content-Range']=f'bytes {start}-{end}/{size}'
            remaining = end-start+1
            self.send_metadata(206 if byte_range else 200,remaining,'audio/wav',headers)
            if self.command=='HEAD': return
            audio.seek(start)
            while remaining:
                block = audio.read(min(remaining,128*1024))
                if not block: break
                self.wfile.write(block)
                remaining -= len(block)

    def live_audio(self,key):
        with WRITE: feed=FEEDS.get(key)
        if not feed: raise Problem(NOT_FOUND,404)
        self.close_connection=True
        self.send_response(200)
        self.send_header('Content-Type','application/octet-stream')
        self.send_header('Cache-Control','no-store')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('X-Content-Type-Options','nosniff')
        self.end_headers()
        if self.command=='HEAD': return
        try:
            for block in feed.read():
                self.wfile.write(block)
                self.wfile.flush()
        except OSError:
            pass  # The job still produces a WAV if the browser disconnects.

    def stream(self):
        self.send_response(200)
        self.send_header('Content-Type','text/event-stream; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('X-Content-Type-Options','nosniff')
        self.end_headers()
        if self.command=='HEAD': return
        try:
            while True:
                begin=time.monotonic()
                sample=system_sample()
                with WRITE: job=CURRENT.copy()
                payload=json.dumps(dict(sample,job=job,busy=LOCK.locked(),engine=RESIDENT.status()), allow_nan=False)
                self.wfile.write(('data: '+payload+'\n\n').encode())
                self.wfile.flush()
                time.sleep(max(0.1,1-(time.monotonic()-begin)))
        except (OSError, ValueError):
            return

    def route(self):
        host = self.headers.get('Host')
        origin = self.headers.get('Origin')
        if host not in (f'127.0.0.1:{PORT}',f'localhost:{PORT}') or (origin and origin!='http://'+host):
            raise Problem('Local access only.',403)
        if self.command not in ('GET','HEAD') and self.headers.get('X-Neustimme')!='1':
            raise Problem('Please use the local studio interface.',403)
        url = urlsplit(self.path)
        p = url.path
        project = re.fullmatch(r'/api/projects/('+ID+r')',p)
        if p=='/api/projects' or project:
            if self.command=='POST' and not project and self.headers.get_content_type()=='application/json':
                fields = json.loads(self.body(65536))
                with WRITE: result = mix_projects.save_project(DATA, fields)
            elif self.command in ('GET','HEAD'):
                with WRITE:
                    result = mix_projects.get_project(DATA, project[1]) if project else mix_projects.list_projects(DATA)
            elif self.command=='DELETE' and project:
                with WRITE: result = mix_projects.delete_project(DATA, project[1])
            else:
                raise Problem('Invalid input.')
            return self.json(result)
        if self.command in ('GET','HEAD'):
            if p in STATIC:
                filename,mime=STATIC[p]
                return self.send(200,(ROOT/'web'/filename).read_bytes(),mime)
            if p=='/favicon.ico': return self.send(204,b'','image/x-icon')
            if p=='/api/models': return self.json(model_state())
            if p=='/api/pronunciations':
                with WRITE: result = speech.load_dictionary(DATA)
                return self.json(result)
            if p=='/api/music': return self.json(music.state())
            if p=='/api/sfx': return self.json(sfx.state())
            if p=='/api/monitor': return self.stream()
            match=re.fullmatch(r'/api/live/('+ID+r')',p)
            if match: return self.live_audio(match.group(1))
            match=re.fullmatch(r'/api/jobs/('+ID+r')',p)
            if match: return self.json(job_state(match.group(1)))
            if p=='/api/queue': return self.json(queue_state())
            if p=='/api/progress':
                with WRITE: job = CURRENT.copy()
                return self.json(job)
            if p=='/api/state':
                device, free, total = gpu_info()
                return self.json(dict(device=device,free_mb=free,total_mb=total,sfx=sfx.state(),engine=RESIDENT.status(),cpu_only=CPU_ONLY,busy=LOCK.locked(),ready=ready() and any(installed(k) for k in MODELS),**model_state(),
                                      queue=queue_state(),voices=entries(VOICES),clips=entries(CLIPS),music=music.state()))
            match = re.fullmatch(r'/audio/(voices|clips)/('+ID+r')\.wav',p)
            if match: return self.audio(*match.groups(),url.query=='download=1')
            match = re.fullmatch(r'/audio/clips/('+ID+r')\.([a-z]+)\.wav',p)
            if match and match[2] in music.TRACKS:
                return self.audio('clips',match[1]+'.'+match[2],url.query=='download=1')
        if self.command=='DELETE':
            match = re.fullmatch(r'/api/(voices|clips)/('+ID+r')',p)
            if match: return self.json(remove(*match.groups()))
        if self.command=='POST':
            mime = self.headers.get_content_type()
            if p in ('/api/voice-blend','/api/voice-variants') and mime=='application/json':
                waves = blend_reference(json.loads(self.body(32768)))
                if waves is None: return self.json({'ok':True})
                if p=='/api/voice-blend':
                    if not waves[0]: raise Problem('Cannot play the preview.',502)
                    return self.send(200,waves[0],'audio/wav')
                boundary = uuid.uuid4().hex
                chunks = []
                for i,wav in enumerate(waves):
                    chunks.extend([(f'--{boundary}\r\nContent-Disposition: form-data; name="take"; '
                                    f'filename="{i}.wav"\r\nContent-Type: audio/wav\r\n\r\n').encode(),wav,b'\r\n'])
                chunks.append(f'--{boundary}--\r\n'.encode())
                return self.send(200,b''.join(chunks),'multipart/form-data; boundary='+boundary)
            match = re.fullmatch(r'/api/mix/(mp3|flac)',p)
            if match and mime=='audio/wav': return self.encode_mix(match[1])
            if mime=='audio/wav':
                if p=='/api/layers': return self.json(self.save_audio('layers'),201)
                if p=='/api/music/import': return self.json(self.save_audio('recording'),201)
                master = re.fullmatch(r'/api/music/master/('+ID+r')',p)
                if master: return self.json(self.save_audio('master',master[1]),201)
            if p=='/api/sfx' and mime=='application/json':
                fields=json.loads(self.body(256))
                if isinstance(fields,dict) and fields.get('action')=='delete':
                    uninstall_model('sfx',fields.get('id'))
                    return self.json(sfx.state())
                if fields=={'action':'pause'}:
                    sfx_setup.stop()
                elif isinstance(fields,dict) and fields.get('action')=='install':
                    try: sfx_setup.start(fields.get('id'))
                    except ValueError as exc: raise Problem(str(exc)) from exc
                    except RuntimeError as exc: raise Problem(str(exc),409) from exc
                else: raise Problem('Invalid input.')
                return self.json(sfx.state(),202)
            if p=='/api/music' and mime=='application/json':
                fields=json.loads(self.body(256))
                if not isinstance(fields,dict): raise Problem('Invalid input.')
                if fields.get('action')=='delete':
                    uninstall_model('music',fields.get('id'))
                    return self.json(music.state())
                if fields.get('action')=='stop':
                    music_setup.stop()
                elif fields=={'action':'unload'}:
                    if not LOCK.acquire(blocking=False): raise Problem(BUSY,409)
                    try: music.RESIDENT.stop()
                    finally: LOCK.release()
                elif fields.get('action')=='install':
                    with WRITE:
                        if CURRENT.get('playback')=='music' or any(j['playback']=='music' for j in PENDING.values()):
                            raise Problem(BUSY,409)
                        music.RESIDENT.stop()
                        try: music_setup.start(fields.get('id'))
                        except ValueError as exc: raise Problem(str(exc)) from exc
                        except RuntimeError as exc: raise Problem(str(exc),409) from exc
                else: raise Problem('Invalid input.')
                return self.json(music.state(),202)
            if p=='/api/benchmark' and mime=='application/json':
                return self.json(benchmark(json.loads(self.body(256))))
            if p=='/api/unload' and mime=='application/json':
                if json.loads(self.body(256))!={}: raise Problem('Invalid input.')
                if not LOCK.acquire(blocking=False): raise Problem(BUSY,409)
                try: RESIDENT.stop()
                finally: LOCK.release()
                return self.json(RESIDENT.status())
            if p=='/api/dialog' and mime=='application/json':
                return self.json(join_dialog(json.loads(self.body(16384))),201)
            if p=='/api/cancel' and mime=='application/json':
                cancel_job(json.loads(self.body(256)))
                return self.json({'ok':True})
            if p=='/api/transcribe':
                if mime!='application/octet-stream': raise Problem('Select a file.')
                return self.json(transcribe(self.body(MAX_AUDIO),self.headers.get('X-Whisper-Language','auto')))
            match = re.fullmatch(r'/api/voices/('+ID+r')',p)
            if p=='/api/voices' or match:
                if match and mime=='application/json':
                    fields = json.loads(self.body(32768))
                elif mime=='multipart/form-data':
                    fields = parse_form(self.headers['Content-Type'], self.body(MAX_AUDIO+32768))
                else: raise Problem('Select a file.')
                return self.json(upload(fields,match.group(1) if match else None),200 if match else 201)
            if p=='/api/pronunciations' and mime=='application/json':
                fields=json.loads(self.body(256*1024))
                with WRITE: result = speech.save_dictionary(DATA, fields)
                return self.json(result)
            if p=='/api/models' and mime=='application/json':
                fields=json.loads(self.body(256))
                if not isinstance(fields,dict): raise Problem('Invalid input.')
                if fields.get('action')=='delete':
                    uninstall_model('speech',fields.get('name'))
                    return self.json(model_state())
                if fields.get('action')=='pause':
                    with WRITE:
                        if DOWNLOAD.get('state')=='downloading': STOP_DOWNLOAD.set()
                    return self.json(model_state())
                if fields.get('action')=='download':
                    return self.json(start_download(fields.get('name')),202)
                raise Problem('Invalid input.')
            if p=='/api/jobs':
                if mime!='application/json': raise Problem('Expected JSON.')
                fields=json.loads(self.body(32768))
                if fields=={'check':'access'}:
                    return self.json({'access':'ok'})
                job_id=fields.get('id') if isinstance(fields,dict) else None
                if not isinstance(job_id,str) or not re.fullmatch(ID,job_id):
                    raise Problem('Invalid job ID.')
                result=generate(fields,job_id)
                return self.json(result,202 if result['status'] in ('running','queued') else 200)
            if p=='/api/generate':
                if mime!='application/json': raise Problem('Expected JSON.')
                return self.json(generate(json.loads(self.body(32768))),201)
        raise Problem(NOT_FOUND,404)

    def handle_request(self):
        try:
            self.connection.settimeout(45)
            self.route()
        except (Problem, mix_projects.ProjectError, speech.SpeechError) as e: self.json({'error':str(e)},e.status)
        except (BrokenPipeError,ConnectionResetError): pass
        except (ValueError,RecursionError): self.json({'error':'Invalid input.'},400)
        except sp.TimeoutExpired: self.json({'error':'Time limit reached. Try a shorter script.'},504)
        except Exception:
            logging.exception('Fehler bei der Verarbeitung')
            self.json({'error':'Local error. Check disk space and the service.'},500)

    do_GET = do_HEAD = do_POST = do_DELETE = handle_request

if __name__=='__main__':
    if not WINDOWS: resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(message)s')
    for folder in (VOICES,CLIPS): folder.mkdir(parents=True,exist_ok=True)
    with ThreadingHTTPServer(('127.0.0.1', PORT),Handler) as server:
        if '--open' in sys.argv:
            import webbrowser
            threading.Timer(0.35,webbrowser.open,args=[f'http://127.0.0.1:{PORT}/']).start()
        print(f'NeuStimme running at http://127.0.0.1:{PORT}',flush=True)
        signal.signal(signal.SIGTERM,signal.default_int_handler)
        threading.Thread(target=process_queue,daemon=True).start()
        try: server.serve_forever()
        except KeyboardInterrupt: pass
        finally:
            with WRITE:
                PENDING.clear()
                CANCEL.set()
                running_audio = CURRENT.get('playback') in ('music','sfx')
            sfx_setup.stop()
            music_setup.stop()
            if running_audio and LOCK.acquire(timeout=8): LOCK.release()
            music.RESIDENT.stop()
            RESIDENT.stop()
