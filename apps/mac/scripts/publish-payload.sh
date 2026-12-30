#!/bin/bash
set -euo pipefail
mac="$(cd "$(dirname "$0")/.." && pwd -P)"
repo="$(cd "$mac/../.." && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:?usage: publish-payload.sh <commit>}^{commit}")"
target="${2:-mac-arm64}"
case "$target" in
    mac-arm64) ;;
    win-x64|win-arm64|linux-x64|linux-arm64)
        exec "$repo/apps/desktop/scripts/publish.sh" "$commit" "$target" ;;
    *) echo "Unknown payload target: $target" >&2; exit 2 ;;
esac
out="${FIRE_PUBLISH_OUT:-$repo/.gate/mac-app-2/releases/$commit}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
src="$(FIRE_PAYLOAD_OUT="$work" "$mac/scripts/make-release-payload.sh" "$commit")"
FIRE_MINIMUM_SHELL="$(git -C "$repo" show "$commit:apps/mac/Release.xcconfig" | awk '/^FIRE_MINIMUM_SHELL = /{print $3}')"
export FIRE_MINIMUM_SHELL
"$mac/scripts/sign-payload.sh" "$src" "$commit" "$(git -C "$repo" rev-list --count "$commit")" "$out"
printf '%s\n' "$out"
