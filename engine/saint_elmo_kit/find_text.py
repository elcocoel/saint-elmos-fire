"""Find in files for a bridge (``x-saint-elmo/search``): the user's words or pattern in the files of one chat's folder.

The reading runs as a program of its own and is ended after ``ANSWER_S``: a pattern the user types can take forever, and
the bridge has every other chat to serve. A file whose real place is outside the folder is never read."""
from __future__ import annotations

import asyncio
import fnmatch
import json
import os
import re
import sys

ANSWER_S = 10.0
LARGEST = 2_000_000
PREVIEW = 200
MOST = 20_000
SKIPPED = {"node_modules", "venv", "__pycache__", "dist", "build", "DerivedData", "Pods"}


class SearchFailed(Exception):
    """The search gave no answer, in words for the user."""


def inside(folder, path) -> bool:
    """Is the file's real place in the folder? (A link in it may lead out.)"""
    root, real = os.path.realpath(folder), os.path.realpath(path)
    try:
        return os.path.commonpath([root, real]) == root
    except ValueError:  # another drive
        return False


def walk(folder):
    """The files under a folder, up to ``MOST``, past what is made or kept by tools."""
    seen = 0
    for root, folders, names in os.walk(folder):
        folders[:] = [name for name in folders if name not in SKIPPED and not name.startswith(".")]
        for name in names:
            seen += 1
            if seen > MOST:
                return
            yield os.path.join(root, name)


def _globs(text) -> list[str]:
    globs = [part.strip().replace("\\", "/").removeprefix("./") for part in str(text or "").split(",")]
    return [glob for part in globs if part for glob in {part, part.removeprefix("**/"), part.rstrip("/") + "/*"}]


def _named(relative: str, globs: list[str]) -> bool:
    return any(fnmatch.fnmatch(relative, glob) or ("/" not in glob and fnmatch.fnmatch(relative.rsplit("/", 1)[-1], glob)) for glob in globs)


def find(folder: str, files: list[str], params: dict) -> dict:
    """``SearchParams`` over ``files``: ``{matches, truncated}``, a match's place counted from 1."""
    body = str(params["query"]) if params.get("regex") is True else re.escape(str(params["query"]))
    pattern = re.compile(rf"(?<!\w)(?:{body})(?!\w)" if params.get("wholeWord") is True else body,
                         0 if params.get("caseSensitive") is True else re.IGNORECASE)
    include, exclude, limit = _globs(params.get("include")), _globs(params.get("exclude")), int(params.get("limit") or 200)
    matches: list[dict] = []
    for path in files:
        relative = os.path.relpath(path, folder).replace(os.sep, "/")
        if include and not _named(relative, include) or _named(relative, exclude):
            continue
        try:
            if os.path.getsize(path) > LARGEST or not inside(folder, path):
                continue
            with open(path, encoding="utf-8") as handle:
                lines = handle.read().splitlines()
        except (OSError, UnicodeError):
            continue
        for number, line in enumerate(lines, 1):
            found = pattern.search(line)
            if found is None:
                continue
            if len(matches) == limit:
                return {"matches": matches, "truncated": True}
            start = max(0, found.start() - PREVIEW // 2) if found.start() > PREVIEW * 3 // 4 else 0
            matches.append({"path": path, "line": number, "column": found.start() + 1, "preview": line[start:start + PREVIEW]})
    return {"matches": matches, "truncated": False}


async def search(folder, files, params: dict, uri) -> dict:
    """``find`` in its own program; ``uri`` makes a match's file address."""
    asked = {key: params[key] for key in ("query", "regex", "wholeWord", "caseSensitive", "include", "exclude", "limit") if key in params}
    program = await asyncio.create_subprocess_exec(sys.executable, "-I", os.path.abspath(__file__), stdin=asyncio.subprocess.PIPE,
                                                   stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        out, _ = await asyncio.wait_for(program.communicate(json.dumps([str(folder), [str(f) for f in files], asked]).encode()), ANSWER_S)
    except TimeoutError:
        raise SearchFailed("That search took too long.") from None
    finally:
        if program.returncode is None:
            program.kill()
            await program.wait()
    if program.returncode:
        raise SearchFailed("That search didn't work.")
    answer = json.loads(out)
    if "error" in answer:
        raise SearchFailed(answer["error"])
    return {"matches": [{"uri": uri(row.pop("path")), **row} for row in answer["matches"]], "truncated": answer["truncated"]}


if __name__ == "__main__":
    try:
        said = find(*json.loads(sys.stdin.buffer.read()))
    except re.error as exc:
        said = {"error": f"That pattern can't be read: {exc}."}
    sys.stdout.write(json.dumps(said))
