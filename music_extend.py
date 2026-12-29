"""ACE-Step reference worker, run inside the pinned ACE 0.4.3 environment."""
import argparse
from contextlib import redirect_stdout
from copy import copy
import gc
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
from uuid import uuid4

RATE = 48000
CONTEXT = 30


def send(**fields):
    print(json.dumps(fields), file=sys.__stdout__, flush=True)


def read_tail(source):
    """Keep the reference aligned to the end of Step's whole-second timeline."""
    import numpy as np
    import soundfile as sf

    with sf.SoundFile(source) as audio:
        if audio.samplerate != RATE or audio.channels != 2 or not 0 < len(audio) <= RATE*600:
            raise ValueError('Invalid source')
        seconds = min(CONTEXT, (len(audio)+RATE-1)//RATE)
        audio.seek(max(0, len(audio)-seconds*RATE))
        tail = audio.read(dtype='float32')
    return np.pad(tail, ((seconds*RATE-len(tail), 0), (0, 0)))


def save_reference(source, path):
    """Write ACE's library PCM format in blocks and close it before encoding."""
    import soundfile as sf
    with sf.SoundFile(source) as audio, path.open('wb') as out:
        if audio.samplerate != RATE or audio.channels != 2 or not 0 < len(audio) <= RATE*600:
            raise ValueError('Invalid source')
        for block in audio.blocks(blocksize=5*RATE, dtype='float32'):
            block.astype('<f4', copy=False).tofile(out)


def release_memory():
    import torch
    gc.collect()
    torch.cuda.empty_cache()


def stage_diffusion(pipe, device):
    """Put the conditioning networks and the DiT on the GPU at different times."""
    encoders = ('text_encoder', 'condition_encoder', 'audio_tokenizer', 'audio_token_detokenizer')
    for name in encoders:
        getattr(pipe, name).to(device)

    def enter_dit(module, inputs):
        # ACE-Step Turbo has finished all prompt and source encoding by the
        # first transformer call. Only the conditioning tensors are still used.
        hook.remove()
        for name in encoders:
            setattr(pipe, name, None)
        release_memory()
        module.to(device)

    hook = pipe.transformer.register_forward_pre_hook(enter_dit)


def splice(source, target, tail, pcm):
    """Copy the original at unity gain, crossfading only the last quarter second."""
    import numpy as np
    import soundfile as sf

    boundary = len(tail)
    sample = pcm[:boundary]
    # Level-match on the overlap. Bound extra gain by the available headroom.
    gain = np.sqrt(np.mean(tail**2) / max(1e-8, np.mean(sample**2)))
    peak = max(1e-6, pcm.max(), -pcm.min())
    gain = min(max(.25, gain), 2., .999/peak)
    with sf.SoundFile(source) as audio, sf.SoundFile(target, 'w', RATE, 2, 'PCM_24') as output:
        fade = min(RATE//4, len(audio)//2)
        remaining = len(audio)-fade
        while remaining:
            block = audio.read(min(remaining, RATE*5), dtype='float32')
            if not len(block):
                raise ValueError('Truncated source')
            output.write(block)
            remaining -= len(block)
        if fade:
            ramp = np.linspace(0, 1, fade, dtype='float32')[:, None]
            output.write(tail[-fade:]*(1-ramp) + sample[-fade:]*gain*ramp)
        for start in range(boundary, len(pcm), RATE*5):
            output.write(pcm[start:start+RATE*5]*gain)


def main():
    from acemusic.host.worker_startup import noninteractive_dll_errors
    noninteractive_dll_errors()
    from acemusic.backend import add_model_arguments, step15
    from acemusic.backend.step15.cover import cover_codes
    from acemusic.backend.step15.pipeline import StepPipeline, normalize
    from acemusic.audio_output import write_wav
    from acemusic.session import Session

    class Song(Session):
        def emit(self, event, **fields):
            if event == 'generation_progress' and fields.get('total'):
                send(stage='audio' if fields['stage'] == 'dit' else 'music',
                     percent=round(100*fields['current']/fields['total']))

    class ReferencePipeline(StepPipeline):
        @property
        def split(self):
            return self.staged and str(getattr(self, 'device', '')).startswith('cuda')

        def encoder(self):
            if not self.split:
                if self.pipe is None:
                    self.load_audio()
                return self.pipe
            # The stock loader transfers every component to CUDA before encoding
            # the reference. Load the same BF16 weights in RAM and only activate
            # the VAE and tokenizer for this phase (about 0.5 GiB combined).
            import torch
            from acemusic.backend.step15.weights import load_original
            path = step15.audio_path(self.root, self.dit)
            self.params = step15.recipe(path, self.dit)
            self.pipe = load_original(path, torch.bfloat16, vae=self.vae)
            self.pipe.set_progress_bar_config(disable=True)
            self.pipe.vae.to(self.device)
            self.pipe.audio_tokenizer.to(self.device)
            # cover_codes uses transformer.device only to place tokenizer inputs.
            return SimpleNamespace(vae=self.pipe.vae, audio_tokenizer=self.pipe.audio_tokenizer,
                                   transformer=SimpleNamespace(device=self.pipe.audio_tokenizer.device,
                                                               dtype=self.pipe.transformer.dtype))

        def from_reference(self, song, reference):
            codes = cover_codes(reference, self.encoder(), self.backend)
            if reference is song:
                lyrics = song.options['lyrics'] or '[Instrumental]'
                song.state = dict(format=step15.FORMAT, metadata=self.plan(song, lyrics), lyrics=lyrics, codes=codes)
            else:
                song.prefix = codes
                if self.split:
                    self.write_codes(song)
                    self.lm = None
                elif self.staged:
                    self.close()
            if self.split:
                release_memory()
                stage_diffusion(self.pipe, self.device)
            # Step releases the DiT before its tiled VAE decode in staged mode.
            return self.render(song)

        def sample_codes(self, session, prompt, live):
            # Feed the actual reference codes after the plan. Sample only the
            # extra seconds, then let the DiT decode both sides of the seam.
            prefix = session.prefix
            ids = prompt + [self.allowed.start + code for code in prefix]
            # Keep Step's repeat detection and retry logic confined to the new
            # material. Its original session retains the full decode duration.
            continuation = copy(session)
            meta = session.state['metadata']
            added = meta['duration'] - len(prefix)//step15.RATE
            continuation.state = dict(session.state, metadata=dict(meta, duration=added))
            return prefix + super().sample_codes(continuation, ids, live)

    parser = argparse.ArgumentParser()
    add_model_arguments(parser)
    args = parser.parse_args()
    args.step_lm, args.step_dit = '0.6B', 'turbo'
    args.backend, args.lm_backend = 'pytorch', 'transformers'
    pipeline = ReferencePipeline(args, lambda event: None)
    try:
        for line in sys.stdin.buffer:
            request = json.loads(line)
            source = Path(request['source'])
            extending = request.get('task', 'extend') == 'extend'
            values = request['song']
            send(stage='music')
            # On an encoder error Windows can retain a mapping until the worker
            # exits. Its parent also removes this private directory after exit.
            with tempfile.TemporaryDirectory(dir=Path.cwd(), ignore_cleanup_errors=True) as temp:
                root = Path(temp)
                key = uuid4().hex
                path = root/key/'audio.f32'
                path.parent.mkdir()
                if extending:
                    tail = read_tail(source)
                    seconds = len(tail)//RATE
                    values['duration'] += seconds
                    tail.astype('<f4', copy=False).tofile(path)
                else:
                    save_reference(source, path)
                    values['reference_id'] = key
                options = normalize(values, args.step_lm, args.step_dit, root=root)['options']
                song = Song(root, options)
                ref = song
                if extending:
                    ref = SimpleNamespace(directory=song.directory, cancelled=song.cancelled,
                                          options=dict(options, duration=seconds, reference_id=key))
                pcm = pipeline.from_reference(song, ref)
                if pipeline.staged:
                    pipeline.close()
                send(stage='export')
                target = Path(request['folder'])/'result.wav'
                if extending:
                    splice(source, target, tail, pcm)
                    del tail
                else:
                    write_wav(pcm, target)
                del pcm, song, ref
            send(done=True)
    finally:
        pipeline.close()


if __name__ == '__main__':
    # Keep dependency diagnostics off the JSON protocol stream.
    with redirect_stdout(sys.stderr):
        main()
