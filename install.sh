#!/usr/bin/env bash
# NeuStimme — Neuinstallation bzw. Prüfung im eigenen Projektordner
set -euo pipefail
umask 077
cpu=0
rebuild=0
for flag in "$@"; do
  case "$flag" in
    --cpu) cpu=1;;
    --rebuild) rebuild=1;;
    *) echo "Usage: ./install.sh [--cpu] [--rebuild]" >&2; exit 2;;
  esac
done
cd -- "$(dirname -- "$0")"
for util in python3 git gcc g++ patch curl tar xz sha256sum; do
  command -v "$util" >/dev/null || { echo "Es fehlt $util." >&2; exit 1; }
done
python3 -c 'import sys,ctypes; assert sys.version_info >= (3,11); ctypes.CDLL("libsndfile.so.1"); ctypes.CDLL("libSoundTouchDll.so.1")'
mkdir -p models runtime logs data
revision=2c33261938da1a41d713768b1b391b4d368d7d2c
if [[ ! -d s2.cpp ]]; then
  git init -q s2.cpp
  git -C s2.cpp remote add origin https://github.com/rodrigomatta/s2.cpp.git
  git -C s2.cpp fetch --depth 1 origin "$revision"
  git -C s2.cpp checkout -q --detach FETCH_HEAD
fi
if [[ "$(git -C s2.cpp rev-parse HEAD)" != "$revision" ]]; then
  echo 'Andere s2.cpp-Version gefunden. Vorhandener Quellcode bleibt unverändert.' >&2
  exit 1
fi
if [[ ! -f s2.cpp/ggml/CMakeLists.txt ]]; then
  git -C s2.cpp submodule update --init --depth 1
fi
echo 'f24e08099d45a8adf3f52f5f0b03276e433bb9d689bb15fcbcc48ce58744588b  s2.cpp/tokenizer.json' | sha256sum -c -
model=models/s2-pro-q4_k_m.gguf
sha=83963e1b7cec980b41eb2163d617e2b6241bfd1564dd880e5b43fc4834807bd9
if [[ ! -f "$model" ]]; then
  curl -fL --retry 5 --connect-timeout 20 --continue-at - \
    'https://huggingface.co/rodrigomt/s2-pro-gguf/resolve/a7320690b5585b03b20ed6484b55926f3015f48d/s2-pro-q4_k_m.gguf?download=true' -o "$model.part"
  echo "$sha  $model.part" | sha256sum -c -
  mv "$model.part" "$model"
else
  echo "$sha  $model" | sha256sum -c -
fi
if ((cpu)); then
  cmake -S . -B build/cpu -DCMAKE_BUILD_TYPE=Release -DS2_CUDA=OFF
  cmake --build build/cpu --parallel "${JOBS:-4}" --target s2 prepare-profile
  install -m 700 build/cpu/bin/{s2,prepare-profile} build/
  build/s2 --help >/dev/null
  echo cpu >build/backend.txt
  echo "CPU setup complete. Run ./start.sh"
  exit 0
fi
if [[ ! -x runtime/cuda/bin/nvcc || ! -e runtime/cuda/lib/libcublas.so || ! -x runtime/cmake/data/bin/cmake || ! -x runtime/ninja/data/bin/ninja ]]; then
  python3 -I tools.py
fi
if [[ ! -x build/s2 || ! -x build/prepare-profile || "$rebuild" == 1 || ( -f build/backend.txt && "$(cat build/backend.txt)" == cpu ) ]]; then
  ./build.sh
fi
LD_LIBRARY_PATH="$PWD/runtime/cuda/lib" build/s2 --help >/dev/null
echo cuda >build/backend.txt
echo 'Setup complete. Run ./start.sh'
