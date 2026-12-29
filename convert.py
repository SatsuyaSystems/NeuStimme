"""Decode a bounded WAV or MP3 to standard mono PCM16 using the system libsndfile."""
import ctypes as c
import os
import sys
import wave
from array import array

if sys.platform!="win32":
    import resource
    resource.setrlimit(resource.RLIMIT_AS, (384 << 20, 384 << 20))
    resource.setrlimit(resource.RLIMIT_CPU, (12, 12))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))

class Info(c.Structure):
    _fields_ = [('frames', c.c_int64), ('rate', c.c_int), ('channels', c.c_int),
                ('format', c.c_int), ('sections', c.c_int), ('seekable', c.c_int)]

if sys.platform=='win32':
    import _soundfile_data
    from pathlib import Path
    sf=c.CDLL(str(Path(_soundfile_data.__file__).parent/'libsndfile_x64.dll'))
else:
    sf = c.CDLL('libsndfile.so.1')
sf.sf_open.argtypes = [c.c_char_p, c.c_int, c.POINTER(Info)]
sf.sf_open.restype = c.c_void_p
sf.sf_readf_short.argtypes = [c.c_void_p, c.POINTER(c.c_short), c.c_int64]
sf.sf_readf_short.restype = c.c_int64
sf.sf_close.argtypes = [c.c_void_p]
sf.sf_command.argtypes = [c.c_void_p, c.c_int, c.c_void_p, c.c_int]

src, dst, kind = sys.argv[1:]
reference = kind == 'voice'
info = Info()
handle = sf.sf_open(os.fsencode(src), 0x10, c.byref(info))  # SFM_READ
if not handle:
    sys.exit('Bitte eine lesbare WAV- oder MP3-Datei auswählen.')
try:
    if info.format & 0xFFF0000 not in (0x10000, 0x130000, 0x220000, 0x230000):
        sys.exit('Bitte eine WAV- oder MP3-Datei auswählen.')
    rate, channels = info.rate, info.channels
    if not 8000 <= rate <= 192000 or not 1 <= channels <= 2:
        sys.exit('Bitte Mono oder Stereo mit 8 bis 192 kHz verwenden.')
    max_seconds = 60 if reference else 180
    limit = max_seconds * rate
    too_long = (f'Die Referenz darf höchstens {max_seconds} Sekunden lang sein.'
                if reference else 'Audio zu lang.')
    if info.frames > limit:
        sys.exit(too_long)
    sf.sf_command(handle, 0x10C0, None, 1)  # SFC_SET_CLIPPING
    # s2.cpp produces normalized IEEE float WAV. Without scaling libsndfile
    # rounds those samples directly to -1, 0 or 1 instead of PCM16 levels.
    if info.format & 0xFFFF in (6,7):
        sf.sf_command(handle, 0x1014, None, 1)  # SFC_SET_SCALE_FLOAT_INT_READ
    buf = (c.c_short * (8192 * channels))()
    total = peak = 0
    with wave.open(dst, 'wb') as out:
        out.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        while True:
            n = sf.sf_readf_short(handle, buf, 8192)
            if n <= 0:
                break
            total += n
            if total > limit:
                sys.exit(too_long)
            if channels == 1:
                samples = memoryview(buf).cast('B').cast('h')[:n]
            else:
                samples = array('h', ((buf[i]+buf[i+1])//2 for i in range(0,n*2,2)))
            peak = max(peak, max(samples), -min(samples))
            out.writeframesraw(samples)
    if reference and total < rate:
        sys.exit('Bitte mindestens eine Sekunde aufnehmen. Ideal sind 10 bis 30 Sekunden.')
    if total < rate / 10 or peak < 12:
        sys.exit('Die Aufnahme ist zu leise oder leer.')
    print(round(total / rate, 3))
finally:
    sf.sf_close(handle)
