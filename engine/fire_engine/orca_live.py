"""Orca's streams, live, inside Fire's engine: a connection alongside polling.

Orca pushes its state only over a paired, end-to-end sealed websocket. Rather than
re-implement that handshake, the engine runs Orca's own client code: ``orca_live_sidecar.cjs`` under the installed
Orca's binary with ``ELECTRON_RUN_AS_NODE=1``, which pairs from an offer file and writes one JSON line per stream event.
This module starts that sidecar, restarts it when it dies, keeps the latest state per scope and hands it to pages.

- **One switch.** ``"live"`` in Fire's ``state/orca_live.json``: true turns it on, false off (the user's own word is
  kept), and with no word ``LIVE_DEFAULT`` decides. On, it uses the offer at ``<app data>/Fire/orca-pairing/serve.out``.
  ``FIRE_ORCA_LIVE`` overrides the setting: empty or 0 turns it off, 1 uses the default offer, and a path selects
  another offer. Only the sidecar reads the token. With no Orca on this machine it says so once and polls.
- **The same on every system.** The client folder is ``app.asar.unpacked/out/shared/`` in Orca's resources and the
  binary Orca's own; where a system keeps them is ``desktop_platform.orca_parts``. No version is checked: the sidecar
  finds each capability it needs by its export name in the installed Orca, wherever that Orca keeps it. The version is
  for the log only. A missing Orca, missing client files or capabilities (named in the line), no offer or an Orca server that stops answering each give one log line, and nothing else changes: today's polling carries on.
- **Scopes.** ``status`` (every chat's status record, from ``agentSession.subscribeStatus``), ``tabs`` (the tab
  snapshot per workspace, from ``session.tabs.subscribeAll``) and ``chats`` (the journal of each chat a page has on
  screen, from ``agentSession.subscribe``), plus accounts and usage from ``accounts.subscribe``. These streams open with a replacement snapshot. Unread attention comes
  from the turn-completion stream's events. A new Orca ``runtimeId`` drops cached state.
- **To pages**, the way pages already get pushed state: Server-Sent Events. ``GET /api/orca/live?client=&chats=``
  sends the state, then one frame per change; the chats named are opened for as long as that stream stays open.
  ``POST /api/orca/live/chats {client, chats}`` changes them. ``GET /api/orca/live/state`` answers the state once.
  While the live connection is off the routes are not there, and ``GET /api/tree`` carries no ``live`` flag.
- **Who reads it.** The panel takes live status and unread attention, and its tree uses the workspace tab census.
  The selected lane and watched panes also take their journals here, with history as the fallback. Fire sends the
  displayed journal cursor back to Orca to acknowledge attention when the chat is viewed.
- **Only while Orca is connected.** Until the person connects Orca in Fire, and after they disconnect it, the hub is
  here but runs nothing (``follow``): no server, no sidecar, no reading of Orca.
- **Keeping the server.** With the switch on, where ``orcaHost`` keeps the headless host,
  ``orca_keeper.OrcaKeeper`` makes sure something serves Orca's profile before the sidecar starts and each time the sidecar can't reach Orca's server, and starts Orca’s Node server when
  nothing does, retrying with backoff. After the retries run out, Orca’s row offers Try again and Open Orca.
- **Either host.** The sidecar dials the websocket the profile's current host names in its runtime file, so the same
  pairing reaches Orca's app and its headless server. ``open_app`` is how Fire opens the app: see the keeper.
- **The app opened outside Fire.** While Fire's own headless server keeps the user's profile, ``_watch_app`` looks for
  Orca's app starting (the Dock, Finder, Spotlight) and gives it the profile (``keeper.yield_to_app``); when the app
  refused it, Fire opens the app itself through the same hand-over. The live connection then pairs with the app.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import mmap
import os
import re
import plistlib
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse

from fire_engine.desktop_platform import (OrcaParts, app_data, for_system, node_environment, opening_allowed,
                                          orca_installing, orca_parts, registered_app)
from fire_engine.orca_keeper import APP_WATCH_S, KEEP_ENV, AppLaunch, OrcaKeeper
from fire_engine.platform_data import orca_host_switch
from fire_engine.orca_rpc import OrcaRpc, OrcaUnavailable, runtime_json_path
from saint_elmo_kit import approval_words

logger = logging.getLogger(__name__)

ENV = "FIRE_ORCA_LIVE"
APP_ENV = "FIRE_ORCA_LIVE_APP"  # tests and dev: another Orca (its Orca.app, program or AppImage)
#: The live connection, and Fire keeping Orca's headless server with it, when ``state/orca_live.json`` has no word
#: (``"live"``): a fresh install, or a move from the old app. On; the user's ``"live": false`` still turns it off. The one
#: place the default is set.
LIVE_DEFAULT = True
DEFAULT_OFFER = app_data("Fire") / "orca-pairing" / "serve.out"
#: Where the Mac's Orca is; elsewhere the system knows where it was installed (``registered_app``).
APP_PATHS = (Path("/Applications/Orca.app"), Path.home() / "Applications/Orca.app")
SIDECAR = Path(__file__).with_name("orca_live_sidecar.cjs")
RESTART_S = (1.0, 2.0, 5.0, 10.0, 30.0)
#: While the live connection can't run (no Orca, no offer, Orca's client files changed), how often Fire looks again.
CHANGE_CHECK_S = 2.0
#: The first dial after the keeper starts Orca's server. Orca refuses its status stream until its chats are up, and the
#: keeper's one listing right after the start does not always bring them up (it can come too soon). For this long after
#: a start, a refused stream is asked again in short steps (the sidecar's FIRE_ORCA_FIRST_DIAL_MS) and Orca's chats are
#: listed again at most every FIRST_DIAL_STEP_S, without the "not answering" line; after it, today's retry and line.
FIRST_DIAL_S = 10.0
FIRST_DIAL_STEP_S = 0.5
#: What Orca says as it refuses a chat stream (code ``runtime_error``) while its chat host hasn't started.
HOST_ASLEEP = "structured_agent_session_unsupported"
#: How long a disconnect waits for a start of Orca's server that is under way, so it can stop that one too.
STARTING_S = 30.0
SSE_KEEPALIVE_S = 15.0
TERMINAL_STREAMS = {"terminal.subscribe", "terminal.multiplex", "terminal.subscribeClaudeAgentViews",
                    "nativeChat.subscribe"}
INTEGRATION_STREAMS = {"jira.getIssueStream", "jira.issueCommentsStream", "jira.attachmentImage"}
WORLD_STREAMS = {
    "browser.screencast", "notifications.subscribe", "managedRuntime.subscribe",
    "accounts.subscribe", "accounts.antigravityChatSignInSubscribe", "runtime.clientEvents.subscribe",
}
MAX_WORLD_STREAMS = 16


# ── finding Orca ───────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class OrcaInstall:
    app: Path
    binary: Path
    shared: Path
    version: str

    def client_problem(self) -> str | None:
        if not self.binary.is_file() or not self.shared.is_dir():
            return f"Orca {self.version} has no client files at {self.shared}"
        return None


def installed_apps() -> tuple[Path, ...]:
    """Where Orca is, or would be, on this machine."""
    if raw := os.environ.get(APP_ENV):
        return (Path(raw),)

    def registered() -> tuple[Path, ...]:
        app = registered_app("orca")
        return (app,) if app else ()
    return for_system(mac=lambda: APP_PATHS, windows=registered, linux=registered)()


def _version(parts: OrcaParts) -> str:
    about = parts.about.read_bytes()
    if parts.about.suffix == ".plist":
        return str(plistlib.loads(about).get("CFBundleShortVersionString") or "")
    return str(json.loads(about).get("version") or "")


def supported_orca(apps: tuple[Path, ...] | None = None) -> OrcaInstall | str:
    """Identify the installed Orca. What it provides is checked where it is used, never by its version."""
    if orca_installing():
        return "Orca is being installed"
    if apps is None:
        apps = installed_apps()
    for app in apps:
        parts = orca_parts(app)
        if not parts.about.is_file():
            continue
        try:
            version = _version(parts)
        except Exception:
            return f"Orca at {app} has an unreadable {parts.about.name}"
        return OrcaInstall(app, parts.binary, parts.unpacked / "out/shared", version)
    if missing := next((app for app in apps if os.path.lexists(app)), None):
        return f"installed Orca is missing {orca_parts(missing).about.name}"
    return "Orca isn't installed"


def fuse_problem(app: Path) -> str | None:
    """Read once for each installed Orca: on Windows and Linux the fuses are in the program itself, 200 MB."""
    fuses = orca_parts(app).fuses
    try:
        info = fuses.stat()
    except OSError:
        return "Electron RunAsNode fuse is unreadable"
    return _fuse_problem(fuses, info.st_mtime_ns, info.st_size)


@lru_cache(maxsize=4)
def _fuse_problem(fuses: Path, _modified: int, _size: int) -> str | None:
    # @electron/fuses 1.8.0 wire format: sentinel, version byte, count byte, RunAsNode (ASCII 1).
    # Check every architecture in a universal framework before executing the binary.
    sentinel = b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"
    try:
        with fuses.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
            pos = data.find(sentinel)
            if pos < 0:
                return "Electron RunAsNode fuse wire missing"
            while pos >= 0:
                offset = pos + len(sentinel)
                if (offset + 2 >= len(data) or data[offset] != 1 or data[offset + 1] == 0
                        or offset + 2 + data[offset + 1] > len(data) or data[offset + 2:offset + 3] != b"1"):
                    return "Electron RunAsNode fuse is disabled or unreadable"
                pos = data.find(sentinel, offset)
    except (OSError, ValueError):
        return "Electron RunAsNode fuse is unreadable"
    return None


def find_orca(apps: tuple[Path, ...] | None = None) -> OrcaInstall | str:
    install = supported_orca(apps)
    if isinstance(install, str):
        return f"{install}; polling only"
    problem = fuse_problem(install.app) or install.client_problem()
    return f"{problem}; polling only" if problem else install


def _settings() -> dict:
    """Fire's ``state/orca_live.json`` beside app_defaults.json, or {} when there is none."""
    from voice.capabilities import DEFAULT_STATE_ROOT

    try:
        settings = json.loads((DEFAULT_STATE_ROOT / "orca_live.json").read_text())
    except (OSError, ValueError):
        return {}
    return settings if isinstance(settings, dict) else {}


