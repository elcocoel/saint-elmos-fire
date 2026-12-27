#!/bin/bash
# The released Mac code (the commit's own Payloads.swift) takes <new> from <active>, on the commit's own shell version.
# usage: verify-mac.sh <commit> <active folder> <new folder>
# <active folder> is a signed manifest.json + payload: the last public active payload, and separately the seed of the public
# Fire.dmg (a payload-only release keeps that DMG, so a fresh install starts from its seed).
# Repo and keys are the commit's own apps/mac/Release.xcconfig, which the shell's Info.plist is built from.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
here="$(cd "$(dirname "$0")" && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:?commit}^{commit}")"
active="$(cd "${2:?active folder}" && pwd -P)" next="$(cd "${3:?new folder}" && pwd -P)"
shell="$(git -C "$repo" show "$commit:apps/mac/project.yml" | awk '/MARKETING_VERSION:/{print $2; exit}')"
[[ -n "$shell" ]] || { echo "No MARKETING_VERSION in apps/mac/project.yml at $commit" >&2; exit 1; }
cfg() { git -C "$repo" show "$commit:apps/mac/Release.xcconfig" | awk -v k="$1" '$1 == k && $2 == "=" {print $3; exit}'; }
slug="$(cfg FIRE_RELEASE_REPO)"
keys="$(cfg FIRE_PAYLOAD_KEY),$(cfg FIRE_BACKUP_KEY)"
[[ -n "$slug" && "$keys" =~ ^[A-Za-z0-9+/=]{44},[A-Za-z0-9+/=]{44}$ ]] || {
    echo "Release.xcconfig at $commit lacks the release repository or payload keys" >&2; exit 1; }
# Stop only the scratch listener this script started (never "kill 0", the whole process group), then remove the scratch.
srv=""
work="$(mktemp -d)"
trap 'if [[ -n "$srv" ]]; then kill "$srv" 2>/dev/null || true; wait "$srv" 2>/dev/null || true; fi; rm -rf "$work"' EXIT
mkdir "$work/src"; git -C "$repo" show "$commit:apps/mac/Sources/Payloads.swift" > "$work/src/Payloads.swift"
cp "$here/verify-mac.swift" "$work/src/main.swift"
xcrun swiftc -O "$work/src/Payloads.swift" "$work/src/main.swift" -o "$work/verify-mac"
port=$((50000 + RANDOM % 10000))
(cd "$next" && exec python3 -m http.server "$port" --bind 127.0.0.1 >/dev/null 2>&1) & srv=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -sf "http://127.0.0.1:$port/manifest.json" -o /dev/null && break; sleep 0.5; done
mkdir "$work/run"
# What the update asks of the environment besides new files, said out loud.
[[ ! -f "$here/check_setup_change.py" ]] || python3 -I "$here/check_setup_change.py" "$commit" "$active" || true
"$work/verify-mac" "$active" "$next" "$shell" "$slug" "$keys" "$work/run" "http://127.0.0.1:$port/manifest.json"
