"""Optional, isolated ACE Music installation. Nothing downloads at server startup."""
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import signal
import subprocess as sp
import sys
import tarfile
import tempfile
import threading
import time
import zipfile

from model_files import remove_files

ROOT = Path(__file__).resolve().parent
WINDOWS = sys.platform == 'win32'
SUPPORTED = sys.platform in ('win32', 'linux') and platform.machine().lower() in ('amd64', 'x86_64')
VERSION = 'v0.4.3'
RUNTIME = ROOT/'runtime/ace'
MODELS = ROOT/'models/ace'
CLI = RUNTIME/VERSION/('acemusic.exe' if WINDOWS else 'acemusic')
LOG = ROOT/'logs/ace-setup.log'
RELEASE = f'https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/download/{VERSION}/'
# Official release archive, SHA-256 of archive and of the single executable inside.
PACKAGES = {
    'win32': ('acemusic-windows-amd64.zip',
              '3b2547638c6df93ab6d3fc51ce461adc59547f9fdfd3b10097b5ebdd902eb898',
              '84694f01b150bd47f8085820adf1911c538bbc068fd66e2251ffd7f46de9b948'),
    'linux': ('acemusic-linux-x86_64.tar.gz',
              'a6e1418626cd4335e76e587caf1b4168035a6ca1c711968938756d742653d480',
              'f836790d2a462ce64936edb2bf6c6a5035e549ab89888eecd2749db81362329b'),
}
# Approximate GB of weights on a fresh install (upper bound for Auto), excluding Python.
PROFILES = {
    'flash': dict(name='ACE Music V1 Flash · Auto', args=['--model', 'flash'], max_duration=600, gb=10.6),
    **{f'flash-{precision}': dict(name=f'ACE Music V1 Flash · {precision.upper()}',
        args=['--model', 'flash', '--precision', precision], max_duration=600, gb=gb)
       for precision, gb in [('int4', 8.6), ('int8', 9.3), ('bf16', 10.6)]},
    'step-turbo': dict(name='ACE-Step 1.5 Turbo · 0.6B', max_duration=600, gb=7.7,
                       args=['--model', 'ace-step-1.5', '--step-lm', '0.6B', '--step-dit', 'turbo']),
    'yue2': dict(name='YuE2', args=['--model', 'yue2'], max_duration=360, gb=7.8),
}
TOOLS = ('stems', 'singing')
_LOCK = threading.Lock()
_STOP = threading.Event()
_STATUS = {}
_worker = None


def environment():
    # Keep standalone ACE's settings, service address and interpreter separate.
    env = {k: v for k, v in os.environ.items() if not k.startswith('ACEMUSIC_') and
           k not in ('ACE_API_KEY', 'PYTHONPATH', 'PYTHONHOME', 'VIRTUAL_ENV', 'CONDA_PREFIX')}
    env.update(XDG_CONFIG_HOME=str(RUNTIME/'config'), ACEMUSIC_RUNTIME_DIR=str(RUNTIME/'python'),
               ACEMUSIC_DOWNLOAD_SOURCE='official', VLLM_NO_USAGE_STATS='1', HF_HUB_DISABLE_TELEMETRY='1')
    return env


def _install_environment():
    env = environment()
    # uv otherwise starts dozens of large CUDA downloads at once. Allow slow
    # connections as well as slow reads, while honoring explicit user settings.
    env.setdefault('UV_CONCURRENT_DOWNLOADS', '2')
    env.setdefault('UV_HTTP_CONNECT_TIMEOUT', '60')
    env.setdefault('UV_HTTP_TIMEOUT', '300')
    env.setdefault('UV_HTTP_RETRIES', '5')
    return env


def installed(profile):
    if not isinstance(profile, str) or profile not in PROFILES:
        return False
    if not CLI.is_file() or CLI.is_symlink() or not os.access(CLI, os.X_OK):
        return False
    try:
        info = json.loads((CLI.parent/f'{profile}.json').read_text(encoding='utf-8'))
        return (Path(info['python']).is_file() and bool(info['weights']) and
                all((MODELS/name).stat().st_size == size for name, size in info['weights'].items()))
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return False


def state():
    with _LOCK:
        profiles = [dict(id=key, name=p['name'], max_duration=p['max_duration'],
                         gb=p['gb'], installed=installed(key)) for key, p in PROFILES.items()]
        return dict(profiles=profiles, setup=_STATUS.copy() or None, supported=SUPPORTED)


