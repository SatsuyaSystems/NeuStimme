#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
export CUDAToolkit_ROOT="$PWD/runtime/cuda"
export PATH="$PWD/runtime/cmake/data/bin:$PWD/runtime/ninja/data/bin:$CUDAToolkit_ROOT/bin:$PATH"
export LD_LIBRARY_PATH="$CUDAToolkit_ROOT/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
cmake -S s2.cpp -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DS2_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES="${CUDA_ARCH:-native}" -DGGML_NATIVE=ON \
  -DGGML_CUDA_NCCL=OFF -DGGML_CUDA_FA_ALL_QUANTS=OFF -DGGML_CCACHE=OFF \
  -DCMAKE_CUDA_COMPILER="$CUDAToolkit_ROOT/bin/nvcc" -DCUDAToolkit_ROOT="$CUDAToolkit_ROOT"
cmake --build build --parallel "${JOBS:-6}" --target s2
./compile-profile.sh
build/s2 --help
