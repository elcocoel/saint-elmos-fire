#!/bin/bash
# Resolve one platform profile with the same uv and Python as the release.
set -euo pipefail
target="${1:?target}" profile="${2:?worker name}"
case "$target" in
    win-x64) triple=x86_64-pc-windows-msvc ;;
    win-arm64) triple=aarch64-pc-windows-msvc ;;
    linux-x64) triple=x86_64-unknown-linux-gnu ;;
    linux-arm64) triple=aarch64-unknown-linux-gnu ;;
    *) exit 2 ;;
esac
case "$target $profile" in  # x64 there too, translated: PyTorch's torchaudio, and soxr, have no ARM version for Windows
    "win-arm64 chatterbox"|"win-arm64 voxcpm2") triple=x86_64-pc-windows-msvc ;;
esac
case "$profile" in
    chatterbox-cuda) index=cu126 ;;
    voxcpm2-cuda) index=cu130 ;;
    core) echo "The window's lock and its layers: engine/tools/lock_window.sh $target" >&2; exit 2 ;;
    asr-latest|chatterbox|voxcpm2|kitten) index=cpu ;;
    listener-arm64) index=cpu; [ "$target" = win-x64 ] || exit 2; triple=aarch64-pc-windows-msvc ;;  # boxes/own_chip.py
    *) exit 2 ;;
esac
d="$(cd "$(dirname "$0")/../../../engine/fire_engine/boxes/locks/desktop" && pwd)"
uv pip compile --python-version 3.12.13 --python-platform "$triple" --no-header --no-annotate --generate-hashes \
  --index "https://download.pytorch.org/whl/$index" --index-strategy unsafe-best-match "$d/$profile.in" -o "$d/$target/$profile.txt"
