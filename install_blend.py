"""Reproduce the local Windows/CUDA voice mixer without changing S2's venv."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys

REV = 'fd4b254389122332181a7c3db7f27e918eec64e3'
FILES = {
    'model.safetensors': '38fc7fc51c5e776e840414b6fd443962e9411b9654888fd7913e4da643cb857c',
    'speech_tokenizer/model.safetensors': '836b7b357f5ea43e889936a3709af68dfe3751881acefe4ecf0dbd30ba571258',
    'config.json': 'b4f01752d15a488abde3e1ab44723ae4f4b9e68a4037257b098b3737893cc1f9',
    'generation_config.json': 'f1b90b4513f3b34c62851049e2492d7b4c5940daf1276f89c82b8ef04127f3aa',
    'merges.txt': '599bab54075088774b1733fde865d5bd747cbcc7a547c5bc12610e874e26f5e3',
    'preprocessor_config.json': 'efdde1022ea9d76928bf7a9cd53139138f5ba2e466e837f08f6105ab1af1c119',
    'tokenizer_config.json': 'dc3c31c3bdaedd5016382bb3cbe07323026775ad51f5a4fb564505992ae4a670',
    'vocab.json': 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910',
    'speech_tokenizer/config.json': 'ee65bb901c876664ab8707c487157aa1a6ee57c65969b28fb5ec9dc211e68167',
    'speech_tokenizer/configuration.json': '6bc26d64eb5024b4d1dab5a52371958b429256d6c9d59787f1f5294a54e0cebd',
    'speech_tokenizer/preprocessor_config.json': 'fcb3805e597e786d4067706e602f6688524640f8d3396790e2e09b5942fcbdfb',
}


DESIGN_REV = '5ecdb67327fd37bb2e042aab12ff7391903235d3'
DESIGN_FILES = {
    **FILES,
    'model.safetensors': '391e8db219f292c515297cdceeb43e4eae67cdde35fa57e79a6a8a532fca0522',
    'config.json': 'aecd2cc4c1fe9edef1cb7ca7c401685a43879ad43f3f9e883f1c6760b61731e0',
}


def install():
    root = Path(os.environ['LOCALAPPDATA'])/'NeuStimme'/'blend'
    python = root/'env/Scripts/python.exe'
    if not python.is_file():
        subprocess.check_call(['uv','venv','--python',sys.executable,root/'env'])
    pip = ['uv','pip','install','--python',python,'--link-mode=copy']
    subprocess.check_call(pip+['torch==2.8.0+cu128','torchaudio==2.8.0+cu128',
                               '--index','https://download.pytorch.org/whl/cu128'])
    # No Gradio demo or web server is required for local inference.
    subprocess.check_call(pip+['--no-deps','qwen-tts==0.1.1'])
    subprocess.check_call(pip+['transformers==4.57.3','accelerate==1.12.0','numpy<2.4',
                               'librosa','soundfile','sox','onnxruntime','einops','soxr'])
    fetch(root,'Base',REV,FILES)
    fetch(root,'VoiceDesign',DESIGN_REV,DESIGN_FILES)


def fetch(root, variant, rev, files):
    model = root/('Qwen3-TTS-1.7B-'+rev)
    for name,expected in files.items():
        target = model/name
        target.parent.mkdir(exist_ok=True,parents=True)
        if variant=='VoiceDesign' and name=='speech_tokenizer/model.safetensors' and not target.exists():
            try: target.hardlink_to(root/('Qwen3-TTS-1.7B-'+REV)/name)
            except OSError: pass
        path = target if target.exists() else target.with_suffix(target.suffix+'.part')
        if path!=target:
            subprocess.check_call(['curl.exe','--location','--fail','--retry','3','--proto','=https',
                                   '--proto-redir','=https','--continue-at','-','--output',path,
                                   f'https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-{variant}/resolve/{rev}/{name}?download=true'])
        with path.open('rb') as f:
            if hashlib.file_digest(f,'sha256').hexdigest()!=expected:
                raise SystemExit(f'Checksum mismatch: {path}')
        if path!=target:
            path.replace(target)
    print('Voice mixer ready:',model)


if __name__=='__main__':
    install()
