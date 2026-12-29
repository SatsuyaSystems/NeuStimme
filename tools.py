#!/usr/bin/env python3
"""Install project-private CUDA build components and build tools on Linux x86_64."""
import concurrent.futures, hashlib, json, os, subprocess, tempfile, zipfile
from pathlib import Path
os.umask(0o077)
ROOT = Path(__file__).resolve().parent
DEST = ROOT/'runtime'
DEST.mkdir(exist_ok=True)
os.chdir(DEST)
CUDA = 'https://developer.download.nvidia.com/compute/cuda/redist/'
def get(url, path, digest=None):
    subprocess.run(['curl', '-fsSL', '--retry', '4', '--connect-timeout', '20', '--proto', '=https', '--proto-redir', '=https', '-o', str(path), url], check=True)
    if digest:
        with open(path,'rb') as f:
            if hashlib.file_digest(f,'sha256').hexdigest() != digest:
                raise RuntimeError(f'Prüfsumme falsch für {url}')
def metadata(url):
    with tempfile.NamedTemporaryFile(dir=DEST) as f:
        get(url, f.name)
        return json.load(f)
def wheel(name, version):
    package=metadata(f'https://pypi.org/pypi/{name}/{version}/json')
    wheel=next(x for x in package['urls'] if 'manylinux' in x['filename'] and 'x86_64' in x['filename'] and 'py3-none' in x['filename'])
    assert wheel['url'].startswith('https://files.pythonhosted.org/')
    with tempfile.NamedTemporaryFile(dir=DEST) as f:
        get(wheel['url'],f.name,wheel['digests']['sha256'])
        with zipfile.ZipFile(f) as z:
            for info in z.infolist():
                if name=='ninja' and info.filename.endswith('/scripts/ninja'):
                    dst=DEST/'ninja/data/bin/ninja'
                    dst.parent.mkdir(exist_ok=True,parents=True)
                    dst.write_bytes(z.read(info))
                    dst.chmod(0o700)
                if info.filename.startswith(f'{name}/data/') or '/licenses/' in info.filename:
                    dst=Path(z.extract(info,DEST))
                    if dst.parent.name=='bin':
                        dst.chmod(0o700)
    if not (DEST/name/'data/bin'/name).is_file(): raise RuntimeError(f'{name} fehlt')
    print(name,version,flush=True)
def toolkit():
    get(CUDA+'redistrib_13.2.1.json', 'redistrib.json')
    data=json.loads(Path('redistrib.json').read_text())
    Path('cuda').mkdir(exist_ok=True)
    for name in ['cuda_nvcc','cuda_cccl','cuda_crt','libnvvm','cuda_cudart','cuda_culibos','cuda_tileiras','libcublas']:
        item=data[name]['linux-x86_64']
        print('CUDA', name, item['size'],flush=True)
        with tempfile.NamedTemporaryFile(dir=DEST) as f:
            get(CUDA+item['relative_path'],f.name,item['sha256'])
            subprocess.run(['tar','-xJf',f.name,'--strip-components=1','--no-same-owner','--exclude=libcublas*_static.a','-C','cuda'],check=True)
    if not Path('cuda/lib64').exists(): Path('cuda/lib64').symlink_to('lib')
    print('CUDA fertig',flush=True)
if __name__=='__main__':
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        tasks=[pool.submit(toolkit),pool.submit(wheel,'cmake','4.2.3'),pool.submit(wheel,'ninja','1.13.0')]
        for t in tasks:t.result()
