"""A chat open in Fire outlives a quiet month.

Claude Code deletes every conversation file nothing wrote to for 30 days, soon after any session starts, and a chat can't go
on without its file. So the file of a chat that is open in Fire is dated back into those days: its date alone, never a word
in it. A period the user or an administrator set (``cleanupPeriodDays``) is left alone, as is everything when their settings
can't be read.
"""
from __future__ import annotations

import getpass
import json
import logging
import os
from pathlib import Path
import plistlib
import stat
import time

from fire_engine.desktop_platform import for_system
from fire_engine.mcp_inventory import read
from saint_elmo_kit.chat_files import listing

logger = logging.getLogger("claude-code-bridge")

SECOND = 1_000_000_000
DAY = 86400 * SECOND
#: A file older than ``OLD`` is dated ``KEPT`` ago: well inside the 30 days, and never now, as ``claude --continue`` opens the
#: newest of a folder.
OLD, KEPT = 20 * DAY, 15 * DAY
#: The period, and the programs that can answer with one: what they would say isn't known here.
SETS_IT = ("cleanupPeriodDays", "policyHelper", "policyHelpers")
PROFILES = Path("/Library/Managed Preferences")


def _profiles() -> list:
    """What a Mac's administrator set in a profile."""
    found = []
    for path in (PROFILES / getpass.getuser(), PROFILES):
        try:
            found.append(plistlib.loads((path / "com.anthropic.claudecode.plist").read_bytes()))
        except FileNotFoundError:
            continue
    return found


def _registry() -> list:
    """What a Windows administrator set in the registry."""
    import winreg
    found = []
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, r"SOFTWARE\Policies\ClaudeCode") as key:
                found.append(json.loads(winreg.QueryValueEx(key, "Settings")[0]))
        except FileNotFoundError:
            continue
    return found


def _period_is_set(configs: list[Path], managed: Path) -> bool:
    """Whether anybody chose how long Claude Code keeps its conversations. Raises when a place can't be read."""
    try:
        more = [managed.parent / "managed-settings.d" / name for name in os.listdir(managed.parent / "managed-settings.d")
                if name.endswith(".json")]
    except FileNotFoundError:
        more = []
    issues: list[str] = []
    said = [read(path, issues) for path in (managed, *more, *(
        config / name for config in configs for name in ("settings.json", "settings.local.json", "remote-settings.json")))]
    if issues:
        raise ValueError(f"unreadable settings: {', '.join(issues)}")
    said += for_system(mac=_profiles, windows=_registry, linux=list)()
    # An organization's own settings stand under "settings", a Mac profile's can stand under "Settings".
    said += [part[name] for part in said for name in ("settings", "Settings") if name in part]
    return any(name in part for part in said for name in SETS_IT)


def _keep_in(folder: str, names: set[str], now: int) -> None:
    """They stay in order among each other, and behind the folder's newest file while that one isn't old itself."""
    mine = list(listing(folder, names.__contains__))
    old = sorted((one for one in mine if one[0] < now - OLD), reverse=True)
    if not old:
        return
    newest = max((when for when, _ in listing(folder, lambda name: name.endswith(".jsonl"))), default=0)
    date = min([now - KEPT, *(when - SECOND for when in (newest, *(when for when, _ in mine)) if when >= now - OLD)])
    for when, path in old:
        date = max(date, when)
        try:
            info = os.lstat(path)
            if stat.S_ISREG(info.st_mode) and info.st_mtime_ns == when:  # else its chat wrote to it meanwhile
                # Windows can't be told not to follow a link; this isn't one, as just seen.
                os.utime(path, ns=(info.st_atime_ns, date), follow_symlinks=os.utime not in os.supports_follow_symlinks)
        except OSError as exc:
            logger.warning("a quiet chat's file couldn't be dated: %s", exc)
        date -= SECOND


def keep(config: Path, managed: Path, sessions: set[str], now: int | None = None) -> None:
    """Date the old conversation files of ``sessions`` back into the days Claude Code keeps. Takes a disk's time."""
    try:
        projects = (config / "projects").resolve(strict=True)
    except FileNotFoundError:
        return
    # The user's usual folder counts too when both hold the same conversations.
    configs = [config, *(usual for usual in [Path.home() / ".claude"]
                         if usual != config and (usual / "projects").resolve() == projects)]
    if not sessions or _period_is_set(configs, managed):
        return
    names = {f"{session}.jsonl" for session in sessions}
    with os.scandir(projects) as folders:
        # A linked folder can lead out of here.
        inside = [entry.path for entry in folders if entry.is_dir(follow_symlinks=False) and not entry.is_junction()]
    for folder in inside:
        _keep_in(folder, names, time.time_ns() if now is None else now)