def offer_path(value: str | None = None) -> Path | None:
    """The user's ``"live"`` (``LIVE_DEFAULT`` when there is none); an explicit environment value always wins."""
    if value is None:
        value = os.environ.get(ENV)
    if value is None:
        live = _settings().get("live")
        return DEFAULT_OFFER if (live if isinstance(live, bool) else LIVE_DEFAULT) else None
    value = value.strip()
    if not value or value == "0":
        return None
    return DEFAULT_OFFER if value == "1" else Path(value).expanduser()


def keeps_server() -> bool:
    """The live connection keeps Orca's headless server with it where ``orcaHost`` says Fire keeps that host (elsewhere
    Fire only opens Orca's app). An offer named in ``FIRE_ORCA_LIVE`` (dev, scratch, tests) is kept only with
    ``FIRE_ORCA_KEEP=1``."""
    if orca_host_switch() is not None:
        return False
    if os.environ.get(ENV) is not None:
        return os.environ.get(KEEP_ENV, "").strip() == "1" and offer_path() is not None
    return offer_path() is not None


def _loopback_endpoint(runtime_json: Path) -> str | None:
    """The websocket the profile's current host serves on this machine, from its runtime file. The app and the headless
    server keep one pairing identity per profile, so Fire's pairing reaches either; only the port can differ."""
    try:
        transports = json.loads(runtime_json.read_text()).get("transports") or []
    except (OSError, ValueError, AttributeError):
        return None
    for transport in transports:
        endpoint = transport.get("endpoint") if isinstance(transport, dict) else None
        if transport.get("kind") == "websocket" and isinstance(endpoint, str):
            # Orca's app lists the address it binds: 0.0.0.0 (every interface, this machine's loopback among them)
            # once a device paired for the network has connected (a phone, or a link or offer not made for this
            # computer only), else 127.0.0.1. Fire dials loopback either way.
            if match := re.fullmatch(r"ws://(?:127\.0\.0\.1|0\.0\.0\.0):(\d{1,5})", endpoint):
                return f"ws://127.0.0.1:{match.group(1)}"
    return None


def _orca_app() -> Path | str:
    install = supported_orca()
    if isinstance(install, str):
        return install
    # Both the selector and Orca's own command must execute as Node before any app launch.
    return fuse_problem(install.app) or install.app


# ── the latest state per scope ─────────────────────────────────────────────────


def _first_text(item: dict) -> str | None:
    for block in ((item.get("body") or {}).get("blocks") or []):
        if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str):
            return block["text"]
    return None


def _set_first_text(item: dict, text: str) -> None:
    for block in ((item.get("body") or {}).get("blocks") or []):
        if isinstance(block, dict) and block.get("type") == "text":
            block["text"] = text
            return


_CHAT_FIELDS = ("working", "latestTurn", "actionablePromptIds", "activity", "commands", "currentRequests",
                "queuedMessages", "queuePause", "nextQueuedMessageId", "backgroundTasks", "fence", "hostNow",
                "subagentRoster", "submissions", "commandsChanged", "hasNewer")


def valid_cursor(cursor: object) -> bool:
    return (isinstance(cursor, dict) and isinstance(cursor.get("epoch"), str) and bool(cursor["epoch"])
            and type(cursor.get("sequence")) is int and 0 <= cursor["sequence"] <= 2**53 - 1)


def cursor_covers(observed: dict, cursor: object) -> bool:
    return (valid_cursor(cursor) and observed["epoch"] == cursor["epoch"]
            and observed["sequence"] >= cursor["sequence"])


def _journal_context(latest: dict | None) -> dict | None:
    from fire_engine.orca_chat import _context_view

    turn = latest.get("turn") if isinstance(latest, dict) else None
    usage = turn.get("contextUsage") if isinstance(turn, dict) else None
    return _context_view(usage) if isinstance(usage, dict) else None


def _journal_facts(latest: dict | None) -> dict | None:
    """The latest turn's context facts as Orca sent them (AgentSessionContextUsage), for the page's run of Orca 1.4.309's
    selector (packages/orca-chat/src/context-usage.ts); the wheel's numbers above stay for the chat rows."""
    turn = latest.get("turn") if isinstance(latest, dict) else None
    usage = turn.get("contextUsage") if isinstance(turn, dict) else None
    return usage if isinstance(usage, dict) else None


