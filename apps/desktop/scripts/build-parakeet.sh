#!/bin/bash
# Run on a Linux build host with native GCC and (for cross builds) the target's GNU toolchain.
set -eu -o pipefail
target="${1:?target}" out="${2:?output directory}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$out" "$work/src"
out="$(cd "$out" && pwd)"
fetch() {
    curl -fsSL --retry 3 "https://codeload.github.com/$1/tar.gz/$2" |
        tar -xz --strip-components=1 -C "$3"
}
fetch mudler/parakeet.cpp 2eac2e77d9c7ef8899f7a86a46e693ac5ac1a5cd "$work/src"
fetch ggml-org/ggml e705c5fed490514458bdd2eaddc43bd098fcce9b "$work/src/third_party/ggml"
for patchfile in "$work/src"/third_party/ggml-patches/*.patch; do
    patch -s -d "$work/src/third_party/ggml" -p1 < "$patchfile"
done
flags=()
case "$target" in
    win-x64)
        # Ubuntu's MinGW headers expose SetThreadInformation without its optional power-throttling types.
        sed -i '/#if _WIN32_WINNT >= 0x0602/{N;s/#if _WIN32_WINNT >= 0x0602\n        THREAD_POWER_THROTTLING_STATE/#if _WIN32_WINNT >= 0x0602 \&\& defined(THREAD_POWER_THROTTLING_CURRENT_VERSION)\n        THREAD_POWER_THROTTLING_STATE/;P;D;}' "$work/src/third_party/ggml/src/ggml-cpu/ggml-cpu.c"
        flags+=(-DCMAKE_SYSTEM_NAME=Windows -DCMAKE_SYSTEM_PROCESSOR=x86_64
        -DCMAKE_C_COMPILER=x86_64-w64-mingw32-gcc-posix -DCMAKE_CXX_COMPILER=x86_64-w64-mingw32-g++-posix
        -DCMAKE_SHARED_LINKER_FLAGS=-static) ;;
    linux-x64) flags+=(-DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=x86_64
        -DCMAKE_C_COMPILER=x86_64-linux-gnu-gcc -DCMAKE_CXX_COMPILER=x86_64-linux-gnu-g++) ;;
    linux-arm64) [[ "$(uname -m)" == aarch64 ]] ;;
    *) exit 2 ;;
esac
cmake -G Ninja -S "$work/src" -B "$work/build" -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF \
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DPARAKEET_SHARED=ON -DPARAKEET_BUILD_CLI=OFF -DGGML_BACKEND_DL=OFF -DBUILD_SHARED_LIBS=OFF -DPARAKEET_BUILD_SERVER=OFF -DPARAKEET_WITH_CED=OFF \
    -DPARAKEET_WITH_VOICEDETECT=OFF "${flags[@]}"
cmake --build "$work/build" --target parakeet --parallel 4
find "$work/build" -type f \( -name libparakeet.so -o -name libparakeet.dll \) -exec cp '{}' "$out/" \;
cp "$work/src/LICENSE" "$out/PARAKEET-LICENSE"
cp "$work/src/third_party/ggml/LICENSE" "$out/GGML-LICENSE"
