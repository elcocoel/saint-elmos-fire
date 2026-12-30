#!/bin/bash
# Run on a Linux build host with native GCC and (for cross builds) the target's GNU toolchain. win-arm64: on a Mac, with
# llvm-mingw 20261215 (ucrt, macos-universal), cmake 4.2.1 and ninja 1.13.0 first on PATH.
# usage: build-parakeet.sh <win-x64|win-arm64|linux-x64|linux-arm64> <output directory> [baseline|avx2|dotprod|vulkan]
#   win-arm64: the listener's files for Windows on ARM, which the win-x64 payload carries beside its own.
#   A release carries two levels: baseline, and avx2 (x64) or dotprod (arm64). Which one runs is chosen when the listener starts (native_library in
#   engine/fire_engine/desktop_platform.py). And vulkan, for graphics cards (engine/fire_engine/boxes/graphics.py); not for
#   win-arm64 (the reason is in that file). It needs Ubuntu 24.04's libvulkan-dev, glslc and spirv-headers, also for Windows. parakeet-pins.json holds the sha256 of what a release carries.
set -eu -o pipefail
target="${1:?target}" out="${2:?output directory}" level="${3:-baseline}"
here="$(cd "$(dirname "$0")" && pwd)"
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
patch -s -d "$work/src/third_party/ggml" -p1 < "$here/ggml-barrier.patch"
flags=() suffix= headers= strip=
# Each x64 build here is a cross build to CMake, and ggml then leaves out every instruction set it isn't told to use: its
# baseline is x86-64 as it was in 2003. ggml's own way to carry several (GGML_CPU_ALL_VARIANTS) needs its processor part in
# separate files, and parakeet.cpp calls that part directly, so it doesn't link that way.
case "$level" in
    baseline) ;;
    avx2)
        [[ "$target" == *-x64 ]] || { echo "$target has no $level" >&2; exit 2; }
        flags+=(-DGGML_SSE42=ON -DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON -DGGML_BMI2=ON) ;;
    dotprod)  # ARM's of 2017; without it ggml's floor is the first 64-bit ARM
        [[ "$target" == *-arm64 ]] || { echo "$target has no $level" >&2; exit 2; }
        flags+=(-DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16) ;;
    vulkan)  # one for AMD, Intel and NVIDIA. The little that stays on the processor runs on every one: the baseline's instructions.
        [[ "$target" != win-arm64 ]] || { echo "$target has no $level" >&2; exit 2; }
        # Left out by the maker, and other C++ libraries than his don't bring it along.
        sed -i '1i #include <atomic>' "$work/src/third_party/ggml/src/ggml-vulkan/ggml-vulkan.cpp"
        flags+=(-DPARAKEET_GGML_VULKAN=ON) strip=" -s" ;;
    *) echo "unknown level $level" >&2; exit 2 ;;
