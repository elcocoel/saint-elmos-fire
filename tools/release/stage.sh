#!/bin/bash
# Build and sign all five payloads (mac-arm64, win-x64, win-arm64, linux-x64, linux-arm64) from one clean export of one commit.
# usage: FIRE_RELEASE=X.Y.Z [FIRE_EDITION=alpha|dev] stage.sh <commit> <output folder> <native root>
#   FIRE_RELEASE is the number the release goes out under (its tag without the v), and this is the one place it is given: every
#   payload carries it (web/release.json; Settings and the Mac's Check for Updates show it), provenance.json records it, and
#   candidate.cjs refuses another tag. Only a dev build may go without.
#   The edition (engine/fire_engine/editions.json) is alpha unless FIRE_EDITION says dev; provenance.json records it, and
#   candidate.cjs assembles a release only from an alpha stage: every release on fire-releases is alpha.
#   Every release carries all five targets at the same commit and sequence; there is no Mac-only stage.
#   <native root>/{win-x64,win-arm64,linux-x64,linux-arm64}/ hold libparakeet.{dll,so}, the faster libparakeet-avx2 (x64) or -dotprod (arm64), libparakeet-vulkan,
#   PARAKEET-LICENSE and GGML-LICENSE (win-arm64: win-x64's two libparakeet-arm64 files), taken from the previous signed release (tar -xzf payload-<target>-<version>.tar.gz
#   ./engine/native/<file>), or built anew (apps/desktop/scripts/build-parakeet.sh). Their sha256 must be the commit's
#   (apps/desktop/scripts/parakeet-pins.json).
# Before any builder runs: native inputs present, release tooling identical to the commit (committed-sources.sh) and every
# guard in the commit's tools/release/guards.json passing from a clean export (candidate.cjs guards; all strict).
# All or none: the payloads, provenance.json and guards/ are written in a hidden sibling and appear at <output folder> only
# after all five targets succeed. Logs go to <output folder>.logs (kept on failure for diagnosis).
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:?commit}^{commit}")"
export SPARKLE_BIN="${SPARKLE_BIN:-$repo/.gate/mac-app-2/build/SourcePackages/artifacts/sparkle/Sparkle/bin}"  # the desktop signer runs from the export and cannot find it
out="${2:?output folder}" native="${3:?native root (all five targets are required)}"
targets=(mac-arm64 win-x64 win-arm64 linux-x64 linux-arm64)
export FIRE_EDITION="${FIRE_EDITION:-alpha}"
[[ "$FIRE_EDITION" == alpha || "$FIRE_EDITION" == dev ]] || { echo "Unknown edition: $FIRE_EDITION (alpha or dev)" >&2; exit 1; }
export FIRE_RELEASE="${FIRE_RELEASE:-}"
[[ "$FIRE_RELEASE" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || ( -z "$FIRE_RELEASE" && "$FIRE_EDITION" == dev ) ]] || {
    echo "Give the number this release goes out under: FIRE_RELEASE=X.Y.Z (got '$FIRE_RELEASE')" >&2; exit 1; }
[[ ! -e "$out" ]] || { echo "Output exists: $out" >&2; exit 1; }
native="$(cd "$native" && pwd -P)"
for t in win-x64 win-arm64 linux-x64 linux-arm64; do
    case "$t" in
        win-x64) libs=(libparakeet.dll libparakeet-avx2.dll libparakeet-arm64.dll libparakeet-arm64-dotprod.dll libparakeet-vulkan.dll) ;;
        win-arm64) libs=(libparakeet-arm64.dll libparakeet-arm64-dotprod.dll) ;;
        linux-x64) libs=(libparakeet.so libparakeet-avx2.so libparakeet-vulkan.so) ;;
        linux-arm64) libs=(libparakeet.so libparakeet-dotprod.so libparakeet-vulkan.so) ;;
    esac
    for f in "${libs[@]}" PARAKEET-LICENSE GGML-LICENSE; do
        [[ -s "$native/$t/$f" ]] || { echo "Missing native input: $native/$t/$f" >&2; exit 1; }
    done
