#!/bin/bash
# Build an unsigned test installer, with no upload step.
set -euo pipefail
umask 022   # what a package installs for root must be readable by everyone who opens Fire
here="$(cd "$(dirname "$0")/.." && pwd -P)"
repo="$(cd "$here/../.." && pwd -P)"
target="${1:?win-x64, linux-x64 or linux-arm64}" feed="${2:?signed feed directory}" out="${3:?output directory}"
case "$target" in win-x64) platform=--win ;; linux-x64|linux-arm64) platform=--linux ;; *) exit 2 ;; esac
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$out"
export FIRE_INSTALLER_OUT="$(cd "$out" && pwd -P)" FIRE_PACKAGE_INPUT="$work"
cp -R "$feed" "$work/FirstPayload"
python3 "$here/scripts/fetch-uv.py" "$target" "$work/helpers"
compiler="${FIRE_BUILD_PYTHON:-$repo/.venv/bin/python}"
"$compiler" - "$here/broker.py" "$work/broker.pyc" <<'PY'
import py_compile, sys
assert sys.version_info[:3] == (3, 12, 13)
py_compile.compile(sys.argv[1], cfile=sys.argv[2], dfile="broker.py", doraise=True)
PY
"$here/scripts/icons.sh" "${platform#--}" "$work"
# The .deb's Debian changelog: one entry for this shell version, dated by the build (SOURCE_DATE_EPOCH when given).
version="$(node -p 'require(process.argv[1]).version' "$here/package.json")"
when="$(LC_ALL=C date -u -r "${SOURCE_DATE_EPOCH:-$(date +%s)}" '+%a, %d %b %Y %H:%M:%S +0000' 2>/dev/null || date -u -d "@${SOURCE_DATE_EPOCH:-$(date +%s)}" -R)"
printf 'fire-desktop (%s) stable; urgency=medium\n\n  * Fire desktop shell %s.\n\n -- %s  %s\n' "$version" "$version" \
    "$(node -p 'require(process.argv[1]).linux.maintainer' "$here/builder.cjs")" "$when" > "$work/changelog"
cd "$here"
export CSC_IDENTITY_AUTO_DISCOVERY=false NODE_OPTIONS=--max-old-space-size=1024
args=(--config builder.cjs "$platform" "--${target##*-}" --publish never)
if [[ "$platform" == --linux ]]; then
    # The static AppImage runtime, on both chips: the legacy one needs libfuse.so.2 (and on arm64 an unversioned
    # libz.so), which fresh Ubuntu 22.04 and later don't have, so the AppImage wouldn't open there.
    args+=(-c.toolsets.appimage=1.0.3)
    # electron-builder runs rpmbuild in en_US.UTF-8 on a Mac, where its file recognition fails on the packages' own
    # scripts ("invalid character range") and no .rpm is made: rpmbuild itself runs in the C locale.
    if rpmbuild="$(command -v rpmbuild)"; then
        mkdir "$work/bin"; printf '#!/bin/sh\nLC_ALL=C exec "%s" "$@"\n' "$rpmbuild" > "$work/bin/rpmbuild"; chmod +x "$work/bin/rpmbuild"
        export PATH="$work/bin:$PATH"
    fi
fi
node_modules/.bin/electron-builder "${args[@]}"
