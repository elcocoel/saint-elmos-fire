"""Orca's adapter for Fire's latest state (fire_engine/continuity.py): Orca shows where the user was in Fire, and Fire
reads where the user was in Orca.

Orca's window opens on, and shows, the spot its own window saves (the store's ``workspaceSession``: ``activeWorktreeId``
and the active group's ``activeTabId``; Orca 1.4.301 ``use-app-startup-hydration.ts``, ``workspace-terminal-hydration.ts``).
Only that window writes it; no call of Orca's runtime or CLI does. So Fire moves the window with Orca's own calls, the
ones Open in Orca makes, and the window saves the spot itself:

- **take** (Fire is left): the record's chat is Orca's, and Orca's app is open: ``worktree.activate`` and
  ``session.tabs.activate`` with navigation ``host``, so Orca's window moves and no phone or browser follows. Skipped when
  Fire already handed Orca that spot, and while Orca's app is closed (Fire's headless server holds the profile): then
- **land** (Orca's app takes the profile from Fire's headless server, ``orca_live._settle``, with no spot asked for): the
  same two calls, when the record is newer than Fire taking the profile back from Orca's app. When the user worked in
  Orca after that, Orca opens where Orca was.
- **give** (Fire comes back): where Orca's window is. ``sidebarInputs.desktopFacts`` answers that where Orca offers it,
  with ``session.tabs.list`` for the tab. Orca 1.4.301 ships with that call switched off (``ORCA_SIDEBAR_INPUTS``) and
  has no other call for it, so Fire reads the window's own save from Orca's store instead, read-only: three small rows
  of ``workspaceSession`` (the workspace, its active group, that group's tabs), the same reading whichever process holds
  the store. One read per return, nothing written.

``FIRE_CONTINUITY_ORCA_NAVIGATION=all`` is a scratch world's stand-in only: there no Orca window can run, and Orca's web
client follows the calls as the window would.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sqlite3
from pathlib import Path
from typing import Awaitable, Callable

logger = logging.getLogger(__name__)

APP = "orca"
#: Orca's own tab id for a chat (``structuredAgentSessionTabId``), as Open in Orca addresses it.
TAB_PREFIX = "agent-session:"
#: The same chat's tab id in the window's save.
SAVED_TAB_PREFIX = "structured-agent-session-"
DOMAIN = "workspaceSession"

Call = Callable[[str, dict], Awaitable[dict]]


def selector(workspace: str) -> str:
    """Orca's selector: its ``repo::path`` id or a folder key by id, a bare folder by path."""
    return f"path:{workspace}" if os.path.isabs(workspace) else f"id:{workspace}"


def navigation() -> str:
    return "all" if os.environ.get("FIRE_CONTINUITY_ORCA_NAVIGATION") == "all" else "host"


def _error(frame: dict) -> str:
    error = frame.get("error")
    return str(error.get("message") or error.get("code") if isinstance(error, dict) else error)[:200]


async def show(call: Call, workspace: str, chat: str, target: str) -> tuple[str, list | None]:
    """Orca's two calls. Answers the outcome and what Orca was handed (``[worktree id, tab id]``)."""
    where = selector(workspace)
    activated = await call("worktree.activate", {"worktree": where, "navigation": target})
    if not activated.get("ok"):
        logger.info("orca continuity: Orca refused the workspace (%s)", _error(activated))
        return "failed", None
    worktree = (activated.get("result") or {}).get("worktreeId") or workspace
    tab = TAB_PREFIX + chat
    shown = await call("session.tabs.activate", {"worktree": where, "tabId": tab, "navigation": target})
    if not shown.get("ok"):
        logger.info("orca continuity: the chat's tab is gone (%s); Orca shows its workspace", _error(shown))
        return "workspace", [worktree, None]
    logger.info("orca continuity: Orca's window shows %s (%s)", tab, (activated.get("result") or {}).get("hostWindow"))
    return "chat", [worktree, tab]


def store_path(runtime_json: Path) -> Path | None:
    """Orca's store for the profile whose runtime file Fire reads: ``profiles/<active profile>/profile-state.db``."""
    try:
        index = json.loads((runtime_json.parent / "orca-profile-index.json").read_text())
        profile = index.get("activeProfileId")
    except (OSError, ValueError, AttributeError):
        return None
    if not isinstance(profile, str) or not profile or "/" in profile or profile.startswith("."):
        return None
    path = runtime_json.parent / "profiles" / profile / "profile-state.db"
    return path if path.is_file() else None


