"""Local speech recognition using whisper.cpp. Input is validated mono PCM from convert.py."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent
TOOLS = ROOT/'runtime/whisper'
MODEL = ROOT/'models/ggml-base-q5_1.bin'
MODEL_URL = ('https://huggingface.co/ggerganov/whisper.cpp/resolve/'
             '5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base-q5_1.bin')
MODEL_SHA = '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898'
WIN_URL = 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.2/whisper-bin-x64.zip'
WIN_SHA = 'b1514ebc099765e39fa37eb780b92a140a94c86bb0b3b3d98226b38825979732'
WINDOWS = os.name=='nt'

def fetch(target, url, expected):
    target.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        download=Path(tmp)/'download'
        sp.run(['curl.exe' if WINDOWS else 'curl','-q','-fsSL','--retry','2',
                '--connect-timeout','15','--max-time','120','--proto','=https',
                '--proto-redir','=https','--output',download,url],check=True)
        with download.open('rb') as f:
            if hashlib.file_digest(f,'sha256').hexdigest()!=expected:
                raise ValueError('Whisper checksum mismatch')
        download.replace(target)

def executable():
    cli=TOOLS/('whisper-cli.exe' if WINDOWS else 'whisper-cli')
    if cli.is_file(): return cli
    if not WINDOWS:
        available=shutil.which('whisper-cli')
        if not available: sys.exit('missing')
        return Path(available)
    archive=TOOLS/'windows.zip'
    fetch(archive,WIN_URL,WIN_SHA)
    with zipfile.ZipFile(archive) as z:
        for name in ['ggml-base.dll','ggml-cpu.dll','ggml.dll','whisper.dll','SDL2.dll','whisper-cli.exe']:
            tmp=TOOLS/(name+'.tmp')
            tmp.write_bytes(z.read('Release/'+name))
            tmp.replace(TOOLS/name)
    archive.unlink()
    return cli

def main(wav, language):
    if language not in ('auto','en','de'): sys.exit('language')
    try:
        cli=executable()
        if not MODEL.exists(): fetch(MODEL,MODEL_URL,MODEL_SHA)
        with MODEL.open('rb') as f:
            if hashlib.file_digest(f,'sha256').hexdigest()!=MODEL_SHA:
                sys.exit('checksum')
    except (OSError,ValueError,sp.SubprocessError,zipfile.BadZipFile,KeyError):
        sys.exit('download')
    env=os.environ.copy()
    if not WINDOWS and cli.parent==TOOLS:
        env['LD_LIBRARY_PATH']=str(TOOLS)
    out=wav.parent/'transcript'
    try:
        sp.run([cli,'-m',MODEL,'-l',language,'-t','4','-ng','-nt','-np','-otxt','-of',out,'-f',wav],
               check=True,timeout=150,env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
        text=' '.join(out.with_suffix('.txt').read_text(encoding='utf-8-sig').split())
    except (OSError,UnicodeError,sp.SubprocessError):
        sys.exit('failed')
    if not text: sys.exit('empty')
    print(text)

if __name__=='__main__':
    main(Path(sys.argv[1]),sys.argv[2])
