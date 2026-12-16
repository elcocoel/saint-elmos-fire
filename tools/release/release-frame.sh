#!/bin/bash
# Mac app frame: build, sign, notarize, staple, zip, DMG and appcast from a clean export of a commit.
# usage: release-frame.sh <commit> <payload folder>   (payload folder = a stage.sh output; its mac manifest.json + payload-<sha>.tar.gz become FirstPayload)
# Unlike apps/mac/scripts/release.sh this never builds from the working tree and never re-signs a payload.
# Env: FIRE_DIST_DIR (default .gate/mac-app-2/distribution), FIRE_DERIVED, FIRE_DMGBUILD, FIRE_BUILD_PYTHON.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:?commit}^{commit}")"
payload="$(cd "${2:?payload folder}" && pwd -P)"
dist="${FIRE_DIST_DIR:-$repo/.gate/mac-app-2/distribution}"
derived="${FIRE_DERIVED:-$repo/.gate/mac-app-2/build}"
dmgbuild="${FIRE_DMGBUILD:-$repo/.gate/mac-app-2/dmg-venv/bin/dmgbuild}"
py="${FIRE_BUILD_PYTHON:-$repo/.venv/bin/python}"
[[ -x "$dmgbuild" ]] || { echo "Install requirements-dmg.txt in .gate/mac-app-2/dmg-venv or set FIRE_DMGBUILD." >&2; exit 1; }
mkdir -p "$dist"
work="$(mktemp -d "$dist/.release.XXXXXXXX")"
cleanup() { if [[ $? == 0 ]]; then rm -rf "$work"; else echo "Release diagnostics retained in $work" >&2; fi; }
trap cleanup EXIT
# Clean export: the only source of the shell, scripts and uv recipe.
exp="$work/export"; mkdir "$exp"; git -C "$repo" archive "$commit" | tar -x -C "$exp"
mac="$exp/apps/mac"
# The payload must be the signed one from stage.sh, and its manifest must name a commit contained in this export's history.
mkdir "$work/first-payload"
cp "$payload/manifest.json" "$work/first-payload/"
pc="$(python3 -c 'import json,sys,base64;print(json.loads(base64.b64decode(json.load(open(sys.argv[1]))["content"]))["version"])' "$payload/manifest.json")"
cp "$payload/payload-$pc.tar.gz" "$work/first-payload/"
git -C "$repo" merge-base --is-ancestor "$pc" "$commit" || { echo "Payload commit $pc is not an ancestor of $commit" >&2; exit 1; }
export FIRE_DMGBUILD="$dmgbuild"
cd "$mac"
test -n "$(awk '/^FIRE_RELEASE_REPO = /{print $3}' Release.xcconfig)"
scripts/test-shell.sh
xcodegen generate
xcodebuild -project Fire.xcodeproj -scheme Fire -configuration Release -derivedDataPath "$derived" \
    -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO clean build
export SPARKLE_BIN="$derived/SourcePackages/artifacts/sparkle/Sparkle/bin"
app="$work/Fire.app"
ditto "$derived/Build/Products/Release/Fire.app" "$app"
test "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == com.elementarycomplexity.fire
mkdir -p "$app/Contents/Helpers"
"$py" -I "$exp/engine/fire_engine/boxes/__main__.py" fetch-uv "$app/Contents/Helpers"
ditto "$work/first-payload" "$app/Contents/Resources/FirstPayload"
scripts/sign-app.sh "$app"
version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
build="$(plutil -extract CFBundleVersion raw "$app/Contents/Info.plist")"
zip="Fire-$version-$build.zip"
[[ ! -e "$dist/Fire-$version.dmg" && ! -e "$dist/updates-$build" ]]
ditto -c -k --sequesterRsrc --keepParent "$app" "$work/submission.zip"
xcrun notarytool submit "$work/submission.zip" --keychain-profile constellation-notary --wait --output-format json > "$dist/app-notary-$build.json"
test "$(plutil -extract status raw "$dist/app-notary-$build.json")" == Accepted
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl -a -vvv "$app"
mkdir "$work/updates"
ditto -c -k --sequesterRsrc --keepParent "$app" "$work/updates/$zip"
scripts/verify_distribution.sh "$work/updates/$zip"
FIRE_DIST_DIR="$work" scripts/make_dmg.sh "$app"
release_repo="$(awk '/^FIRE_RELEASE_REPO = /{print $3}' Release.xcconfig)"
"$SPARKLE_BIN/generate_appcast" --account com.dearsaintelmo.fire.sparkle \
    --download-url-prefix "https://github.com/$release_repo/releases/latest/download/" "$work/updates"
cp "$work/first-payload/"* "$work/updates/"
mv "$work/updates" "$dist/updates-$build"
for product in "$work/Fire-$version.dmg"*; do mv "$product" "$dist/"; done
printf '%s\n' "$dist/Fire-$version.dmg"
