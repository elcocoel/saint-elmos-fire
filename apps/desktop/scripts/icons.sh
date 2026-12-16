#!/bin/bash
# Fire's icon files for one desktop, cut from packaging/icon.png (the drawing on a full square, 1024 px).
# usage: icons.sh <win|linux> <out>
# The drawing stays as it is. The corner and the margin are each system's own, so Fire is the size of its neighbours:
#   Windows  a square on Microsoft's 48 px icon grid is 42 px with 2 px corners
#            (learn.microsoft.com/windows/apps/design/iconography/app-icon-design)
#   Linux    a square in GNOME's app icon template is 104 of 128 with 8 px corners (developer.gnome.org/hig/guidelines/app-icons);
#            KDE's is 40 of 48. Below 48 px both leave less room around it.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd -P)"
system="${1:?win or linux}" out="${2:?output directory}"
drawing="$here/packaging/icon.png"
mkdir -p "$out"
# cut <size> <body> <corner> <file>: whole pixels around the body, so its edges stay sharp; Catrom keeps the letters crisp
# without dark rings. The corner is cut large and
# scaled down with the mask alone, so no colour from outside the drawing reaches the edge.
cut() {
    local size="$1" body="$2" corner="$3" file="$4" big
    big=$((body * 8))
    magick "$drawing" -filter Catrom -resize "${body}x${body}" \
        \( -size "${big}x${big}" xc:black -fill white -draw "roundrectangle 0,0 $((big - 1)),$((big - 1)) $corner,$corner" \
           -filter Box -resize "${body}x${body}" \) \
        -alpha off -compose CopyOpacity -composite -compose Over \
        -background none -gravity center -extent "${size}x${size}" -strip "PNG32:$file"
}
case "$system" in
    win)
        # Every size Windows draws from 100 to 200 percent and beyond (app-icon-construction, "Icon scaling"), each with its
        # body in whole, even pixels.
        files=()
        for pair in 16:14 20:18 24:22 30:26 32:28 36:32 40:36 48:42 60:52 64:56 72:64 80:70 96:84 128:112 256:224; do
            size="${pair%:*}" body="${pair#*:}"
            cut "$size" "$body" "$((size * 8 * 2 / 48))" "$out/win-$size.png"
            files+=("$out/win-$size.png")
        done
        magick "${files[@]}" "$out/icon.ico"
        cut 512 448 170 "$out/icon.png"
        rm "${files[@]}" ;;
    linux)
        # One PNG per hicolor size, so the .deb and .rpm install each one and docks never scale a lone 512 down.
        mkdir -p "$out/icons"
        for pair in 16:16 24:22 32:28 48:40 64:52 128:104 256:208 512:416; do
            size="${pair%:*}" body="${pair#*:}"
            cut "$size" "$body" "$((size * 8 * 8 / 128))" "$out/icons/${size}x${size}.png"
        done
        cp "$out/icons/512x512.png" "$out/icon.png"
        cp "$out/icons/24x24.png" "$out/tray.png"
        cp "$out/icons/48x48.png" "$out/tray@2x.png" ;;
    *) exit 2 ;;
esac
