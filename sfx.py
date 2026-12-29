"""One local Stable Audio 3 job at a time, via the pinned audio.cpp CLI."""
from array import array
from functools import lru_cache
import json
import secrets
import signal
import subprocess as sp
import time
from typing import NamedTuple
import wave

import sfx_setup as setup

RATE = 44100
INVALID = 'Check the sound effect settings.'
FAILED = 'Sound effect generation failed. Try a shorter effect or another device.'
NO_GPU = 'No Vulkan GPU found. Update the graphics driver or choose CPU.'


class VramBudget(NamedTuple):
    target_gib: int       # Approximate card size for recommendations.
    min_free_mib: int     # Free memory required at job start in auto mode.
    saver_below_gib: int  # Release intermediate buffers below this amount of free memory.


# Measured additional peaks on an 8 GiB RTX 5070 Laptop were about 1.3, 1.9, 3.2 and
# 5.2 GiB. Keep headroom above those peaks and preserve the tested memory saver settings.
VRAM = {
    'small-q8':   VramBudget(3, 2048, 4),
    'small-f16':  VramBudget(4, 2560, 6),
    'medium-q8':  VramBudget(6, 4096, 10),
    'medium-f16': VramBudget(8, 5888, 12),
}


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
        budget = VRAM[profile['id']]
        profile.update(target_gib=budget.target_gib, min_free_mib=budget.min_free_mib)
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
        # audio.cpp loads the model in stages. GGUF file size overestimates peak VRAM.
        needed = VRAM[profile].min_free_mib*2**20
        devices = [d for d in devices if d['type']=='gpu' and d['memory']['free_bytes']>=needed]
    if not devices and mode=='vulkan':
        raise SfxError(NO_GPU)
    return max(devices,key=lambda d:(d['type']=='gpu',d['memory']['free_bytes']),default=None)


def command(folder, profile, text, opts, gpu):
    args = [setup.CLI,'--task','gen','--family','stable_audio','--model',setup.weights(profile),
            '--model-spec-override','embedded','--backend','vulkan' if gpu else 'cpu']
    if gpu:
        args.extend(['--device',str(gpu['index'])])
        # With timing enabled the Vulkan renderer exited cleanly after long Medium F16
        # renders on the RTX 5070. Keep stdout discarded so no job data is logged.
        if profile=='medium-f16':
            args.append('--log')
        if gpu['memory']['free_bytes'] < VRAM[profile].saver_below_gib*2**30:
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


def _access_violation(code):
    # POSIX SIGSEGV or Windows STATUS_ACCESS_VIOLATION, signed or unsigned.
    return code == -signal.SIGSEGV or (code & 0xffffffff) == 0xc0000005


def render(folder, profile, text, opts, cancel, progress):
    if not setup.installed(profile):
        raise SfxError('Install the sound effect model first.')
    progress('loading')
    mode = opts['device']
    target = select_gpu(profile,mode,devices() if mode!='cpu' else [])
    retried = False
    while True:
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
                if not target or mode!='auto':
                    raise SfxError(FAILED)
                # A driver crash can be transient. Retry in a fresh process only once,
                # with a new memory check. Ordinary Vulkan errors go straight to CPU.
                if not retried and _access_violation(proc.returncode) and not cancel.is_set():
                    retried = True
                    target = select_gpu(profile,mode,devices())
                else:
                    target = None
                continue
            progress('export')
            finish(folder,opts)
            return dict(device=backend, seconds=opts['duration'], bits=16)
        except (OSError,wave.Error,EOFError) as exc:
            raise SfxError(FAILED) from exc
