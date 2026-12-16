#!/bin/bash
# Build both code and web assets from one immutable git export.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:-HEAD}^{commit}")"
# An optional reviewed export lets the stage-one gate run before its first commit.
# A content suffix keeps this private preview distinct from an immutable git version.
archive="${2:-}"
if [[ -n "$archive" ]]; then
    digest="$(shasum -a 256 "$archive")"
    commit="$commit-dev-${digest:0:16}"
fi
data="${FIRE_DIR:-$HOME/Library/Application Support/Fire}"
mkdir -p "$data/payload" "$data/rt"
for name in .venv .venv-asr-latest; do
    if [[ ! -e "$data/rt/$name" ]]; then
        [[ -x "$repo/$name/bin/python" ]]
        ln -s "$repo/$name" "$data/rt/$name" || [[ -x "$data/rt/$name/bin/python" ]]
    fi
done
build="$(mktemp -d "$data/payload/.build.XXXXXXXX")"
trap 'rm -rf "$build"' EXIT
dest="$data/payload/$commit"
if [[ ! -d "$dest" ]]; then
    if [[ -n "$archive" ]]; then
        tar -xf "$archive" -C "$build"
    else
        git -C "$repo" archive "$commit" | tar -x -C "$build"
    fi
    [[ -x "$build/engine/start" ]] || { echo 'Choose a commit containing the stage-1 engine/start.' >&2; exit 1; }
    for name in .venv .venv-asr-latest; do
        [[ -x "$repo/$name/bin/python" ]]
        ln -s "../../rt/$name" "$build/$name"
    done
    ln -s "$repo/engine/models" "$build/engine/models"
    mkdir -p "$build/node_modules/@elmo"
    shopt -s dotglob nullglob
    for entry in "$repo"/node_modules/*; do
        [[ "${entry##*/}" == @elmo ]] || ln -s "$entry" "$build/node_modules/"
    done
    for entry in "$repo"/node_modules/@elmo/*; do
        ln -s "$(readlink "$entry")" "$build/node_modules/@elmo/${entry##*/}"
    done
    (cd "$build/apps/fire" && npm run build -- --outDir "$build/web")
    # Keep rename and pointer replacement on the same filesystem.
    python3 - "$build" "$dest" <<'PYMOVE'
import errno, os, sys
try:
    os.rename(*sys.argv[1:])
except OSError as error:
    if error.errno not in {errno.ENOTEMPTY, errno.EEXIST}:
        raise
PYMOVE
fi
[[ -x "$dest/engine/start" && -r "$dest/web/index.html" ]]
python3 - "$data/payload" "$commit" <<'PY'
import os, sys, uuid
from pathlib import Path
root, version = Path(sys.argv[1]), sys.argv[2]
temp = root / (".current." + uuid.uuid4().hex)
temp.symlink_to(version)
os.replace(temp, root / "current")
PY
echo "$dest"
