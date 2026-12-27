#!/usr/bin/env bash
# Fire by finger on a booted Simulator (apps/ios/finger): names bring the keyboard, a held finger opens the menu.
#   apps/ios/scripts/finger.sh <simulator udid> [phone pairing link]
# The app is installed there and paired (or give the link of Settings' pairing code), with a chat open. Headless and
# silent: no Simulator window, and the app runs with -silent.
set -euo pipefail
udid="${1:?a booted Simulator udid}"
here="$(cd "$(dirname "$0")/../finger" && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/fire-finger.XXXXXX")"
trap 'rm -rf "$out"' EXIT
cp -R "$here"/. "$out"
clang -fobjc-arc -framework Foundation "$out/keyboard.m" -o "$out/keyboard"
"$out/keyboard" "$udid" 0 "$(xcode-select -p)"
xcrun simctl terminate "$udid" com.dearsaintelmo.fire.phone 2>/dev/null || true
xcrun simctl launch "$udid" com.dearsaintelmo.fire.phone -silent >/dev/null
[ $# -lt 2 ] || { sleep 2; xcrun simctl openurl "$udid" "$2"; }
(cd "$out" && xcodegen --quiet)
xcodebuild test -project "$out/Finger.xcodeproj" -scheme Finger -destination "id=$udid" -derivedDataPath "$out/build" \
  >"$out/log" 2>&1 || { grep -E "error:|failed|Failing" "$out/log" | sort -u | head -20; exit 1; }
grep -E "^Test Case .*passed" "$out/log"
