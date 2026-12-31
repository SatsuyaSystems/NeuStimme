"""Install audio.cpp and Stable Audio 3 effects weights on demand, independently of ACE."""
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import sys
import tarfile
import tempfile
import threading
import urllib.request
import zipfile

from model_files import remove_files

ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT/'runtime/sfx'
MODELS = ROOT/'models/sfx'
VERSION = 'v0.9.10-preview'
WINDOWS = sys.platform == 'win32'
SUPPORTED = sys.platform in ('win32','linux') and platform.machine().lower() in ('amd64','x86_64')
CLI = RUNTIME/VERSION/('audiocpp_cli.exe' if WINDOWS else 'audiocpp_cli')
# The portable Vulkan builds also ship CPU backends for several generations of x86 CPUs.
RELEASE = f'https://github.com/0xShug0/audio.cpp/releases/download/{VERSION}/audio-{VERSION}-bin-'
PACKAGES = {
    'linux': ('ubuntu-x64-vulkan-portable.tar.gz', 97058937,
              '7e402e38c77d9e361ee943096594130ee3ba2df7c296fe209e4dde00952ed703'),
    'win32': ('windows-x64-vulkan-portable.zip', 60376256,
              '3a80ed863d0e1fd348e27234ee64f9846135f12c135acd8e770a66658374e5b2')
}
BASE = 'https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/b0cc520b36ebcf0434a97184224a670677379895/'
PROFILES = {
    'small-q8': dict(name='Small SFX · Q8', size=1683576512,
                     path='Stable-Audio-3-Small-SFX-GGUF/stable-audio-3-small-sfx-q8_0.gguf',
                     sha256='bfe435d2c5841868a7025433929ee250e51e491be369a279f341221539c71841'),
    'small-f16': dict(name='Small SFX · F16', size=2358472992,
                      path='Stable-Audio-3-Small-SFX-GGUF/stable-audio-3-small-sfx-f16.gguf',
                      sha256='0ecda5dbf3b4107eb63678535b387e6e53289b622db2164f17ff13f9d0eb19a9'),
    'medium-q8': dict(name='Medium · Q8', size=3582601408,
                      path='Stable-Audio-3-Medium-GGUF/stable-audio-3-medium-q8_0.gguf',
                      sha256='d239eba564bd049b6fc0b103ee51cf179dc1a836ac7904c0d50088c6d45018a3'),
    'medium-f16': dict(name='Medium · F16', size=5834365856,
                       path='Stable-Audio-3-Medium-GGUF/stable-audio-3-medium-f16.gguf',
                       sha256='539df1f5794242c01152894f00e3454182f8974e07952f72417786c08ff33dcc')
}
CONFLICT = 'Unexpected files in the sound effects folder. Check models/sfx and runtime/sfx.'
INVALID = 'Sound effect download failed verification. Try again.'
FAILED = 'Download failed. Resume to try again.'
_LOCK = threading.Lock()
_STOP = threading.Event()
_STATUS = {}
_worker = None


def weights(profile):
    return MODELS/Path(PROFILES[profile]['path']).name


def _linked(path):
    return path.is_symlink() or (hasattr(path, 'is_junction') and path.is_junction())


def _inventory(folder):
    # Detect missing or changed backend libraries without rehashing on each UI refresh.
    files = []
    for path in folder.iterdir():
        if path.name!='runtime.json':
            meta = path.lstat()
            if not stat.S_ISREG(meta.st_mode) or _linked(path):
                raise ValueError(CONFLICT)
            files.append((path.name, meta.st_size, meta.st_mtime_ns))
    return json.dumps([PACKAGES[sys.platform][2], sorted(files)])


def _ready():
    folder = CLI.parent
    marker = folder/'runtime.json'
    try:
        return (SUPPORTED and os.access(CLI, os.X_OK) and not _linked(CLI) and
                not any(_linked(p) for p in (RUNTIME.parent, RUNTIME, folder, marker)) and
                marker.is_file() and marker.stat().st_size<16384 and
                marker.read_text(encoding='ascii') == _inventory(folder))
    except (OSError, ValueError):
        return False


