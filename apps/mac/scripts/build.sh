#!/bin/bash
# Headless production build. Stage one signs locally, with notarization in stage three.
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:-$(cd ../.. && pwd)/.gate/mac-app-1/build}"
xcodegen generate
xcodebuild -project Fire.xcodeproj -scheme Fire -configuration Release -derivedDataPath "$out" \
    -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO clean build
app="$out/Build/Products/Release/Fire.app"
# The signing identity (a certificate's SHA-1 or name in this machine's keychain) comes from the environment.
identity="${FIRE_SIGN_IDENTITY:?set FIRE_SIGN_IDENTITY to the codesign identity (security find-identity -v -p codesigning)}"
codesign --force --timestamp --options runtime --sign "$identity" "$app/Contents/MacOS/hud-modifier-monitor"
codesign --force --timestamp --options runtime --sign "$identity" --entitlements Fire.entitlements "$app"
codesign --verify --deep --strict --verbose=2 "$app"
