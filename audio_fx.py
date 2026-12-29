"""Offline time stretching and pitch shifting of 44.1 kHz mono PCM16 (SoundTouch)."""
import ctypes as c
import sys
import wave

def process(source, target, speed, pitch):
    if sys.platform=="win32":
        import imageio_ffmpeg
        import subprocess
        rate=round(44100*2**(pitch/12))
        tempo=speed*44100/rate
        # Split the tempo change into two steps within FFmpeg's supported range.
        filters=f"asetrate={rate},aresample=44100,atempo={tempo**0.5},atempo={tempo**0.5}"
        subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(),"-nostdin","-loglevel","error",
                        "-protocol_whitelist","file","-f","wav","-i",source,"-af",filters,
                        "-c:a","pcm_s16le","-ac","1","-ar","44100",target],check=True,timeout=60)
        return
    lib = c.CDLL("libSoundTouchDll.so.1")
    handle = c.c_void_p
    block = c.POINTER(c.c_int16)
    def bind(name, args, result=None):
        fn = getattr(lib,"soundtouch_"+name)
        fn.argtypes, fn.restype = args,result
        return fn
    create=bind("createInstance", [], handle)
    destroy=bind("destroyInstance",[handle])
    set_rate=bind("setSampleRate",[handle,c.c_uint])
    channels=bind("setChannels",[handle,c.c_uint])
    tempo=bind("setTempo",[handle,c.c_float])
    semitones=bind("setPitchSemiTones",[handle,c.c_float])
    put=bind("putSamples_i16",[handle,block,c.c_uint])
    get=bind("receiveSamples_i16",[handle,block,c.c_uint],c.c_uint)
    flush=bind("flush",[handle])
    st=create()
    if not st: raise RuntimeError("SoundTouch")
    try:
        with wave.open(source,'rb') as raw, wave.open(target,'wb') as out:
            if raw.getparams()[:3] != (1,2,44100): raise ValueError("PCM16 mono 44100 Hz")
            out.setparams(raw.getparams())
            set_rate(st,44100)
            channels(st,1)
            tempo(st,speed)
            semitones(st,pitch)
            buf=(c.c_int16 * 8192)()
            while True:
                data=raw.readframes(len(buf))
                if data:
                    n=len(data)//2
                    put(st,(c.c_int16*n).from_buffer_copy(data),n)
                else:
                    flush(st)
                while count:=get(st,buf,len(buf)):
                    out.writeframesraw(c.string_at(buf,count*2))
                if not data: break
            if out.getnframes()<100: raise ValueError("Audio leer")
    finally:
        destroy(st)

if __name__=="__main__":
    process(sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]))