def terminate_tree(proc):
    """Terminate a subprocess started with start_new_session=True on POSIX."""
    if proc.poll() is not None:
        return
    try:
        if WINDOWS:
            sp.run(['taskkill.exe', '/PID', str(proc.pid), '/T', '/F'], timeout=5,
                   check=True, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
        else:
            os.killpg(proc.pid, signal.SIGKILL)
    except (OSError, sp.SubprocessError):
        proc.kill()
    proc.wait()


def _run(args, log, report=False):
    if _STOP.is_set():
        raise InterruptedError()
    with sp.Popen(args, cwd=ROOT, stdin=sp.DEVNULL, stdout=sp.PIPE if report else log,
                  stderr=log, env=_install_environment(), start_new_session=not WINDOWS) as proc:
        while True:
            try:
                output, _ = proc.communicate(timeout=0.25)
                break
            except sp.TimeoutExpired:
                if _STOP.is_set():
                    terminate_tree(proc)
                    raise InterruptedError()
        if proc.returncode:
            raise sp.CalledProcessError(proc.returncode, args)
        if report:
            return json.loads(output)


def _ensure_cli(log):
    asset, checksum, binary_hash = PACKAGES[sys.platform]
    if CLI.is_symlink():
        raise ValueError('Linked executable')
    if os.access(CLI, os.X_OK) and hashlib.sha256(CLI.read_bytes()).hexdigest() == binary_hash:
        return
    CLI.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=CLI.parent) as tmp:
        archive = Path(tmp)/asset
        _run(['curl.exe' if WINDOWS else 'curl', '-q', '-fsSL', '--retry', '2',
              '--connect-timeout', '15', '--max-time', '180', '--proto', '=https',
              '--proto-redir', '=https', '--output', archive, RELEASE+asset], log)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != checksum:
            raise ValueError('Archive checksum mismatch')
        if WINDOWS:
            with zipfile.ZipFile(archive) as package:
                data = package.read(CLI.name)
        else:
            with tarfile.open(archive, 'r:gz') as package:
                data = package.extractfile(CLI.name).read()
        if hashlib.sha256(data).hexdigest() != binary_hash:
            raise ValueError('Executable checksum mismatch')
        binary = Path(tmp)/CLI.name
        binary.write_bytes(data)
        binary.chmod(0o700)
        binary.replace(CLI)


def _weights(profile, lm=None):
    if profile.startswith('flash'):
        if not isinstance(lm, str) or not re.fullmatch(r'lm(?:-[a-z0-9_]+)*', lm):
            raise ValueError('Unknown Flash precision')
        return [f'{lm}/model.safetensors', 'dit/weights.safetensors', 'decoder/weights.safetensors']
    if profile == 'step-turbo':
        return ['step15/acestep-5Hz-lm-0.6B/model.safetensors', 'step15/acestep-v15-turbo/model.safetensors',
                'step15/Qwen3-Embedding-0.6B/model.safetensors', 'step15/vae/diffusion_pytorch_model.safetensors']
    if profile == 'yue2':
        return ['yue2/model.safetensors', 'yue2/vae/model.safetensors']
    raise ValueError('Unknown music profile.')


def _profile_weights(profile):
    # The Auto profile can have the same LM as an explicit precision.
    marker = CLI.parent/f'{profile}.json'
    if not marker.is_file():
        return set()
    recorded = json.loads(marker.read_text(encoding='utf-8'))['weights']
    lm = next((name.split('/')[0] for name in recorded if name.startswith('lm')), None)
    files = set(_weights(profile, lm))
    if files != set(recorded):
        raise ValueError('Unexpected model manifest')
    return files


def uninstall(profile):
    with _LOCK:
        if _STATUS.get('status') == 'installing':
            raise RuntimeError('Music setup is already running.')
        if profile in TOOLS:
            import music_tools
            music_tools.uninstall(profile)
        else:
            files = _profile_weights(profile)
            if profile.startswith('flash'):
                for other in PROFILES:
                    if other != profile and other.startswith('flash'):
                        files -= _profile_weights(other)
            paths = [MODELS/name for name in files]
            # Keep custom files and the common runtime. Remove only companion
            # files in the individual model folders whose weights are going away.
            for weight in paths.copy():
                folder = weight.parent
                if folder.name.startswith('lm'):
                    paths.extend([folder/'loop/weights.safetensors', folder/'loop/config.json'])
                if folder.name == 'dit':
                    paths.extend(folder/'tokenizer'/name for name in
                                 ('vocab.json','merges.txt','tokenizer.json','tokenizer_config.json'))
                paths.extend(folder/name for name in (
                    'config.json','vocab.json','merges.txt','tokenizer.json','tokenizer_config.json',
                    'special_tokens_map.json','added_tokens.json','chat_template.jinja',
                    'preprocessor_config.json','processor_config.json','silence_latent.pt'))
            remove_files([*paths, CLI.parent/f'{profile}.json'])
        if _STATUS.get('id') == profile:
            _STATUS.clear()


