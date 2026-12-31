"""Match Claude Code to the terminal theme, as Orca 1.4.309's desktop does.

Orca keeps Claude Code's theme on its terminal palette from its main process (src/main/claude/theme-sync). Fire does the
same for Fire's terminal palette: the page works out Claude Code's colours with Orca's own claudeCodeThemeFromTerminal
(packages/orca-terminal, lifted) and posts them here; this module takes the file steps of Orca's
claude-code-theme-sync.ts, step for step:

- on: write ``<config>/themes/fire.json`` first, then, only when settings.json's theme is Claude Code's own dark, light or
  auto (or none) and Claude Code is 2.1.119 or later, record what it was and select ``custom:fire``. A theme the user
  picks afterwards is theirs: the record notes it and Fire stops writing settings.json.
- off: put the recorded theme back (or remove the key when there was none) and leave fire.json showing the restored look,
  so running sessions repaint; then drop the record.
- after a write, the file is replaced again at Orca's reload delays, since Claude Code reloads only on a file event.

What differs from Orca, each on purpose: the record is Fire's own (``claude-theme-sync.json`` in Fire's state folder,
never ``~/.orca``), the file and setting are ``fire.json`` / ``custom:fire``, and only the default config folder is
synced (``CLAUDE_CONFIG_DIR`` or ``~/.claude``): Orca's account homes live in Orca's data, which Fire never reads.
When Orca's own sync holds the theme (``custom:orca``), Fire's pass leaves settings.json alone, as Orca's does for any
theme it did not set; when Fire holds it, Orca's check reads it as the user's pick and stands down.

  POST /api/claude-theme   {target: {enabled: true, theme} | {enabled: false, terminalBase}, force?: bool}

Mounted on Fire's window door, never a paired phone's: the Mac's Claude Code follows the Mac's window. A door of this
machine whose page is Fire's floor mounts it too, with the same keeper.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable

from fastapi import Request
from fastapi.responses import JSONResponse

logger = logging.getLogger(__name__)

THEME_SETTING = "custom:fire"
THEME_FILE = "fire.json"
RECORD_FILE = "claude-theme-sync.json"
# Why only these: colorblind and ANSI-only themes, and the user's own custom ones, were picked on purpose (Orca's words).
REPLACEABLE_THEMES = frozenset({"dark", "light", "auto"})
CUSTOM_THEME_FIRST_VERSION = (2, 1, 119)
RELOAD_RETRY_DELAYS_S = (1.5, 5, 15, 45, 120, 300)
RECENT_VERSION_S = 5 * 60
_HEX = re.compile(r"^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$")
_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")


def parse_claude_version(output: str | None) -> str | None:
    """Only Claude's own ``x.y.z (Claude Code)`` line counts (Orca's parseClaudeCliVersionOutput)."""
    match = re.search(r"\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)[ \t]+\(Claude Code\)", output or "", re.I)
    return match.group(1) if match else None


def loads_custom_themes(version: str | None) -> bool:
    match = re.match(r"^(\d+)\.(\d+)\.(\d+)", version or "")
    return bool(match) and tuple(int(part) for part in match.groups()) >= CUSTOM_THEME_FIRST_VERSION


def probe_claude_version(env: dict[str, str] | None = None) -> str | None:
    """``claude --version``, as Orca probes it before a first takeover."""
    command = shutil.which("claude", path=(env or os.environ).get("PATH"))
    if not command:
        return None
    try:
        done = subprocess.run([command, "--version"], capture_output=True, text=True, timeout=10, env=env,
                              stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return None
    return parse_claude_version(done.stdout) or parse_claude_version(done.stderr)


def valid_target(target: Any) -> dict | None:
    """The page's target, checked: an on target's theme is a base and hex colours under Claude Code's names."""
    if not isinstance(target, dict):
        return None
    if target.get("enabled") is False:
        base = target.get("terminalBase")
        return {"enabled": False, "terminalBase": base if base in ("dark", "light") else "dark"}
    theme = target.get("theme") if target.get("enabled") is True else None
    if not isinstance(theme, dict) or theme.get("base") not in ("dark", "light"):
        return None
    overrides = theme.get("overrides")
    if not isinstance(overrides, dict) or len(overrides) > 64 or not all(
            isinstance(k, str) and _NAME.match(k) and isinstance(v, str) and _HEX.match(v) for k, v in overrides.items()):
        return None
    return {"enabled": True, "theme": {"name": "Fire", "base": theme["base"], "overrides": dict(overrides)}}


