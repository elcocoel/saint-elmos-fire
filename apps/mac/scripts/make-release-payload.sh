#!/bin/bash
# Build the runtime files and Fire page from the same immutable commit.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:?usage: make-release-payload.sh <commit>}^{commit}")"
out="${FIRE_PAYLOAD_OUT:-$repo/.gate/mac-app-2/payloads}"
mkdir -p "$out"
work="$(mktemp -d "$out/.build.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
src="$work/src"
mkdir -p "$src"
git -C "$repo" archive "$commit" | tar -x -C "$src"
[[ -x "$src/engine/start" && -x "$src/engine/bootstrap" && -s "$src/engine/requirements.lock" ]] || {
    echo "Commit $commit does not contain the release bootstrap and lockfile." >&2
    exit 1
}
FIRE_BUILD_PYTHON="${FIRE_BUILD_PYTHON:-$repo/.venv/bin/python}" \
    bash "$src/apps/mac/scripts/assemble-payload.sh" "$src" "$repo/node_modules" "$work/payload"
# Folder name is also the version the shell reports. Refuse to replace a published version.
[[ ! -e "$out/$commit" ]]
mv "$work/payload" "$out/$commit"
printf '%s\n' "$out/$commit"