def _prepare(profile, log):
    if profile in TOOLS:
        _run([sys.executable, '-I', ROOT/'music_tools.py'] + (['--voice'] if profile == 'singing' else []), log)
        return
    _ensure_cli(log)
    plan = _run([CLI, 'hardware', '--json'], log, report=True).get('recommended') or {}
    if not plan.get('supported') or (WINDOWS and plan['runtime'] == 'rocm'):
        raise RuntimeError('No compatible GPU found for ACE Music. Check your graphics driver.')
    MODELS.mkdir(parents=True, exist_ok=True)
    args = [*PROFILES[profile]['args'], '--models', MODELS, '--json']
    with _LOCK:
        _STATUS['stage'] = 'runtime' if profile.startswith('flash') else 'models'
    report = _run([CLI, 'setup', *args], log, report=True)
    # In 0.4.3 setup includes the weights for Step and YuE2, only the runtime for Flash.
    if profile.startswith('flash'):
        with _LOCK:
            _STATUS['stage'] = 'weights'
        download = _run([CLI, 'download', *args, '--source', 'huggingface'], log, report=True)
        lm = download['folders'][0]
        wanted = {'flash-int4': 'lm-int4', 'flash-int8': 'lm-int8', 'flash-bf16': 'lm'}
        if profile in wanted and lm != wanted[profile]:
            raise ValueError('Requested precision was not available')
    files = _weights(profile, lm if profile.startswith('flash') else None)
    # Record only verified installations, and notice a removed runtime or truncated weights.
    weights = {name: (MODELS/name).stat().st_size for name in files}
    if not Path(report['python']).is_file() or not all(weights.values()):
        raise ValueError('Incomplete installation')
    marker = CLI.parent/f'{profile}.json'
    part = marker.with_suffix('.tmp')
    part.write_text(json.dumps(dict(python=report['python'], weights=weights)), encoding='utf-8')
    part.replace(marker)


def _setup_error(stage):
    # Give a useful hint without returning log lines containing local paths or URLs.
    try:
        with LOG.open('rb') as log:
            log.seek(max(0, log.seek(0, os.SEEK_END) - 8192))
            tail = log.read().lower()
    except OSError:
        tail = b''
    if b'timed out' in tail or b'timeout' in tail:
        return 'Download timed out. Check your connection and click Install again to reuse cached files.'
    if b'no space left' in tail or b'not enough space' in tail:
        return 'Not enough disk space for the music model and its runtime.'
    if stage == 'cli':
        return 'ACE Music download or checksum verification failed.'
    return 'Music setup failed. See logs/ace-setup.log.'


def _install(profile):
    error = None
    try:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        with LOG.open('wb') as log:
            try:
                _prepare(profile, log)
            except Exception as exc:
                log.write(str(exc).encode('utf-8', 'replace'))
                raise
    except RuntimeError as exc:
        error = str(exc)
    except Exception:
        error = _setup_error(_STATUS['stage'])
    finally:
        with _LOCK:
            if error and not _STOP.is_set():
                _STATUS.update(status='error', error=error)
            else:
                _STATUS.clear()


def start(profile):
    global _worker
    if not isinstance(profile, str) or (profile not in PROFILES and profile not in TOOLS):
        raise ValueError('Unknown music profile.')
    if not SUPPORTED:
        raise RuntimeError('Music setup requires Windows x64 or Linux x86-64.')
    with _LOCK:
        if _STATUS.get('status') == 'installing':
            raise RuntimeError('Music setup is already running.')
        _STOP.clear()
        _STATUS.clear()
        _STATUS.update(id=profile, status='installing', stage='models' if profile in TOOLS else 'cli', started=time.time())
        _worker = threading.Thread(target=_install, args=(profile,), daemon=True)
        _worker.start()


def stop():
    with _LOCK:
        _STOP.set()
        worker = _worker
    if worker:
        worker.join(timeout=7)
