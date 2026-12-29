"""Private Flash worker. Run with the ACE 0.4.3 interpreter, never the studio's."""
import argparse
import json
from pathlib import Path
import sys


def send(**fields):
    print(json.dumps(fields), flush=True)


def main():
    from acemusic.host.worker_startup import noninteractive_dll_errors
    noninteractive_dll_errors()
    from acemusic.backend import add_model_arguments, worker_commands
    from acemusic.generate import Pipeline, Session, committed_pcm, validate_options, write_wav

    class Song(Session):
        planning = False

        def emit(self, event, **fields):
            # Session normally stores every growing score prefix in memory and
            # on disk for branching. NeuStimme needs only progress and the mix.
            if event in ('plan', 'abc') and not self.planning:
                self.planning = True
                send(stage='music')
            elif event == 'generation_progress' and fields.get('total'):
                send(stage='audio' if fields['stage']=='dit' else 'music',
                     percent=min(100, max(0, round(100*fields['current']/fields['total']))))
            elif event == 'stage_handoff':
                send(stage='audio')

    parser = argparse.ArgumentParser()
    add_model_arguments(parser)
    args = parser.parse_args()
    # Use ACE's generation pipeline directly. The HTTP service would render a
    # full warmup song on every launch, including both GPU swaps in staged mode.
    pipeline = Pipeline(worker_commands(args), Path('logs'), staged=args.staged, quiet=True)
    try:
        for line in sys.stdin.buffer:
            request = json.loads(line)
            folder = Path(request['folder'])
            options = validate_options(dict(request['song'], fixed_window=True))
            song = Song(folder, options)
            pipeline.run(song)
            if song.status != 'complete':
                raise RuntimeError('Flash generation failed')
            send(stage='export')
            write_wav(committed_pcm(song.pcm), folder/'result.wav')
            prime = request['prime']
            del song, options, request, line
            send(done=True)
            # Only Turbo speculatively prepares the next LM. Never load both
            # halves at once in staged mode, even between requests.
            if args.staged and prime:
                pipeline.take_stage('lm')
    finally:
        pipeline.close()


if __name__ == '__main__':
    main()
