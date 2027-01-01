"""One offline CUDA model load per batch of voice designs or speaker blends."""
import json
import os
from pathlib import Path
import sys

os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                  TOKENIZERS_PARALLELISM='false', TRANSFORMERS_OFFLINE='1')

import numpy as np
import soundfile as sf
import soxr
import torch
from qwen_tts import Qwen3TTSModel, VoiceClonePromptItem


def voice_vector(model, path):
    with sf.SoundFile(path) as f:
        if f.channels != 1 or not 1 <= f.frames / f.samplerate <= 60:
            raise ValueError('Invalid reference')
        samples = soxr.resample(f.read(dtype='float32'), f.samplerate, 24000)
    # Ignore long pauses. Chunking keeps memory bounded for minute-long sources.
    frames = samples[:len(samples)//720*720].reshape(-1,720)
    power = np.mean(frames**2, axis=1)
    voiced = power > max(1e-10, power.max()*.001)
    if not voiced.any():
        raise ValueError('Silent recording')
    speech = frames[np.convolve(voiced, np.ones(7), mode='same')>0].ravel()
    if len(speech)<7200:
        raise ValueError('Too little speech')
    speech = speech * (.85 / np.max(np.abs(speech)))
    vectors = [model.model.extract_speaker_embedding(audio=part, sr=24000).float()
               for part in np.array_split(speech, int(np.ceil(len(speech)/240000)))]
    return torch.stack(vectors).mean(0)


def blend(vectors, weights):
    # Interpolate directions with equal influence per percentage point.
    # Restore the typical embedding scale expected by the talker.
    x = torch.stack(vectors).float()
    w = x.new_tensor(weights) / 100
    norms = x.norm(dim=1)
    direction = w @ (x / norms.clamp_min(1e-8)[:,None])
    return torch.nn.functional.normalize(direction,dim=0) * (w @ norms)


@torch.inference_mode()
def main():
    model_path, folder = sys.argv[1], Path(sys.argv[2])
    spec = json.load(sys.stdin)
    model = Qwen3TTSModel.from_pretrained(model_path, device_map='cuda:0',
        dtype=torch.bfloat16, attn_implementation='sdpa', local_files_only=True)
    # Bound runaway generations, especially when one row holds up the batch.
    budget = min(360, 50+int(len(spec['text'])*1.65))
    settings = dict(language=spec.get('language','Auto'), max_new_tokens=budget)
    if 'instructions' in spec:
        instructions = spec['instructions']
        size = len(instructions)
        audio, rate = model.generate_voice_design(text=[spec['text']]*size, instruct=instructions,
            temperature=.72,subtalker_temperature=.75,repetition_penalty=1.08,**settings)
    else:
        rows = spec['weights']
        vectors = [voice_vector(model,folder/f'{i}.wav') for i in range(len(rows[0]))]
        prompts = [VoiceClonePromptItem(ref_code=None,ref_spk_embedding=blend(vectors,row),
                   x_vector_only_mode=True,icl_mode=False) for row in rows]
        size = len(prompts)
        torch.manual_seed(47)
        audio, rate = model.generate_voice_clone(text=[spec['text']]*size,
            voice_clone_prompt=prompts,temperature=.65,subtalker_temperature=.7,**settings)
    if len(audio)!=size:
        raise ValueError('Incomplete batch')
    for index,data in enumerate(audio):
        if len(data)/rate >= (budget-2)/12.5 or len(data)/rate < 1:
            # Retry a single outlier, without reloading weights or redoing good takes.
            retry = dict(text=spec['text'],language=settings['language'],max_new_tokens=min(440,budget+60),
                         temperature=.65,subtalker_temperature=.7,repetition_penalty=1.1)
            if 'instructions' in spec:
                replacement, rate = model.generate_voice_design(instruct=instructions[index],**retry)
            else:
                replacement, rate = model.generate_voice_clone(voice_clone_prompt=[prompts[index]],**retry)
            data = replacement[0]
            if len(data)/rate >= (retry['max_new_tokens']-2)/12.5:
                continue
        if len(data)/rate >= 1:
            save_wave(data,rate,folder/f'out-{index}.wav')


def save_wave(data,rate,path):
    wav = soxr.resample(data,rate,44100)
    peak = np.max(np.abs(wav))
    if not np.isfinite(peak) or peak < .001 or not 44100 <= len(wav) <= 60*44100:
        return
    sf.write(path,wav*(.94/peak),44100,subtype='PCM_16')


if __name__ == '__main__':
    main()