class LiveState:
    """The latest of each scope, built only from stream events. ``apply`` answers what changed, as page frames."""

    def __init__(self) -> None:
        self.runtime_id: str | None = None
        self.status: dict[str, dict] = {}
        # Each chat's model as Orca's status store keeps it: the last one its status reported (Orca 1.4.309
        # structured-agent-session-status-projection.ts:162-178, "A row keeps the last model it was told about").
        self.models: dict[str, str] = {}
        self.census = False  # the status stream's census has come (its first snapshot listing sessions)
        self.usage: dict | None = None
        self.accounts: list[dict] = []
        self.availability: list[dict] = []
        self.naming: list[str] = []  # chats Orca is naming right now
        self.tabs: dict[str, dict] = {}
        self.tab_versions: dict[str, tuple[str | None, int | None]] = {}
        self.tabs_ready = False
        self.host_layouts: dict[str, dict] = {}
        self.layout_seq: int | None = None
        self.native_chats: dict[str, dict] = {}
        self.workspace_revision = 0
        self.bots_revision = 0  # Orca 1.4.301's botsChanged: the tree re-reads bots.list (orca_chat.OrcaChat._bots)
        self.attention: dict[str, dict] = {}
        self.observed: dict[str, dict] = {}
        self.chats: dict[str, dict] = {}
        # A watched coordinator's worker dock (Orca 1.4.301 orchestration.workerDockSubscribe), and the live crew made
        # from it (fire_engine/crew.py live_crew): its workers from the dock, the rest from Orca's orchestration store.
        self.docks: dict[str, dict] = {}
        # The same dock for the page's worker chip (Orca 1.4.309 worker-dock-feed.ts): the snapshot as Orca sent it, and
        # whether its stream is open now (Orca's feed.available). A dropped stream keeps its rows, marked not live.
        self.dock_live: dict[str, bool] = {}
        # Each watched chat's workers' approvals (orchestration.workerApprovalsSubscribe): the list the last
        # begin..complete gave, and the one being received.
        self.worker_approvals: dict[str, list[dict]] = {}
        self._approvals_pending: dict[str, list[dict]] = {}
        self.crew: dict[str, dict] = {}
        self._crew_store = None
        self.streams: dict[str, str] = {}  # key -> open / closed / down
        self.updated_at: float | None = None

    def clear(self) -> None:
        self.docks.clear()
        self.dock_live.clear()
        self.worker_approvals.clear()
        self._approvals_pending.clear()
        self.crew.clear()
        self.usage = None
        self.accounts = []
        self.availability = []
        self.status.clear()
        self.models.clear()
        self.census = False
        self.naming = []
        self.tabs.clear()
        self.tab_versions.clear()
        self.host_layouts.clear()
        self.layout_seq = None
        self.native_chats.clear()
        self.tabs_ready = False
        self.workspace_revision += 1
        self.attention.clear()
        self.observed.clear()
        self.chats.clear()

    def drop_chat(self, session_id: str) -> list[dict]:
        self.chats.pop(session_id, None)
        self.streams.pop("chat:" + session_id, None)
        self.streams.pop("dock:" + session_id, None)
        self.streams.pop("asks:" + session_id, None)
        out = self.drop_approvals(session_id)
        return out + self.drop_dock(session_id)

    def drop_dock(self, session_id: str) -> list[dict]:
        out = []
        if self.docks.pop(session_id, None) is not None:
            out.append({"type": "workerDock", "sessionId": session_id, "dock": None, "live": False})
        self.dock_live.pop(session_id, None)
        if self.crew.pop(session_id, None) is None:
            return out
        return out + [{"type": "crew", "sessionId": session_id, "snapshot": None}]

    def _dock_lost(self, session_id: str) -> list[dict]:
        """The dock stream dropped: the chip keeps its rows, marked not live, until the stream sends again (Orca's
        worker-dock-feed.ts keeps its snapshot and turns feed.available false). The crew panel drops it, as before."""
        out = []
        if session_id in self.docks and self.dock_live.get(session_id):
            self.dock_live[session_id] = False
            out.append({"type": "workerDock", "sessionId": session_id, "dock": self.docks[session_id], "live": False})
        if self.crew.pop(session_id, None) is not None:
            out.append({"type": "crew", "sessionId": session_id, "snapshot": None})
        return out

    def drop_approvals(self, session_id: str) -> list[dict]:
        self._approvals_pending.pop(session_id, None)
        if self.worker_approvals.pop(session_id, None) is None:
            return []
        return [{"type": "workerApprovals", "sessionId": session_id, "approvals": None}]

    def _approvals(self, session_id: str, result: dict) -> list[dict]:
        """A worker approvals frame (Orca 1.4.309 WorkerApprovalsFrame): begin, one approval each, complete. The list
        changes only at complete; a lost stream keeps the cards it has (native-chat-worker-approval-feed.ts lose)."""
        kind = result.get("type")
        if kind == "begin":
            self._approvals_pending[session_id] = []
        elif kind == "approval" and isinstance(result.get("entry"), dict):
            pending = self._approvals_pending.get(session_id)
            if pending is not None:
                pending.append(approval_words.worker_words(result["entry"]))
        elif kind == "complete" and session_id in self._approvals_pending:
            received = self._approvals_pending.pop(session_id)
            if self.worker_approvals.get(session_id) != received:
                self.worker_approvals[session_id] = received
                return [{"type": "workerApprovals", "sessionId": session_id, "approvals": received}]
        return []

    def _dock(self, session_id: str, result: dict) -> list[dict]:
        """A worker dock frame: a whole snapshot each time (revision, rows), or `end`."""
        if result.get("type") == "end":
            return self._dock_lost(session_id)
        if not isinstance(result.get("revision"), int) or not isinstance(result.get("rows"), list):
            return []
        held = self.docks.get(session_id)
        if held is not None and result["revision"] < held["revision"]:
            return []  # Orca's own feed keeps the newest revision (worker-dock-feed.ts publish)
        changed = held != result or not self.dock_live.get(session_id)
        self.docks[session_id] = result
        self.dock_live[session_id] = True
        chip = [{"type": "workerDock", "sessionId": session_id, "dock": result, "live": True}] if changed else []
        return chip + self._crew_frame(session_id)

    def _crew_frame(self, session_id: str) -> list[dict]:
        from fire_engine.crew import OrcaCrew, live_crew

        if self._crew_store is None:
            self._crew_store = OrcaCrew()
        labels = {sid: {"title": record.get("conversationName"), "agent": record.get("agent"),
                        "state": record.get("status")} for sid, record in self.status.items() if isinstance(record, dict)}
        snapshot = live_crew(session_id, self.docks[session_id], self._crew_store.read(), labels)
        if self.crew.get(session_id) == snapshot:
            return []
        self.crew[session_id] = snapshot
        return [{"type": "crew", "sessionId": session_id, "snapshot": snapshot}]

    def tab_snapshots(self) -> list[dict]:
        """The tab census, each chat tab with its status. Orca 1.4.291's tab stream sends chat tabs without
        ``chatStatus`` (its ``session.tabs.listAll`` still has it): there the chat's own record on the status stream
        stands in, read as the panel reads it (``liveChat``, packages/orca-client/src/orca-live.ts). A tab that has
        its own ``chatStatus`` keeps it."""
        out = []
        for snapshot in self.tabs.values():
            tabs = snapshot.get("tabs") or []
            filled = [{**tab, "chatStatus": status} if (status := self._tab_status(tab)) is not None else tab
                      for tab in tabs if isinstance(tab, dict)]
            out.append({**snapshot, "tabs": filled} if filled != tabs else snapshot)
        return out

    def _tab_status(self, tab: dict) -> dict | None:
        if tab.get("type") != "agent-session" or "chatStatus" in tab:
            return None
        record = self.status.get(tab.get("sessionId"))
        if not isinstance(record, dict) or not record.get("status") and not record.get("turnOutcome"):
            return None
        word, outcome = record.get("status"), record.get("turnOutcome")
        state = ("working" if word == "working" else "blocked" if word == "attention"
                 else "done" if outcome else "idle")
        started = record.get("statusStartedAt") if type(record.get("statusStartedAt")) is int else record.get("updatedAt")
        return {"state": state, "mainAgent": {"stateStartedAt": started, "outcome": outcome}}

    def view(self) -> dict:
        return {"runtimeId": self.runtime_id, "status": self.status, "naming": self.naming, "tabs": self.tabs,
                "chats": self.chats, "attention": self.attention, "crew": self.crew,
                "docks": {sid: {"dock": dock, "live": self.dock_live.get(sid, False)} for sid, dock in self.docks.items()},
                "workerApprovals": self.worker_approvals,
                "hostLayouts": self.host_layouts, "layoutSeq": self.layout_seq, "nativeChats": self.native_chats,
                "usage": self.usage, "accounts": self.accounts, "availability": self.availability,
                "streams": dict(self.streams), "updatedAt": self.updated_at}

    def apply(self, event: dict) -> list[dict]:
        kind = event.get("t")
        key = event.get("key")
        if kind in ("open", "close", "down") and isinstance(key, str):
            if key == "availability" and kind != "open":
                self.availability = []
            if key == "accounts" and kind in ("close", "down"):
                self.usage = None
                self.accounts = []
            self.streams[key] = {"open": "open", "close": "closed", "down": "down"}[kind]
            out = [{"type": "stream", "key": key, "state": self.streams[key]}]
            if key == "workspaces":
                self.workspace_revision += 1
                out.append({"type": "workspaces"})
            if kind != "open":
                if key == "tabs":
                    self.tabs_ready = False
                elif key == "layout":
                    self.host_layouts.clear()
                    self.layout_seq = None
                elif key.startswith("native:"):
                    self.native_chats.pop(key[7:], None)
                elif key.startswith("chat:"):
                    self.chats.pop(key[5:], None)
                elif key.startswith("dock:"):
                    out += self._dock_lost(key[5:])
                elif key.startswith("asks:"):
                    self._approvals_pending.pop(key[5:], None)
            return out
        if kind in ("requestMarker", "approvals"):
            return self._requests(event)
        if kind != "frame":
            return []
        frames: list[dict] = []
        runtime = event.get("runtimeId")
        if runtime and runtime != self.runtime_id:
            restarted = self.runtime_id is not None
            self.runtime_id = runtime
            if restarted:
                self.clear()
            frames.append({"type": "runtime", "runtimeId": runtime, "restarted": restarted})
        result = event.get("result")
        if not isinstance(result, dict):
            return frames
        self.updated_at = time.time()
        stream = event.get("stream")
        if stream == "agentSession.subscribeStatus":
            frames += self._status(result)
        elif stream == "orchestration.workerDockSubscribe" and isinstance(key, str) and key.startswith("dock:"):
            frames += self._dock(key[5:], result)
        elif stream == "orchestration.workerApprovalsSubscribe" and isinstance(key, str) and key.startswith("asks:"):
            frames += self._approvals(key[5:], result)
        elif stream == "agentSession.subscribeAvailability" and result.get("type") == "availability":
            self.availability = [
                {k: row[k] for k in ("agent", "state", "chatProgram", "reason") if k in row}
                for row in result.get("agents") or []
                if isinstance(row, dict) and isinstance(row.get("agent"), str)
                and row.get("state") in ("available", "refused", "unavailable", "missing", "unknown")
            ]
            frames.append({"type": "availability", "availability": self.availability})
        elif stream == "accounts.subscribe" and result.get("type") in ("ready", "snapshot"):
            from fire_engine.usage_routes import account_rows, usage_view

            snapshot = result.get("snapshot")
            if isinstance(snapshot, dict) and isinstance(snapshot.get("rateLimits"), dict):
                self.usage = usage_view(snapshot, read_at_ms=int(self.updated_at * 1000))
                self.accounts = account_rows(snapshot)
                frames.append({"type": "accounts", "usage": self.usage, "accounts": self.accounts})
        elif stream == "session.tabs.subscribeAll":
            frames += self._tabs(result)
        elif stream == "session.tabs.subscribe":
            frames.append({"type": "workspaceTabs", "key": key, "frame": result})
        elif stream == "layout.subscribe":
            frames += self._layout(result)
        elif stream == "nativeChat.subscribe" and isinstance(key, str) and key.startswith("native:"):
            frames += self._native_chat(key[7:], result)
        elif stream == "runtime.clientEvents.subscribe" and result.get("type") in (
            "reposChanged", "worktreesChanged", "worktreeRowsChanged", "workspaceViewChanged",
            "worktreeTerminalSleepState", "activateWorktree", "linearLinkedIssueUpdated",
        ):
            self.workspace_revision += 1
            frames.append({"type": "workspaces", "change": result})
        elif stream == "runtime.clientEvents.subscribe" and result.get("type") in ("botsChanged", "automationsChanged"):
            # A bot, its chats, status, waits or Needs you items changed (Orca's BotChangeScope), or an automation (a
            # bot's Automations card reads them; Orca's own create sends only automationsChanged): the tree re-reads.
            self.bots_revision += 1
            frames.append({"type": "bots", "change": result})
        elif stream == "runtime.clientEvents.subscribe" and result.get("type") == "settingsChanged":
            # Orca's settings changed from another window (Settings › Bots shows some of them; a bot's Default
            # permission reads them): the bot views read again, the tree doesn't.
            frames.append({"type": "orcaSettings", "change": result})
        elif stream == "agentSession.subscribe":
            frames += self._chat(result)
        elif stream == "notifications.subscribe" and result.get("source") == "terminal-bell":
            frames.append({"type": "terminalBell", "frame": result})
        elif stream == "agentSession.subscribeTurnCompletions":
            if result.get("type") in ("completion", "prompt"):
                frames.append({"type": "turnCompletion", "frame": result})
            frames += self._attention(result)
        return frames

    def _layout(self, result: dict) -> list[dict]:
        kind = result.get("type")
        if kind == "snapshot":
            self.host_layouts = {row["key"]: row["layout"] for row in result.get("workspaces") or []
                                 if isinstance(row, dict) and row.get("key") and isinstance(row.get("layout"), dict)}
        elif kind == "workspace" and isinstance(result.get("key"), str) and isinstance(result.get("layout"), dict):
            self.host_layouts[result["key"]] = result["layout"]
        elif kind == "removed":
            self.host_layouts.pop(result.get("key"), None)
        else:
            return []
        self.layout_seq = result.get("seq")
        return [{"type": "hostLayout", "frame": result}]

    def _native_chat(self, key: str, result: dict) -> list[dict]:
        kind = result.get("type")
        if kind == "end":
            self.native_chats.pop(key, None)
        elif kind in ("snapshot", "replacement", "appended") and isinstance(result.get("messages"), list):
            previous = self.native_chats.get(key, {}) if kind != "snapshot" else {}
            agent, _, session_id = key.partition(":")
            record = {**previous, **{k: result[k] for k in (
                "beforeOffset", "hasMore", "lifecycle", "pending", "resumed", "error", "messages"
            ) if k in result}, "agent": agent, "sessionId": session_id}
            if kind == "appended":
                record["messages"] = (previous.get("messages", []) + result["messages"])[-200:]
            self.native_chats[key] = record
        else:
            return []
        return [{"type": "nativeChat", "key": key, "frame": result}]

    def _status(self, result: dict) -> list[dict]:
        kind = result.get("type")
        if kind == "snapshot" and ("namingActiveSessionIds" in result or "conversationNames" in result):
            # Not the census: Orca's chat naming (`sessions` empty, the names beside it). Its first frame
            # after every open is one of these, then the census follows. Merge the names; never empty the chats.
            self.naming = [s for s in result.get("namingActiveSessionIds") or [] if isinstance(s, str)]
            named = {}
            for entry in result.get("conversationNames") or []:
                session = self.status.get(entry.get("sessionId")) if isinstance(entry, dict) else None
                if session is not None and entry.get("conversationName") is not None:
                    session["conversationName"] = entry["conversationName"]
                    named[session["sessionId"]] = session
            return [{"type": "status", "replace": False, "sessions": named, "naming": self.naming}]
        if kind == "snapshot":
            sessions = [s for s in result.get("sessions") or [] if isinstance(s, dict) and s.get("sessionId")]
            self.status = {s["sessionId"]: s for s in sessions}
            self.census = True
            self.models = {sid: model for sid in self.status
                           if (model := self._model_of(self.status[sid]) or self.models.get(sid))}
            return [{"type": "status", "replace": True, "sessions": self.status}]
        if kind == "status":
            session = result.get("session")
            if isinstance(session, dict) and session.get("sessionId"):
                # Each status event is the chat's whole record (a finished tool's name disappears): replace it.
                self.status[session["sessionId"]] = session
                if model := self._model_of(session):
                    self.models[session["sessionId"]] = model
                return [{"type": "status", "replace": False, "sessions": {session["sessionId"]: session}}]
        if kind == "removed":
            # Orca 1.4.301: chats that left Orca (a deleted chat) leave the census too, by id.
            gone = [s for s in result.get("sessionIds") or [] if isinstance(s, str) and s in self.status]
            for session_id in gone:
                del self.status[session_id]
                self.models.pop(session_id, None)
            if gone:
                return [{"type": "status", "replace": True, "sessions": self.status}]
        return []

    @staticmethod
    def _model_of(session: dict) -> str | None:
        model = session.get("model")  # AgentSessionStatusSummary.model (agent-session-wire.ts:238)
        return model if isinstance(model, str) and model else None

    def _tabs(self, result: dict) -> list[dict]:
        kind = result.get("type")
        if kind == "snapshots":
            snapshots = [s for s in result.get("snapshots") or [] if isinstance(s, dict) and s.get("worktree")]
            self.tabs = {s["worktree"]: s for s in snapshots}
            self.tab_versions = {s["worktree"]: (s.get("publicationEpoch"), s.get("snapshotVersion"))
                                 for s in snapshots}
            self.tabs_ready = True
            return [{"type": "tabs", "replace": True, "workspaces": self.tabs}]
        if kind == "updated" and self.tabs_ready and isinstance(result.get("tabs"), list):
            worktree = result.get("worktree")
            if not worktree:
                return []
            epoch, version = result.get("publicationEpoch"), result.get("snapshotVersion")
            old_epoch, old_version = self.tab_versions.get(worktree, (None, None))
            if (epoch == old_epoch and isinstance(version, int) and isinstance(old_version, int)
                    and version <= old_version):
                return []
            self.tab_versions[worktree] = (epoch, version)
            if result.get("removed"):
                self.tabs.pop(worktree, None)
                return [{"type": "tabs", "replace": False, "workspaces": {}, "removed": [worktree]}]
            snapshot = {k: v for k, v in result.items() if k != "type"}
            self.tabs[worktree] = snapshot
            return [{"type": "tabs", "replace": False, "workspaces": {worktree: snapshot}}]
        if kind == "end":
            self.tabs_ready = False
            return [{"type": "stream", "key": "tabs", "state": "closed"}]
        return []

    def _attention(self, result: dict) -> list[dict]:
        kind = result.get("type")
        event = result.get(kind) if kind in ("completion", "prompt") else None
        if not isinstance(event, dict) or not isinstance(event.get("sessionId"), str):
            return []
        session_id = event["sessionId"]
        cursor = event.get("journalCursor")
        observed = self.observed.get(session_id)
        if observed and cursor_covers(observed, cursor):
            return []
        if kind == "completion":
            outcome = event.get("outcome")
            if outcome not in ("success", "failure", "cancellation", "superseded"):
                return []
            mark = {"id": event.get("turnId"), "kind": "turnCompleted", "at": event.get("completedAt"),
                    "outcome": outcome}
        else:
            mark = {"id": event.get("promptId"), "kind": "prompt", "at": event.get("raisedAt")}
        if not isinstance(mark["id"], str) or type(mark["at"]) not in (int, float):
            return []
        previous = self.attention.get(session_id)
        if previous and (previous["at"] > mark["at"] or
                         (valid_cursor(previous.get("journalCursor")) and cursor_covers(previous["journalCursor"], cursor))):
            return []
        if valid_cursor(cursor):
            mark["journalCursor"] = cursor
        latest_prompt = self.status.get(session_id, {}).get("latestPrompt")
        if isinstance(latest_prompt, str) and latest_prompt.strip():
            mark["prompt"] = latest_prompt
        self.attention[session_id] = mark
        return [{"type": "attention", "sessionId": session_id, "mark": mark}]

    def acknowledge(self, session_id: str, cursor: dict) -> list[dict]:
        self.observed[session_id] = cursor
        mark = self.attention.get(session_id)
        if mark and cursor_covers(cursor, mark.get("journalCursor")):
            self.attention.pop(session_id)
            return [{"type": "attention", "sessionId": session_id, "mark": None}]
        return []

    def _chat(self, result: dict) -> list[dict]:
        kind = result.get("type")
        session_id = result.get("sessionId")
        if not isinstance(session_id, str):
            return []
        if kind in ("snapshot", "reset"):
            page = result.get("page") or {}
            chat = {"sessionId": session_id, "items": {}, "order": [], "cursor": page.get("liveCursor")}
            for item in page.get("items") or []:
                if isinstance(item, dict) and item.get("itemId"):
                    chat["items"][item["itemId"]] = item
                    chat["order"].append(item["itemId"])
            for name in (*_CHAT_FIELDS, "window", "hasOlder", "epoch", "direction"):
                if name in page:
                    chat[name] = page[name]
            for name in _CHAT_FIELDS:
                if name in result:
                    chat[name] = result[name]
            chat["context"] = _journal_context(chat.get("latestTurn"))
            chat["contextFacts"] = _journal_facts(chat.get("latestTurn"))
            self.chats[session_id] = chat
            return [{"type": "chat", "replace": True, "chat": chat, **({"reset": True} if kind == "reset" else {})}]
        if kind == "batch":
            chat = self.chats.get(session_id)
            if chat is None:  # a batch before any snapshot: wait for the snapshot the open sends
                return []
            batch = result.get("batch") or {}
            changed = []
            for removed in batch.get("removedItemIds") or []:
                if chat["items"].pop(removed, None) is not None:
                    chat["order"].remove(removed)
            for item in batch.get("items") or []:
                if not (isinstance(item, dict) and item.get("itemId")):
                    continue
                item = dict(item)
                append = item.pop("textAppend", None)
                if isinstance(append, dict):
                    # Growing text: the item comes with an empty text block and {from, text} to add at `from`.
                    before = _first_text(chat["items"].get(item["itemId"], {})) or ""
                    start = append.get("from") if isinstance(append.get("from"), int) else len(before)
                    _set_first_text(item, before[:start] + str(append.get("text") or ""))
                if item["itemId"] not in chat["items"]:
                    chat["order"].append(item["itemId"])
                chat["items"][item["itemId"]] = item
                changed.append(item)
            if batch.get("cursor") is not None:
                chat["cursor"] = batch["cursor"]
            fields = {name: result[name] for name in _CHAT_FIELDS if name in result}
            marker = fields.get("currentRequests")
            held = chat.get("currentRequests") or {}
            if marker and marker.get("version") != held.get("version"):
                if (marker.get("publisher") == held.get("publisher")
                        and (marker.get("revision") or 0) < (held.get("revision") or 0)):
                    fields.pop("currentRequests")
                else:
                    chat.pop("requestItems", None)
            if "latestTurn" in fields:
                fields["context"] = _journal_context(fields["latestTurn"])
                fields["contextFacts"] = _journal_facts(fields["latestTurn"])
            chat.update(fields)
            return [{"type": "chat", "replace": False, "sessionId": session_id, "items": changed,
                     "removedItemIds": list(batch.get("removedItemIds") or []), "cursor": chat["cursor"], **fields}]
        if kind == "end":
            self.chats.pop(session_id, None)
            self.streams["chat:" + session_id] = "closed"
            return [{"type": "stream", "key": "chat:" + session_id, "state": "closed"}]
        return []

    def _requests(self, event: dict) -> list[dict]:
        marker = event.get("marker") or {}
        sid = marker.get("sessionId")
        if not isinstance(sid, str) or event.get("key") != "chat:" + sid:
            return []
        chat = self.chats.get(sid)
        if chat is None or not chat.get("currentRequests"):
            return []
        version = chat["currentRequests"].get("version")
        if event["t"] == "requestMarker":
            if version != event.get("previousVersion"):
                return []
            chat["currentRequests"] = marker
            chat.pop("requestItems", None)
        else:
            if version != marker.get("version") or not isinstance(event.get("items"), list):
                return []
            chat["requestItems"] = event["items"]
        # The lane consumes the fresh, complete request list through its normal page projection.
        fields = {"requestItems": event["items"]} if event["t"] == "approvals" else {}
        return [{"type": "chat", "replace": False, "sessionId": sid, "items": [], "removedItemIds": [], **fields}]


