#!/bin/bash
# Stage the signed bytes for GitHub Releases.
set -euo pipefail
src="${1:?payload folder}" version="${2:?version}" serial="${3:?sequence}" out="${4:?output folder}"
mac="$(cd "$(dirname "$0")/.." && pwd -P)"
config="$mac/Release.xcconfig"
repo="$(awk '/^FIRE_RELEASE_REPO = /{print $3}' "$config")"
bin="${SPARKLE_BIN:-$mac/../../.gate/mac-app-2/build/SourcePackages/artifacts/sparkle/Sparkle/bin}"
[[ -s "$src/engine/requirements.lock" && -s "$src/web/index.html" && -z "$(find "$src" ! -type f ! -type d -print -quit)" ]]
[[ "$version" =~ ^[a-f0-9]{40,64}$ && "$serial" =~ ^[1-9][0-9]*$ && -n "$repo" && ! -e "$out" ]]
mkdir -p "$(dirname "$out")"
tmp="$(mktemp -d "$(dirname "$out")/.sign.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
archive="payload-$version.tar.gz"
COPYFILE_DISABLE=1 tar --no-xattrs --no-acls --no-fflags -czf "$tmp/$archive" -C "$src" .
sign=( "$bin/sign_update" --account com.dearsaintelmo.fire.payload -p )
if [[ -n "${FIRE_OFFLINE_KEY:-}" ]]; then sign=( "$bin/sign_update" --ed-key-file "$FIRE_OFFLINE_KEY" -p ); fi
signature="$("${sign[@]}" "$tmp/$archive")"
minimum="${FIRE_MINIMUM_SHELL:-$(awk '/^FIRE_MINIMUM_SHELL = /{print $3}' "$config")}"
python3 - "$tmp" "$version" "$serial" "$minimum" "$signature" "$repo" <<'PY'
import hashlib, json, sys
from pathlib import Path
folder, version, sequence, minimum, sig, repo = sys.argv[1:]
p = Path(folder) / f"payload-{version}.tar.gz"
manifest = dict(version=version, sequence=int(sequence), minimumShell=minimum, archiveSignature=sig,
                bytes=p.stat().st_size, sha256=hashlib.sha256(p.read_bytes()).hexdigest(),
                # GitHub's latest link twice: the second is a retry, and every Mac shell needs exactly two.
                archives=[f"https://github.com/{repo}/releases/latest/download/{p.name}"] * 2)
(Path(folder)/"metadata.bin").write_bytes(json.dumps(manifest,sort_keys=True,separators=(",",":")).encode())
PY
signature="$("${sign[@]}" "$tmp/metadata.bin")"
python3 - "$tmp" "$signature" "${FIRE_CHANNEL:-stable}" <<'PY'
import base64,json,sys
from pathlib import Path
folder=Path(sys.argv[1])
name={"stable":"manifest.json","beta":"manifest-beta.json"}[sys.argv[3]]
metadata=folder/"metadata.bin"
(folder/name).write_text(json.dumps(dict(content=base64.b64encode(metadata.read_bytes()).decode(),signature=sys.argv[2]))+"\n")
metadata.unlink()
PY
mv "$tmp" "$out"
