"""Read the working-tree comparison shown by Copilot's /diff."""
from __future__ import annotations

import os
from pathlib import Path
import stat
import subprocess

from fire_engine.cli_launch import launch
from fire_engine.desktop_platform import git_program

MAX_FILE = 1024 * 1024
KINDS = {"A": "added", "C": "copied", "D": "deleted", "M": "modified", "R": "renamed",
         "T": "type-changed", "U": "conflicted"}


def _git(folder, *args):
    command, env = launch([git_program(), "-C", str(folder), "--literal-pathspecs", *args])
    env["GIT_OPTIONAL_LOCKS"] = "0"
    return subprocess.run(command, env=env, capture_output=True, timeout=5, check=True).stdout


def _tokens(data):
    return [os.fsdecode(part) for part in data.split(b"\0") if part]


def _safe(folder, readable, name):
    relative = Path(name)
    if not name or relative.is_absolute() or any(p in ("..", ".git") for p in relative.parts):
        return None
    path = folder / relative
    if readable(path) and path.resolve().is_relative_to(folder.resolve()):
        return path
    return None


def _current(path):
    if not path.exists():
        return b""
    if not stat.S_ISREG(path.lstat().st_mode):
        return None
    with path.open("rb") as stream:
        content = stream.read(MAX_FILE + 1)
    return content if len(content) <= MAX_FILE else None


def changes(folder, readable):
    head = _git(folder, "rev-parse", "HEAD").decode().strip()
    branch = _git(folder, "branch", "--show-current").decode().strip()
    entries = []
    options = ("--no-ext-diff", "--no-textconv", "--relative", "--find-renames")
    counts = {}
    stats = iter(_tokens(_git(folder, "diff", *options, "--numstat", "-z", "HEAD", "--", ".")))
    for item in stats:
        added, removed, path = item.split("\t", 2)
        if not path:
            next(stats, None)  # Old side of a rename.
            path = next(stats, "")
        if added.isdecimal() and removed.isdecimal():
            counts[path] = {"added": int(added), "removed": int(removed)}
    changes = iter(_tokens(_git(folder, "diff", *options, "--name-status", "-z", "HEAD", "--", ".")))
    for status, name in zip(changes, changes):
        old = None
        if status.startswith(("R", "C")):
            old, name = name, next(changes, "")
        if _safe(folder, readable, name) is None or (old and _safe(folder, readable, old) is None):
            continue
        entries.append({"path": name, "area": "unstaged", "status": KINDS.get(status[0], "modified"),
                        **counts.get(name, {}), **({"oldPath": old} if old else {})})
    for name in _tokens(_git(folder, "ls-files", "--others", "--exclude-standard", "-z", "--", ".")):
        if (path := _safe(folder, readable, name)) is None:
            continue
        content = _current(path)
        counts = {"added": len(content.splitlines()), "removed": 0} if content is not None and b"\0" not in content else {}
        entries.append({"path": name, "area": "untracked", "status": "added", **counts})
    return {"head": head, "branch": branch, "entries": entries}


def file_diff(folder, readable, name):
    path = _safe(folder, readable, name)
    if path is None:
        return None
    entry = next((item for item in changes(folder, readable)["entries"] if item["path"] == name), None)
    if entry is None:
        return None
    before = b""
    if entry["status"] != "added":
        prefix = _git(folder, "rev-parse", "--show-prefix").decode().rstrip("\n")
        object_name = f"HEAD:{prefix}{entry.get('oldPath', name)}"
        if int(_git(folder, "cat-file", "-s", object_name)) > MAX_FILE:
            return None
        before = _git(folder, "cat-file", "blob", object_name)
    after = _current(path)
    if after is None or b"\0" in before or b"\0" in after:
        return None
    try:
        return {"kind": "text", "originalContent": before.decode("utf-8"), "modifiedContent": after.decode("utf-8")}
    except UnicodeDecodeError:
        return None
