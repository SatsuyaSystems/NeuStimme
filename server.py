#!/usr/bin/env python3
"""NeuStimme – local, single-user s2.cpp frontend."""
import datetime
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
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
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
MODEL = ROOT / 'models/s2-pro-q4_k_m.gguf'
TOKENIZER = ROOT / 's2.cpp/tokenizer.json'
EMOTIONS = ('', 'angry', 'sad', 'whisper', 'laughing', 'excited', 'sigh', 'screaming')
LOCK = threading.Lock()
WRITE = threading.RLock()
CURRENT = {}
FINISHED = {}  # Only job IDs, clip IDs and safe errors. No text or audio here.
CANCEL = threading.Event()
ID = r'[0-9a-f]{32}'
NOT_FOUND = 'Eintrag nicht gefunden.'
BUSY = 'Eine Ausgabe läuft bereits. Bitte warte, bis sie fertig ist.'
MAX_AUDIO = 25 * 1024**2
os.umask(0o077)

class Problem(Exception):
    def __init__(self, message, status=400):
        self.status = status
        super().__init__(message)

def required(fields, key, limit, label):
    value = fields.get(key)
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit or '\0' in value:
        raise Problem(f'{label} muss 1 bis {limit} Zeichen lang sein.')
    value.encode('utf-8')
    return value.strip()

def gpu():
    try:
        row = sp.check_output(['nvidia-smi','-i','0','--query-gpu=name,memory.free',
                               '--format=csv,noheader,nounits'], text=True, timeout=4, stderr=sp.DEVNULL)
        name, free = row.strip().rsplit(',', 1)
        return name, int(free)
    except (OSError, ValueError, sp.SubprocessError):
        return 'CPU', None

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
        raise Problem('Unbekannte Klangeinstellung.')
    result = DEFAULTS | opts
    for key,value in result.items():
        valid = type(value) is bool if key in ('trim','dynamic') else (
            type(value) in (float,int) and BOUNDS[key][0]<=value<=BOUNDS[key][1] and
            (key not in ('top_k','pause_ms','sentence_ms') or type(value) is int))
        if not valid: raise Problem('Bitte prüfe die Klangeinstellungen.')
    return result


def ready():
    return (os.access(ENGINE, os.X_OK) and MODEL.is_file() and MODEL.stat().st_size==3566165088
            and TOKENIZER.is_file() and TOKENIZER.stat().st_size==12217872)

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
        audio.replace(folder / (key+'.wav'))
        draft.replace(folder / (key+'.json'))
    return record

def remove(kind, key):
    with WRITE:
        if kind == 'voices' and LOCK.locked():
            raise Problem(BUSY, 409)
        folder = DATA / kind
        if not (folder / (key+'.json')).is_file(): raise Problem(NOT_FOUND,404)
        for ext in ('.json', '.wav', '.s2voice'):
            (folder / (key+ext)).unlink(missing_ok=True)
    return {'ok':True}

def convert(src, dst, kind):
    result = sp.run([sys.executable, '-I', '-X', 'utf8', ROOT/'convert.py', src, dst, kind],
                    capture_output=True, encoding="utf-8", errors="replace", timeout=20)
    if result.returncode:
        reason = result.stderr.strip()
        if kind == 'voice' and reason and len(reason)<128 and '\n' not in reason:
            raise Problem(reason)
        raise Problem('Audiodatei unlesbar oder leer. Bitte erneut versuchen.', 422)
    return float(result.stdout.strip())

def parse_form(mime, body):
    # Only ordinary browser multipart/form-data with three small, known fields.
    header = Message()
    header['Content-Type'] = mime
    boundary = header.get_boundary()
    if not boundary or len(boundary)>70: raise Problem('Ungültiger Upload.')
    sep = b'--'+boundary.encode('ascii')
    parts = (b'\r\n'+body).split(b'\r\n'+sep, 5)
    if len(parts)!=5 or parts[0] or parts[-1].strip()!=b'--': raise Problem('Unvollständiger Upload.')
    fields = {}
    for part in parts[1:-1]:
        head, split, data = part.partition(b'\r\n\r\n')
        if not split or len(head)>8192: raise Problem('Ungültiger Upload.')
        line = next((h for h in head.split(b'\r\n') if h.lower().startswith(b'content-disposition:')), b'')
        msg = Message()
        msg['Content-Disposition'] = line.partition(b':')[2].strip().decode('latin1')
        name = msg.get_param('name',header='Content-Disposition')
        if name not in ('file','transcript','name') or name in fields: raise Problem('Ungültiges Feld.')
        fields[name] = data if name=='file' else data.decode('utf-8')
    return fields

