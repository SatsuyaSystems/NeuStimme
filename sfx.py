"""One local Stable Audio 3 job at a time, via the pinned audio.cpp CLI."""
from array import array
from functools import lru_cache
import json
import secrets
import subprocess as sp
import time
import wave

import sfx_setup as setup

RATE = 44100
INVALID = 'Check the sound effect settings.'
FAILED = 'Sound effect generation failed. Try a shorter effect or another device.'
NO_GPU = 'No Vulkan GPU found. Update the graphics driver or choose CPU.'
# Approximate planning targets, not hard limits. Free memory is checked again after unloading S2/ACE.
TARGET_GIB = {'small-q8': 4, 'small-f16': 6, 'medium-q8': 10, 'medium-f16': 12}


class SfxError(Exception):
    pass


@lru_cache(maxsize=1)
def graphics_card():
    """Cache only hardware capacity for the catalog. Check free memory afresh for every job."""
    cards = [d for d in devices() if d['type']=='gpu' and type(d['memory'].get('total_bytes')) is int]
    if cards:
        card = max(cards,key=lambda d:d['memory']['total_bytes'])
        return dict(name=card.get('description') or 'Vulkan',total_mb=card['memory']['total_bytes']//2**20)


def state():
    result = setup.state()
    for profile in result['profiles']:
        profile['target_gib'] = TARGET_GIB[profile['id']]
    if any(p['installed'] for p in result['profiles']):
        result['gpu'] = graphics_card()
    return result


def options(fields):
    profile = fields.get('model', 'small-q8')
    if not isinstance(profile,str) or profile not in setup.PROFILES:
        raise ValueError('Unknown sound effect model.')
    raw = fields.get('settings', {})
    if fields.get('voice','') != '' or not isinstance(raw,dict) or raw.keys()-{
            'name','duration','steps','seed','device','loop'} or '|' in fields['text']:
        raise ValueError(INVALID)
    name = raw.get('name','')
    duration, steps = raw.get('duration',5), raw.get('steps',8)
    seed = raw.get('seed',secrets.randbits(31))
    device, loop = raw.get('device','auto'), raw.get('loop',False)
    if (not isinstance(name,str) or len(name)>80 or '\0' in name or type(loop) is not bool
            or type(duration) is not int or not 1<=duration<=120
            or type(steps) is not int or steps not in (4,8,16)
            or type(seed) is not int or not 0<=seed<=2147483647
            or device not in ('auto','cpu','vulkan')):
        raise ValueError(INVALID)
    name.encode('utf-8')
    return dict(name=name.strip(),duration=duration,steps=steps,seed=seed,device=device,loop=loop)


def devices():
    """Query the same runtime used for rendering. Integrated GPUs report shared RAM as VRAM."""
    try:
        raw = sp.check_output([setup.CLI,'--list-devices','--json'], cwd=setup.CLI.parent,
                              timeout=10, stderr=sp.DEVNULL, stdin=sp.DEVNULL)
        return [d for d in json.loads(raw)['devices'] if d['backend']=='vulkan'
                and d['type'] in ('gpu','igpu') and type(d['index']) is int
                and isinstance(d.get('memory'),dict) and type(d['memory'].get('free_bytes')) is int]
    except (OSError,sp.SubprocessError,KeyError,TypeError,ValueError):
        return []


def select_gpu(profile, mode, devices):
    if mode=='cpu':
        return None
    if mode=='auto':
        # Leave headroom for the decoder, desktop and other applications.
        needed = setup.PROFILES[profile]['size'] + (1500 if profile.startswith('medium') else 900)*2**20
        devices = [d for d in devices if d['type']=='gpu' and d['memory']['free_bytes']>=needed]
    if not devices and mode=='vulkan':
        raise SfxError(NO_GPU)
    return max(devices,key=lambda d:(d['type']=='gpu',d['memory']['free_bytes']),default=None)


def command(folder, profile, text, opts, gpu):
    args = [setup.CLI,'--task','gen','--family','stable_audio','--model',setup.weights(profile),
            '--model-spec-override','embedded','--backend','vulkan' if gpu else 'cpu']
    if gpu:
        args.extend(['--device',str(gpu['index'])])
        if gpu['memory']['free_bytes'] < TARGET_GIB[profile]*2**30:
            args.extend(['--session-option','stable_audio.mem_saver=true'])
    seconds = opts['duration'] + (.25 if opts['loop'] else 0)
    return [*args,'--text','TrackType: SFX. '+text,'--duration-seconds',str(seconds),
            '--num-inference-steps',str(opts['steps']),'--seed',str(opts['seed']),
            '--out-format','pcm16','--out',folder/'effect.wav']


def finish(folder, opts):
    """Blend the extra tail into the beginning so loop playback keeps its exact period."""
    path = folder/'effect.wav'
    frames = RATE*opts['duration']
    with wave.open(str(path),'rb') as audio:
        if audio.getparams()[:3] != (2,2,RATE) or not frames<=audio.getnframes()<=frames+RATE:
            raise SfxError(FAILED)
        data = audio.readframes(frames)
        if len(data)!=frames*4 or not any(data):
            raise SfxError(FAILED)
        if opts['loop']:
            tail = array('h',audio.readframes(RATE//4))
            if len(tail)<4:
                raise SfxError(FAILED)
            count = len(tail)//2
            head = array('h',data[:count*4])
            for i in range(count):
                x = i/(count-1)
                fade = x*x*(3-2*x)
                for k in (2*i,2*i+1):
                    head[k] = round(head[k]*fade+tail[k]*(1-fade))
            data = head.tobytes()+data[count*4:]
    with wave.open(str(folder/'result.wav'),'wb') as out:
        out.setparams((2,2,RATE,0,'NONE',''))
        out.writeframes(data)


def render(folder, profile, text, opts, cancel, progress):
    if not setup.installed(profile):
        raise SfxError('Install the sound effect model first.')
    progress('loading')
    gpu = select_gpu(profile,opts['device'],devices() if opts['device']!='cpu' else [])
    targets = [gpu,None] if gpu and opts['device']=='auto' else [gpu]
    for target in targets:
        if cancel.is_set():
            raise SfxError('Generation cancelled.')
        backend = 'vulkan' if target else 'cpu'
        progress(backend)
        (folder/'effect.wav').unlink(missing_ok=True)
        started = time.monotonic()
        try:
            # One process owns the whole model. Closing a job also releases all GPU memory.
            with sp.Popen(command(folder,profile,text,opts,target),cwd=folder,
                          stdin=sp.DEVNULL,stdout=sp.DEVNULL,stderr=sp.DEVNULL) as proc:
                try:
                    while proc.poll() is None:
                        if cancel.wait(.15):
                            raise SfxError('Generation cancelled.')
                        if time.monotonic()-started>1800:
                            raise SfxError(FAILED)
                finally:
                    if proc.poll() is None: proc.kill()
            if proc.returncode:
                continue
            progress('export')
            finish(folder,opts)
            return dict(device=backend, seconds=opts['duration'], bits=16)
        except (OSError,wave.Error,EOFError) as exc:
            raise SfxError(FAILED) from exc
    raise SfxError(FAILED)
