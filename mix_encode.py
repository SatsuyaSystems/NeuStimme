"""Encode the studio's fixed 48 kHz stereo mix with the local libsndfile."""
import ctypes as c
import os
from pathlib import Path
import struct
import sys


RATE = 48000
FRAME_BYTES = 4
MAX_BYTES = 44 + 1800 * RATE * FRAME_BYTES
# libsndfile container | subtype (FLAC PCM16, MPEG Layer III)
FORMATS = {'flac': 0x170000 | 0x0002, 'mp3': 0x230000 | 0x0082}


class Info(c.Structure):
    _fields_ = [('frames', c.c_int64), ('rate', c.c_int), ('channels', c.c_int),
                ('format', c.c_int), ('sections', c.c_int), ('seekable', c.c_int)]


def _writer(destination, info):
    if sys.platform == 'win32':
        import _soundfile_data
        lib = c.CDLL(str(Path(_soundfile_data.__file__).parent / 'libsndfile_x64.dll'))
        opener, path_type, path = lib.sf_wchar_open, c.c_wchar_p, str(destination)
    else:
        lib = c.CDLL('libsndfile.so.1')
        opener, path_type, path = lib.sf_open, c.c_char_p, os.fsencode(destination)
    opener.argtypes = [path_type, c.c_int, c.POINTER(Info)]
    opener.restype = c.c_void_p
    lib.sf_writef_short.argtypes = [c.c_void_p, c.POINTER(c.c_short), c.c_int64]
    lib.sf_writef_short.restype = c.c_int64
    lib.sf_close.argtypes = [c.c_void_p]
    handle = opener(path, 0x20, c.byref(info))  # SFM_WRITE
    if not handle:
        raise OSError('Cannot open mix encoder.')
    return lib, handle


def check_pcm(header, size, seconds, rates=(RATE,), depths=(16,)):
    """Only accept the editor's exact stereo PCM layout, with no trailing chunks."""
    for rate in rates:
        for bits in depths:
            frame = bits // 4
            data = size - 44
            if not 0 < data <= seconds * rate * frame or data % frame:
                continue
            if header == struct.pack('<4sI8sIHHIIHH4sI', b'RIFF', size - 8, b'WAVEfmt ', 16,
                                     1, 2, rate, rate * frame, frame, bits, b'data', data):
                return data / (rate * frame), bits
    raise ValueError('Invalid mix header.')


def encode(source: Path, destination: Path, format: str):
    if format not in FORMATS:
        raise ValueError('Invalid export format.')
    with source.open('rb') as audio:
        size = os.fstat(audio.fileno()).st_size
        remaining = size - 44
        if not 44 < size <= MAX_BYTES or remaining % FRAME_BYTES:
            raise ValueError('Invalid mix size.')
        # Only accept the mixer's canonical header. No user-supplied container
        # or metadata reaches the native codec.
        check_pcm(audio.read(44), size, 1800)
        info = Info(rate=RATE, channels=2, format=FORMATS[format])
        samples = (c.c_short * (2 * 16384))()
        lib, handle = _writer(destination, info)
        try:
            while remaining:
                count = min(remaining, c.sizeof(samples))
                if audio.readinto(memoryview(samples).cast('B')[:count]) != count:
                    raise ValueError('Truncated mix.')
                frames = count // FRAME_BYTES
                if lib.sf_writef_short(handle, samples, frames) != frames:
                    raise OSError('Cannot write mix.')
                remaining -= count
        finally:
            result = lib.sf_close(handle)
        if result or not destination.stat().st_size:
            raise OSError('Cannot finish mix.')


if __name__ == '__main__':
    try:
        encode(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
    except ValueError:
        sys.exit(1)
    except (OSError, ImportError, AttributeError):
        sys.exit(2)
