#!/bin/bash
# Build and stage locally. Apple's notary service is the only release destination contacted.
set -euo pipefail
mac="$(cd "$(dirname "$0")/.." && pwd -P)"
repo="$(cd "$mac/../.." && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:?usage: release.sh <commit>}^{commit}")"
dist="${FIRE_DIST_DIR:-$repo/.gate/mac-app-2/distribution}"
derived="${FIRE_DERIVED:-$repo/.gate/mac-app-2/build}"
mkdir -p "$dist"
work="$(mktemp -d "$dist/.release.XXXXXXXX")"
cleanup() {
    if [[ $? == 0 ]]; then rm -rf "$work"; else echo "Release diagnostics retained in $work" >&2; fi
}
trap cleanup EXIT
cd "$mac"
dmgbuild="${FIRE_DMGBUILD:-$repo/.gate/mac-app-2/dmg-venv/bin/dmgbuild}"
if [[ ! -x "$dmgbuild" ]]; then
    echo "Install scripts/requirements-dmg.txt in .gate/mac-app-2/dmg-venv or set FIRE_DMGBUILD." >&2
    exit 1
fi
export FIRE_DMGBUILD="$dmgbuild"
test -n "$(awk '/^FIRE_RELEASE_REPO = /{print $3}' Release.xcconfig)"
scripts/test-shell.sh
xcodegen generate
xcodebuild -project Fire.xcodeproj -scheme Fire -configuration Release -derivedDataPath "$derived" \
    -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO clean build
export SPARKLE_BIN="$derived/SourcePackages/artifacts/sparkle/Sparkle/bin"
export FIRE_PUBLISH_OUT="$work/first-payload"
scripts/publish-payload.sh "$commit"
app="$work/Fire.app"
ditto "$derived/Build/Products/Release/Fire.app" "$app"
test "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == com.elementarycomplexity.fire
mkdir -p "$app/Contents/Helpers"
"${FIRE_BUILD_PYTHON:-$repo/.venv/bin/python}" -I "$repo/engine/fire_engine/boxes/__main__.py" fetch-uv "$app/Contents/Helpers"
ditto "$FIRE_PUBLISH_OUT" "$app/Contents/Resources/FirstPayload"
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
cp "$FIRE_PUBLISH_OUT/"* "$work/updates/"
mv "$work/updates" "$dist/updates-$build"
for product in "$work/Fire-$version.dmg"*; do mv "$product" "$dist/"; done
printf '%s\n' "$dist/Fire-$version.dmg"