def upload(fields):
    name = required(fields,'name',60,'Der Name')
    if name.casefold() in ('zufallsstimme','random voice'):
        raise Problem('Bitte wähle einen anderen Namen für die Referenz.')
    transcript = required(fields,'transcript',1200,'Die Abschrift')
    raw = fields['file']
    if not raw or len(raw)>MAX_AUDIO: raise Problem('Bitte eine Datei bis 25 MiB auswählen.')
    with tempfile.TemporaryDirectory(dir=DATA) as d:
        src, dst = Path(d)/'upload', Path(d)/'reference.wav'
        src.write_bytes(raw)
        seconds = convert(src, dst, 'voice')
        with WRITE:
            if any(row['name'].casefold()==name.casefold() for row in entries(VOICES)):
                raise Problem('Eine Stimme mit diesem Namen existiert bereits.',409)
            return save(VOICES, dst, name=name, transcript=transcript, seconds=seconds)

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
    """Split German sentences, leaving abbreviations, decimals and inline tags intact."""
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


def plans(mode, free):
    if CPU_ONLY:
        if mode not in ('auto','cpu'): raise Problem('Diese Installation unterstützt nur die CPU.')
        return [('cpu',0,'--codec-cpu')]
    full = ('cuda',36,'--codec-follow-backend')
    split_codec = ('hybrid',36,'--codec-cpu')
    mixed = ('hybrid',18,'--codec-cpu')
    cpu = ('cpu',0,'--codec-cpu')
    if mode=='cpu': return [cpu]
    if mode=='cuda': return [full]
    if mode=='hybrid': return [mixed]
    free = free or 0
    return [plan for minimum,plan in ((5350,full), (3700,split_codec), (2900,mixed), (0,cpu))
            if free>=minimum]

def check_cancelled():
    if CANCEL.is_set(): raise Problem('Ausgabe abgebrochen.',409)

def run_process(args, label, payload=None):
    env = dict(os.environ, OMP_NUM_THREADS='8')
    if not WINDOWS:
        env['LD_LIBRARY_PATH']=str(ROOT/'runtime/cuda/lib')+os.pathsep+env.get('LD_LIBRARY_PATH','')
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

def prepare(reference, temp):
    folder,key,source,transcript = reference
    with WRITE:
        check_cancelled()
        CURRENT.update(mode='profile')
    draft = temp/(key+'.part')
    result,_ = run_process([PROFILE, MODEL, source, draft],
                           'profile', transcript.encode('utf-8'))
    if result or not draft.is_file() or draft.stat().st_size<44:
        raise Problem('Das Stimmprofil konnte nicht erstellt werden. Bitte prüfe die Aufnahme und den freien Arbeitsspeicher.',502)
    draft.replace(folder/(key+'.s2voice'))