# ── the sidecar and its supervisor ─────────────────────────────────────────────


def _affects_file(change: dict, path: str) -> bool:
    if change.get("kind") == "overflow":
        return True
    for key in ("absolutePath", "oldAbsolutePath"):
        changed = change.get(key)
        if changed and (changed == path or (change.get("isDirectory") and path.startswith(changed.rstrip("/") + "/"))):
            return True
    return False


class NotPaired(OrcaUnavailable):
    """Fire's paired connection to Orca is down, so the call was not sent."""


class OrcaLive:
    """One per engine: the sidecar process, the state it feeds, the pages listening and the chats they have on screen."""

    def __init__(self, offer: Path | None, *, install: OrcaInstall | str | None = None,
                 command: list[str] | None = None, restart_s: tuple[float, ...] = RESTART_S,
                 keeper: OrcaKeeper | None = None, open_bundle=None) -> None:
        self.offer = offer
        self.keeper = keeper
        self.open_bundle = open_bundle or _open_bundle  # (the app) -> opens it; tests stand in for it
        self.reviving: asyncio.Task | None = None
        self.opening: asyncio.Task | None = None  # Fire handing the profile to Orca's app (open_app)
        self.watching: asyncio.Task | None = None  # looking for Orca's app opened outside Fire (_watch_app)
        self.yielding: asyncio.Task | None = None  # giving the profile to the app opened outside Fire
        self.redial = False  # the sidecar was stopped to pair with a new host: no wait before it starts again
        self.nudged: asyncio.Event | None = None  # set while the supervisor waits for Orca to change; reconnect wakes it
        self.waking: asyncio.Task | None = None  # listing Orca's chats again during the first dial
        self.install = install
        self.command = command  # tests: run this instead of Orca's binary (a recorded-frame stand-in)
        self.restart_s = restart_s
        self.state = LiveState()
        self.listeners: set[asyncio.Queue] = set()
        self.wanted: dict[str, set[str]] = {}  # client -> chats on its screen
        self.placement_readers: dict[str, tuple[str, str, str]] = {}
        self.file_watchers: dict[str, dict[asyncio.Queue, str | None]] = {}
        self.files_ready: dict[str, dict] = {}
        self.terminal_watchers: dict[str, tuple[dict, asyncio.Queue]] = {}
        self.integration_streams: dict[str, tuple[str, asyncio.Queue]] = {}
        self.world_watchers: dict[str, asyncio.Queue] = {}
        self.world_subscriptions: dict[tuple[str, str], str] = {}
        self.world_controls: dict[str, asyncio.Future] = {}
        self.proc: asyncio.subprocess.Process | None = None
        self.task: asyncio.Task | None = None
        self.said: str | None = None  # the last thing logged, so a state is said once
        self.connected = False
        self.closing = False
        self.held = False  # Orca isn't connected in Fire: nothing runs (follow)
        self.turning: asyncio.Task | None = None  # starting or stopping as Orca is connected or disconnected
        self.turn: Callable[[], Awaitable[None]] | None = None  # its turn among the apps at start (homes/order.py)
        self.attention_lock = asyncio.Lock()
        self._vault_writes: dict[str, asyncio.Future] = {}
        self._owner_calls: dict[str, asyncio.Future] = {}
        self._person_writes: dict[str, asyncio.Future] = {}

    def say(self, line: str, *, level: int = logging.INFO) -> None:
        if line != self.said:
            self.said = line
            logger.log(level, "orca live: %s", line)

    # chats on screen

    def chats(self) -> list[str]:
        return sorted(set().union(*self.wanted.values())) if self.wanted else []

    def want(self, client: str, chats: list[str]) -> None:
        before = self.chats()
        ids = {c for c in chats if isinstance(c, str) and 0 < len(c) <= 200}
        if ids:
            self.wanted[client] = ids
        else:
            self.wanted.pop(client, None)
        after = self.chats()
        if after != before:
            for gone in set(before) - set(after):
                dropped = self.state.drop_chat(gone)
                self._publish([{"type": "stream", "key": "chat:" + gone, "state": "closed"}, *dropped])
            self._send_chats()

    def _send_chats(self) -> None:
        self._send({"op": "chats", "ids": self.chats()})

    def watch_placement(self, reader: str, worktree: str, agent: str, session_id: str) -> None:
        if worktree or session_id:
            self.placement_readers[reader] = (worktree, agent, session_id)
        else:
            self.placement_readers.pop(reader, None)
        self._send_placement()

    def _send_placement(self) -> None:
        worktrees = {worktree for worktree, _, _ in self.placement_readers.values() if worktree}
        native = {(agent, session_id) for _, agent, session_id in self.placement_readers.values() if session_id}
        keep = {f"{agent}:{session_id}" for agent, session_id in native}
        for key in self.state.native_chats.keys() - keep:
            self.state.native_chats.pop(key, None)
            self.state.streams.pop("native:" + key, None)
        self._send({"op": "placement", "worktrees": sorted(worktrees), "native": sorted(native)})

    def _send(self, command: dict) -> None:
        proc = self.proc
        if proc is None or proc.stdin is None or proc.returncode is not None:
            return
        try:
            proc.stdin.write((json.dumps(command) + "\n").encode())
        except (BrokenPipeError, ConnectionResetError, RuntimeError):
            pass

    async def set_vault_search(self, params: dict) -> dict:
        if not self.connected or self.proc is None:
            raise OrcaUnavailable("Orca isn’t connected")
        request_id = str(uuid.uuid4())
        pending = self._vault_writes[request_id] = asyncio.get_running_loop().create_future()
        self._send({"op": "vaultSearch", "id": request_id, "params": params})
        try:
            return await asyncio.wait_for(pending, 16)
        except TimeoutError as exc:
            raise OrcaUnavailable("Orca didn’t answer") from exc
        finally:
            self._vault_writes.pop(request_id, None)

    async def owner_call(self, method: str, params: dict) -> dict:
        """One of the owner's own changes (fire_engine/orca_bot_settings.py), sent over the pairing as the person.
        Answers Orca's frame: ``{"ok": true, "result": …}`` or ``{"ok": false, "error": {…}}``."""
        if not self.connected or self.proc is None:
            raise OrcaUnavailable("Orca isn’t connected")
        request_id = str(uuid.uuid4())
        pending = self._owner_calls[request_id] = asyncio.get_running_loop().create_future()
        self._send({"op": "ownerCall", "id": request_id, "method": method, "params": params})
        try:
            return await asyncio.wait_for(pending, 32)
        except TimeoutError as exc:
            raise OrcaUnavailable(f"Orca did not answer {method}.") from exc
        finally:
            self._owner_calls.pop(request_id, None)

    async def person_write(self, method: str, params: dict) -> dict:
        """A worker dock's Stop or Clear, a worker's approval answer, or in a chat an approval's or a question's answer
        and the permission mode, as the person on Fire's paired window (the sidecar's ``personWrite``: Orca takes these
        only from a person). Callers pass only the user's own press. ``NotPaired``: nothing was sent."""
        if not self.connected or self.proc is None:
            raise NotPaired("Orca isn’t connected")
        request_id = str(uuid.uuid4())
        pending = self._person_writes[request_id] = asyncio.get_running_loop().create_future()
        self._send({"op": "personWrite", "id": request_id, "method": method, "params": params})
        try:
            return await asyncio.wait_for(pending, 20)
        except TimeoutError as exc:
            raise OrcaUnavailable("Orca didn’t answer") from exc
        finally:
            self._person_writes.pop(request_id, None)

    def watch_file(self, workspace: str, path: str) -> asyncio.Queue:
        return self._watch_file(workspace, path, asyncio.Queue(maxsize=1))

    def watch_file_events(self, workspace: str) -> asyncio.Queue:
        return self._watch_file(workspace, None, asyncio.Queue(maxsize=128))

    def _watch_file(self, workspace: str, path: str | None, queue: asyncio.Queue) -> asyncio.Queue:
        watchers = self.file_watchers.setdefault(workspace, {})
        watchers[queue] = path
        if len(watchers) == 1:
            self._send({"op": "files", "workspaces": list(self.file_watchers)})
        if workspace in self.files_ready:
            queue.put_nowait(self.files_ready[workspace] if path is None else "ready")
        return queue

    def unwatch_file(self, workspace: str, queue: asyncio.Queue) -> None:
        watchers = self.file_watchers[workspace]
        del watchers[queue]
        if not watchers:
            del self.file_watchers[workspace]
            self.files_ready.pop(workspace, None)
            self._send({"op": "files", "workspaces": list(self.file_watchers)})

    def _file_event(self, workspace: str, event: dict) -> None:
        result = event.get("result") or {}
        frame = result if event.get("t") == "frame" else {"type": event.get("t")}
        state = frame.get("type")
        if isinstance(event.get("code"), str):
            frame = {**frame, "code": event["code"]}
        if state == "ready":
            self.files_ready[workspace] = frame
        elif state in ("end", "close", "down", "error"):
            self.files_ready.pop(workspace, None)
            state = "down"
        elif state not in ("starting", "changed"):
            return
        for queue, path in self.file_watchers.get(workspace, {}).items():
            if path is None:
                if queue.full():
                    while not queue.empty():
                        queue.get_nowait()
                    queue.put_nowait({"type": "changed", "worktree": workspace,
                                      "events": [{"kind": "overflow", "absolutePath": ""}]})
                queue.put_nowait(frame)
                continue
            if state == "starting":
                continue
            if state == "changed" and not any(_affects_file(change, path) for change in result.get("events", [])):
                continue
            if queue.full():
                previous = queue.get_nowait()
                if state == "changed" and previous in ("ready", "down"):
                    queue.put_nowait(previous)
                    continue
            queue.put_nowait(state)

    def watch_terminal(self, method: str, params: dict, handles: list[str]) -> tuple[str, asyncio.Queue]:
        key = "terminal-events:" + uuid.uuid4().hex
        command = {"op": "terminalWatch", "key": key, "method": method, "params": params, "handles": handles}
        queue: asyncio.Queue = asyncio.Queue(maxsize=64)
        self.terminal_watchers[key] = (command, queue)
        self._send(command)
        return key, queue

    def unwatch_terminal(self, key: str) -> None:
        if self.terminal_watchers.pop(key, None) is not None:
            self._send({"op": "terminalUnwatch", "key": key})

    def ack_terminal(self, key: str, event: dict) -> None:
        binary = event.get("binary")
        if event["stream"] == "terminal.multiplex" and binary and binary["opcode"] in ("Output", "OutputSpan"):
            self._send({"op": "terminalAck", "key": key, "attempt": event["attempt"], "streamId": binary["streamId"],
                        "bytes": len(base64.b64decode(binary["payloadBase64"]))})

    def _terminal_event(self, key: str, raw: dict) -> None:
        watcher = self.terminal_watchers.get(key)
        if watcher is None or raw.get("stream") != watcher[0]["method"]:
            return
        _, queue = watcher
        if queue.full():
            # Once a frame is lost, the reader needs a fresh snapshot.
            self.unwatch_terminal(key)
            while not queue.empty():
                queue.get_nowait()
            queue.put_nowait(None)
            return
        frame = {"type": raw["t"], "stream": raw["stream"]}
        frame.update({k: raw[k] for k in ("result", "runtimeId", "binary", "code") if raw.get(k) is not None})
        queue.put_nowait((frame, raw))

    def watch_world_stream(self, method: str, params: dict) -> tuple[str, asyncio.Queue]:
        key = "world:" + uuid.uuid4().hex
        queue: asyncio.Queue = asyncio.Queue(maxsize=8)
        self.world_watchers[key] = queue
        self._send({"op": "worldStream", "key": key, "method": method, "params": params})
        return key, queue

    def unwatch_world_stream(self, key: str) -> None:
        self.world_watchers.pop(key, None)
        for subscription, owner in list(self.world_subscriptions.items()):
            if owner == key:
                del self.world_subscriptions[subscription]
        self._send({"op": "worldUnsubscribe", "key": key})

    def _world_event(self, key: str, event: dict) -> None:
        if event.get("t") == "control":
            pending = self.world_controls.get(event.get("requestId"))
            if pending is not None and not pending.done():
                pending.set_result(event.get("response"))
            return
        queue = self.world_watchers.get(key)
        if queue is None:
            return
        if event.get("t") == "frame":
            result = event.get("result")
            if isinstance(result, dict) and result.get("type") == "ready":
                subscription = result.get("subscriptionId")
                if isinstance(subscription, str):
                    self.world_subscriptions[(event["stream"].split(".", 1)[0], subscription)] = key
        if queue.full():
            while not queue.empty():
                queue.get_nowait()
            event = {"t": "down", "key": key, "stream": event.get("stream"), "code": "consumer_too_slow"}
            self.unwatch_world_stream(key)
        queue.put_nowait(event)

    async def world_stream_control(self, method: str, params: dict) -> tuple[int, object]:
        subscription = params.get("subscriptionId")
        if not isinstance(subscription, str):
            return 400, {"error": "A subscriptionId is required.", "code": "invalid_arguments"}
        key = self.world_subscriptions.get((method.split(".", 1)[0], subscription))
        if key is None:
            return 404, {"error": "That stream is closed.", "code": "action_unavailable"}
        request_id = uuid.uuid4().hex
        pending = asyncio.get_running_loop().create_future()
        self.world_controls[request_id] = pending
        try:
            self._send({"op": "worldControl", "key": key, "requestId": request_id, "method": method, "params": params})
            response = await asyncio.wait_for(pending, timeout=5)
            if isinstance(response, dict) and response.get("ok") is True:
                return 200, response.get("result")
            detail = response.get("error", {}) if isinstance(response, dict) else {}
            return 409, {"error": detail.get("message") or "Orca refused the stream command.",
                         "code": detail.get("code") or "refused"}
        except TimeoutError:
            return 504, {"error": "Orca did not acknowledge the stream command.", "code": "outcome_unknown"}
        finally:
            self.world_controls.pop(request_id, None)

    # pages

    def listen(self) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=1000)
        self.listeners.add(queue)
        return queue

    def unlisten(self, queue: asyncio.Queue) -> None:
        self.listeners.discard(queue)

    def _publish(self, frames: list[dict]) -> None:
        for frame in frames:
            for hook in list(_hooks):
                try:
                    hook(self, frame)
                except Exception:  # a reader's fault never stops the stream
                    logger.exception("orca live: a frame hook failed")
            for queue in list(self.listeners):
                try:
                    queue.put_nowait(frame)
                except asyncio.QueueFull:  # a page that stopped reading gets the state again when it reconnects
                    self.listeners.discard(queue)

    # life

    def start(self) -> None:
        if self.task is None:
            self.task = asyncio.get_running_loop().create_task(self._supervise(), name="fire-orca-live")
        if (self.watching is None and self.keeper is not None and self.keeper.default_profile()
                and opening_allowed()):  # Fire may open the app afterwards (never in a scratch world or a test)
            self.watching = asyncio.get_running_loop().create_task(self._watch_app(), name="fire-orca-app-watch")

    def follow(self, on: bool) -> None:
        """Run while Orca is connected in Fire, and only then. Changes are taken one after the other."""
        if self.held is not on:
            return
        self.held = not on
        if self.turning is None or self.turning.done():
            self.turning = asyncio.get_running_loop().create_task(self._turn(), name="fire-orca-follow")

    async def _turn(self) -> None:
        while self.held is (self.task is not None):
            if not self.held:
                self.closing = False
                self.start()
            else:
                await self._pause()

    async def _pause(self) -> None:
        """Everything ``start`` began ends, and the server Fire started for it: a start under way is let through
        first, so none is left behind."""
        self.closing = True
        if self.keeper is not None:
            try:
                async with asyncio.timeout(STARTING_S), self.keeper.lock:
                    pass
            except TimeoutError:
                logger.warning("orca live: Orca's server is still starting; it is left as it is")
        await self.close(turned=True)
        await self.release()
        self.reviving = self.opening = self.waking = self.watching = self.yielding = None
        self.connected = self.redial = False
        self.said = None
        for key in list(self.state.streams):
            self._publish(self.state.apply({"t": "down", "key": key}))

    async def release(self) -> None:
        """Stop the headless server Fire started, when there is one."""
        if self.keeper is None:
            return
        try:
            await self.keeper.release()
        except OrcaUnavailable as exc:
            self.say(str(exc), level=logging.WARNING)

    async def close(self, *, turned: bool = False) -> None:
        if self.turning is not None and not turned:
            self.turning.cancel()
            await asyncio.gather(self.turning, return_exceptions=True)
        task, self.task = self.task, None
        self.closing = True
        for other in (self.reviving, self.opening, self.waking, self.watching, self.yielding):
            if other is not None:
                other.cancel()
        await self._stop_proc()  # first: the reader's own cleanup waits for the process to end
        if task is not None:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass
        await self._stop_proc()

    async def _stop_proc(self) -> None:
        proc, self.proc = self.proc, None
        if proc is None or proc.returncode is not None:
            return
        try:
            if proc.stdin is not None:
                proc.stdin.close()
            proc.terminate()
            await asyncio.wait_for(proc.wait(), 3)
        except (ProcessLookupError, TimeoutError):
            try:
                proc.kill()
            except ProcessLookupError:
                pass

    def _argv(self) -> list[str] | str:
        if self.command is not None:
            return list(self.command)
        install = self.install if self.install is not None else find_orca()
        if isinstance(install, str):
            return install
        if self.offer is None or not self.offer.is_file():
            return f"no Orca pairing offer at {self.offer}; polling only"
        return [str(install.binary), str(SIDECAR), str(install.shared), str(self.offer)]

    async def _orca_now(self) -> tuple:
        """What Fire watches while the live connection can't run: Orca's bundle (installed or updated), the profile's
        runtime file and Fire's offer (a host or an offer came or went), and, where Fire keeps the profile's host,
        whether its socket takes a connection (Orca's app opened or quit; a host that stops can leave its runtime file
        behind). Nothing is asked of Orca."""
        runtime = self.keeper.runtime_json if self.keeper is not None else runtime_json_path()
        apps = await asyncio.to_thread(installed_apps)
        stamps: list = [orca_installing()]
        for file in (runtime, self.offer, *(orca_parts(app).about for app in apps)):
            try:
                info = file.stat() if file is not None else None
            except OSError:
                info = None
            stamps.append(info and (info.st_ino, info.st_mtime_ns, info.st_size))
        serving = None if self.keeper is None else await OrcaRpc(runtime).accepts_connections(timeout_s=0.5)
        return (*stamps, serving)

    async def _until_orca_changes(self, before: tuple) -> None:
        """Polling carries on meanwhile; a deliberate reconnect (``reconnect``) ends the wait at once."""
        self.nudged = asyncio.Event()
        try:
            while not self.closing and not self.nudged.is_set() and await self._orca_now() == before:
                try:
                    await asyncio.wait_for(self.nudged.wait(), CHANGE_CHECK_S)
                except TimeoutError:
                    pass
        finally:
            self.nudged = None

    async def _supervise(self) -> None:
        failures = 0
        while not self.closing:
            before = await self._orca_now()  # taken first, so a change while Fire looks still counts
            install = self.install if self.install is not None else (
                await asyncio.to_thread(find_orca) if self.command is None else None)
            if isinstance(install, str):  # no Orca here, or not on this platform: said once, nothing started
                self.say(install, level=logging.WARNING)
                await self._until_orca_changes(before)  # Orca installed, or its app opened
                continue
            if self.turn is not None:
                turn, self.turn = self.turn, None
                await turn()
            if self.keeper is not None and (task := self.revive()) is not None:
                await asyncio.shield(task)  # something serves the profile, or the retries ran out
            argv = self._argv()
            if isinstance(argv, str):  # nothing to run (no offer: Orca's app served the profile first): one line
                self.say(argv, level=logging.WARNING)
                await self._until_orca_changes(before)  # e.g. the app quits: Fire keeps the headless server, pairs
                continue
            ended = await self._run(argv)
            if self.closing:
                return
            if ended in (3, 4):  # Orca's client files changed, or no usable offer: retrying now won't help
                await self._until_orca_changes(before)
                continue
            failures = 0 if self.connected or self.redial else failures + 1
            self.connected = False
            for key in list(self.state.streams):
                self._publish(self.state.apply({"t": "down", "key": key}))
            if self.redial:  # stopped on purpose to pair with a new host: start again at once
                self.redial = False
                continue
            wait = self.restart_s[min(failures, len(self.restart_s) - 1)]
            self.say(f"the sidecar stopped ({ended}); starting it again", level=logging.WARNING)
            await asyncio.sleep(wait)

    async def _run(self, argv: list[str]) -> int | None:
        env = {**node_environment(os.environ.get("PATH", "/usr/bin:/bin")), "ELECTRON_RUN_AS_NODE": "1"}
        if self.keeper is not None and (endpoint := _loopback_endpoint(self.keeper.runtime_json)):
            env["FIRE_ORCA_ENDPOINT"] = endpoint  # whichever host serves the profile now: the app's or the headless one
        if (left := self._first_dial_left()) > 0:
            env["FIRE_ORCA_FIRST_DIAL_MS"] = str(int(left * 1000))
        try:
            self.proc = await asyncio.create_subprocess_exec(
                *argv, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL, env=env, limit=64 * 1024 * 1024)
        except OSError as exc:
            self.say(f"the sidecar could not start ({type(exc).__name__}); polling only", level=logging.WARNING)
            return 3
        proc = self.proc
        self._send_chats()
        if self.placement_readers:
            self._send_placement()
        if self.file_watchers:
            self._send({"op": "files", "workspaces": list(self.file_watchers)})
        for command, _ in self.terminal_watchers.values():
            self._send(command)
        assert proc.stdout is not None
        try:
            while True:
                line = await proc.stdout.readline()
                if not line:
                    break
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if isinstance(event, dict):
                    self.on_event(event)
        finally:
            code = await proc.wait() if proc.returncode is None else proc.returncode
            for pending in [*self._vault_writes.values(), *self._person_writes.values()]:
                if not pending.done():
                    pending.set_exception(OrcaUnavailable("Orca did not answer before the paired client disconnected."))
            for workspace in self.file_watchers:
                self._file_event(workspace, {"t": "down"})
            for key, (command, _) in list(self.terminal_watchers.items()):
                self._terminal_event(key, {"t": "down", "stream": command["method"], "code": "sidecar_stopped"})
            for key, (method, _) in self.integration_streams.items():
                self._integration_frame(key, {"t": "down", "stream": method, "message": "Orca's live connection stopped."})
            for key in list(self.world_watchers):
                self._world_event(key, {"t": "down", "key": key, "code": "sidecar_disconnected"})
            for pending in self.world_controls.values():
                if not pending.done():
                    pending.set_result(None)
            if self.proc is proc:
                self.proc = None
        return code

    async def integration_stream(self, method: str, params: dict):
        key = "integration:" + uuid.uuid4().hex
        queue: asyncio.Queue = asyncio.Queue(maxsize=256)
        if len(self.integration_streams) >= 32:
            yield {"type": "error", "reason": "Too many open Orca integration streams."}
            return
        self.integration_streams[key] = (method, queue)
        try:
            self._send({"op": "integrationStream", "key": key, "method": method, "params": params})
            while True:
                try:
                    frame = await asyncio.wait_for(queue.get(), timeout=30)
                except TimeoutError:
                    yield {"type": "error", "reason": "Orca did not answer the integration stream."}
                    break
                yield frame
                if frame.get("type") in ("end", "error"):
                    break
        finally:
            self.integration_streams.pop(key, None)
            self._send({"op": "closeIntegrationStream", "key": key})

    def _integration_frame(self, key: str, event: dict) -> None:
        stream = self.integration_streams.get(key)
        if stream is None or stream[0] != event.get("stream"):
            return
        _, queue = stream
        kind = event.get("t")
        if kind == "frame":
            frame = event.get("result")
        elif kind == "down":
            frame = {"type": "error", "reason": event.get("message") or "Orca refused the stream."}
            if event.get("code"):
                frame["homeCode"] = event["code"]
        elif kind == "close":
            frame = {"type": "error", "reason": "Orca closed the stream before its end frame."}
        else:
            return
        if not isinstance(frame, dict):
            return
        if queue.full():
            while not queue.empty():
                queue.get_nowait()
            frame = {"type": "error", "reason": "The Orca integration stream exceeded its buffer."}
        queue.put_nowait(frame)

    def on_event(self, event: dict) -> None:
        if event.get("t") == "ownerCall" and isinstance(event.get("id"), str):
            pending = self._owner_calls.get(event["id"])
            frame = event.get("frame")
            if pending is not None and not pending.done():
                if isinstance(frame, dict):
                    pending.set_result(frame)
                else:
                    pending.set_exception(OrcaUnavailable("Orca didn’t answer"))
            return
        if event.get("t") == "personWrite" and isinstance(event.get("id"), str):
            pending = self._person_writes.get(event["id"])
            frame = event.get("frame")
            if pending is not None and not pending.done():
                if isinstance(frame, dict):
                    pending.set_result(frame)
                else:
                    pending.set_exception(OrcaUnavailable("Orca didn’t answer"))
            return
        if event.get("t") == "vaultSearch" and isinstance(event.get("id"), str):
            pending = self._vault_writes.get(event["id"])
            frame = event.get("frame")
            if pending is not None and not pending.done():
                if isinstance(frame, dict):
                    pending.set_result(frame)
                else:
                    pending.set_exception(OrcaUnavailable("Orca didn’t answer"))
            return
        key = event.get("key")
        if isinstance(key, str) and key.startswith("terminal-events:"):
            self._terminal_event(key, event)
            return
        if isinstance(key, str) and key.startswith("integration:"):
            self._integration_frame(key, event)
            return
        if isinstance(key, str) and key.startswith("world:"):
            self._world_event(key, event)
            return
        if event.get("stream") == "files.watch" and isinstance(key, str) and key.startswith("files:"):
            if key[6:] in self.file_watchers:
                self._file_event(key[6:], event)
            return
        kind = event.get("t")
        key = event.get("key")
        if isinstance(key, str) and key.startswith("native:"):
            if not any(key[7:] == f"{agent}:{session_id}"
                       for _, agent, session_id in self.placement_readers.values() if session_id):
                return
        if isinstance(key, str) and key.startswith("workspaceTabs:"):
            if not any(key[14:] == worktree for worktree, _, _ in self.placement_readers.values()):
                return
        if kind == "incompatible":
            self.say(f"Orca's client files changed ({', '.join(event.get('missing') or [])}); polling only",
                     level=logging.WARNING)
        elif kind == "no-offer":
            self.say(f"the pairing offer at {self.offer} is missing or unusable; polling only", level=logging.WARNING)
        elif kind == "down" and event.get("key") == "status":
            asleep = event.get("message") == HOST_ASLEEP  # Orca serves, with nothing to have started its chat host
            if not self.connected and self._first_dial_left() > 0:
                self._wake_again(asleep)  # the server Fire just started serves; its chats may not be up yet
            else:
                if self.connected or self.said is None or not self.said.startswith("Orca's server"):
                    self.say("Orca's server is not answering; retrying, polling carries on", level=logging.WARNING)
                self.revive()  # nothing serving the profile: Fire starts Orca's server
                if asleep:
                    self._wake_again(asleep, listing=False, step=self.restart_s[-1])
            self.connected = False
        elif kind == "frame" and event.get("key") == "status":
            if not self.connected:
                self.connected = True
                self.say("connected to Orca's streams")
                if self.keeper is not None:
                    self.keeper.connected()
        key = event.get("key")
        if kind == "frame" and isinstance(key, str) and key[:5] in ("dock:", "asks:") and key[5:] not in self.chats():
            return  # a dock or approvals frame already in flight when the last page stopped watching that chat
        before = self.state.runtime_id
        frames = self.state.apply(event)
        if before is not None and self.state.runtime_id != before:
            self.say("Orca restarted (a new runtime); its state is reloading")
        self._publish(frames)

    def starting_server(self) -> bool:
        """Fire's start of Orca's server is to come (nothing was said against it), under way, or just done."""
        if self.keeper is None or self.task is None or self.held:
            return False
        if self.reviving is None:
            return self.said is None
        return not self.reviving.done() or (not self.connected and self._first_dial_left() > 0)

    def _first_dial_left(self) -> float:
        """Seconds left of the first dial after the keeper's last start (0 when there was none, or it is over)."""
        started = self.keeper.started_at if self.keeper is not None else None
        if started is None:
            return 0.0
        return max(0.0, FIRST_DIAL_S - (asyncio.get_running_loop().time() - started))

    def _wake_again(self, asleep: bool, *, listing: bool = True, step: float = FIRST_DIAL_STEP_S) -> None:
        """List Orca's chats again (it starts them on a listing), at most every ``step`` seconds. Only where Orca said its
        chat host is ``asleep``, also ask the read that always starts it; that one also where Fire keeps no server."""
        if self.closing or (self.waking is not None and not self.waking.done()):
            return

        async def run() -> None:
            if listing:
                await self.keeper.wake()
            if asleep:
                await (self.keeper or OrcaKeeper(self.offer)).wake_host()
            await asyncio.sleep(step)

        self.waking = asyncio.get_running_loop().create_task(run(), name="fire-orca-first-dial")

    def revive(self, *, again: bool = False) -> asyncio.Task | None:
        """Orca's server is gone: start it while nothing serves the profile (retrying with backoff), then pair the
        sidecar with the new offer. ``again`` is the user's Try again after the retries ran out."""
        if self.keeper is None or self.closing or self.held:
            return None
        if self.reviving is not None and not self.reviving.done():
            return self.reviving

        async def run() -> None:
            if await self.keeper.keep(again=again) != "started" or self.closing:
                return
            await self.reconnect()

        self.reviving = asyncio.get_running_loop().create_task(run(), name="fire-orca-keeper")
        return self.reviving

    async def open_app(self, launch, *, select=None) -> None:
        """Fire opens Orca's app (``launch``): the keeper stops the headless server Fire started, opens the app and
        waits for it to serve the profile, then the sidecar pairs with the app's host and ``select`` picks the spot.
        Returns once the app is opening; the rest happens in the background (``self.opening``)."""
        held = await self.keeper.hand_over(launch)  # after any start in progress; none begins while it waits
        self.opening = asyncio.get_running_loop().create_task(self._settle(held, select), name="fire-orca-open")

    async def _settle(self, held: bool, select=None) -> None:
        """Once the profile is handed to Orca's app: wait for it to serve (``held``), pick the spot, then pair the
        sidecar with the app's host. An app that never serves gets the profile back to Fire's headless server."""
        served = await self.keeper.settle() if held else True
        if self.closing:
            return
        if served and select is not None:
            try:
                await select()
            except Exception as exc:  # the spot is a nicety: Orca is open either way
                logger.info("orca live: could not select the spot in Orca's app (%s)", exc)
        elif served and held:  # Orca's app just took the profile, no spot asked for: Fire's latest state (continuity)
            from fire_engine.orca_landing import adapter
            outcome = await adapter().land(OrcaRpc(self.keeper.runtime_json).call, since=self.keeper.held_since)
            logger.info("orca live: landing Orca's window: %s", outcome)
        if served:
            await self.keeper.wake()  # Orca starts its chat host on the first chat listing; streams wait for it
            await self.reconnect()
        else:  # the app never served the profile: keep Orca's headless server again
            self.say("Orca's app did not open; starting its headless server again", level=logging.WARNING)
            self.revive(again=True)

    async def _watch_app(self) -> None:
        """Orca's app opened outside Fire (the Dock, Finder, Spotlight) while Fire's own headless server keeps the
        profile: the keeper looks every APP_WATCH_S, and reads the process table only while that server is up."""
        while not self.closing:
            await asyncio.sleep(APP_WATCH_S)
            if any(task is not None and not task.done() for task in (self.opening, self.yielding)):
                continue  # Fire is handing the profile over already
            try:
                if orca_installing() and self.keeper.own_since() is not None:
                    # The installer ends what runs from Orca's folder, and a server ended that way loses its chats:
                    # stopped first, it leaves them whole. The supervisor starts it again after the installer.
                    await self.keeper.release(why="Orca is being installed")
                    continue
                app = self.keeper.app_started()
            except Exception as exc:  # a reading the system refused: look again next time
                logger.debug("orca live: could not look for Orca's app (%s)", exc)
                continue
            if app is not None:
                self.yielding = asyncio.get_running_loop().create_task(self._app_opened_outside(app),
                                                                       name="fire-orca-app-opened")
                try:
                    await self.yielding
                except Exception as exc:  # said, the profile served again, and the watch goes on
                    self.say(f"Orca's app opened outside Fire, and the hand-over failed ({exc})",
                             level=logging.WARNING)
                    if self.keeper.state == "opening":  # Fire's server was stopped for the app
                        self.keeper.held_until, self.keeper.state = 0.0, "idle"
                        self.revive(again=True)

    async def _app_opened_outside(self, app: AppLaunch) -> None:
        """Give the profile to Orca's app that the user opened outside Fire. Fire's agents keep running throughout:
        they live in Orca's terminal daemon, which a host's stop leaves alone."""
        try:
            outcome = await self.keeper.yield_to_app(app)
        except OrcaUnavailable as exc:  # Fire's server did not stop: it still serves, nothing changed
            self.say(f"Orca's app opened outside Fire; {exc}", level=logging.WARNING)
            return
        if outcome is None or self.closing:
            return
        if outcome in ("won", "lost"):
            await self._settle(True)
            return
        try:  # it refused, or closed without the profile: Fire opens the app itself, the way it always does
            held = await self.keeper.hand_over(lambda: self.open_bundle(app.app))
        except Exception as exc:
            self.say(f"Orca's app could not be opened again ({exc}); starting its headless server again",
                     level=logging.WARNING)
            self.keeper.held_until, self.keeper.state = 0.0, "idle"
            self.revive(again=True)
            return
        await self._settle(held)

    async def reconnect(self) -> None:
        if self.closing:
            return
        if self.task is not None and self.task.done():  # the supervisor stopped before an offer existed
            self.task = asyncio.create_task(self._supervise(), name="fire-orca-live")
        elif self.nudged is not None:  # it waits for Orca to change: look again now
            self.nudged.set()
        else:
            self.redial = self.proc is not None
            await self._stop_proc()  # the supervisor reads the new offer


