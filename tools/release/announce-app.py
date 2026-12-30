#!/usr/bin/env python3
"""Announce new Windows and Linux apps to the ones already installed: one signed file per target.

usage: announce-app.py <installers folder> <output folder>

<installers folder> is package-desktop.sh's output. Every file is checked against its provenance.json. The output folder
gets everything these apps add to the release, under the public names: the installers and packages (hard links) and
`fire-app-<target>.json`. That one is an envelope like a payload's manifest, signed with the same key: the app's version
and, for each format, the published name, size and SHA-256. An installed app takes nothing else as an update
(apps/desktop/app-update.cjs). Run it with the payload key at hand (SPARKLE_BIN; FIRE_OFFLINE_KEY for a key file), after
the installers are final: a rebuilt installer needs a new announcement. Nothing is published here.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

# The public names, as candidate.cjs publishes them (INSTALLERS there). The first is the one announced; it has no version,
# so a link to latest/download/<name> never changes. A .deb and an .rpm also keep their own system's name, with the version.
# Windows' one installer holds both chips' apps: an old x64 Fire on an ARM computer gets the ARM one through it.
NAMES = {"win-x64": {"nsis": ["Fire-Setup-x64.exe", "Fire-Setup.exe"]}, "win-arm64": {"nsis": ["Fire-Setup.exe"]},
         "linux-x64": {"appimage": ["Fire.AppImage"], "deb": ["Fire.deb"], "rpm": ["Fire.rpm"]},
         "linux-arm64": {"appimage": ["Fire-arm64.AppImage"], "deb": ["Fire-arm64.deb"], "rpm": ["Fire-arm64.rpm"]}}


def main():
    installers, out = (Path(a).resolve() for a in sys.argv[1:])
    root = Path(__file__).resolve().parents[2]
    if out.exists():
        raise SystemExit(f"Output already exists: {out}")
    signer = Path(os.getenv("SPARKLE_BIN", root / ".gate/mac-app-2/build/SourcePackages/artifacts/sparkle/Sparkle/bin")) / "sign_update"
    args = ["--ed-key-file", os.environ["FIRE_OFFLINE_KEY"]] if os.getenv("FIRE_OFFLINE_KEY") else \
        ["--account", "com.dearsaintelmo.fire.payload"]
    made = json.loads((installers / "provenance.json").read_text())
    version = made["version"]
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as work:
        stage = Path(work) / "app"
        stage.mkdir()

        def publish(entry, file, names):
            source = installers / file
            digest = hashlib.sha256(source.read_bytes()).hexdigest()
            if digest != entry["sha256"]:
                raise SystemExit(f"{file} changed after package-desktop.sh")
            for name in names:
                if (stage / name).exists():
                    continue  # both Windows targets name the one installer
                try:
                    os.link(source, stage / name)
                except OSError:
                    shutil.copyfile(source, stage / name)
            return dict(name=names[0], bytes=source.stat().st_size, sha256=digest)

        for target, entry in sorted(made["targets"].items()):
            names = NAMES[target]
            main = next(iter(names))
            files = {main: publish(entry, entry["installer"], names[main])}
            for package, built in entry.get("packages", {}).items():
                name = Path(built["file"]).name
                if version not in name:
                    raise SystemExit(f"{name} is not version {version}")
                files[package] = publish(built, built["file"], [*names[package], name])
            content = Path(work) / "content"
            content.write_bytes(json.dumps(dict(kind="app", target=target, version=version, files=files),
                                           sort_keys=True, separators=(",", ":")).encode())
            signature = subprocess.check_output([signer, *args, "-p", content], text=True).strip()
            (stage / f"fire-app-{target}.json").write_text(json.dumps(dict(
                content=base64.b64encode(content.read_bytes()).decode(), signature=signature)) + "\n")
            print(f"{target} {version}: " + ", ".join(f["name"] for f in files.values()))
        stage.rename(out)


if __name__ == "__main__":
    main()
