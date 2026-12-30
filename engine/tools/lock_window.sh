#!/bin/bash
# The window's lock and the libraries that come later (the splash readies only
# the window; the voice libraries come with the voice downloads).
#
#   Mac:      engine/requirements.txt                    -> engine/requirements.lock   (what the splash installs)
#             fire_engine/boxes/locks/layers/<name>.in     -> layers/<name>.txt
#   Windows,  fire_engine/boxes/locks/desktop/core.in      -> desktop/<target>/core.txt  (the splash, per target)
#   Linux:    fire_engine/boxes/locks/desktop/layers/<name>.in -> desktop/<target>/layers/<name>.txt
#
# A layer (fire_engine/boxes/libraries.py) is installed into the window's venv by what needs it: "turn" by the core box
# (turn detection's feature extractor, and the Hugging Face cache reader), "kokoro" by Kokoro's box, "voice-id" when
# someone records their voice. Each is resolved against its window lock (-c), so every package they share is the same
# version, and installs with --no-deps on top of it. <name>.exclude names packages left out of a resolution: onnxruntime's
# sympy (inference never imports it), mlx-audio's librosa chain (numba, llvmlite, scikit-learn: Kokoro never imports them).
# A target whose layer can't be the others' has its own <name>.in and <name>.exclude in desktop/<target>/layers/.
# KEEP=<a file of name==version lines> holds those versions as well (every version of the previous lock was kept).
#
#   engine/tools/lock_window.sh [mac|win-x64|win-arm64|linux-x64|linux-arm64 ...]     (all of them by default)
set -euo pipefail
engine="$(cd "$(dirname "$0")/.." && pwd)"
locks="$engine/fire_engine/boxes/locks"
keep=()
[[ -n "${KEEP:-}" ]] && keep=(-c "$KEEP")
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
pins() { grep -E '^[A-Za-z0-9_.-]+(\[[^]]*\])?==' "$1" | sed -E 's/ .*//' > "$2"; }
excludes() { [[ -f "$1" ]] && printf '%s\n' --excludes "$1" || true; }

mac() {
    export MACOSX_DEPLOYMENT_TARGET=15.4  # the app's floor (Ogg Opus); some wheels start at 14
    local compile=(uv pip compile -q --python-version 3.12.13 --python-platform aarch64-apple-darwin --generate-hashes
                   --no-header ${keep[@]+"${keep[@]}"})
    {
        echo "# The window's libraries, and only those: engine/tools/lock_window.sh mac."
        "${compile[@]}" $(excludes "$engine/requirements.exclude") "$engine/requirements.txt"
    } > "$work/requirements.lock"
    mv "$work/requirements.lock" "$engine/requirements.lock"
    pins "$engine/requirements.lock" "$work/window.txt"
    for input in "$locks"/layers/*.in; do
        local name; name="$(basename "$input" .in)"
        {
            echo "# Layer \"$name\" on the window's venv (fire_engine/boxes/libraries.py): engine/tools/lock_window.sh mac."
            "${compile[@]}" -c "$work/window.txt" $(excludes "$locks/layers/$name.exclude") "$input"
        } > "$work/$name.txt"
        mv "$work/$name.txt" "$locks/layers/$name.txt"
    done
}

desktop() {
    local target="$1" triple
    case "$target" in
        win-x64) triple=x86_64-pc-windows-msvc ;;
        win-arm64) triple=aarch64-pc-windows-msvc ;;
        linux-x64) triple=x86_64-unknown-linux-gnu ;;
        linux-arm64) triple=aarch64-unknown-linux-gnu ;;
    esac
    local d="$locks/desktop"
    local compile=(uv pip compile -q --python-version 3.12.13 --python-platform "$triple" --no-header --no-annotate
                   --generate-hashes --index https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match
                   ${keep[@]+"${keep[@]}"})
    "${compile[@]}" $(excludes "$d/core.exclude") "$d/core.in" -o "$d/$target/core.txt"
    pins "$d/$target/core.txt" "$work/$target-window.txt"
    mkdir -p "$d/$target/layers"
    for input in "$d"/layers/*.in; do
        local name from; name="$(basename "$input" .in)" from="$d/layers"
        [[ ! -f "$d/$target/layers/$name.in" ]] || from="$d/$target/layers"  # this target's own
        "${compile[@]}" -c "$work/$target-window.txt" $(excludes "$from/$name.exclude") "$from/$name.in" \
            -o "$d/$target/layers/$name.txt"
    done
}

for target in "${@:-mac win-x64 win-arm64 linux-x64 linux-arm64}"; do
    for one in $target; do
        case "$one" in
            mac) mac ;;
            win-x64|win-arm64|linux-x64|linux-arm64) desktop "$one" ;;
            *) echo "unknown target $one" >&2; exit 2 ;;
        esac
    done
done