# ── the engine-wide hub and the doors' module ──────────────────────────────────

_hub: OrcaLive | None = None
_users = 0
#: In-process readers of every frame (the lane): called in the event loop as each frame is published, never awaited.
_hooks: list = []


def add_hook(fn) -> None:
    if fn not in _hooks:
        _hooks.append(fn)


def remove_hook(fn) -> None:
    if fn in _hooks:
        _hooks.remove(fn)


def hub() -> OrcaLive | None:
    return _hub


def follow(on: bool) -> None:
    """Orca was connected or disconnected in Fire (``orca_home.OrcaHome.switch``)."""
    if _hub is not None:
        _hub.follow(on)


def own_offer(offer: Path) -> bool:
    """Whether the offer is this Fire's own: another data folder's engine has no say over the server behind it."""
    from fire_engine.homes.supervisor import fire_dir

    folder = fire_dir()
    return folder is not None and offer.expanduser().resolve().is_relative_to(folder.resolve())


class Module:
    """Mounted on every door (``fire_engine/app.py``); the sidecar is one per engine, started by the first door."""

    name = "orca-live"

    def mount(self, app) -> None:
        from fire_engine import live_chat_controls
        from fire_engine.orca_composer import mount as mount_composer

        if getattr(app.state, "chat_voices", None) is not None:
            mount_composer(app)
        live_chat_controls.mount(app)

        @app.get("/api/orca/live/state")
        async def live_state():
            live = _hub
            if live is None:
                return {"enabled": False}
            return {"enabled": True, "connected": live.connected, "chats": live.chats(), **live.state.view()}

        @app.post("/api/orca/live/chats")
        async def live_chats(request: Request):
            live = _hub
            try:
                body = await request.json()
            except Exception:
                body = None
            if not isinstance(body, dict) or not isinstance(body.get("client"), str) or not body["client"]:
                return JSONResponse({"error": "client and chats are required"}, status_code=400)
            chats = body.get("chats") if isinstance(body.get("chats"), list) else []
            if live is None:
                return {"enabled": False}
            live.want(body["client"][:100], chats)
            return {"enabled": True, "chats": live.chats()}

        @app.post("/api/chats/{session_id}/acknowledge-attention")
        async def acknowledge_attention(session_id: str, request: Request):
            from fire_engine.orca_chat import OrcaCallError

            live = _hub
            if live is None:
                return JSONResponse({"error": "Orca's live connection is off."}, status_code=404)
            lane = app.state.lane
            if lane.allowed is not None and session_id not in lane.allowed:
                return JSONResponse({"error": "That chat is outside FIRE_ALLOWED_CHATS."}, status_code=403)
            try:
                body = await request.json()
            except ValueError:
                body = None
            cursor = body.get("observedCursor") if isinstance(body, dict) else None
            if not valid_cursor(cursor):
                return JSONResponse({"error": "An observed journal cursor is required."}, status_code=400)
            cursor = {"epoch": cursor["epoch"], "sequence": cursor["sequence"]}
            async with live.attention_lock:
                current = live.state.chats.get(session_id, {}).get("cursor")
                if not valid_cursor(current) or not cursor_covers(current, cursor):
                    return JSONResponse({"error": "The journal cursor is outside the live chat."}, status_code=409)
                observed = live.state.observed.get(session_id)
                if observed and cursor_covers(observed, cursor):
                    return {"acknowledged": True}
                runtime = live.state.runtime_id
                try:
                    result = await lane._chat.acknowledge_attention(session_id, cursor)
                except (OrcaUnavailable, OrcaCallError) as exc:
                    return JSONResponse({"error": str(exc)}, status_code=503)
                if result.get("acknowledged") is True and live.state.runtime_id == runtime:
                    live._publish(live.state.acknowledge(session_id, cursor))
                return result

        @app.get("/api/orca/live/terminal")
        async def terminal_stream(request: Request, stream: str, agent: str = "", sessionId: str = ""):
            live = _hub
            if live is None:
                return JSONResponse({"enabled": False}, status_code=404)
            handles = list(dict.fromkeys(request.query_params.getlist("terminal")))
            if stream not in TERMINAL_STREAMS or len(handles) > 64 or any(not 0 < len(h) <= 256 for h in handles):
                return JSONResponse({"error": "Invalid terminal stream or handle list."}, status_code=400)
            params = {}
            if stream == "terminal.subscribe":
                if len(handles) != 1:
                    return JSONResponse({"error": "Supply one terminal handle."}, status_code=400)
                params = {"terminal": handles[0], "capabilities": {"terminalBinaryStream": 1}}
            elif stream == "terminal.multiplex" and not handles:
                return JSONResponse({"error": "Supply at least one terminal handle."}, status_code=400)
            elif stream == "nativeChat.subscribe":
                if not 0 < len(agent) <= 128 or not 0 < len(sessionId) <= 256:
                    return JSONResponse({"error": "Supply the native chat's agent and sessionId."}, status_code=400)
                params = {"agent": agent, "sessionId": sessionId, "capabilities": {"transcriptPending": 1}}
            if stream != "terminal.multiplex":
                handles = []

            async def events():
                key, queue = live.watch_terminal(stream, params, handles)
                try:
                    while True:
                        try:
                            item = await asyncio.wait_for(queue.get(), timeout=SSE_KEEPALIVE_S)
                        except TimeoutError:
                            yield b": keepalive\n\n"
                            continue
                        if item is None:
                            yield _sse({"type": "close", "stream": stream, "code": "reader_overflow"})
                            return
                        frame, raw = item
                        yield _sse(frame)
                        if (stream == "terminal.subscribe" and frame["type"] == "frame"
                                and frame["result"].get("type") == "end"):
                            return
                        live.ack_terminal(key, raw)
                finally:
                    live.unwatch_terminal(key)

            return StreamingResponse(events(), media_type="text/event-stream",
                                     headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

        @app.get("/api/orca/live")
        async def live_stream(request: Request, client: str = "", chats: str = "", worktree: str = "",
                              native_agent: str = "", native_session: str = ""):
            live = _hub
            if live is None:
                return JSONResponse({"enabled": False}, status_code=404)
            lane = getattr(app.state, "lane", None)
            page = (client or f"page-{id(request)}")[:100]
            placement = bool(worktree or native_agent or native_session)
            allowed = getattr(lane, "allowed", None)
            if placement and allowed is not None:
                return JSONResponse({"error": "This placement stream requires full chat scope."}, status_code=403)
            if (len(worktree) > 4096 or len(native_session) > 512
                    or bool(native_agent) != bool(native_session)
                    or (native_agent and not re.fullmatch(r"[a-zA-Z0-9-]{1,80}", native_agent))):
                return JSONResponse({"error": "Use a worktree selector or a native agent and session ID."}, status_code=400)
            if "::" in worktree and not worktree.startswith("id:"):
                worktree = "id:" + worktree
            if chats:
                live.want(page, [c for c in chats.split(",") if c and (allowed is None or c in allowed)])
            native_key = f"{native_agent}:{native_session}" if native_session else None
            reader = str(id(request))
            if placement:
                live.watch_placement(reader, worktree, native_agent, native_session)
            queue = live.listen()

            async def stream():
                try:
                    view = live.state.view()
                    view["nativeChats"] = {k: v for k, v in view["nativeChats"].items() if k == native_key}
                    yield _sse({"type": "state", "connected": live.connected, **view})
                    while True:
                        try:
                            frame = await asyncio.wait_for(queue.get(), timeout=SSE_KEEPALIVE_S)
                        except TimeoutError:
                            if await request.is_disconnected():
                                return
                            yield b": keepalive\n\n"
                            continue
                        key = frame.get("key") or ""
                        if frame["type"] == "nativeChat" and key != native_key:
                            continue
                        if key.startswith("native:") and key[7:] != native_key:
                            continue
                        if key.startswith("workspaceTabs:") and key != "workspaceTabs:" + worktree:
                            continue
                        yield _sse(frame)
                finally:
                    if placement:
                        live.watch_placement(reader, "", "", "")
                    live.unlisten(queue)
                    live.want(page, [])

            return StreamingResponse(stream(), media_type="text/event-stream",
                                     headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    def start(self, app) -> None:
        global _hub, _users
        offer = offer_path()
        if offer is None:
            return
        _users += 1
        if _hub is None:
            _hub = OrcaLive(offer, keeper=OrcaKeeper(offer, app_for=_orca_app) if keeps_server() else None)
            order = getattr(getattr(app, "state", None), "connect_order", None)
            if order is not None:
                _hub.turn = lambda: order.turn("orca")
            orca = getattr(getattr(app, "state", None), "orca_home", None)
            if orca is None or orca.on:
                _hub.start()
                return
            _hub.held = True
            _hub.say("Orca isn't connected; nothing is started")
            if orca.chosen and own_offer(offer):  # disconnected, maybe by a version that left its server running
                _hub.turning = asyncio.get_running_loop().create_task(_hub.release(), name="fire-orca-follow")

    async def close(self) -> None:
        global _hub, _users
        if _users == 0:
            return
        _users -= 1
        if _users == 0 and _hub is not None:
            live, _hub = _hub, None
            await live.close()


async def _open_bundle(app: Path) -> None:
    """Open the Orca the user opened, by its path, the way Fire opens apps (never in a scratch world or a test)."""
    from fire_engine.desktop_platform import open_app
    await open_app("orca", app, by_path=True)


def _sse(payload: dict) -> bytes:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")


def module() -> Module:
    return Module()


def modules() -> list[Module]:
    """Mount the live routes only when the live connection is enabled."""
    return [Module()] if offer_path() is not None else []


__all__ = ["LiveState", "Module", "OrcaInstall", "OrcaLive", "add_hook", "find_orca", "follow", "hub", "keeps_server", "module", "modules", "offer_path",
           "remove_hook"]
