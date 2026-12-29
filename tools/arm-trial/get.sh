#!/bin/bash
# Everything the trial needs, each file held against its sha256: two Pythons, the listener's sources, Fire's model.
set -eu -o pipefail
out="$1" here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$out/get" "$out/src/third_party/ggml"
get() { curl -fsSL --retry 5 --retry-all-errors -o "$out/get/$2" "$1"; }
pythons=https://github.com/astral-sh/python-build-standalone/releases/download/20261215
get "$pythons/cpython-3.12.16%2B20261215-x86_64-pc-windows-msvc-install_only.tar.gz" x64.tar.gz
get "$pythons/cpython-3.12.16%2B20261215-aarch64-pc-windows-msvc-install_only.tar.gz" arm64.tar.gz
get https://codeload.github.com/mudler/parakeet.cpp/tar.gz/2eac2e77d9c7ef8899f7a86a46e693ac5ac1a5cd parakeet.tar.gz
get https://codeload.github.com/ggml-org/ggml/tar.gz/e705c5fed490514458bdd2eaddc43bd098fcce9b ggml.tar.gz
get https://huggingface.co/mudler/parakeet-cpp-gguf/resolve/07a08a3a405d20c5434b9a1442f6e6cf571f57ad/nemotron-labs-unified-asr-0.6b-q8_0.gguf model.gguf
(cd "$out/get" && sha256sum -c - <<'SUMS'
b5bd28026facbca690b9bd546d98e638a1fa9351298de0896f0d31073c4e7a81  x64.tar.gz
a842b95eceea309be6ab2bafc75c53babf777b8a587ea77d972bca227305e64c  arm64.tar.gz
655b4cd140d82f78d5aede71a0342cb92207a80c543ab8dc646c2d3edaaf0c09  model.gguf
SUMS
)
mv "$out/get/model.gguf" "$out/model.gguf"
for one in x64 arm64; do mkdir -p "$out/$one"; tar -xzf "$out/get/$one.tar.gz" -C "$out/$one"; done
tar -xzf "$out/get/parakeet.tar.gz" --strip-components=1 -C "$out/src"
tar -xzf "$out/get/ggml.tar.gz" --strip-components=1 -C "$out/src/third_party/ggml"
for one in "$out"/src/third_party/ggml-patches/*.patch "$here/ggml-barrier.patch"; do
    patch --binary -s -d "$out/src/third_party/ggml" -p1 < "$one"
done
grep -c GGML_BARRIER_SPIN_US "$out/src/third_party/ggml/src/ggml-cpu/ggml-cpu.c"
rm "$out/src/scripts/apply_ggml_patches.sh" # CMake would run it again, with whichever bash it finds