esac
[[ "$level" == baseline ]] || suffix="-$level"
case "$target" in
    win-x64)
        # Ubuntu's MinGW headers expose SetThreadInformation without its optional power-throttling types.
        sed -i '/#if _WIN32_WINNT >= 0x0602/{N;s/#if _WIN32_WINNT >= 0x0602\n        THREAD_POWER_THROTTLING_STATE/#if _WIN32_WINNT >= 0x0602 \&\& defined(THREAD_POWER_THROTTLING_CURRENT_VERSION)\n        THREAD_POWER_THROTTLING_STATE/;P;D;}' "$work/src/third_party/ggml/src/ggml-cpu/ggml-cpu.c"
        flags+=(-DCMAKE_SYSTEM_NAME=Windows -DCMAKE_SYSTEM_PROCESSOR=x86_64
        -DCMAKE_C_COMPILER=x86_64-w64-mingw32-gcc-posix -DCMAKE_CXX_COMPILER=x86_64-w64-mingw32-g++-posix
        "-DCMAKE_SHARED_LINKER_FLAGS=-static$strip -Wl,--no-insert-timestamp")
        if [[ "$level" == vulkan ]]; then  # the headers are the same on every system; the loader comes with Windows' graphics driver
            mkdir -p "$work/vulkan/include"
            cp -R /usr/include/vulkan /usr/include/vk_video /usr/include/spirv "$work/vulkan/include/"
            printf 'LIBRARY vulkan-1.dll\nEXPORTS\nvkGetInstanceProcAddr\nvkCmdCopyBuffer\nvkGetPhysicalDeviceFeatures2\n' > "$work/vulkan/vulkan-1.def"
            x86_64-w64-mingw32-dlltool -d "$work/vulkan/vulkan-1.def" -l "$work/vulkan/libvulkan-1.a"
            headers=" -I$work/vulkan/include"
            flags+=("-DVulkan_INCLUDE_DIR=$work/vulkan/include" "-DVulkan_LIBRARY=$work/vulkan/libvulkan-1.a"
            "-DVulkan_GLSLC_EXECUTABLE=$(command -v glslc)" -DSPIRV-Headers_DIR=/usr/share/cmake/SPIRV-Headers)
        fi ;;
    win-arm64)  # clang, as llama.cpp builds for it: gcc has no Windows on ARM. The library needs only what Windows brings.
        flags+=(-DCMAKE_SYSTEM_NAME=Windows -DCMAKE_SYSTEM_PROCESSOR=ARM64
        -DCMAKE_C_COMPILER=aarch64-w64-mingw32-clang -DCMAKE_CXX_COMPILER=aarch64-w64-mingw32-clang++
        "-DCMAKE_SHARED_LINKER_FLAGS=-static -s -Wl,--no-insert-timestamp")
        suffix="-arm64$suffix" ;;
    linux-x64) flags+=(-DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=x86_64
        -DCMAKE_C_COMPILER=x86_64-linux-gnu-gcc -DCMAKE_CXX_COMPILER=x86_64-linux-gnu-g++) ;;
    linux-arm64) [[ "$(uname -m)" == aarch64 ]] ;;
    *) exit 2 ;;
esac
# The same bytes every time: no name of this folder in them, and no time of the build.
export CFLAGS="-ffile-prefix-map=$work=." CXXFLAGS="-ffile-prefix-map=$work=.$headers" LDFLAGS="$strip"
cmake -G Ninja -S "$work/src" -B "$work/build" -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF \
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DPARAKEET_SHARED=ON -DPARAKEET_BUILD_CLI=OFF -DGGML_BACKEND_DL=OFF -DBUILD_SHARED_LIBS=OFF -DPARAKEET_BUILD_SERVER=OFF -DPARAKEET_WITH_CED=OFF \
    -DPARAKEET_WITH_VOICEDETECT=OFF "${flags[@]}"
cmake --build "$work/build" --target parakeet --parallel "$(nproc 2>/dev/null || echo 4)"
# Threads that wait for one that has no processor: it must not take for ever (ggml-barrier.patch). Where this host can run it.
if [[ "$level" != vulkan && "$target" == linux-* && "${target#linux-}" == "$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')" ]]; then
    archive() { find "$work/build" -name "$1" -print -quit; }
    gcc -O2 -I"$work/src/third_party/ggml/include" "$here/threadpool_oversubscription.c" "$(archive libggml-cpu.a)" \
        "$(archive libggml.a)" "$(archive libggml-base.a)" -lstdc++ -lm -lpthread -o "$work/threads"
    timeout 15 taskset -c 0,1 "$work/threads" || { echo "Threads wait for ever at ggml's barrier" >&2; exit 1; }
fi
case "$target" in win-*) kind=dll ;; *) kind=so ;; esac
cp "$(find "$work/build" -type f -name "libparakeet.$kind")" "$out/libparakeet$suffix.$kind"
cp "$work/src/LICENSE" "$out/PARAKEET-LICENSE"
cp "$work/src/third_party/ggml/LICENSE" "$out/GGML-LICENSE"
