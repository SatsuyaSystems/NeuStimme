# NeuStimme

[Deutsch · Installationsanleitung](README.de.md) · [Windows CI](https://github.com/SatsuyaSystems/NeuStimme/actions/workflows/windows.yml)

**Built with Fish Audio** · Local studio for speech, music and sound effects on Windows x64 and Linux x86-64. NeuStimme uses [s2.cpp](https://github.com/rodrigomatta/s2.cpp) and [Fish Audio S2 Pro Q4_K_M](https://huggingface.co/rodrigomt/s2-pro-gguf) for speech. Add [ACE Music](https://github.com/ACE-Music/ACE-Music-V1-Flash) for songs and instrumentals or [Stable Audio 3](https://github.com/Stability-AI/stable-audio-3) for sound effects.

In **Speech**, save reference voices, direct dialogues and export 44.1 kHz mono speech. In **[Music](#music)**, compose songs with your own or locally generated lyrics, or make instrumentals and export 48 kHz stereo WAV. Use **[Sound effects](#sound-effects)** for ambience and individual sounds. Open **[Studio](#studio)** in the top bar to mix these recordings on a shared timeline. Track CPU, RAM, GPU and VRAM use during generation.

## Windows 11 x64

1. Install [64-bit Python 3.12](https://www.python.org/downloads/windows/) with the Python launcher, [Git for Windows](https://git-scm.com/download/win) and [CMake 3.24 or newer](https://cmake.org/download/). Add CMake to PATH during setup.
2. Install [Visual Studio 2022 Build Tools](https://visualstudio.microsoft.com/vs/older-downloads/) with **Desktop development with C++**, the MSVC v143 x64 toolset and a Windows SDK. The full Visual Studio 2022 IDE with the same components also works.
3. For NVIDIA acceleration, install a compatible driver and [CUDA Toolkit](https://developer.nvidia.com/cuda-toolkit-archive) **after** Visual Studio. Include Visual Studio integration. Use CUDA 12.8 or newer for RTX 50 series. A driver alone does not install the compiler. See [NVIDIA’s Windows instructions](https://docs.nvidia.com/cuda/cuda-installation-guide-microsoft-windows/).
4. [Download the source ZIP](https://github.com/SatsuyaSystems/NeuStimme/archive/refs/heads/main.zip) and extract to a short, writable path with ASCII characters such as `C:\NeuStimme`. Alternatively, clone the repository. Open a new Command Prompt in the folder.
5. Run `install.cmd`. It creates a private Python environment, builds both executables and downloads and verifies the 3.57 GB model. Allow roughly 12 GB of free disk space in addition to the developer tools. Set aside time for the first build.
6. Run `start.cmd`. Keep the console open and use **Ctrl+C** there to stop the server. On later visits only run `start.cmd`.

Choose one setup command. Automatic mode checks whether the CUDA compiler is on PATH.

| Setup | Command |
| --- | --- |
| Automatic | `install.cmd` |
| CPU only | `install.cmd --backend cpu` |
| NVIDIA CUDA | `install.cmd --backend cuda` |

If CMake cannot find Visual Studio, check the C++ workload and SDK. If CUDA configuration fails, check `nvcc --version` and the [CUDA compatibility table](https://docs.nvidia.com/cuda/cuda-installation-guide-microsoft-windows/). Re-run the CPU installer to work without CUDA. A CPU build needs a CUDA rebuild to enable GPU acceleration. Windows uses the bundled libsndfile in the SoundFile wheel and FFmpeg from imageio-ffmpeg. CPU temperature is unavailable on Windows.

## Linux x86-64

On Ubuntu with Python 3.11+ and CMake 3.24+ install the dependencies, then choose a backend.

```bash
sudo apt install git curl python3 build-essential cmake patch xz-utils libsndfile1 libsoundtouch1
git clone https://github.com/SatsuyaSystems/NeuStimme.git
cd NeuStimme
./install.sh --cpu
./start.sh
```

For NVIDIA use `./install.sh` instead of `./install.sh --cpu`. This downloads the project-local CUDA 13.2 toolchain, CMake and Ninja. A compatible NVIDIA driver and host compiler are required. The build targets the local GPU by default. To specify a target, for example on an RTX 5070 Laptop, use `CUDA_ARCH=120a-real ./install.sh --rebuild`. Use `./stop.sh` to stop the user service, or **Ctrl+C** in foreground mode.

## Delete models

Use the trash button next to an installed model and confirm its name. Open **Voice studio → Speech model** for S2 and Whisper, **Music → Models** for music models, HTDemucs and SoulX-Singer SVC, or **Effects → Models** for sound effects. Let pending jobs and transcription finish first. Saved voices, recordings, projects and shared files stay on disk.

You can remove the last speech model and still launch NeuStimme. Download an S2 variant again to generate speech. Whisper downloads automatically on the next transcription. Singing voice conversion requires both HTDemucs and SoulX-Singer SVC.

## Language and model selection

The interface starts in **English**. Switch between **EN** and **DE** in the top bar. The browser remembers the choice, and switching keeps your script. The language of the spoken text is independent of the interface language.

Under **Voice & sound → Model**, choose **Download**, confirm the size, then choose **Select** after verification. The model stays on disk for future sessions. Downloads can be paused and resumed. History records the model used for each clip. The model selector applies to the next generation.

| S2 Pro variant | Download | Estimated VRAM with full GPU offload |
| --- | ---: | ---: |
| Q4_K_M · default | 3.57 GB | ~7.2 GB |
| Q5_K_M | 4.03 GB | ~7.7 GB |
| Q6_K | 4.53 GB | ~8.2 GB |
| Q8_0 | 5.63 GB | ~9.3 GB |
| F16 | 9.91 GB | ~13.6 GB |

These are precision variants of the same model. Less quantization may improve detail. Actual quality depends on the voice and input. For an 8 GB GPU, start with Q4_K_M and Automatic. The estimates use the [s2.cpp memory example](https://github.com/rodrigomatta/s2.cpp#understanding-vram-usage) plus the difference in [file sizes](https://huggingface.co/rodrigomt/s2-pro-gguf/tree/main). They are rough planning figures. Leave space for the desktop and other applications. Each download is checked against a pinned SHA-256 digest before activation.

## Generation modes on Windows and Linux

Select a mode below the script. The browser remembers it independently of the compute device.

| Mode | When to use it |
| --- | --- |
| **Standard** (default) | Frees the model memory after each recording. |
| **Turbo** | Keeps S2 loaded between requests to speed up repeated recordings. |
| **Live** | Keeps S2 loaded and starts playing a buffered preview while the WAV is still being generated. |

Live increases the buffer if playback runs out of audio. Smooth real-time playback depends on your hardware and current load. Sentence pauses are included. Speed and pitch apply to the saved WAV. Trimming and volume balancing are available in Standard and Turbo. **Stop preview** lets the recording finish. **Cancel** stops generation.

**Unload** releases memory without changing your preference. Switching to Standard also releases the idle model. Turbo and Live run an additional local s2.cpp process on a temporary loopback port. Closing a tab can leave it running. In **Performance**, choose whether the idle model should unload after 5, 15, 30 or 60 minutes. The default is **Never**.

### Test your hardware

Open **Performance → Run benchmark**. The studio tests Turbo and Live with the selected model, a short sample script and a random voice. It discards the test recordings. A real-time factor (RTF) of 1.5 means one second of speech takes 1.5 seconds to generate. The model load time is listed separately. Results vary with system load. Choose **Apply** to use the recommended mode, automatic device selection and a starting buffer for this model in this browser.

Automatic mode can fall back to the CPU when VRAM is low. It checks whether the GPU has enough memory again before the next request. Live adjusts the playback buffer during generation.

## First recording

- Open [NeuStimme on this computer](http://127.0.0.1:7860/) and choose **Speech** to open the **Editor**. Use the random voice for a quick test. Type in the language you want to hear. Try **Good morning! How are you today?** or **Guten Morgen! Wie geht es dir heute?**
- Use only your own voice or recordings you have permission to use. Choose a WAV or MP3 up to 25 MiB or click **Record** and allow microphone access in your browser. The microphone stops after 60 seconds. Aim for 10–30 seconds of clear speech from one person. Enter the exact transcript. Long references are encoded on the CPU once and cached.
- Choose an emotion or insert tags such as `[whisper]`. A sentence pause of 0.60 s inserts 600 ms of silence between individually generated sentences. Rendering takes longer and natural silence can add to this interval. At zero the model decides. The separate long-section pause applies to automatic splits over 330 characters.
- Select a passage and open **Section emotions**. Pick an emotion, including neutral, and click **Apply**. Use the buttons below the script to edit or remove up to 24 passages. The main emotion applies elsewhere. Each change of emotion starts a separate render, so sentence boundaries usually sound most natural. Reusing the recording from history restores the original text and its section settings.
- In **Pronunciation dictionary**, enter a word or phrase and spell out its pronunciation. For example, try “SQL” and “sequel”. NeuStimme stores up to 200 entries in `data/pronunciations.json`. Matching ignores case, prefers longer phrases and leaves voice tags intact. New speech and dialogue jobs use the dictionary as it stands when queued. Regenerate an existing dialogue line to hear a change. Pronunciation depends on the voice and language.
- Start with automatic compute selection. It can offload work to the CPU when VRAM is scarce. CPU-only rendering may be slow. The saved WAV includes the selected speed and pitch.
- Deleting a voice removes its local reference, transcript and profile. Previously generated clips remain in history until deleted separately.

## Voice studio

Select **Voice studio** between **Speech** and **Music** in the top bar. Switching workspaces keeps your prompt, sliders and preview intact. Under **My voices**, preview a saved voice or select **Refine**.

### Generate a voice from a prompt

1. Open **Voice studio → From prompt** and choose **New voice · VoiceDesign**. Describe the person under **Voice character**, for example “An older woman with a deep, warm, slightly smoky voice.” Optionally add **Speaking style**, such as “Calm and curious, with short pauses.” Each field accepts up to 360 characters. [Qwen3-TTS VoiceDesign](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign) interprets the two fields together without a reference recording.
2. Choose a language and enter **Sample text** of up to 160 characters without tags. Select 1, 2, 4 or 8 variations. Use one description for different interpretations or enter one alternative per line. Two lines in each field and four variations produce all four combinations.
3. Use **Variation per setting** for additional adjustments. Zero keeps a control fixed. The generated voice can still vary. Play the numbered takes, check the transcript and save each favourite before generating again or closing the window. Saved voices work in S2 and the mixer.
4. To use the original mode, choose **Random voice · S2** or a saved voice and describe the delivery in up to 160 characters. These individual S2 recordings appear in history.

### Blend and refine voices

Open **Voice studio → Blend & refine**. Use recordings you own or have permission to use. Lengths and transcripts can differ.

1. Choose A and B. Use ▶ to hear each original. Move the balance left for more A or right for more B. Add a third voice for three linked controls.
2. Enter a sample sentence and choose **Create blended voice**. The local model synthesizes one voice from weighted speaker embeddings. Equal weights can still sound closer to one speaker. Zero excludes that voice. At 100%, **Use original** uses the unmodified recording and its transcript. Check the text and save the preview as a new voice for S2. New sentences can sound different.
3. For a comparison select **4 variations** and set the balance range to ±15 percentage points under **Variation per setting**. Starting at 50/50 gives 35/65, 45/55, 55/45 and 65/35. With three active voices, set each range independently and leave at least two shares unlocked. The model generates the batch together. Switch instantly between numbered takes once ready. Controls apply to the next batch. Save your favourites first.

This mixer uses [Qwen3-TTS 1.7B Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-Base) in a separate CUDA environment in `%LOCALAPPDATA%/NeuStimme/blend`. On another Windows machine, run `py -3.12 install_blend.py` with uv installed to set up the packages and both models. The mixer unloads resident speech and music models to make room on the GPU.

#### Adjust one voice

Choose A only and open **Adjust one voice** for browser effects.

1. Adjust pitch, formants, brightness, resonance, roughness and speed. **Younger** and **Mature** are presets for these controls. Formants shift the voice's resonant frequencies. Start with small adjustments. Extreme values may sound artificial. Speed is limited to keep the complete reference within 1–60 seconds.
2. Choose one preview or 2, 4 or 8 **Variations**. To increase only resonance, open **Target ranges and limits**, click **Hold all at current values** and set resonance to a minimum of 5 and a maximum of 15. From an unmodified recording four takes give +5, +8, +12 and +15%. The numbered buttons play each take and show its settings.
3. Enter a name and choose **Save as new voice**. The preview and the checked transcript become an independent, selected voice. The originals stay unchanged. You can save several takes from the same batch individually. S2 creates a profile on first use for speech. New text may sound different from the reference.

#### Refine a selected take

Select a numbered preview from a prompt, blend or single voice. For an existing voice, choose **My voices → Refine** and generate the first set.

1. Below the preview, choose 2, 4 or 8 variations. In **What should change?** try “A little warmer, more resonance, keep the speed.” **Change strength** adjusts the size of the suggested changes from the selection. Check the displayed values before generating.
2. Generate variations from the selection. The browser applies the combined adjustments to the original recording, keeping the words and performance. Pick a favourite and repeat as needed.
3. Use **Play starting take** to compare with the direct parent and **Previous round** to return to the last selection. You can step back up to eight rounds. Use **Save as new voice** for favourites before stepping back, starting a fresh batch or reloading.

#### Limits across rounds

Refinement runs in the browser without Qwen TTS. A local set of English and German descriptions drives the six controls. Short requests separated by commas work best. Check the interpretation before generating. This processing cannot produce new emphasis or arbitrary emotions.

- **Target ranges and limits** uses absolute control values. Set both ends to the same value to lock a property. Use ↺ to restore automatic values for one row. Manual entries override ranges in the prompt such as “resonance 5 to 15”. Neither depends on prompt strength. “More resonance” works relative to your selection.
- **Maximum deviation from original** caps each control across rounds. At 20% the resonance limit is 20 percentage points and the pitch limit is 1.2 semitones. This setting measures available control travel. It cannot measure perceived similarity. Reopening a saved voice as a new source starts a new series.
- Conflicting bounds block generation. If a range allows fewer unique settings than requested, the interface shows the available count.

## Queue and dialogues

- While a recording is running, edit the script and settings and choose **Add to queue**. Up to 50 jobs can wait. Cancel any job individually. Queued Live recordings are saved to history without autoplay. Submitted jobs survive a page reload. Stopping the local server clears the queue.
- Open **Dialogue** to arrange up to 50 lines. Choose a voice, emotion and pause (0–5 seconds) for each line. **Generate dialogue** renders missing lines in order and combines them into a WAV. Keep the tab open during this process. The browser stores the current draft locally. Individual recordings and the final WAV remain independent entries in history.
- After changing pauses, use **Combine as WAV** to reuse the existing recordings. **Regenerate** replaces a single line in the draft. New lines use the current settings from the **Editor**. With Live selected, dialogues use Turbo.

## Music

After the basic setup, open **Music → Models** and choose **Install** next to a model. On Windows 11 x64 or Linux x86-64 with an NVIDIA GPU and 8 GB of VRAM, start with **ACE Music V1 Flash · Auto**. ACE chooses the precision for your GPU. Leave the default 8 GB mode enabled to run the language and audio models in sequence. Flash supports 1–3 passes with the same weights and defaults to two.

| Music model | Approximate size on disk | Target duration |
| --- | ---: | ---: |
| ACE Music V1 Flash · Auto | up to 10.6 GB | 1–600 s |
| Flash · INT4 / INT8 / BF16 | 8.6 / 9.3 / 10.6 GB | 1–600 s |
| ACE-Step 1.5 Turbo · 0.6B | 7.7 GB | 10–600 s |
| YuE2 | 7.8 GB | 1–360 s |

Allow extra space for the separate runtime. Models go in `models/ace/` and programs in `runtime/ace/`. If a download times out, check your connection and click **Install** again for the same model. NeuStimme reuses cached packages. See `logs/ace-setup.log` for details of the last attempt.

- Describe the style, instruments and mood. Set a duration. Tempo (BPM) and seed are optional. The browser stores your draft locally.
- Choose **My lyrics**, **Auto lyrics** or **Instrumental**. Auto lyrics requires ACE-Step 1.5 Turbo. Include the theme and singing language in your description. When using Flash or YuE2, NeuStimme unloads ACE-Step after writing. Use **Reuse text and settings** in history to edit the finished lyrics.
- For **Separate tracks**, install HTDemucs under **Models** (about 95 MB including audio.cpp). **Singing voice** also requires SoulX-Singer SVC (another 1.59 GB). Both tools use the CPU. Choose your own saved voice or a recording you have permission to use.
- Speech, music and sound effects share a queue. NeuStimme releases the previous model's GPU memory when switching between them. History saves the song as a 48 kHz, 24-bit stereo WAV. With track separation, download vocals, drums, bass and other instruments as individual WAV files. Voice conversion also keeps the original mix and the converted vocal track.

### Edit and compare songs

**Extend**, **Remix** and **Hum a melody** select **ACE-Step 1.5 Turbo**. **New song** returns to the previous model. Select **Use as reference** in History or import your own audio file up to 200 MB and 10 minutes long. Your browser must support the format. NeuStimme saves imports locally in History as 48 kHz, 16-bit stereo WAVs. Only use recordings you have permission to edit.

- **Extend** takes up to 30 seconds from the end of the source as context. Enter at least 10 additional seconds. The transition uses up to a quarter second of crossfade. Total duration is limited to 600 seconds. Track separation and voice conversion are disabled for extensions.
- **Remix** uses the source and your description of a new genre. The model may also change the melody and vocals.
- **Hum a melody** accepts a file or up to a minute from your microphone using **Record melody**. Short motifs repeat to fill ten seconds. ACE-Step uses the melody as a guide and may change individual notes.
- Set **Variations** to queue one to four versions with different seeds. They run one at a time on the GPU. Switch versions at the same playback position, or select **Compare** on up to four songs from History.
- **Auto mastering** measures active passages, balances bass and treble, compresses louder passages and limits peaks across both channels together. Keep the browser tab open until History shows the mastered copy. You can also choose **Master copy** later. The original stays in History.

### Music modes

| Mode | Flash defaults | After generation |
|---|---|---|
| Eco | 2 passes, 8 GB mode always enabled | Releases memory immediately. |
| Standard | 2 passes | Keeps the session open for up to 2 minutes. |
| Turbo | 1 pass, skips the separate score, faster AB3 sampler | Keeps the session open for up to 10 minutes and prepares the language model for staged Flash generation. |

You can change the number of Flash passes in each mode. Turbo can change the sound and composition. For ACE-Step and YuE2 the modes primarily control how long the session stays open. Use **Unload** to free memory early. Changing the model, number of passes or memory settings starts a new session. Auto lyrics, track separation and voice conversion use private sessions that close after the job.

On NVIDIA GPUs, Flash without track separation uses the local ACE pipeline directly, skipping the extra warmup song. In 8 GB mode, the language and audio models still take turns on the GPU. The first run may take longer while kernels compile.

To compare modes, install **Flash · Auto** and leave the GPU free during the test. Run `python3 -I tests/music_benchmark.py` on Linux or `.venv\Scripts\python.exe -I tests\music_benchmark.py` on Windows. The script times two six-second instrumentals per mode with identical prompts and seeds, then removes the test files.

Review the [Flash Community License](https://huggingface.co/ACE-Music/ACE-Music-V1-Flash/blob/main/LICENSE) and the terms for [ACE-Step](https://huggingface.co/ACE-Music/Ace-Step1.5), [YuE2](https://huggingface.co/m-a-p/YuE2-3B) and [additional models](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/v0.4.3/docs/catalog/models.md).

## Sound effects

Open **Effects → Models** and install a Stable Audio 3 model. Effects run locally without ACE Music. **Small SFX** specializes in sound effects. **Medium** is a larger general audio model. On an 8 GB GPU, **Medium · F16** uses memory-saving mode.

| Model | Download | Recommended total VRAM | Free VRAM for automatic GPU start |
| --- | ---: | ---: | ---: |
| Small SFX · Q8 | 1.68 GB | 3 GiB | 2 GiB |
| Small SFX · F16 | 2.36 GB | 4 GiB | 2.5 GiB |
| Medium · Q8 | 3.58 GB | 6 GiB | 4 GiB |
| Medium · F16 | 5.83 GB | 8 GiB | 5.75 GiB |

The optional installer downloads [audio.cpp](https://github.com/0xShug0/audio.cpp) to `runtime/sfx/` and the selected [GGUF model](https://huggingface.co/audio-cpp/audio.cpp-gguf) to `models/sfx/`. You can pause and resume downloads. NeuStimme checks the SHA-256 hashes before use. Review the [Stable Audio license](https://stability.ai/license) and [Gemma terms](https://ai.google.dev/gemma/terms) for the text encoder.

1. Edit one of the six English presets or describe a sound, its surroundings and how close it is. Try `Slow footsteps on wet gravel, close to the microphone, light rain in the distance.`
2. Choose 1–120 seconds and **Fast** (4 steps), **Balanced** (8) or **Detailed** (16). Leave the seed blank for a new variation or set a number to compare settings. For continuous sounds such as rainfall, enable **Create a loop** to crossfade the end into the beginning.
3. On Windows x64 and Linux x86-64, **Automatic** checks free VRAM before each job. It uses a dedicated Vulkan GPU if the threshold above is met. Otherwise it runs your selected model on the CPU. You can also choose Vulkan or CPU directly.
4. Generate the effect. In **History**, download a 44.1 kHz, 16-bit stereo WAV or choose **Add to Studio**. The **Sound effects** track keeps ambience separate from narration so it does not trigger music ducking.

### Layers & 3D sound

Open **Effects → Layers & 3D sound** to combine up to six effects in a 1–120 second scene on Windows or Linux. Pick clips from History or try **Thunderstorm**, **Night forest** or **Seashore**. Presets reuse matching effects. **Generate & mix** queues any new sounds locally. Mixing existing clips runs in the browser without a model.

Set the start time, volume and movement for each layer. **Loop** gently varies the level of continuous sounds. **Random intervals** repeats events such as thunder with varying pauses and levels. Clear the seed for a new pattern. Try **Around you** with headphones for binaural 3D movement. **Original stereo** keeps the source channels intact.

Listen to the result, download the stereo WAV, save it to History or send it to Studio as one clip. **Reuse text and settings** in History restores the editable layers in the same browser if their settings and source clips are available. Otherwise it loads the saved WAV as a single layer.

## Studio

Studio runs locally in your browser on Windows and Linux. Mix up to 120 clips across 12 tracks on a timeline of up to 30 minutes.

1. In **History**, choose **Add to Studio** on a speech recording, dialogue, song or sound effect. Drag more clips or individual stems from **Recordings** onto a track or use **+** to append them.
2. Drag a clip to move it or its edges to trim it. Click the ruler and press **S** to split the selected clip. For a crossfade, overlap two clips and fade the first out and the second in.
3. Place narration on a **Speech** track and background music on a **Music** track. **Lower music during speech** is on by default. Click a track name to adjust its type, tone or stereo balance.
4. Name the project and press **Ctrl+S** before closing the tab. Use **Projects** to reopen it or save a copy.
5. Choose **Export** for a 48 kHz stereo mix in WAV, FLAC (both 16-bit) or MP3. Track volume, mute and solo affect the export. Playback volume only affects the preview. Windows setup includes libsndfile via SoundFile. On Linux, MP3 export requires libsndfile with MP3 encoding enabled.

Enable **Auto mastering** in the export dialog to process the final mix. Preview and project tracks stay unchanged.

Saved projects in `data/projects/` reference the originals in `data/clips/`. To delete a recording from history, first remove it and its stems from all projects and save the changes. Deleting a project keeps the recordings.

## Whisper transcription

Under **Add voice**, drag the edges of the waveform to select 1–60 seconds. Preview, **Transcribe with Whisper** and saving use this selection. Open **Voices → Edit** to correct the name or transcript or replace the reference. If the audio or transcript changes, the studio rebuilds the voice profile on the next use. The language defaults to automatic detection. For short clips you can choose English or German explicitly. Check and edit the result before saving. Manual input remains available.

- **Windows x64** downloads the official [whisper.cpp 1.8.2 CPU package](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.2) on first use. No extra build is required.
- **Linux** needs `whisper-cli` on PATH. On distributions offering it, run `sudo apt install whisper.cpp-tools`. Alternatively place a working whisper.cpp CLI at `runtime/whisper/whisper-cli`, with its libraries if needed.
- The first use downloads the [multilingual Whisper Base Q5_1 model](https://huggingface.co/ggerganov/whisper.cpp) (~60 MB) into `models/`. Downloads are checked against SHA-256. Transcription runs locally on CPU without sending audio to an online service. Subsequent use works offline.

Whisper waits for any active recording and takes priority over new jobs. When less than 2 GiB of RAM or 1 GiB of VRAM is free, NeuStimme unloads the resident S2 model before transcription. After Whisper exits, the studio automatically reloads the same model and compute configuration when enough memory is available. You can use the transcript while it reloads. **Unload** cancels a pending reload.

## Privacy and licensing

The server listens on loopback only. Other users on the same computer may be able to access it. There is no login. Do not expose it to the network. A read-only remote preview may show HTTP 403. Use a browser **on the host computer**. Back up `data/` with the server stopped. It contains unencrypted voices, transcripts and output. Generation runs locally. Installing additional models and tools requires an internet connection.

This repository contains the studio and setup scripts. Setup fetches the engine and weights separately. See the [Fish Audio Research License](FISH-AUDIO-LICENSE.md), [notice](Notice.txt) and [upstream terms](https://huggingface.co/fishaudio/s2-pro/blob/main/LICENSE.md). Commercial use of the Fish Audio materials requires separate written permission from Fish Audio. Each dependency retains its own license.