class _Unknown(Exception):
    """Orca's store isn't laid out the way Fire knows (1.4.301 to 1.4.305)."""


_said: str | None = None


def _say_once(reason: str) -> None:
    """One log line per reason, not one per return: an unreadable store leaves Fire as it is, quietly."""
    global _said
    if reason != _said:
        _said = reason
        logger.info("orca continuity: Orca's store can't be read (%s); Fire stays as it is", reason)


def window_spot(store: Path) -> dict | None:
    """What Orca's window saved, read-only: its workspace, and that workspace's active group's tab. The domain is kept
    as one row per entry; its whole-document row is authoritative only when an older build rewrote it.

    Fail safe: a store Fire can't open, a locked one, or one laid out in any way Fire doesn't know answers None (do
    nothing), with one log line; it never raises."""
    try:
        db = sqlite3.connect(f"file:{store}?mode=ro", uri=True, timeout=0.5)
    except Exception as exc:  # noqa: BLE001 - any failure to open is "can't read"
        _say_once(f"unopened: {type(exc).__name__}")
        return None
    try:
        meta = db.execute("select legacy_revision from profile_state_document_parts_meta where domain=?",
                          (DOMAIN,)).fetchone()
        legacy = db.execute("select revision from profile_state_documents where domain=?", (DOMAIN,)).fetchone()
        parts = meta is not None and (legacy is None or meta[0] is None or legacy[0] == meta[0])
        if not parts and legacy is None:
            raise _Unknown("no workspaceSession")

        def part(*key: str):
            if parts:
                row = db.execute("select payload from profile_state_document_parts where domain=? and part_key=?",
                                 (DOMAIN, json.dumps(list(key), separators=(",", ":")))).fetchone()
                return json.loads(row[0]) if row else None
            path = "$" + "".join(f'."{k}"' for k in key)
            row = db.execute("select json_type(payload, ?), json_extract(payload, ?) from profile_state_documents "
                             "where domain=?", (path, path, DOMAIN)).fetchone()
            if not row or row[0] in (None, "null"):
                return None
            return json.loads(row[1]) if row[0] in ("object", "array") else row[1]

        worktree = part("activeWorktreeId")
        if worktree is None:
            _say_once_clear()
            return {"workspace": None, "tab": None, "chat": None}  # the window saved no workspace
        if not isinstance(worktree, str) or not worktree:
            raise _Unknown("activeWorktreeId")
        group_id = part("activeGroupIdByWorktree", worktree)
        groups = part("tabGroups", worktree)
        if groups is None:
            groups = []
        if not isinstance(groups, list) or not all(isinstance(g, dict) for g in groups):
            raise _Unknown("tabGroups")
        if group_id is not None and not isinstance(group_id, str):
            raise _Unknown("activeGroupIdByWorktree")
        group = next((g for g in groups if g.get("id") == group_id), None) or (groups[0] if groups else {})
        tab = group.get("activeTabId")
        if tab is not None and not isinstance(tab, str):
            raise _Unknown("activeTabId")
    except _Unknown as exc:
        _say_once(f"unknown shape: {exc}")
        return None
    except sqlite3.OperationalError as exc:
        _say_once("locked" if "locked" in str(exc) or "busy" in str(exc) else f"unknown shape: {exc}")
        return None
    except Exception as exc:  # noqa: BLE001 - never an error to the user
        _say_once(f"unknown shape: {type(exc).__name__}")
        return None
    finally:
        db.close()
    _say_once_clear()
    if tab and tab.startswith(SAVED_TAB_PREFIX):
        chat = tab[len(SAVED_TAB_PREFIX):]
        return {"workspace": worktree, "tab": TAB_PREFIX + chat, "chat": chat}
    return {"workspace": worktree, "tab": tab, "chat": None}


def _say_once_clear() -> None:
    """A good read: the next failure is said again."""
    global _said
    _said = None