def _verified(profile):
    path = weights(profile)
    marker = MODELS/(profile+'.verified')
    try:
        return (path.is_file() and not any(_linked(p) for p in (MODELS.parent, MODELS, path, marker)) and
                path.stat().st_size == PROFILES[profile]['size'] and marker.is_file() and
                marker.stat().st_size<128 and
                marker.read_text(encoding='ascii') == _stamp(path, PROFILES[profile]['sha256']))
    except (OSError, ValueError):
        return False


def _stamp(path, checksum):
    return f'{checksum} {path.stat().st_mtime_ns}'


def installed(profile):
    return isinstance(profile,str) and profile in PROFILES and _ready() and _verified(profile)


def state():
    with _LOCK:
        current = _STATUS.copy() or None
    ready = _ready()
    profiles = [dict(id=key, name=p['name'], size=p['size'], installed=ready and _verified(key))
                for key,p in PROFILES.items()]
    return dict(supported=SUPPORTED, profiles=profiles, setup=current)


def _update(**values):
    with _LOCK:
        _STATUS.update(values)


def _check_pause():
    if _STOP.is_set():
        raise InterruptedError()


def _verify(path, size, checksum):
    _update(stage='verify', bytes=0, total=size)
    if not path.is_file() or path.stat().st_size!=size:
        return False
    digest = hashlib.sha256()
    with path.open('rb') as src:
        while chunk := src.read(1024**2):
            _check_pause()
            digest.update(chunk)
            _update(bytes=src.tell())
        return src.tell()==size and digest.hexdigest()==checksum


def _fetch(part, url, size, checksum, stage):
    if _linked(part) or (part.exists() and (not part.is_file() or part.stat().st_nlink!=1)):
        raise ValueError(CONFLICT)
    offset = part.stat().st_size if part.exists() else 0
    if offset > size:
        raise ValueError(CONFLICT)
    _update(stage=stage, bytes=offset, total=size)
    if shutil.disk_usage(part.parent).free < size-offset+256*1024**2:
        raise ValueError('Not enough disk space.')
    _check_pause()
    if offset < size:
        req = urllib.request.Request(url)
        if offset:
            req.add_header('Range', f'bytes={offset}-')
        with urllib.request.urlopen(req, timeout=30) as reply:
            _check_pause()
            if reply.status==200:
                offset = 0  # Range ignored – never append a whole second copy.
            elif reply.status!=206 or reply.headers.get('Content-Range')!=f'bytes {offset}-{size-1}/{size}':
                raise OSError()
            if int(reply.headers.get('Content-Length', size-offset))!=size-offset:
                raise OSError()
            with part.open('ab' if offset else 'wb') as out:
                while out.tell()<size:
                    _check_pause()
                    chunk = reply.read1(min(1024**2, size-out.tell()))
                    if not chunk:
                        raise OSError()
                    out.write(chunk)
                    _update(bytes=out.tell())
    if not _verify(part,size,checksum):
        part.unlink()
        raise ValueError(INVALID)