def render(text, reference, path, plan, opts):
    label, layers, codec = plan
    with WRITE:
        check_cancelled()
        CURRENT.update(mode=label)
    args = [ENGINE, '--model', MODEL, '--tokenizer', TOKENIZER, '--output', path,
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
                    prepare(reference,path.parent)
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
            prepare(reference,path.parent)
            return render(text,reference,path,plan,opts)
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
        completed=FINISHED.get(key)
        if completed is None:
            raise Problem('Auftrag nicht gefunden. Bitte prüfe den Verlauf.',404)
        if 'error' in completed: return completed
        record=CLIPS/(completed['clip']+'.json')
        if not record.is_file(): raise Problem('Die Ausgabe wurde bereits gelöscht.',410)
        return dict(id=key,status='done',result=json.loads(record.read_text(encoding='utf-8')))

def generate(fields, job_id=None):
    if not isinstance(fields,dict): raise Problem('Ungültige Eingabe.')
    opts = read_options(fields.get('settings',{}))
    text = required(fields,'text',1200,'Der Text')
    emotion, key, mode = (fields.get(k, '') for k in ('emotion','voice','mode'))
    if emotion not in EMOTIONS or mode not in ('auto','cuda','hybrid','cpu'):
        raise Problem('Bitte Emotion und Rechenmodus prüfen.')
    if not isinstance(key,str) or (key and not re.fullmatch(ID,key)): raise Problem(NOT_FOUND,404)
    parts = list(segments(text,opts))
    task_id = job_id or uuid.uuid4().hex
    with WRITE:
        # A retry after a lost HTTP response must not start a second render.
        if job_id and (job_id in FINISHED or CURRENT.get('id')==job_id):
            return job_state(job_id)
        if not LOCK.acquire(blocking=False): raise Problem(BUSY,409)
        CANCEL.clear()
        CURRENT.update(id=task_id, part=1, total=len(parts), mode=mode)
        args=(task_id,parts,opts,mode,key,emotion,text)
        if job_id:
            try:
                threading.Thread(target=background,args=args,daemon=True).start()
            except Exception:
                CURRENT.clear()
                LOCK.release()
                raise
            return dict(CURRENT,status='running')
    return run_job(*args)

def background(*args):
    try:
        run_job(*args)
    except Problem as e:
        logging.warning('Auftrag beendet (Status %d)',e.status)

def run_job(task_id,parts,opts,mode,key,emotion,text):
    outcome=dict(id=task_id,status='failed',error='Lokaler Fehler. Bitte Speicherplatz und Dienst prüfen.')
    try:
        logging.info('Ausgabe gestartet (%d Teile, %s)',len(parts),mode)
        check_cancelled()
        reference, voice_name = None, 'Zufallsstimme'
        if key:
            with WRITE:
                if not (VOICES/(key+'.json')).is_file(): raise Problem('Stimme nicht gefunden.',404)
                voice = json.loads((VOICES/(key+'.json')).read_text(encoding='utf-8'))
                reference = (VOICES, key, VOICES/(key+'.wav'), voice['transcript'])
                voice_name = voice['name']
        if not ready(): raise Problem('Modell oder Programm fehlt. Bitte install.sh ausführen.',503)
        options = plans(mode,gpu()[1])
        with tempfile.TemporaryDirectory(dir=DATA) as d:
            folder = Path(d)
            output = folder/'result.wav'
            with wave.open(str(output),'wb') as out:
                out.setparams((1,2,44100,0,'NONE','not compressed'))
                for i, (part, gap) in enumerate(parts):
                    with WRITE:
                        CURRENT.update(part=i+1)
                    tagged = f'[{emotion}] {part}' if emotion and not part.startswith(f'[{emotion}]') else part
                    raw, pcm = folder/f'{i}-float.wav', folder/f'{i}.wav'
                    while options and not render(tagged, reference, raw, options[0], opts):
                        options.pop(0)
                    if not options:
                        if mode=='cuda':
                            raise Problem('CUDA konnte die Ausgabe nicht berechnen. Wähle „Automatisch“, um bei knappem Grafikspeicher auch die CPU zu nutzen.',502)
                        raise Problem('s2.cpp konnte die Ausgabe nicht berechnen. Bitte kürzeren Text, eine andere Aufnahme oder CPU wählen.',502)
                    duration = convert(raw,pcm,'clip')
                    if reference is None and 0.35 <= duration <= 60:
                        reference = (folder,'first',pcm,part)
                    if opts['speed']!=1.0 or opts['pitch']!=0:
                        with WRITE: CURRENT.update(mode='audio')
                        adjusted=folder/f'{i}-adjusted.wav'
                        rc,_=run_process([sys.executable,'-I',ROOT/'audio_fx.py',pcm,adjusted,
                                          str(opts['speed']),str(opts['pitch'])],'audio')
                        if rc: raise Problem('Die Audiobearbeitung konnte Tempo oder Tonhöhe nicht ändern.',502)
                        pcm=adjusted
                    check_cancelled()
                    with wave.open(str(pcm),'rb') as audio:
                        if audio.getframerate()!=44100: raise Problem('Unerwartete Samplerate.',502)
                        if i: out.writeframesraw(bytes(2*round(44100*gap/1000)))
                        out.writeframesraw(audio.readframes(audio.getnframes()))
                seconds = round(out.getnframes()/44100, 3)
            with WRITE:
                check_cancelled()
                result = save(CLIPS,output,text=text,voice=voice_name,voice_id=key,emotion=emotion,mode=options[0][0],seconds=seconds,
                              settings=opts,requested_mode=mode)
                outcome=dict(id=task_id,status='done',clip=result['id'])
                CURRENT.clear()
                FINISHED[task_id]=outcome
                return result
    except Problem as e:
        outcome['error']=str(e)
        raise
    except sp.TimeoutExpired:
        outcome['error']='Zeitlimit erreicht. Bitte den Text kürzen.'
        raise Problem(outcome['error'],504)
    except Exception:
        logging.exception('Fehler bei der Spracherzeugung')
        raise Problem(outcome['error'],500)
    finally:
        with WRITE:
            FINISHED[task_id]=outcome
            while len(FINISHED)>32: FINISHED.pop(next(iter(FINISHED)))
            CURRENT.clear()
            LOCK.release()

STATIC = {
    '/': ('index.html','text/html; charset=utf-8'),
    '/style.css': ('style.css','text/css; charset=utf-8'),
    '/studio.js': ('studio.js','text/javascript; charset=utf-8'),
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
        self.json({'error':f'HTTP {code} – die Anfrage konnte nicht verarbeitet werden.'},code)

    def send(self, code, data, mime, headers=None):
        if code>=400:
            logging.warning('HTTP %s %d', self.command if self.command in ('GET','POST','DELETE','HEAD') else 'request',code)
        self.send_response(code)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('Referrer-Policy', 'same-origin')
        self.send_header('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'")
        for k,v in (headers or {}).items(): self.send_header(k,v)
        self.end_headers()
        if self.command!='HEAD': self.wfile.write(data)

    def json(self, data, code=200):
        self.send(code,json.dumps(data,ensure_ascii=False).encode(), 'application/json; charset=utf-8')

    def body(self, maximum):
        size = int(self.headers.get('Content-Length','0'))
        if size<=0 or 'Transfer-Encoding' in self.headers: raise Problem('Leere oder ungültige Anfrage.')
        if size>maximum: raise Problem('Datei oder Text ist zu groß.',413)
        body = self.rfile.read(size)
        if len(body)!=size: raise Problem('Unvollständige Anfrage.')
        return body

    def audio(self, kind, key, download):
        with WRITE:
            path = DATA / kind / (key+'.wav')
            if not path.is_file(): raise Problem(NOT_FOUND,404)
            data = path.read_bytes()
        headers = {'Accept-Ranges':'bytes'}
        if download: headers['Content-Disposition'] = f'attachment; filename="NeuStimme-{key[:10]}.wav"'
        byte_range = self.headers.get('Range')
        if byte_range:
            size = len(data)
            match = re.fullmatch(r'bytes=(\d{0,16})-(\d{0,16})',byte_range)
            first, last = match.groups() if match else ('','')
            start = int(first) if first else max(size-int(last or 0),0)
            end = min(int(last),size-1) if first and last else size-1
            if end<start:
                return self.send(416,b'','audio/wav',{'Content-Range':f'bytes */{size}'})
            headers['Content-Range']=f'bytes {start}-{end}/{size}'
            return self.send(206,data[start:end+1],'audio/wav',headers)
        self.send(200,data,'audio/wav',headers)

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
                payload=json.dumps(dict(sample,job=job), allow_nan=False)
                self.wfile.write(('data: '+payload+'\n\n').encode())
                self.wfile.flush()
                time.sleep(max(0.1,1-(time.monotonic()-begin)))
        except (OSError, ValueError):
            return

    def route(self):
        host = self.headers.get('Host')
        origin = self.headers.get('Origin')
        if host not in (f'127.0.0.1:{PORT}',f'localhost:{PORT}') or (origin and origin!='http://'+host):
            raise Problem('Nur lokale Zugriffe sind erlaubt.',403)
        if self.command not in ('GET','HEAD') and self.headers.get('X-Neustimme')!='1':
            raise Problem('Bitte die lokale Oberfläche verwenden.',403)
        url = urlsplit(self.path)
        p = url.path
        if self.command in ('GET','HEAD'):
            if p in STATIC:
                filename,mime=STATIC[p]
                return self.send(200,(ROOT/'web'/filename).read_bytes(),mime)
            if p=='/favicon.ico': return self.send(204,b'','image/x-icon')
            if p=='/api/monitor': return self.stream()
            match=re.fullmatch(r'/api/jobs/('+ID+r')',p)
            if match: return self.json(job_state(match.group(1)))
            if p=='/api/progress':
                with WRITE: job = CURRENT.copy()
                return self.json(job)
            if p=='/api/state':
                device, free = gpu()
                return self.json(dict(device=device,free_mb=free,cpu_only=CPU_ONLY,busy=LOCK.locked(),ready=ready(),
                                      voices=entries(VOICES),clips=entries(CLIPS)))
            match = re.fullmatch(r'/audio/(voices|clips)/('+ID+r')\.wav',p)
            if match: return self.audio(*match.groups(),url.query=='download=1')
        if self.command=='DELETE':
            match = re.fullmatch(r'/api/(voices|clips)/('+ID+r')',p)
            if match: return self.json(remove(*match.groups()))
        if self.command=='POST':
            mime = self.headers.get_content_type()
            if p=='/api/cancel' and mime=='application/json':
                request = json.loads(self.body(256))
                with WRITE:
                    if not CURRENT or not isinstance(request,dict) or request.get('id')!=CURRENT['id']:
                        raise Problem('Die Ausgabe ist bereits beendet.',409)
                    CANCEL.set()
                return self.json({'ok':True})
            if p=='/api/voices':
                if mime!='multipart/form-data': raise Problem('Bitte eine Datei auswählen.')
                fields = parse_form(self.headers['Content-Type'], self.body(MAX_AUDIO+32768))
                return self.json(upload(fields),201)
            if p=='/api/jobs':
                if mime!='application/json': raise Problem('JSON erwartet.')
                fields=json.loads(self.body(32768))
                if fields=={'check':'access'}:
                    return self.json({'access':'ok'})
                job_id=fields.get('id') if isinstance(fields,dict) else None
                if not isinstance(job_id,str) or not re.fullmatch(ID,job_id):
                    raise Problem('Ungültige Auftragsnummer.')
                result=generate(fields,job_id)
                return self.json(result,202 if result['status']=='running' else 200)
            if p=='/api/generate':
                if mime!='application/json': raise Problem('JSON erwartet.')
                return self.json(generate(json.loads(self.body(32768))),201)
        raise Problem(NOT_FOUND,404)

    def handle_request(self):
        try:
            self.connection.settimeout(45)
            self.route()
        except Problem as e: self.json({'error':str(e)},e.status)
        except (BrokenPipeError,ConnectionResetError): pass
        except (ValueError,RecursionError): self.json({'error':'Ungültige Eingabe.'},400)
        except sp.TimeoutExpired: self.json({'error':'Zeitlimit erreicht. Bitte den Text kürzen.'},504)
        except Exception:
            logging.exception('Fehler bei der Verarbeitung')
            self.json({'error':'Lokaler Fehler. Bitte Speicherplatz und Dienst prüfen.'},500)

    do_GET = do_HEAD = do_POST = do_DELETE = handle_request

if __name__=='__main__':
    if not WINDOWS: resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(message)s')
    for folder in (VOICES,CLIPS): folder.mkdir(parents=True,exist_ok=True)
    with ThreadingHTTPServer(('127.0.0.1', PORT),Handler) as server:
        if '--open' in sys.argv:
            import webbrowser
            threading.Timer(0.35,webbrowser.open,args=[f'http://127.0.0.1:{PORT}/']).start()
        print(f'NeuStimme läuft auf http://127.0.0.1:{PORT}',flush=True)
        try: server.serve_forever()
        except KeyboardInterrupt: pass
