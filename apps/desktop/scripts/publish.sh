#!/bin/bash
# Desktop payload assembly uses the same immutable export and Python compiler as the Mac.
# This is the payload only. The app around it is announced by tools/release/announce-app.py, after package-desktop.sh.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:?commit}^{commit}")"
target="${2:?target}"
native="${FIRE_NATIVE_DIR:?Set to the directory containing the target libparakeet build}"
out="${FIRE_PUBLISH_OUT:-$repo/.gate/desktop-1/releases/$target/$commit}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/export"
git -C "$repo" archive "$commit" | tar xf - -C "$work/export"
src="$(FIRE_PAYLOAD_OUT="$work/output" "$repo/apps/mac/scripts/make-release-payload.sh" "$commit")"
bash "$work/export/apps/desktop/scripts/target-payload.sh" "$src" "$target" "$native"
python3 "$work/export/apps/desktop/scripts/sign-payload.py" "$src" "$target" "$commit" "$(git -C "$repo" rev-list --count "$commit")" "$out"
echo "$out"
