#!/usr/bin/env python3
"""Says out loud when a release changes what the splash sets up: any lock the window's environment is made from, against
the last public release's. Such a release asks more of an update than new files, so it is tried without internet before it
ships; every other one starts on the environment that is there. It never blocks: a changed lock is allowed, not noticing
it is not.

usage: check_setup_change.py <commit> <last public release's commit, or its folder with manifest.json>
"""

from __future__ import annotations

import base64
import json
import re
import subprocess
import sys
from pathlib import Path

DESKTOP = "engine/fire_engine/boxes/locks/desktop"
LAYERS = ("turn", "kokoro", "voice-id")
#: What each platform's splash syncs: the window's own lock, and the voice's libraries an update keeps beside it.
LOCKS = {
    "mac-arm64": ("engine/requirements.lock", "engine/fire_engine/boxes/locks/layers"),
    **{target: (f"{DESKTOP}/{target}/core.txt", f"{DESKTOP}/{target}/layers") for target in ("win-x64", "win-arm64", "linux-x64", "linux-arm64")},
}
_PIN = re.compile(r"^([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?(?:==([^\s;\\]+)| @ (\S+))", re.MULTILINE)


def git(repo: Path, *args: str) -> str | None:
    done = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    return done.stdout if done.returncode == 0 else None


def released(where: str) -> str:
    """The commit a public release was built from: its manifest's version."""
    folder = Path(where)
    if not folder.is_dir():
        return where
    envelope = json.loads((folder / "manifest.json").read_text())
    return json.loads(base64.b64decode(envelope["content"]))["version"]


def changes(repo: Path, before: str, after: str) -> dict[str, list[str]]:
    """Per platform, each package that came, went or changed, and the file it is in."""
    out: dict[str, list[str]] = {}
    for platform, (window, layers) in LOCKS.items():
        for path in (window, *(f"{layers}/{name}.txt" for name in LAYERS)):
            old, new = git(repo, "show", f"{before}:{path}"), git(repo, "show", f"{after}:{path}")
            if old == new:
                continue
            was, now = ({name.lower(): version or url for name, version, url in _PIN.findall(text or "")} for text in (old, new))
            said = [f"+ {name} {now[name]}" for name in sorted(now.keys() - was.keys())]
            said += [f"- {name} {was[name]}" for name in sorted(was.keys() - now.keys())]
            said += [f"~ {name} {was[name]} -> {now[name]}" for name in sorted(was.keys() & now.keys()) if was[name] != now[name]]
            # The Mac's stamp is the file's own digest: a changed comment sets up again too.
            out.setdefault(platform, []).append(f"{path}: {', '.join(said) or 'the same packages, other lines'}")
    return out


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    repo = Path(__file__).resolve().parents[2]
    after, before = argv[0], released(argv[1])
    for commit in (after, before):
        if git(repo, "cat-file", "-e", f"{commit}^{{commit}}") is None:
            print(f"This checkout has no commit {commit}; fetch it first.", file=sys.stderr)
            return 1
    found = changes(repo, before, after)
    if not found:
        print(f"setup: unchanged since {before[:9]}; an update starts on the environment that is there.")
        return 0
    print("=" * 88)
    print(f"SETUP CHANGES IN THIS RELEASE, against the last public one ({before[:9]}):")
    for platform, lines in found.items():
        print(f"  {platform}")
        print("\n".join(f"    {line}" for line in lines))
    print("Before it ships: update a ready machine from the last public release without internet, once with its cache and\n"
          "once without (README.md, \"When the setup changes\").")
    print("=" * 88)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
