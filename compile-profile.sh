#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
target="${1:-build/prepare-profile}"
g++ -std=c++17 -O2 -DGGML_USE_CUDA -Is2.cpp/include -Is2.cpp/ggml/include -Is2.cpp/ggml/src \
  prepare.cpp build/CMakeFiles/s2.dir/src/s2_{audio,codec,log,voice}.cpp.o \
  -Lbuild/ggml/src -Lbuild/ggml/src/ggml-cuda \
  -Wl,-rpath,"$PWD/build/ggml/src:$PWD/build/ggml/src/ggml-cuda:$PWD/runtime/cuda/lib" \
  -lggml -lggml-cpu -lggml-cuda -lggml-base -pthread -o "$target"
