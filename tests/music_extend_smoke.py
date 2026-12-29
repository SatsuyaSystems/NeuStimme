"""Optional CPU test. Run with the installed ACE interpreter, no weights required."""
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

os.environ['CUDA_VISIBLE_DEVICES'] = ''
import numpy as np
import soundfile as sf
import torch
from acemusic.backend import step15
from acemusic.backend.step15 import weights
from acemusic.backend.step15.pipeline import StepPipeline

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import music_extend


class ReferenceWorker(unittest.TestCase):
    def run_reference(self, task, staged=True):
        # Keep ACE's actual option validation, VAE windowing, token streamer,
        # continuation and timeline code. Substitute just the model operations.
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        path = root/'Test für Vorlagen.wav'
        pulse = np.array([.125, .125, -.125, -.125], dtype='float32')
        # A 2.7 s source. For hum, the caller repeats it to 10 seconds first.
        source = np.resize(pulse, (480000 if task == 'hum' else 129600, 2))
        sf.write(path, source, 48000, subtype='PCM_16')
        extending = task == 'extend'
        seconds = 3 if extending else 10

        class Tower(torch.nn.Module):
            device, dtype, transfers = 'cpu', torch.float32, 0

            def to(model, device):
                self.assertEqual(device, 'cuda')
                model.transfers += 1
                return model

            def forward(model):
                self.assertEqual(model.transfers, 1)

            def encode(model, pcm):
                self.assertEqual(pcm.shape, (1, 2, seconds*48000))
                offset = 14400 if extending else 0
                actual = pcm[0, :, offset:offset+len(source)].T.numpy()
                np.testing.assert_array_equal(actual, source)
                self.assertFalse(pcm[:, :, :offset].any())
                self.assertFalse(pcm[:, :, offset+len(source):].any())
                moments = torch.zeros((1, 128, seconds*25))
                return SimpleNamespace(latent_dist=SimpleNamespace(parameters=moments))

            def tokenize(model, latents):
                self.assertEqual(latents.shape, (1, seconds*25, 64))
                return None, torch.tensor([42]*(seconds*5))

        def initialize(pipe, args, on_load):
            pipe.backend, pipe.staged = 'transformers', args.staged
            pipe.pipe = pipe.lm = pipe.tokenizer = None
            pipe.allowed, pipe.params = range(5000, 69000), {}
            pipe.device, pipe.root, pipe.dit, pipe.vae = 'cuda', root, 'turbo', 'official'

        def towers(*args, **kwargs):
            return SimpleNamespace(vae=Tower(), transformer=Tower(), audio_tokenizer=Tower(),
                                   text_encoder=Tower(), condition_encoder=Tower(),
                                   audio_token_detokenizer=Tower(), set_progress_bar_config=lambda **kw: None)

        def load(pipe):
            pipe.pipe = towers()

        def sample(args, ids, allowed, count, streamer, **kwargs):
            self.assertTrue(extending)
            self.assertEqual(ids, [11, 22]+[5042]*15)
            self.assertEqual(count, 50)
            streamer.put_tokens([5067]*count)

        def decode(pipe, params, data, *args, **kwargs):
            if staged:
                self.assertEqual(pipe.transformer.transfers, 0)
                self.assertEqual(pipe.text_encoder.transfers, 1)
                pipe.transformer()
                pipe.transformer()  # The transfer hook should only run once.
                self.assertIsNone(pipe.text_encoder)
                self.assertIsNone(pipe.audio_tokenizer)
            if extending:
                self.assertEqual(data['codes'], [42]*15+[67]*50)
                self.assertEqual(data['metadata']['duration'], 13)
            else:
                self.assertEqual(data['codes'], [42]*50)
                self.assertEqual(data['metadata']['duration'], 10)
                self.assertEqual(data['source_latent'].shape, (250, 64))
                self.assertEqual(data['cover_noise_strength'], .2)
            return np.resize(source, (data['metadata']['duration']*48000, 2))

        self.enterContext(patch.multiple(StepPipeline, __init__=initialize, close=lambda pipe: None,
                                         load_audio=load, load_lm=lambda pipe: None,
                                         plan=lambda pipe, session, lyrics: dict(duration=session.options['duration'])))
        self.enterContext(patch.multiple(step15, sample=sample, prompt_ids=lambda *args: [11, 22],
                                         recipe=lambda *args: {}, audio_path=lambda *args: root, decode=decode))
        self.enterContext(patch.object(weights, 'load_original', towers))
        self.enterContext(patch.object(torch.cuda, 'empty_cache'))
        request = dict(task=task, source=str(path), folder=str(root),
                       song=dict(caption='Test signal', duration=10, lyrics='', seed=1))
        stdin = SimpleNamespace(buffer=io.BytesIO((json.dumps(request)+'\n').encode()))
        argv = ['music_extend.py', '--models', str(root)] + (['--staged'] if staged else [])
        with patch.multiple(sys, stdin=stdin, argv=argv), patch.object(music_extend, 'send') as send:
            music_extend.main()
        send.assert_called_with(done=True)
        audio, rate = sf.read(root/'result.wav', dtype='float32')
        self.assertEqual((rate, audio.shape), (48000, (609600 if extending else 480000, 2)))
        if extending:
            np.testing.assert_array_equal(audio[:117600], source[:117600])

    def test_staged_extension(self):
        self.run_reference('extend')

    def test_unstaged_extension(self):
        self.run_reference('extend', staged=False)

    def test_remix(self):
        self.run_reference('remix')

    def test_hum(self):
        self.run_reference('hum')


if __name__ == '__main__':
    unittest.main()