def _read_json_object(path: Path) -> dict | None:
    """Orca's readHooksJson: {} when the file is surely absent, None when unreadable (a link that leads nowhere too) or
    not a JSON object."""
    try:
        raw = path.read_text(encoding="utf-8")
    except (FileNotFoundError, NotADirectoryError):
        return None if path.is_symlink() else {}
    except OSError:
        return None
    if raw.startswith("﻿"):
        raw = raw[1:]
    try:
        parsed = json.loads(raw)
    except ValueError:
        return None
    return parsed if isinstance(parsed, dict) else None


def _serialize(value: Any) -> str:
    """JSON.stringify(value, null, 2) + newline."""
    return json.dumps(value, indent=2, ensure_ascii=False) + "\n"


def _real_file(path: Path) -> Path:
    """The file a write replaces: where a link leads, so the link stays. A link that leads nowhere raises OSError."""
    return Path(os.path.realpath(path, strict=True)) if path.is_symlink() else path


def replace_file(path: Path, content: str) -> None:
    """Atomic, so Claude Code's theme watcher never reads a half-written file (the temp name is not .json)."""
    path = _real_file(path)
    tmp = path.parent / f".fire-{uuid.uuid4()}.tmp"
    try:
        tmp.write_text(content, encoding="utf-8")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _write_settings(path: Path, value: dict) -> None:
    """Orca's writeHooksJson: no write when unchanged, the file's mode kept, one .bak of the last version, atomic. A
    link stays, and its .bak is beside the file it leads to."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path = _real_file(path)
    serialized = _serialize(value)
    existing: str | None = None
    mode: int | None = None
    if path.exists():
        mode = path.stat().st_mode & 0o777
        try:
            existing = path.read_text(encoding="utf-8")
        except OSError:
            existing = None
    if existing == serialized:
        return
    tmp = path.parent / f".{int(time.time() * 1000)}-{uuid.uuid4()}.tmp"
    try:
        with open(tmp, "x", encoding="utf-8") as handle:
            handle.write(serialized)
        if mode is not None:
            os.chmod(tmp, mode)
        if existing is not None and existing.strip():
            shutil.copyfile(path, path.with_name(path.name + ".bak"))
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _write_theme_file(config_dir: Path, theme: dict) -> list[str]:
    """The path when it replaced the file, for the reload retries."""
    path = config_dir / "themes" / THEME_FILE
    serialized = _serialize(theme)
    try:
        if path.read_text(encoding="utf-8").rstrip() == serialized.rstrip():
            return []
    except OSError:
        pass
    path.parent.mkdir(parents=True, exist_ok=True)
    replace_file(path, serialized)
    return [str(path)]


def _replaceable(theme: Any) -> bool:
    return theme is None or (isinstance(theme, str) and theme in REPLACEABLE_THEMES)


def released_theme(previous: str | None, terminal_base: str) -> dict:
    """The look fire.json takes on once released, so running sessions show the restored theme."""
    base = "dark" if previous is None else terminal_base if previous == "auto" else previous
    return {"name": "Fire", "base": base, "overrides": {}}


class ClaudeThemeSync:
    """One per engine: the record of what Fire replaced, and the passes over Claude Code's config folder."""

    def __init__(self, state_root: Path, *, env: dict[str, str] | None = None,
                 probe: Callable[[], str | None] | None = None, timers: bool = True) -> None:
        self.state_root = Path(state_root)
        self.record_path = self.state_root / RECORD_FILE
        self.owner = str(self.state_root)
        self.env = env if env is not None else dict(os.environ)
        self._probe = probe or (lambda: probe_claude_version(self.env))
        self._probed: tuple[float, str | None] | None = None
        self._lock = threading.RLock()
        self._timers_on = timers
        self._retries: dict[str, list[threading.Timer]] = {}
        self.last_synced: str | None = None
        self.restore_pending = False

    # ── where Claude Code reads its settings ──
    def config_dirs(self) -> list[Path]:
        chosen = (self.env.get("CLAUDE_CONFIG_DIR") or "").strip()
        home = self.env.get("HOME") or self.env.get("USERPROFILE") or str(Path.home())
        return [Path(chosen) if chosen else Path(home) / ".claude"]

    def _version(self) -> str | None:
        now = time.monotonic()
        if self._probed is None or now - self._probed[0] > RECENT_VERSION_S:
            self._probed = (now, self._probe())
        return self._probed[1]

    # ── the record (Orca's claude-code-theme-ownership.ts, in Fire's state folder) ──
    def read_record(self) -> dict[str, dict] | None:
        try:
            raw = self.record_path.read_text(encoding="utf-8")
        except (FileNotFoundError, NotADirectoryError):
            return {}
        except OSError:
            return None
        try:
            parsed = json.loads(raw[1:] if raw.startswith("﻿") else raw)
        except ValueError:
            return None
        if not isinstance(parsed, dict):
            return None
        owned = {}
        for folder, entry in parsed.items():
            previous = entry.get("previousTheme") if isinstance(entry, dict) else ""
            if isinstance(entry, dict) and isinstance(entry.get("owner"), str) and (previous is None or isinstance(previous, str)):
                owned[folder] = {"owner": entry["owner"], "previousTheme": previous,
                                 **({"userChangedTheme": True} if entry.get("userChangedTheme") is True else {})}
        return owned

    def _save(self, folder: str, entry: dict | None) -> None:
        owned = self.read_record()
        if owned is None:
            raise OSError(f"Cannot read {self.record_path}")
        if entry:
            owned[folder] = entry
        elif owned.pop(folder, None) is None:
            return
        _write_settings(self.record_path, owned)

    # ── one folder (Orca's applyToConfigDir and restoreConfigDir) ──
    def _apply(self, config_dir: Path, theme: dict, recorded: dict | None) -> list[str]:
        settings_path = config_dir / "settings.json"
        for path in (settings_path, config_dir / "themes" / THEME_FILE):
            _real_file(path)  # a link that leads nowhere: nothing is written, and the pass says so
        replaced = _write_theme_file(config_dir, theme)
        settings = _read_json_object(settings_path)
        if settings is None:
            logger.warning("claude theme: skipping %s: it is not valid JSON", settings_path)
            return replaced
        may_change = (not recorded.get("userChangedTheme") and settings.get("theme") != THEME_SETTING) if recorded \
            else _replaceable(settings.get("theme"))
        if not may_change or (not recorded and not loads_custom_themes(self._version())):
            return replaced
        folder = str(config_dir)
        record = self.read_record()
        if record is None:
            logger.warning("claude theme: could not select the Fire theme in %s: the record is unreadable", settings_path)
            return replaced
        entry = record.get(folder)
        if entry and entry.get("userChangedTheme"):
            return replaced
        settings = _read_json_object(settings_path)
        if settings is None:
            return replaced
        if entry:
            if settings.get("theme") != THEME_SETTING:
                self._save(folder, {**entry, "userChangedTheme": True})
            return replaced
        if not _replaceable(settings.get("theme")):
            return replaced
        replaced += _write_theme_file(config_dir, theme)
        previous = settings.get("theme")
        self._save(folder, {"owner": self.owner, "previousTheme": previous if isinstance(previous, str) else None})
        current = _read_json_object(settings_path)
        if current is None or current.get("theme") != settings.get("theme"):
            self._save(folder, None)
            return replaced
        try:
            _write_settings(settings_path, {**current, "theme": THEME_SETTING})
        except OSError:
            self._save(folder, None)
            raise
        return replaced

    def _restore(self, folder: str, recorded: dict, terminal_base: str, published: set[str]) -> tuple[bool, list[str]]:
        config_dir = Path(folder)
        try:
            state = "present" if config_dir.exists() else "gone"
        except OSError:
            state = "unreadable"
        settings_path = config_dir / "settings.json"
        record = self.read_record()
        if record is None:
            logger.warning("claude theme: could not restore %s yet", settings_path)
            return False, []
        entry = record.get(folder)
        if not entry or entry["owner"] != recorded["owner"]:
            return True, []
        settings = None if state == "unreadable" else _read_json_object(settings_path) if state == "present" else {}
        if settings is None:
            logger.warning("claude theme: could not restore %s yet", settings_path)
            return False, []
        previous: Any = ...  # ... means "no restored look to show"
        if not entry.get("userChangedTheme"):
            if settings.get("theme") != THEME_SETTING:
                # Already reverted by a pass whose theme-file write failed; that write is still owed.
                if ("theme" not in settings) if entry["previousTheme"] is None else settings.get("theme") == entry["previousTheme"]:
                    previous = entry["previousTheme"]
            else:
                rest = {k: v for k, v in settings.items() if k != "theme"}
                _write_settings(settings_path, rest if entry["previousTheme"] is None
                                else {**settings, "theme": entry["previousTheme"]})
                previous = entry["previousTheme"]
        theme_file = config_dir / "themes" / THEME_FILE
        try:
            key = str(theme_file.resolve(strict=True))
        except OSError:
            key = str(theme_file)
        replaced: list[str] = []
        if previous is not ... and key not in published:
            replaced = _write_theme_file(config_dir, released_theme(previous, terminal_base))
            published.add(key)
        self._save(folder, None)
        return True, replaced

    # ── one pass (Orca's syncClaudeCodeThemeConfigDirs) ──
    def sync_folders(self, target: dict) -> dict:
        with self._lock:
            replaced: list[str] = []
            owned = self.read_record()
            if owned is None:
                logger.warning("claude theme: skipping sync: Fire cannot read its record of replaced themes")
                return {"replaced": [], "restorePending": not target["enabled"]}
            if target["enabled"]:
                for config_dir in dict.fromkeys(self.config_dirs()):
                    if config_dir.is_dir():
                        try:
                            replaced += self._apply(config_dir, target["theme"], owned.get(str(config_dir)))
                        except OSError as error:
                            logger.warning("claude theme: could not sync %s: %s", config_dir, error)
                return {"replaced": replaced, "restorePending": False}
            pending = False
            published: set[str] = set()
            for folder, entry in owned.items():
                if entry["owner"] != self.owner:
                    continue
                try:
                    restored, files = self._restore(folder, entry, target["terminalBase"], published)
                except OSError as error:
                    logger.warning("claude theme: could not restore %s: %s", folder, error)
                    restored, files = False, []
                replaced += files
                pending = pending or not restored
            return {"replaced": replaced, "restorePending": pending}

    # ── the schedule (Orca's claude-code-theme-sync-schedule.ts: dedupe, then reload retries) ──
    def sync(self, target: dict, *, force: bool = False) -> dict | None:
        key = json.dumps(target, sort_keys=True)
        with self._lock:
            if key == self.last_synced and not force:
                return None
            self.last_synced = key
            result = self.sync_folders(target)
            self.restore_pending = result["restorePending"]
            if not target["enabled"]:
                for path in list(self._retries):
                    if path not in result["replaced"]:
                        self._cancel(path)
            for path in dict.fromkeys(result["replaced"]):
                self._schedule_retries(path)
            return result

    def _cancel(self, path: str) -> None:
        for timer in self._retries.pop(path, []):
            timer.cancel()

    def _schedule_retries(self, path: str) -> None:
        self._cancel(path)
        if not self._timers_on:
            return
        timers = []
        for attempt, delay in enumerate(RELOAD_RETRY_DELAYS_S):
            timer = threading.Timer(delay, self.republish, args=(path, attempt))
            timer.daemon = True
            timer.start()
            timers.append(timer)
        self._retries[path] = timers

    def republish(self, path: str, attempt: int) -> None:
        """Replaces the file again with the theme it holds; odd attempts add a newline so the size changes too."""
        with self._lock:
            try:
                content = Path(path).read_text(encoding="utf-8")
            except OSError:
                return
            canonical = content.rstrip() + "\n"
            try:
                replace_file(Path(path), canonical + "\n" if attempt % 2 == 0 else canonical)
            except OSError as error:
                logger.warning("claude theme: reload retry failed: %s", error)

    def close(self) -> None:
        for path in list(self._retries):
            self._cancel(path)


