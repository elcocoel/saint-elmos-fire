#!/bin/bash
set -eu
payload="${1:?compiled payload}" target="${2:?target}" native="${3:?native runtime folder}"
case "$target" in win-x64) exe=libparakeet.dll ;; linux-x64|linux-arm64) exe=libparakeet.so ;; *) exit 2 ;; esac
test -s "$native/$exe"
dest="$payload/engine/native"
mkdir -p "$dest"
cp "$native/$exe" "$native/PARAKEET-LICENSE" "$native/GGML-LICENSE" "$dest/"
python3 "$(dirname "$0")/fetch-native.py" "$target" "$dest"
if [[ "$target" == win-x64 ]]; then
    # Microsoft's C++ runtime, app-local: every Fire venv adds this folder (fire_engine/desktop_vcrt.py).
    cp "$(dirname "$0")/vcrt-LICENSE.txt" "$dest/vcrt/LICENSE.txt"
    test "$(cd "$dest/vcrt" && LC_ALL=C ls | tr '\n' ' ')" = "LICENSE.txt concrt140.dll msvcp140.dll msvcp140_1.dll msvcp140_2.dll msvcp140_atomic_wait.dll msvcp140_codecvt_ids.dll vcomp140.dll "
fi
locks="$payload/engine/fire_engine/boxes/locks"
cp "$locks/desktop/$target/core.txt" "$payload/engine/requirements.lock"
for t in win-x64 linux-x64 linux-arm64; do
    if [[ "$target" != "$t" ]]; then rm -rf "$locks/desktop/$t"; fi
done
rm -f "$locks"/*.txt "$locks/desktop"/*.in
