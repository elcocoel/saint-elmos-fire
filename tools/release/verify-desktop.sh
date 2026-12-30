#!/bin/bash
# The released desktop updater (the commit's own payload.cjs) on each target: GitHub feed, archive retry after a 503, staged restart.
# usage: verify-desktop.sh <commit> <active feeds folder> <new feeds folder> <native root> [targets...]
#   (default targets: win-x64 win-arm64 linux-x64 linux-arm64)
# <feeds folders> hold the signed manifest-<target>.json and payload-<target>-<version>.tar.gz files. The active folder is the
# last public release (its assets folder); the new one is the stage.sh output.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
here="$(cd "$(dirname "$0")" && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:?commit}^{commit}")"
active="$(cd "${2:?active feeds}" && pwd -P)" next="$(cd "${3:?new feeds}" && pwd -P)" native="$(cd "${4:?native root}" && pwd -P)"
shift 4; targets=("$@"); [[ ${#targets[@]} -gt 0 ]] || targets=(win-x64 win-arm64 linux-x64 linux-arm64)
# payload.cjs loads tar from this checkout's node_modules: it must be installed from the commit's lockfile.
git -C "$repo" show "$commit:apps/desktop/package-lock.json" | cmp -s - "$repo/apps/desktop/package-lock.json" || {
    echo "apps/desktop/package-lock.json differs from the commit's" >&2; exit 1; }
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
shell="$(git -C "$repo" show "$commit:apps/desktop/package.json" | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])')"
mkdir "$work/desktop"; git -C "$repo" show "$commit:apps/desktop/payload.cjs" > "$work/desktop/payload.cjs"
for t in "${targets[@]}"; do
    case "$t" in win-x64|win-arm64|linux-x64|linux-arm64) ;; *) echo "Not a desktop target: $t" >&2; exit 2 ;; esac
    # A target's first release has no earlier one to update from: nothing in the active folder carries its name.
    compgen -G "$active/*$t*" >/dev/null || { echo "$t: its first release, no earlier one to update from"; continue; }
    NODE_PATH="$repo/apps/desktop/node_modules" node "$here/verify-desktop.cjs" "$work/desktop/payload.cjs" "$commit" "$repo" \
        "$active" "$next" "$native" "$t" "$shell"
done
