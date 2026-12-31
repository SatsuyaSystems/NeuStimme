#!/usr/bin/env python3
"""Install ACE's optional CPU stem separator and singing voice converter."""
import argparse
from contextlib import nullcontext
import gzip
import hashlib
import json
import os
from pathlib import Path
import sys
import urllib.request

ROOT = Path(__file__).resolve().parent
if __name__ == '__main__' and sys.flags.isolated:
    sys.path.insert(0, str(ROOT))
from music_setup import MODELS, RELEASE, RUNTIME, SUPPORTED
from model_files import remove_files

DIRECTORY = MODELS / 'audio.cpp'
SERVER = RUNTIME / 'audio.cpp' / ('audiocpp_server.exe' if os.name == 'nt' else 'audiocpp_server')
# ACE Music v0.4.3 uses the SHA-256 of the unpacked executable in each release filename.
ENGINES = {
    'linux': ('linux', '8f3d731680a0ab4ebecc6cdb9cd31f92d2e2e20b58f0d107eb399817d18009cb'),
    'win32': ('windows', '999db8b294122dbb6d3cb99374ee8eae7c5aa8f6ea40c4271fa6523ec002a7e7'),
}
# Pinned paths, checksums and recipe fields from src/tools/audiocpp/catalog.json.
CATALOG = {
    'htdemucs': dict(
        url='https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/'
            '6cfb9fb92f11caa4c99665eff95f9ed44daad818/HTDemucs-GGUF/htdemucs-q8_0.gguf',
        size=61940768, sha256='b0f532ac6e5f373aeb11fa0df73253251e133832d9c8b9942dc58f50bc5b4388',
        family='htdemucs', kind='sep', license='MIT (Meta Demucs)'),
    'soulx-svc': dict(
        url='https://huggingface.co/audio-cpp/SoulX-Singer-GGUF/resolve/'
            'ded36295f789661e590e4bf6ad49a25470cf830d/SoulX-Singer-SVC-GGUF/soulx-singer-svc-q8_0.gguf',
        size=1593903776, sha256='1ed47055d338ddaadd7951fd8e19057fb9c367725c91e21b1b3761515db39bbb',
        family='soulx_singer', kind='svc', license='Apache-2.0'),
}


def recipes(voice):
    for name in ('htdemucs', 'soulx-svc') if voice else ('htdemucs',):
        item = CATALOG[name]
        filename = item['url'].rsplit('/', 1)[-1]
        recipe = dict(backend='cpu', path=filename, family=item['family'],
                      kind=item['kind'], license=item['license'])
        yield item, DIRECTORY / filename, DIRECTORY / (name + '.json'), recipe


def tool_files(profile):
    # Voice conversion installs both tools, but each has its own weights.
    if profile not in ('stems', 'singing'):
        raise ValueError('Unknown music profile.')
    return list(recipes(profile == 'singing'))[-1]


def uninstall(profile):
    _, weights, config, recipe = tool_files(profile)
    if config.exists() and json.loads(config.read_text(encoding='utf-8')) != recipe:
        raise ValueError('Unexpected tool recipe')
    remove_files([weights, config])


def installed(voice=False):
    """Cheap status check. Only publish recipes after the download has been verified."""
    try:
        if (DIRECTORY.is_symlink() or SERVER.parent.is_symlink() or SERVER.is_symlink()
                or not SERVER.is_file() or not os.access(SERVER, os.X_OK)):
            return False
        return all(not weights.is_symlink() and weights.is_file()
                   and weights.stat().st_size == item['size'] and not config.is_symlink()
                   and json.loads(config.read_text(encoding='utf-8')) == recipe
                   for item, weights, config, recipe in recipes(voice))
    except (OSError, ValueError):
        return False


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def fetch(path, url, sha256, size=None):
    if path.is_symlink() or path.parent.is_symlink():
        raise ValueError(f'Linked file: {path}')
    if path.exists():
        if digest(path) != sha256:
            raise ValueError(f'Keeping unexpected file: {path}')
        if path == SERVER and not os.access(path, os.X_OK):
            path.chmod(0o700)
        return
    print(f'Downloading {path.name}', flush=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(path.suffix + '.part')
    part.unlink(missing_ok=True)
    try:
        with urllib.request.urlopen(url, timeout=90) as response, part.open('xb') as output:
            source = gzip.GzipFile(fileobj=response) if url.endswith('.gz') else nullcontext(response)
            with source as binary:
                while chunk := binary.read(1024**2):
                    if output.tell() + len(chunk) > (size or 512*1024**2):
                        raise ValueError(f'Unexpected download size: {path.name}')
                    output.write(chunk)
        if (size is not None and part.stat().st_size != size) or digest(part) != sha256:
            raise ValueError(f'Size or SHA-256 mismatch: {path.name}')
        if path == SERVER:
            part.chmod(0o700)
        part.replace(path)
    finally:
        part.unlink(missing_ok=True)


def install(voice=False):
    if not SUPPORTED:
        raise ValueError('The audio.cpp tools require Windows x64 or Linux x86-64.')
    target, checksum = ENGINES[sys.platform]
    fetch(SERVER, RELEASE + f'audio-cpu-{target}-x64-{checksum}.gz', checksum)
    for item, weights, config, recipe in recipes(voice):
        if config.is_symlink() or (config.exists() and json.loads(config.read_text(encoding='utf-8')) != recipe):
            raise ValueError(f'Keeping existing custom recipe: {config}')
        fetch(weights, item['url'], item['sha256'], item['size'])
        if not config.exists():
            with config.open('x', encoding='utf-8') as stream:
                json.dump(recipe, stream, indent=2)
        print(f'Verified {config.stem}', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--voice', action='store_true', help='Also install SoulX-Singer SVC.')
    install(parser.parse_args().voice)