def _extract(archive, target):
    """Only copy flat regular files used by the CLI, including its CPU and GPU plugins."""
    target.mkdir(exist_ok=True)
    windows = archive.suffix=='.zip' or archive.name.endswith('.zip.part')
    if windows:
        bundle = zipfile.ZipFile(archive)
        files = ((x.filename, x) for x in bundle.infolist()
                 if not x.is_dir() and not stat.S_ISLNK(x.external_attr>>16))
        pattern = r'audiocpp_cli\.exe|(?:ggml[-\w]*|msvcp140\w*|v(?:comp|cruntime)140\w*)\.dll'
    else:
        bundle = tarfile.open(archive, 'r:gz')
        files = ((x.name.removeprefix('./'),x) for x in bundle if x.isfile())
        pattern = r'audiocpp_cli|libggml[-\w]*\.so(?:\.0)?'
    with bundle:
        for name, info in files:
            if name!='LICENSE' and not re.fullmatch(pattern, name):
                continue
            _check_pause()
            source = bundle.open(info) if windows else bundle.extractfile(info)
            with source, (target/name).open('xb') as output:
                shutil.copyfileobj(source,output,1024**2)
    exe = target/('audiocpp_cli.exe' if windows else 'audiocpp_cli')
    exe.chmod(0o700)
    (target/'runtime.json').write_text(_inventory(target), encoding='ascii')


def _install(profile):
    for folder in (RUNTIME, MODELS):
        if _linked(folder.parent) or _linked(folder):
            raise ValueError(CONFLICT)
        folder.mkdir(parents=True,exist_ok=True)
    if not _ready():
        if _linked(CLI.parent) or CLI.parent.exists():
            raise ValueError(CONFLICT)
        asset,size,checksum = PACKAGES[sys.platform]
        part = RUNTIME/('windows.zip.part' if WINDOWS else 'linux.tar.gz.part')
        _fetch(part, RELEASE+asset, size, checksum, 'runtime')
        with tempfile.TemporaryDirectory(dir=RUNTIME) as tmp:
            stage = Path(tmp)/'bin'
            _extract(part,stage)
            stage.rename(CLI.parent)
        part.unlink()
    _check_pause()
    info = PROFILES[profile]
    path = weights(profile)
    marker = MODELS/(profile+'.verified')
    if _linked(path) or _linked(marker) or (marker.exists() and (
        not marker.is_file() or marker.stat().st_nlink!=1 or marker.stat().st_size>128 or
        not marker.read_bytes().startswith(info['sha256'].encode('ascii')+b' ')
    )):
        raise ValueError(CONFLICT)
    if not path.exists():
        part = path.with_suffix('.gguf.part')
        _fetch(part, BASE+info['path'], info['size'], info['sha256'], 'model')
        if path.exists() or _linked(path):
            raise ValueError(CONFLICT)
        part.rename(path)
    elif not _verify(path,info['size'],info['sha256']):
        raise ValueError(CONFLICT)
    with tempfile.TemporaryDirectory(dir=MODELS) as tmp:
        draft = Path(tmp)/marker.name
        draft.write_text(_stamp(path,info['sha256']),encoding='ascii')
        draft.replace(marker)


def _run(profile):
    try:
        _install(profile)
    except InterruptedError:
        _update(status='paused')
    except Exception as exc:
        known = (CONFLICT, INVALID, 'Not enough disk space.')
        if _STOP.is_set():
            _update(status='paused')
        else:
            _update(status='error', error=str(exc) if str(exc) in known else FAILED)
    else:
        with _LOCK:
            _STATUS.clear()


def start(profile):
    global _worker
    if not isinstance(profile,str) or profile not in PROFILES:
        raise ValueError('Unknown sound effect model.')
    if not SUPPORTED:
        raise RuntimeError('Sound effects require Windows x64 or Linux x86-64.')
    with _LOCK:
        if _STATUS.get('status')=='installing':
            raise RuntimeError('A download is already running.')
        _STOP.clear()
        _STATUS.clear()
        _STATUS.update(id=profile, status='installing', stage='runtime', bytes=0, total=0)
        _worker = threading.Thread(target=_run, args=(profile,), daemon=True)
        _worker.start()


def uninstall(profile):
    with _LOCK:
        if _STATUS.get('status') == 'installing':
            raise RuntimeError('A download is already running.')
        remove_files([weights(profile), MODELS/(profile+'.verified')])
        if _STATUS.get('id') == profile:
            _STATUS.clear()


def stop():
    with _LOCK:
        _STOP.set()
