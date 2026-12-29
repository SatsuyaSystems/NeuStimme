"""Optional local benchmark using already installed Flash Auto weights and disposable audio."""
import argparse
from pathlib import Path
import sys
import tempfile
import threading
import time
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import music

CAPTION = 'An original short instrumental sound check with soft piano and light percussion, no vocals'


def measure(mode, duration, run):
    opts = music.options(dict(text=CAPTION, settings=dict(duration=duration, seed=178, performance=mode)))
    with tempfile.TemporaryDirectory() as name:
        folder = Path(name)
        print(f'{mode} #{run}, {opts["depth"]} Flash passes, {duration}s, staged', flush=True)
        started = time.monotonic()
        music.render(folder, 'flash', CAPTION, opts, None, threading.Event(), lambda *args: None)
        elapsed = time.monotonic() - started
        with wave.open(str(folder/'result.wav')) as audio:
            if audio.getparams()[:3] != (2, 3, 48000) or audio.getnframes() != duration * 48000:
                raise RuntimeError(f'Unexpected WAV format or length: {audio.getparams()}')
            if not any(any(block) for block in iter(lambda: audio.readframes(48000), b'')):
                raise RuntimeError('Empty audio')
        print(f'{mode} #{run} finished in {elapsed:.2f} s', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', choices=list(music.IDLE))
    parser.add_argument('--duration', default=6, type=int)
    args = parser.parse_args()
    if not 1 <= args.duration <= 600:
        parser.error('Choose a duration between 1 and 600 seconds.')
    if not music.setup.installed('flash'):
        parser.error('Install ACE Music V1 Flash · Auto in NeuStimme first.')
    for mode in ([args.mode] if args.mode else music.IDLE):
        try:
            for run in (1, 2):
                measure(mode, args.duration, run)
        finally:
            music.RESIDENT.stop()


if __name__ == '__main__':
    main()
