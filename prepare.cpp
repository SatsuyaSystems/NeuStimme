// Build the standard s2.cpp profile without reserving VRAM for the transformer.
#include "s2_audio.h"
#include "s2_codec.h"
#include "s2_log.h"
#include "s2_voice.h"
#include <iostream>
#include <iterator>

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    s2::set_log_level(s2::LogLevel::Warning);
    s2::VoiceProfile voice;
    voice.transcript.assign(std::istreambuf_iterator<char>(std::cin), std::istreambuf_iterator<char>());
    if (voice.transcript.empty()) return 3;
    s2::AudioCodec codec;
    if (!codec.load(argv[1])) return 4;
    s2::AudioData audio;
    voice.sample_rate = codec.sample_rate();
    voice.num_codebooks = codec.num_codebooks();
    if (!s2::load_audio(argv[2], audio, voice.sample_rate)) return 5;
    if (!codec.encode(audio.samples.data(), static_cast<int32_t>(audio.samples.size()),
                      8, voice.codes, voice.T_prompt)) return 6;
    if (voice.T_prompt <= 0 ||
        voice.codes.size() != size_t(voice.T_prompt) * voice.num_codebooks) return 7;
    if (!voice.save(argv[3])) return 8;
    std::cout << voice.T_prompt << " frames\n";
    return 0;
}
