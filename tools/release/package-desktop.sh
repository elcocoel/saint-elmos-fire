#!/bin/bash
# Windows/Linux installers from a clean export of a commit (never the working tree). Stage only: nothing is published.
# Linux targets build three formats from one unpacked app: the AppImage, a .deb and an .rpm (rpmbuild must be on PATH).
# usage: package-desktop.sh <commit> <payload folder> <output folder> [targets...]   (default: win-x64 linux-x64 linux-arm64)
# Each installer's FirstPayload is that target's signed manifest + archive from the stage.sh folder. node_modules is linked
# from the repo's apps/desktop (dependencies only; run `npm ci` there if it is missing or the lockfile changed).
# Writes <output>/provenance.json: each installer's digest, the seed (FirstPayload) it embeds, and the install identity;
# a Linux target's .deb and .rpm are listed under `packages` with the same seed (they hold the same unpacked app).
# Then the one who holds the payload key runs announce-app.py on <output>: without its signed announcements the apps out
# there never hear of these installers.
set -euo pipefail
umask 022   # the export's file modes end up in the packages
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
commit="$(git -C "$repo" rev-parse --verify "${1:?commit}^{commit}")"
payload="$(cd "${2:?payload folder}" && pwd -P)"; mkdir -p "${3:?output folder}"; out="$(cd "$3" && pwd -P)"
shift 3; targets=("$@"); [[ ${#targets[@]} -gt 0 ]] || targets=(win-x64 linux-x64 linux-arm64)
for t in "${targets[@]}"; do
    [[ "$t" != linux-* ]] || command -v rpmbuild >/dev/null || { echo "$t: the .rpm needs rpmbuild on PATH (a Linux host, or brew install rpm)" >&2; exit 1; }
done
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
git -C "$repo" archive "$commit" | tar -x -C "$work"
git -C "$repo" show "$commit:apps/desktop/package-lock.json" | cmp - "$repo/apps/desktop/package-lock.json" || { echo "node_modules lockfile differs from the commit's" >&2; exit 1; }
ln -s "$repo/apps/desktop/node_modules" "$work/apps/desktop/node_modules"
for t in "${targets[@]}"; do
    feed="$work/feed-$t"; mkdir "$feed"
    cp "$payload/manifest-$t.json" "$payload"/payload-"$t"-*.tar.gz "$feed/"
    FIRE_BUILD_PYTHON="${FIRE_BUILD_PYTHON:-$repo/.venv/bin/python}" \
        "$work/apps/desktop/scripts/package.sh" "$t" "$feed" "$out/$t"
done
for t in "${targets[@]}"; do
    unpacked=linux-unpacked; [[ "$t" != win-x64 ]] || unpacked=win-unpacked; [[ "$t" != linux-arm64 ]] || unpacked=linux-arm64-unpacked
    python3 -I "$repo/tools/release/check_notices.py" "$work/THIRD-PARTY-NOTICES.md" "$out/$t/$unpacked"
done
(cd "$out" && find . -type f \( -name '*.exe' -o -name '*.AppImage' -o -name '*.deb' -o -name '*.rpm' \) -print0 | xargs -0 shasum -a 256)
python3 -I - "$repo" "$commit" "$payload" "$out" "$work/apps/desktop" "${targets[@]}" > "$out/provenance.json" <<'PY'
import hashlib, json, os, subprocess, sys
from pathlib import Path
repo, commit, payload, out, desktop, *targets = sys.argv[1:]
digest = lambda p: hashlib.sha256(Path(p).read_bytes()).hexdigest()
installer = {"win-x64": ("Fire-Setup-x64.exe", "win-unpacked"), "linux-x64": ("Fire-linux-x86_64.AppImage", "linux-unpacked"),
             "linux-arm64": ("Fire-linux-arm64.AppImage", "linux-arm64-unpacked")}
identity_js = ("const b=require(process.argv[1]);const p=require(process.argv[2]);"
               "console.log(JSON.stringify({appId:b.appId,productName:b.productName,installFolder:p.name,"
               "executableName:(b.win||{}).executableName,artifact:process.argv[3]==='--win'?b.nsis.artifactName:b.linux.artifactName}))")
result = {"kind": "installers", "commit": commit, "version": json.loads(Path(desktop, "package.json").read_text())["version"], "targets": {}}
for t in targets:
    name, unpacked = installer[t]
    exe = Path(out, t, name)
    seed = Path(out, t, unpacked, "resources", "FirstPayload")
    manifest = f"manifest-{t}.json"
    archive = next(Path(payload).glob(f"payload-{t}-*.tar.gz")).name
    flag = "--win" if t == "win-x64" else "--linux"
    identity = json.loads(subprocess.check_output(["node", "-e", identity_js, f"{desktop}/builder.cjs", f"{desktop}/package.json", flag],
                                                  env={**os.environ, "FIRE_PACKAGE_INPUT": "/nonexistent"}, text=True))
    result["targets"][t] = {"installer": f"{t}/{name}", "sha256": digest(exe), "bytes": exe.stat().st_size, "identity": identity,
                            "seed": {"manifest": manifest, "manifestSha256": digest(seed / manifest),
                                     "archive": archive, "archiveSha256": digest(seed / archive),
                                     "files": sorted(f.name for f in seed.iterdir())}}
    if t != "win-x64":
        packages = {}
        for kind, pattern in (("deb", "*.deb"), ("rpm", "*.rpm")):
            found = sorted(Path(out, t).glob(pattern))
            if len(found) != 1:
                raise SystemExit(f"{t}: expected one {kind}, found {[f.name for f in found]}")
            packages[kind] = {"file": f"{t}/{found[0].name}", "sha256": digest(found[0]), "bytes": found[0].stat().st_size}
        result["targets"][t]["packages"] = packages
print(json.dumps(result, indent=1, sort_keys=True))
PY