class OrcaAdapter:
    app = APP

    def __init__(self, continuity, *, call: Call | None = None, app_closed: Callable[[], bool] | None = None,
                 store: Callable[[], Path | None] | None = None) -> None:
        self.continuity = continuity
        self._call = call
        self._app_closed = app_closed
        self._store = store
        self._facts: bool | None = None  # whether Orca offers sidebarInputs.desktopFacts (asked once)
        #: What it cost: calls made to Orca (writes and reads), only at the switch moments.
        self.calls = 0

    async def call(self, method: str, params: dict) -> dict:
        self.calls += 1
        if self._call is not None:
            return await self._call(method, params)
        from fire_engine.orca_rpc import OrcaRpc, runtime_json_path

        return await OrcaRpc(runtime_json_path()).call(method, params)

    def app_closed(self) -> bool:
        """Fire's own headless server holds Orca's profile: Orca's app (and its window) is closed."""
        if self._app_closed is not None:
            return self._app_closed()
        from fire_engine import orca_live

        live = orca_live.hub()
        keeper = live.keeper if live is not None else None
        return keeper is not None and keeper.own_since() is not None

    async def take(self, record: dict, seen: dict) -> dict:
        focused = (record or {}).get("focused") or {}
        if focused.get("app") != APP or not focused.get("workspace"):
            return {"taken": False, "why": "the chat in front isn't Orca's"}
        if self.app_closed():
            return {"taken": False, "why": "Orca's app is closed: its window lands there when it opens"}
        wanted = [focused["workspace"], TAB_PREFIX + focused["chat"]]
        if seen.get("asked") == wanted:
            return {"taken": False, "why": "Orca was handed this already"}
        outcome, pushed = await show(self.call, focused["workspace"], focused["chat"], navigation())
        if pushed is not None:
            self.continuity._set_seen(APP, asked=wanted)
        return {"taken": outcome != "failed", "outcome": outcome, "pushed": pushed}

    async def give(self) -> dict | None:
        """Where Orca's window is: its own call where Orca offers it, else the window's save in Orca's store."""
        if self._facts is not False:
            facts = await self.call("sidebarInputs.desktopFacts", {})
            if facts.get("ok"):
                self._facts = True
                active = (facts.get("result") or {}).get("desktopActive") or {}
                return await self._tab_of(active.get("worktreeId"))
            self._facts = False  # this Orca doesn't offer it: read the window's save from now on
        if self._store is not None:
            store = self._store()
        else:
            from fire_engine.orca_rpc import runtime_json_path

            store = store_path(runtime_json_path())
        return await asyncio.to_thread(window_spot, store) if store is not None else None

    async def _tab_of(self, worktree: str | None) -> dict:
        if not worktree:
            return {"workspace": None, "tab": None, "chat": None}
        listed = await self.call("session.tabs.list", {"worktree": f"id:{worktree}"})
        result = listed.get("result") or {} if listed.get("ok") else {}
        tab_id = result.get("activeTabId")
        tab = next((t for t in result.get("tabs") or [] if t.get("id") == tab_id), None) or {}
        chat = tab.get("sessionId") if tab.get("type") == "agent-session" else None
        return {"workspace": worktree, "tab": tab_id, "chat": chat}

    async def land(self, call: Call, *, since: float | None) -> str:
        """Orca's app took the profile from Fire's headless server, with no spot asked for: show the record's chat
        when it is newer than ``since`` (when Fire's server took the profile back; None: unknown, Orca keeps its own).
        Answers ``chat``, ``workspace`` (the chat's tab is gone), ``none``, ``stale`` or ``failed``."""
        spot = self.continuity.focused(APP)
        if not spot or not spot.get("workspace"):
            return "none"
        if since is None or (spot.get("at") or 0) < since:
            return "stale"

        async def counted(method: str, params: dict) -> dict:
            self.calls += 1
            return await call(method, params)

        try:
            outcome, pushed = await show(counted, spot["workspace"], spot["chat"], "host")
        except Exception as exc:  # the landing is a nicety: Orca is open either way
            logger.info("orca continuity: could not reach Orca (%s)", exc)
            return "failed"
        if pushed is not None:
            self.continuity._set_seen(APP, pushed=pushed, asked=[spot["workspace"], TAB_PREFIX + spot["chat"]])
        return outcome


def adapter() -> OrcaAdapter:
    from fire_engine.continuity import continuity

    return next(a for a in continuity().adapters if a.app == APP)


__all__ = ["APP", "OrcaAdapter", "TAB_PREFIX", "adapter", "navigation", "selector", "show", "store_path", "window_spot"]