done
# The builders that run from this checkout (not from the export) must be the commit's own bytes.
"$(dirname "$0")/committed-sources.sh" "$commit"
mkdir -p "$(dirname "$out")"
partial="$(mktemp -d "$(dirname "$out")/.$(basename "$out").partial.XXXXXX")"
work="$(mktemp -d)"; trap 'rm -rf "$work" ${partial:+"$partial"}' EXIT
log="${STAGE_LOG_DIR:-$out.logs}"; mkdir -p "$log"
# Strict guards (platform data, platform boundary) on the commit itself: a failure stops the build before it starts.
if ! node "$repo/tools/release/candidate.cjs" guards --commit "$commit" --out "$work/guards" > "$log/guards.log" 2>&1; then
    rm -rf "$log/guards"; [[ -d "$work/guards" ]] && cp -R "$work/guards" "$log/guards"
    echo "Guards failed at $commit; nothing was built. See $log/guards.log" >&2; exit 1
fi
mv "$work/guards" "$partial/guards"
sequence="$(git -C "$repo" rev-list --count "$commit")"
echo "$sequence" > "$log/version.log"
git -C "$repo" log --oneline -2 "$commit" >> "$log/version.log"
for t in "${targets[@]}"; do
    FIRE_NATIVE_DIR="$native/$t" FIRE_PUBLISH_OUT="$work/$t" \
        "$repo/apps/mac/scripts/publish-payload.sh" "$commit" "$t" > "$log/$t.log" 2>&1
    cp "$work/$t"/* "$partial/"
done
git -C "$repo" show "$commit:THIRD-PARTY-NOTICES.md" > "$work/notices.md"
python3 -I "$repo/tools/release/check_notices.py" "$work/notices.md" "$partial"/payload-*.tar.gz
(cd "$partial" && shasum -a 256 manifest*.json payload-*.tar.gz) | tee "$log/sha256.log"
python3 -I - "$repo" "$commit" "$sequence" "$partial" "$native" "$FIRE_EDITION" "$FIRE_RELEASE" "${targets[@]}" > "$partial/provenance.json" <<'PY'
import hashlib, json, os, platform, subprocess, sys
from pathlib import Path
repo, commit, sequence, out, native, edition, release, *targets = sys.argv[1:]
digest = lambda p: hashlib.sha256(Path(p).read_bytes()).hexdigest()
git = lambda *a: subprocess.check_output(["git", "-C", repo, *a], text=True).strip()
files = {}
for t in targets:
    manifest = "manifest.json" if t == "mac-arm64" else f"manifest-{t}.json"
    archive = f"payload-{commit}.tar.gz" if t == "mac-arm64" else f"payload-{t}-{commit}.tar.gz"
    files[t] = {"manifest": manifest, "manifestSha256": digest(Path(out, manifest)),
                "archive": archive, "archiveSha256": digest(Path(out, archive))}
    if t != "mac-arm64":
        files[t]["native"] = {f.name: digest(f) for f in sorted(Path(native, t).iterdir()) if f.is_file()}
print(json.dumps({"kind": "stage", "edition": edition, "release": release or None, "commit": commit, "tree": git("rev-parse", commit + "^{tree}"), "sequence": int(sequence),
                  "targets": files, "host": {"platform": sys.platform, "machine": platform.machine()},
                  "stagedAt": subprocess.check_output(["date", "-u", "+%Y-%m-%dT%H:%M:%SZ"], text=True).strip()},
                 indent=1, sort_keys=True))
PY
[[ ! -e "$out" ]] || { echo "Output appeared while staging: $out" >&2; exit 1; }
mv "$partial" "$out"; partial=""
echo "Staged all five targets at $commit (sequence $sequence, $FIRE_EDITION edition${FIRE_RELEASE:+, release $FIRE_RELEASE}): $out"