_keepers: dict[Path, ClaudeThemeSync] = {}
_keepers_lock = threading.Lock()


def keeper_for(state_root: Path) -> ClaudeThemeSync:
    """The engine's one keeper for this state folder: every door that mounts the route shares it (one record, one set
    of reload timers)."""
    root = Path(state_root).resolve()
    with _keepers_lock:
        made = _keepers.get(root)
        if made is None:
            made = _keepers[root] = ClaudeThemeSync(root)
        return made


def mount(app, state_root: Path) -> ClaudeThemeSync:
    """POST /api/claude-theme on Fire's window door, and on another door of this machine whose page is Fire's floor
    (it asks for the theme as Fire's page does); each shares the state folder's one keeper."""
    keeper = keeper_for(state_root)

    @app.post("/api/claude-theme")
    async def claude_theme(request: Request):
        try:
            body = json.loads(await request.body() or b"{}")
        except ValueError:
            body = None
        target = valid_target(body.get("target")) if isinstance(body, dict) else None
        if target is None:
            return JSONResponse({"ok": False, "message": "Not a Claude Code theme."}, status_code=400)
        result = await asyncio.to_thread(keeper.sync, target, force=body.get("force") is True)
        return {"ok": True, "synced": result is not None, "restorePending": keeper.restore_pending}

    return keeper
