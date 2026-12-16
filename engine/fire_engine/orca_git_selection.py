"""Git operations the pinned Orca Git RPC does not expose.

Run a fixed Git operation in Orca's own workspace PTY, using its worktree
selector and reading a fresh receipt before closing the temporary terminal.
"""
from __future__ import annotations

import asyncio
import difflib
import hashlib
import re
import secrets
import shlex
import time

from fire_engine.orca_world import CallFailed, call

PATCH_COMMANDS = {
    "git.stageSelection": (False, True),
    "git.unstageSelection": (True, True),
    "git.discardSelection": (False, False),
}
VERSION = re.compile(r"[0-9a-f]{64}\Z")
EDIT = re.compile(r"(add|del):([0-9]{1,8}):([0-9]{1,8})\Z")


def invalid(message: str) -> CallFailed:
    return CallFailed(message, code="invalid_arguments", status=400)


def stale() -> CallFailed:
    return CallFailed("The changes moved. Reopen the diff and try again.", code="refused", status=409)


def diff_version(diff: dict) -> str | None:
    before, after = diff.get("originalContent"), diff.get("modifiedContent")
    if (diff.get("kind") == "text" and isinstance(before, str) and isinstance(after, str)
            and "\0" not in before and "\0" not in after):
        return hashlib.sha256(before.encode() + b"\0" + after.encode()).hexdigest()
    return None


def text_lines(text: str) -> list[str]:
    lines = text.split("\n")
    return [line + "\n" for line in lines[:-1]] + ([lines[-1]] if lines[-1] else [])


def edit_selection(before: str, after: str, edits: list[str], reverse: bool) -> str:
    """Apply selected source/destination pairs, retaining every other source line."""
    source, other = map(text_lines, (after, before) if reverse else (before, after))
    result = []
    cursor = 0
    last = None
    for edit in edits:
        match = EDIT.fullmatch(edit) if isinstance(edit, str) else None
        if match is None:
            raise invalid("Select changed lines in the diff.")
        kind, old, new = match.group(1), int(match.group(2)), int(match.group(3))
        adding = (kind == "add") != reverse
        position, counterpart = (new, old) if reverse else (old, new)
        start = position if adding else position - 1
        if (not cursor <= start <= len(source) - int(not adding)
                or not int(adding) <= counterpart <= len(other)
                or (last is not None and (old, new) <= last)):
            raise invalid("Select changed lines in the diff.")
        result.extend(source[cursor:start])
        if adding:
            result.append(other[counterpart - 1])
        cursor = start + int(not adding)
        last = (old, new)
    return "".join(result + source[cursor:])


def git_path(path: str) -> str:
    # Quoted Git patch names are byte-oriented, including for names outside ASCII.
    return '"' + "".join(chr(byte) if 32 <= byte < 127 and byte not in (34, 92)
                         else f"\\{byte:03o}" for byte in path.encode()) + '"'


def selection_patch(path: str, source: str, result: str, *, create: bool, remove: bool) -> str:
    old = "/dev/null" if create else git_path("a/" + path)
    new = "/dev/null" if remove else git_path("b/" + path)
    lines = difflib.unified_diff(text_lines(source), text_lines(result), fromfile=old, tofile=new)
    return "".join(line if line.endswith("\n") else line + "\n\\ No newline at end of file\n"
                   for line in lines)


async def run_git(rpc, worktree: str, script: str, env: dict[str, str]) -> dict:
    marker = "fire-git-" + secrets.token_hex(12)
    # Pass all values through the environment. The login shell sees a fixed POSIX script
    # and an unguessable receipt label, never a file name, patch or shell expression from a caller.
    command = shlex.join(["sh", "-c", f"[ \"$(git rev-parse --is-inside-work-tree)\" = true ] && "
                                      f"[ -z \"$(git rev-parse --show-prefix)\" ] && {{ {script}; }}; "
                                      f"printf '\\n%s:%s\\n' {marker} \"$?\""])
    terminal, _ = await call(rpc, "terminal.create", {
        "worktree": worktree, "presentation": "background", "startupCommandDelivery": "shell-ready",
        "command": command, "env": env, "envToDelete": ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"],
    }, timeout=15, writes=True)
    handle = terminal.get("terminal", {}).get("handle") if isinstance(terminal, dict) else None
    if not handle:
        raise CallFailed("Orca did not identify the Git operation.", code="outcome_unknown", status=504)
    try:
        until = time.monotonic() + 10
        while time.monotonic() < until:
            value, _ = await call(rpc, "terminal.read", {"terminal": handle, "limit": 20, "screen": True})
            output = value.get("terminal", {}).get("tail", []) if isinstance(value, dict) else []
            receipt = next((line for line in output if isinstance(line, str) and line.startswith(marker + ":")), None)
            if receipt is not None:
                if receipt == marker + ":0":
                    return {"ok": True}
                raise CallFailed("Git refused the change. Refresh Source Control and try again.", code="refused", status=409)
            await asyncio.sleep(0.15)
        raise CallFailed("Orca did not return the result of the Git operation.", code="outcome_unknown", status=504)
    finally:
        try:
            await call(rpc, "terminal.close", {"terminal": handle}, writes=True)
        except CallFailed:
            pass


