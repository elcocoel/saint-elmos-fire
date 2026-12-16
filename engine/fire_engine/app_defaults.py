"""Fire's own default model and effort per app, Orca's pattern.

Orca keeps one row per agent (its models, efforts and ``defaultModelId``), holds the default itself and applies it
when it starts a chat, passing it the way that agent takes one; it never writes the agent's own settings. Fire does
the same for the apps connected as homes (Claude Code, Codex, the ACP apps): this store holds the user's pick, and
``homes/layers.py`` applies it at every new chat through the one channel each bridge already has (``createSession``'s
``config``: Claude Code's and Codex's launch options; an ACP app's model config option right after ``session/new``).

* A scope is an app (its home id), or one of the app's own agents that has its own models: a Hermes profile is
  ``<home id>/group/<profile>``, because each profile has its own model list.
* Nothing is stored until the user pins a model or an effort: until then the app's own default (as it reports it)
  is the default, so nothing changes until the user picks.
* One file for every door, ``state/app_defaults.json`` (``$FIRE_STATE``), written whole on each change.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
from pathlib import Path

logger = logging.getLogger(__name__)

STATE_FILE = "app_defaults.json"
VERSION = 1
KEYS = ("model", "effort", "permissions")  # permissions: a Codex chat's mode (connections/codex/permissions.py)


def scope_of(home_id: str, workspace_key: str | None = None) -> str:
    """The app, or (a workspace that is one of the app's own agents, ``group/<id>``) that agent of the app."""
    key = (workspace_key or "").strip()
    return f"{home_id}/{key}" if key.startswith("group/") else home_id


class AppDefaults:
    """scope -> {model, effort}: the user's pick for new chats of that app (absent: the app's own default)."""

    def __init__(self, state_root: Path | str | None = None) -> None:
        if state_root is None:
            from voice.capabilities import DEFAULT_STATE_ROOT

            state_root = DEFAULT_STATE_ROOT
        self.path = Path(state_root) / STATE_FILE
        self._lock = threading.Lock()
        self._rows: dict[str, dict[str, str]] | None = None

    def _load(self) -> dict[str, dict[str, str]]:
        if self._rows is None:
            rows: dict[str, dict[str, str]] = {}
            try:
                saved = json.loads(self.path.read_text())
                for scope, row in (saved.get("defaults") or {}).items():
                    clean = {k: str(v) for k, v in (row or {}).items() if k in KEYS and isinstance(v, str) and v}
                    if isinstance(scope, str) and scope and clean:
                        rows[scope] = clean
            except FileNotFoundError:
                pass
            except (OSError, ValueError, AttributeError) as exc:
                logger.warning("app defaults: %s unreadable (%s); starting empty", self.path, exc)
            self._rows = rows
        return self._rows

    def get(self, scope: str) -> dict[str, str]:
        """The pinned model and effort for this scope (either may be missing)."""
        with self._lock:
            return dict(self._load().get(scope) or {})

    def pin(self, scope: str, key: str, value: str | None) -> dict[str, str]:
        """Make ``value`` the default ``key`` (model or effort) for new chats in this scope; None unpins it."""
        if key not in KEYS:
            raise ValueError(f"{key!r} is not a default Fire keeps (model, effort, permissions).")
        with self._lock:
            rows = self._load()
            row = dict(rows.get(scope) or {})
            if value:
                row[key] = str(value)
            else:
                row.pop(key, None)
            if row:
                rows[scope] = row
            else:
                rows.pop(scope, None)
            self._save()
            return dict(row)

    def _save(self) -> None:
        payload = json.dumps({"version": VERSION, "defaults": self._rows or {}}, indent=2, sort_keys=True)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle, temp = tempfile.mkstemp(prefix=".app_defaults.", suffix=".tmp", dir=self.path.parent)
        try:
            with os.fdopen(handle, "w") as out:
                out.write(payload + "\n")
            os.replace(temp, self.path)
        except BaseException:
            Path(temp).unlink(missing_ok=True)
            raise
