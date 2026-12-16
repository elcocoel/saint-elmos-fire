#!/bin/bash
# Sign nested Mach-O files and bundles from the inside out.
set -euo pipefail
app="${1:?app}" mac="$(cd "$(dirname "$0")/.." && pwd -P)"
identity=B8F498CE9A75B6D2B5E0BDF86C5297B118F12370
sign=( /usr/bin/codesign --force --timestamp --options runtime --sign "$identity" )
# Keep build-machine paths and debug symbols out of the signed app.
executable="$(plutil -extract CFBundleExecutable raw "$app/Contents/Info.plist")"
/usr/bin/strip -S "$app/Contents/MacOS/$executable" "$app/Contents/MacOS/hud-modifier-monitor"
frameworks="$app/Contents/Frameworks"
while IFS= read -r -d '' path; do
    case "$path" in
        *.framework|*.xpc|*.app) "${sign[@]}" "$path";;
        *) if [[ -f "$path" && ! -L "$path" ]] && /usr/bin/file -b "$path" | /usr/bin/grep -q 'Mach-O'; then "${sign[@]}" "$path"; fi;;
    esac
done < <(find "$frameworks" -depth \( -type d -o -type f \) -print0)
for helper in "$app/Contents/MacOS/hud-modifier-monitor" "$app/Contents/Helpers/uv"; do
    "${sign[@]}" "$helper"
    codesign --verify --strict "$helper"
    [[ "$(codesign -dvv "$helper" 2>&1 | sed -n 's/^TeamIdentifier=//p')" == 8A58BDNCCC ]]
done
"${sign[@]}" --entitlements "$mac/Fire.entitlements" "$app"
codesign --verify --deep --strict "$app"
codesign -d --entitlements - --xml "$app" | grep -q com.apple.security.device.audio-input
