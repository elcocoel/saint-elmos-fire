#!/bin/bash
# Build in an exported tree. Workspace dependency links exist only during Vite's build.
set -euo pipefail
src="${1:?export}" deps="${2:?node_modules}" dest="${3:?output}"
mkdir -p "$src/node_modules/@elmo" "$dest/packages"
shopt -s nullglob dotglob
for entry in "$deps"/*; do
    [[ "${entry##*/}" == @elmo ]] || ln -s "$entry" "$src/node_modules/"
done
for entry in "$deps"/@elmo/*; do
    ln -s "$(readlink "$entry")" "$src/node_modules/@elmo/${entry##*/}"
done
(cd "$src/apps/fire" && NODE_OPTIONS=--max-old-space-size=2048 "$src/node_modules/.bin/vite" build --outDir "$dest/web") >&2
# The release's number, from stage.sh: in the page's folder, so a release that changes only the page stays one.
if [[ -n "${FIRE_RELEASE:-}" ]]; then
    [[ "$FIRE_RELEASE" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "FIRE_RELEASE is not a release number: $FIRE_RELEASE" >&2; exit 1; }
    printf '{"release":"%s"}\n' "$FIRE_RELEASE" > "$dest/web/release.json"
fi
cp -R "$src/engine" "$dest/"
cp -R "$src/packages/saint-elmo-contract" "$dest/packages/"
cp "$src/THIRD-PARTY-NOTICES.md" "$dest/"
# Test recordings and development measurements are unnecessary at runtime.
rm -rf "$dest/engine/tests" "$dest/engine/tools/no_change"
# Nothing in Fire reaches the set-aside Portugal Portuguese loader and the script that checks it.
rm -f "$dest/engine/tools/chatterbox_regional.py" "$dest/engine/tools/gate_chatterbox_ptpt.py"
rm -rf "$dest/packages/saint-elmo-contract/tools"
compiler="${FIRE_BUILD_PYTHON:-$(cd "$(dirname "$0")/../../.." && pwd)/.venv/bin/python}"
# The edition is the build's one choice (engine/fire_engine/editions.json): alpha unless FIRE_EDITION says dev.
"$compiler" -I "$src/tools/release/apply_edition.py" "$dest" "${FIRE_EDITION:-alpha}" >&2
"$compiler" -I -B "$src/tools/release/check_connected_updates.py" "$dest/engine" >&2  # stdout carries only the payload path
"$compiler" "$(dirname "$0")/compile-payload.py" "$dest"
for name in models '.venv*' node_modules __pycache__; do
    [[ -z "$(find "$dest" -name "$name" -print -quit)" ]] || { echo "Unexpected $name in payload." >&2; exit 1; }
done
[[ -z "$(find "$dest" ! -type f ! -type d -print -quit)" && -s "$dest/web/index.html" && -s "$dest/THIRD-PARTY-NOTICES.md" ]]
