#!/bin/bash
set -eu
payload="${1:?compiled payload}" target="${2:?target}" native="${3:?native runtime folder}"
case "$target" in
    win-x64) libs=(libparakeet.dll libparakeet-avx2.dll libparakeet-arm64.dll libparakeet-arm64-dotprod.dll libparakeet-vulkan.dll) ;;
    win-arm64) libs=(libparakeet-arm64.dll libparakeet-arm64-dotprod.dll) ;;
    linux-x64) libs=(libparakeet.so libparakeet-avx2.so libparakeet-vulkan.so) ;;
    linux-arm64) libs=(libparakeet.so libparakeet-dotprod.so libparakeet-vulkan.so) ;;
    *) exit 2 ;;
esac
# The commit names the bytes: a library left over from an older release, or built from something else, stops here.
python3 -I - "$(dirname "$0")/parakeet-pins.json" "$target" "$native" "${libs[@]}" <<'PY'
import hashlib, json, sys
from pathlib import Path
pins, target, native, *libs = sys.argv[1:]
want = json.loads(Path(pins).read_text())[target]
if sorted(want) != sorted(libs):
    sys.exit(f"parakeet-pins.json names {sorted(want)} for {target}, not {sorted(libs)}")
for name in libs:
    file = Path(native, name)
    if not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != want[name]:
        sys.exit(f"{file} is not the {name} parakeet-pins.json names for {target}")
PY
dest="$payload/engine/native"
mkdir -p "$dest"
for lib in "${libs[@]}"; do cp "$native/$lib" "$dest/"; done
cp "$native/PARAKEET-LICENSE" "$native/GGML-LICENSE" "$dest/"
python3 "$(dirname "$0")/fetch-native.py" "$target" "$dest"
runtimes=()
case "$target" in
    win-x64) runtimes=(vcrt) ;;
    win-arm64) runtimes=(vcrt vcrt-x64) ;;  # the Better voice runs in an x64 Python there
esac
for runtime in ${runtimes[@]+"${runtimes[@]}"}; do
    # Microsoft's C++ runtime, app-local: every Fire venv adds this folder (fire_engine/desktop_vcrt.py).
    cp "$(dirname "$0")/vcrt-LICENSE.txt" "$dest/$runtime/LICENSE.txt"
    test "$(cd "$dest/$runtime" && LC_ALL=C ls | tr '\n' ' ')" = "LICENSE.txt concrt140.dll msvcp140.dll msvcp140_1.dll msvcp140_2.dll msvcp140_atomic_wait.dll msvcp140_codecvt_ids.dll vcomp140.dll "
done
locks="$payload/engine/fire_engine/boxes/locks"
cp "$locks/desktop/$target/core.txt" "$payload/engine/requirements.lock"
for t in win-x64 win-arm64 linux-x64 linux-arm64; do
    if [[ "$target" != "$t" ]]; then rm -rf "$locks/desktop/$t"; fi
done
rm -f "$locks"/*.txt "$locks/desktop"/*.in
