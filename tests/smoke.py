"""Start the real server with an isolated data folder. Optional full CPU/CUDA synthesis."""
import io
import json
import math
import os
from pathlib import Path
import struct
import subprocess as sp
import sys
import tempfile
import time
import urllib.request as web
import uuid
import wave

ROOT=Path(__file__).resolve().parents[1]
os.chdir(ROOT)
port=os.environ.get('TEST_PORT','17868')
url='http://127.0.0.1:'+port
client=web.build_opener(web.ProxyHandler({}))
def request(route,body=None):
    req=web.Request(url+route,data=None if body is None else json.dumps(body).encode(),
        headers={'Origin':url,'X-Neustimme':'1','Content-Type':'application/json'})
    return client.open(req,timeout=10)
def api(path,payload=None):
    with request(path,payload) as res: return json.load(res)

with tempfile.TemporaryDirectory() as folder:
    tmp=Path(folder)
    tone=tmp/'tone.wav'
    with wave.open(str(tone),'wb') as w:
        w.setparams((1,2,44100,0,'NONE',''))
        w.writeframes(b''.join(struct.pack('<h',int(20000*math.sin(2*math.pi*400*i/44100))) for i in range(88200)))
    shifted=tmp/'shifted.wav'
    sp.run([sys.executable,'-I','audio_fx.py',tone,shifted,'1.2','3.5'],check=True)
    with wave.open(str(shifted)) as w:
        duration=w.getnframes()/w.getframerate()
        assert 1.5<duration<1.8
        pcm=memoryview(w.readframes(w.getnframes())).cast('h')
        hz=sum(x<0<=y for x,y in zip(pcm,pcm[1:]))/duration
        assert 465<hz<515, hz
    env=dict(os.environ,NEUSTIMME_DATA=folder,NEUSTIMME_PORT=port)
    if os.name!='nt':
        env['LD_LIBRARY_PATH']=str(ROOT/'runtime/cuda/lib')+os.pathsep+env.get('LD_LIBRARY_PATH','')
    proc=sp.Popen([sys.executable,'-I','-X','utf8','server.py'],env=env,stdout=sp.PIPE)
    try:
        assert 'http://' in proc.stdout.readline().decode('utf-8')
        sp.run([sys.executable,'-X','utf8','tests/api.py',url],check=True)
        assert api('/api/jobs',{'check':'access'})=={'access':'ok'}
        with request('/api/monitor') as stream:
            sample=json.loads(stream.readline()[6:])
            assert sample['ram_used']>0 and 0<=sample['cpu']<=100
        if '--synthesize' in sys.argv:
            chosen='Q5_K_M' if '--test-download' in sys.argv else 'Q4_K_M'
            if '--test-download' in sys.argv:
                info=api('/api/models',dict(action='download',name=chosen))
                for _ in range(900):
                    if info['download'].get('state') not in ('downloading','verifying'): break
                    time.sleep(1)
                    info=api('/api/models')
                assert any(m['name']==chosen and m['installed'] for m in info['models']),info
            assert api('/api/state')['ready']
            key=uuid.uuid4().hex
            draft=api('/api/pronunciations')
            draft['entries']=[dict(word='CPU',say='See Pee You')]
            saved=api('/api/pronunciations',draft)
            assert api('/api/pronunciations')==saved
            text='Good morning! Hello CPU!'
            moods=[dict(start=text.index('Hello'),end=len(text),emotion='excited')]
            payload=dict(id=key,model=chosen,text=text,voice='',mode='auto',emotion='',
                         emotion_ranges=moods,settings={'pitch':0.5})
            job=api('/api/jobs',payload)
            assert job['id']==key and job['total']==2,job
            assert api('/api/jobs',payload)['id']==key
            for _ in range(1200):
                result=api('/api/jobs/'+key)
                if result['status']!='running': break
                time.sleep(1)
            assert result['status']=='done',result
            assert result['result']['model']==chosen
            assert result['result']['text']==text and result['result']['emotion_ranges']==moods
            assert len(api('/api/state')['clips'])==1
            wav=request(result['result']['url']).read()
            with wave.open(io.BytesIO(wav)) as w:
                assert w.getparams()[:3]==(1,2,44100) and w.getnframes()>4410
            print('Synthesis OK',chosen,result['result']['mode'],result['result']['seconds'],flush=True)
            helper=Path('build')/('prepare-profile.exe' if os.name=='nt' else 'prepare-profile')
            sp.run([helper,'models/s2-pro-'+chosen.lower()+'.gguf',tone,tmp/'test.s2voice'],
                   input=b'Test',env=env,check=True,timeout=300)
            assert (tmp/'test.s2voice').stat().st_size>44
    finally:
        proc.terminate()
        proc.wait(timeout=10)
print('All checks passed')