async def invoke(rpc, name: str, worktree: str, arguments: dict) -> dict:
    staged, cached = PATCH_COMMANDS[name]
    path, version, edits = (arguments.get(key) for key in ("filePath", "version", "edits"))
    if (set(arguments) != {"filePath", "version", "edits"}
            or not isinstance(path, str) or not path or len(path) > 4096
            or any(part in {"", ".", "..", ".git"} for part in path.lower().split("/"))
            or "\0" in path
            or not isinstance(version, str) or not VERSION.fullmatch(version)
            or not isinstance(edits, list) or not 1 <= len(edits) <= 5000):
        raise invalid("Choose a file and changed lines in the diff.")

    status, _ = await call(rpc, "git.status", {"worktree": worktree})
    entries = status.get("entries", []) if isinstance(status, dict) else []
    row = next((row for row in entries if isinstance(row, dict) and row.get("path") == path
                and row.get("area") in ({"staged"} if staged else {"unstaged", "untracked"})), None)
    if (not row or row.get("isSubmodule") or row.get("oldPath")
            or row.get("status") not in {"modified", "added", "deleted", "untracked"}
            or (not cached and row.get("status") == "untracked")):
        raise stale()
    diff, _ = await call(rpc, "git.diff", {"worktree": worktree, "filePath": path, "staged": staged})
    if not isinstance(diff, dict) or diff_version(diff) != version:
        raise stale()
    before, after = diff["originalContent"], diff["modifiedContent"]

    reverse = name != "git.stageSelection"
    source = after if reverse else before
    result = edit_selection(before, after, edits, reverse)
    if source == result:
        raise stale()
    status = row["status"]
    create = status == "deleted" if reverse else status in {"added", "untracked"}
    remove = not result and (status in {"added", "untracked"} if reverse else status == "deleted")
    patch = selection_patch(path, source, result, create=create, remove=remove)
    if not patch or len(patch.encode()) > 60_000:
        raise invalid("Select fewer lines to apply this change.")
    data = source.encode()
    blob = f"blob {len(data)}\0".encode() + data
    if create:
        check = '[ ! -e "$FIRE_GIT_PATH" ] && [ ! -L "$FIRE_GIT_PATH" ]'
        if cached:
            check = '! git --literal-pathspecs ls-files --error-unmatch -- "$FIRE_GIT_PATH" >/dev/null 2>&1'
    else:
        hash_source = ('git rev-parse --verify ":$FIRE_GIT_PATH"' if cached
                       else 'git hash-object --no-filters -- "$FIRE_GIT_PATH"')
        check = ('' if cached else '[ -f "$FIRE_GIT_PATH" ] && [ ! -L "$FIRE_GIT_PATH" ] && ')
        check += (f'value=$({hash_source}) && '
                  '{ [ "$value" = "$FIRE_GIT_SHA1" ] || [ "$value" = "$FIRE_GIT_SHA256" ]; }')
    flags = "--cached " if cached else ""
    return await run_git(rpc, worktree, f'{check} && printf "%s" "$FIRE_GIT_PATCH" | '
                         f'git apply {flags}--whitespace=nowarn -',
                         {"FIRE_GIT_PATH": path, "FIRE_GIT_PATCH": patch,
                          "FIRE_GIT_SHA1": hashlib.sha1(blob, usedforsecurity=False).hexdigest(),
                          "FIRE_GIT_SHA256": hashlib.sha256(blob).hexdigest()})
