"""Set up a private Python environment, build s2.cpp with MSVC, verify the model."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import venv

ROOT = Path(__file__).resolve().parent
REV = '2c33261938da1a41d713768b1b391b4d368d7d2c'
TOKENIZER = 'f24e08099d45a8adf3f52f5f0b03276e433bb9d689bb15fcbcc48ce58744588b'
MODEL = '83963e1b7cec980b41eb2163d617e2b6241bfd1564dd880e5b43fc4834807bd9'
URL = ('https://huggingface.co/rodrigomt/s2-pro-gguf/resolve/'
       'a7320690b5585b03b20ed6484b55926f3015f48d/s2-pro-q4_k_m.gguf?download=true')

def run(*args):
    sp.run(args, check=True)

def verify(path, expected):
    with open(path, 'rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != expected:
            sys.exit(f'SHA-256 mismatch: {path}. Check the file before retrying.')

def sources():
    if not Path('s2.cpp/.git').is_dir():
        if Path('s2.cpp').exists():
            sys.exit('Unexpected s2.cpp folder. Please use a clean checkout.')
        run('git', 'init', '-q', 's2.cpp')
        run('git', '-C', 's2.cpp', 'remote', 'add', 'origin', 'https://github.com/rodrigomatta/s2.cpp.git')
    git = ['git','-c','core.autocrlf=false','-C','s2.cpp']
    head = sp.run([*git,'rev-parse','--verify','HEAD'], capture_output=True, text=True)
    if head.returncode:
        run(*git,'fetch','--depth','1','origin',REV)
        run(*git,'checkout','--detach',REV)
    elif head.stdout.strip()!=REV:
        sys.exit('Unexpected s2.cpp revision. Please use a clean checkout.')
    run(*git,'submodule','update','--init','--depth','1')
    verify('s2.cpp/tokenizer.json',TOKENIZER)

def model():
    folder = Path('models')
    folder.mkdir(exist_ok=True)
    target = folder/'s2-pro-q4_k_m.gguf'
    if target.exists():
        verify(target, MODEL)
        return
    part = target.with_suffix('.gguf.part')
    if not part.exists() or part.stat().st_size < 3566165088:
        run('curl.exe','--fail','--location','--retry','4','--continue-at','-',
            '--proto','=https','--proto-redir','=https','--output',part,URL)
    verify(part, MODEL)
    part.replace(target)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--backend',choices=['auto','cpu','cuda'],default='auto')
    parser.add_argument('--skip-model',action='store_true',help='Build and test without downloading weights')
    args=parser.parse_args()
    if sys.platform!='win32' or sys.maxsize<2**32 or sys.version_info<(3,11):
        sys.exit('Requires 64-bit Windows and 64-bit Python 3.11 or newer.')
    os.chdir(ROOT)
    if not str(ROOT).isascii():
        sys.exit(r'Please extract to an ASCII path such as C:\NeuStimme.')
    for tool in ('git','cmake','curl.exe'):
        if not shutil.which(tool): sys.exit(f'{tool} is missing from PATH. See README.md.')
    cuda = args.backend=='cuda' or (args.backend=='auto' and bool(shutil.which('nvcc')))
    backend='cuda' if cuda else 'cpu'
    print('Building for',backend.upper(),flush=True)
    python=Path('.venv/Scripts/python.exe').resolve()
    if not python.is_file(): venv.create('.venv',with_pip=True)
    run(python,'-I','-m','pip','install','--only-binary=:all:','-r','requirements-windows.txt')
    sources()
    out=Path('build')/backend
    run('cmake','-S','.', '-B',out,'-G','Visual Studio 17 2022','-A','x64',
        '-DS2_CUDA='+('ON' if cuda else 'OFF'),
        *(['-DCMAKE_CUDA_ARCHITECTURES=native'] if cuda else []))
    run('cmake','--build',out,'--config','Release','--parallel','4','--target','s2','prepare-profile')
    for exe in ('s2.exe','prepare-profile.exe'):
        shutil.copy2(out/'bin'/exe,Path('build')/exe)
    run(ROOT/'build/s2.exe','--help')
    Path('build/backend.txt').write_text(backend,encoding='ascii')
    if not args.skip_model: model()

if __name__=='__main__':
    main()
