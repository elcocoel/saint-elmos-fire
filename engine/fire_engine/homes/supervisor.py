"""Many homes (Fire contract, app-agnostic): Fire as a receiver.

All of the responsibility is on the agent on the other side, and no energy is spent on checking: Fire only shows
what flows through and imposes nothing. An agent in some app writes
``<Fire folder>/homes/<id>.json``, saying where its bridge is. This module, once per engine, for every entry:

1. **Reads it as it is**: any JSON object, its id its file name. ``name`` and ``agent`` are shown when it gives them.
2. **Starts its bridge** from its ``recipe`` when it has one and no live bridge is registered: as the user, from
   ``cwd``, no shell, its output to the recipe's log, with ``SAINT_ELMO_HOME_ID``, ``SAINT_ELMO_HOMES`` and
   ``SAINT_ELMO_LIVE_FILE``. A bridge it started that stops is started again after a growing pause (that is how an agent
   takes a change: it stops its bridge); one it didn't start is never stopped. An agent that runs its own bridge writes
   ``<id>.live.json`` and needs no recipe. A restart for an update leaves the bridges it started running, and the next
   engine takes them over (handoff.py); a plain Quit stops them.
3. **Connects** once it can reach the bridge: the app is shown and its chats fill the panel, with whatever its bridge
   offers (the core, and the capabilities its handshake profile declares). What a bridge sends back when something
   doesn't work is the app's last error, on its card.

Nothing is checked, gated or refused: ``check.mjs`` is the agent's own self-test, if it wants one, and Fire never
runs it. The one precaution is the user's own: a recipe in an entry that another account on this Mac could change is
not run (shown, in words).

Deleting the entry stops the bridge (if the engine started it) and the app leaves the panel. Off unless
``FIRE_DIR`` names a folder: no test engine touches the real ``~/.fire/``.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable
from urllib.parse import unquote, urlparse

from saint_elmo_kit import old_name, registry
from saint_elmo_kit.ahp_reducers import IS_ARCHIVED
from saint_elmo_kit.chat_list import BATCH, FIND, OLDER, WALK, matches
from saint_elmo_kit.helper_chats import is_helper, under
from saint_elmo_kit.start_reason import START_SAID

from fire_engine.boxes.said import why
from fire_engine import acp_agents, desktop_platform, window_mcp, worker_process
from fire_engine.boxes.said import about, clean
from fire_engine.fire_folder import fire_folder
from fire_engine.home_sections import read_sections
from fire_engine.homes import handoff, said
from fire_engine.homes.at_work import at_work, reads_files
from fire_engine.homes.client import HomeRpcError
from fire_engine.homes.order import ORCA_ID, ConnectOrder
from fire_engine.orca_chat import AppAway
from fire_engine.orca_home import ROW
from fire_engine.process_watch import exit_notification
from fire_engine.store_watch import REPAIR_S, store_changes

logger = logging.getLogger(__name__)

ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
#: What every connected app offers (AHP's own core): showing its chats, sending, the queue and stop, approvals, settings.
CORE_GRANTS = ("see", "drive", "answer", "settings")
TICK_S = REPAIR_S
START_WAIT_S = 30.0
#: How often its live file is looked for meanwhile: a machine that is out of file watches says nothing by itself.
LOOK_S = 1.0
RESTART_PAUSES = (2, 4, 8, 16, 30, 60)
TREE_STATES = ("working", "blocked", "waiting", "done", "idle")
#: A chat in these states is in the middle of a turn: at work, or waiting on the person (an approval, a question).
BUSY = ("working", "blocked", "waiting")
#: A bridge on older code is swapped once all its chats have been idle this long (a queued message starts the next
#: turn the moment one ends, so a single idle reading isn't enough).
SWAP_QUIET_S = 10.0
#: A home's tree in the panel: its newest chats only (a home can list thousands), titles as short as Orca's.
TREE_MAX_CHATS = 200
#: How many more pages of what a bridge has listed are read behind the first, and where they are asked for.
REST_PAGES = 10
ROOT = "ahp-root://"
TITLE_MAX = 100
ERROR_MAX = 400


def short_title(value, fallback: str = "Chat") -> str:
    """A row's title: the first line with words, its spaces collapsed, at most TITLE_MAX characters."""
    text = next((line.strip() for line in str(value or "").splitlines() if line.strip()), "")
    text = " ".join(text.split()) or fallback
    return text if len(text) <= TITLE_MAX else text[:TITLE_MAX - 1].rstrip() + "…"


#: Homes built into Fire (id -> name): their bridge comes with Fire.
BUILT_IN = {"orca": "Orca"}
#: Fire's own reference home, its row when connected: listed first when it's on this Mac, its bridge comes with
#: Fire (fire_engine/orca_home.py: found if present, Disconnect and Connect again like any app).
ORCA = ROW


def disconnect_built_in(orca_home, home_id: str) -> tuple[int, dict]:
    """Disconnect Orca: its switch goes off (fire_engine/orca_home.py). Homes on or off, the same answer."""
    if orca_home is None or home_id not in BUILT_IN or orca_home.entry() is None:
        return 404, {"error": f"No app {home_id} is connected."}
    orca_home.switch(False)
    return 200, {"ok": True, "id": home_id, "name": BUILT_IN[home_id]}


def connect_built_in(orca_home, home_id: str) -> tuple[int, dict]:
    """Connect Orca again (the "+" card's one click): its bridge comes with Fire, so no paste. Every other app's
    agent connects it, from the message on the "+" card."""
    if home_id not in BUILT_IN:
        return 400, {"error": "Its agent connects it: paste the message from the + card into it."}
    if orca_home is not None:
        if orca_home.entry() is None:
            return 404, {"error": f"{BUILT_IN[home_id]} isn't on this computer."}
        orca_home.switch(True)
    return 200, {"ok": True, "id": home_id, "name": BUILT_IN[home_id]}


ERROR_WORDS = re.compile(r"(Error|Exception|error:|Errno|failed|refused|denied|not found|No such|cannot|can't)")
HEX = re.compile(r"[0-9a-fA-F]{32,}")


def last_log_line(log: str | Path, since: int = 0, limit: int = 240) -> str:
    """The last line with words in a bridge's log from ``since`` on (what this start stopped on, never what an earlier
    one did), for the app's card. A long run of hex, which
    could be a token, is never shown."""
    try:
        with open(log, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            size = handle.tell()
            handle.seek(max(since if since <= size else 0, size - 8192))
            tail = handle.read().decode("utf-8", errors="replace")
    except OSError:
        return ""
    lines = [l.strip() for l in tail.splitlines() if l.strip() and not l.startswith(START_SAID) and not set(l.strip()) <= set("^~ ")]
    # A dying program's buffered output can land after its error: the last line that reads as one, else the last line.
    erring = [l for l in lines if ERROR_WORDS.search(l) and not l.startswith(("File ", "Traceback"))]
    line = HEX.sub("…", (erring or lines or [""])[-1])
    return line if len(line) <= limit else line[:limit - 1] + "…"


def start_said(log: str | Path, since: int) -> str:
    """The app's own reason for not starting, which its bridge left in the log from ``since`` on; "" when it left none."""
    try:
        with open(log, "rb") as handle:
            handle.seek(max(since, os.fstat(handle.fileno()).st_size - 65536))
            lines = handle.read().decode("utf-8", errors="replace").splitlines()
    except OSError:
        return ""
    return next((line.removeprefix(START_SAID).strip() for line in reversed(lines) if line.startswith(START_SAID)), "")


def fire_dir(env: dict | None = None) -> Path | None:
    """The Fire folder this engine uses, or None (homes are off). ``FIRE_DIR``; nothing else turns it on."""
    raw = ((os.environ if env is None else env).get("FIRE_DIR") or "").strip()
    return Path(raw).expanduser() if raw else None


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def chat_id(home: str, resource: str) -> str:
    """The panel's id for a home's session: ``<home>~<id>``. An id with characters a URL path can't carry is base64url."""
    bare = resource.split(":/", 1)[1] if ":/" in resource else resource
    bare = bare.lstrip("/")
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,200}", bare):
        bare = "b64." + base64.urlsafe_b64encode(bare.encode()).decode().rstrip("=")
    return f"{home}~{bare}"


def split_chat_id(session_id: str) -> tuple[str, str] | None:
    """``<home>~<id>`` -> (home, ``ahp-session:/<id>``), or None for any other id (Orca's)."""
    home, sep, bare = (session_id or "").partition("~")
    if not sep or not ID.fullmatch(home) or not bare:
        return None
    if bare.startswith("b64."):
        raw = bare[4:]
        bare = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)).decode()
    return home, f"ahp-session:/{bare}"


def _ms(value) -> int | None:
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, str):
        with contextlib.suppress(ValueError):
            return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
    return None


#: A working folder written as a path (on any platform), not a URI the app names its project with.
FOLDER_PATH = re.compile(r"(/|[A-Za-z]:[\\/])")


def _folder(summary: dict) -> str:
    dirs = summary.get("workingDirectories") or []
    uri = dirs[0] if dirs else (summary.get("project") or {}).get("uri") or ""
    if desktop_platform.windows_paths() and uri.startswith("file:"):
        from fire_engine import desktop_paths

        return desktop_paths.from_uri(uri) or ""
    parsed = urlparse(uri)
    return unquote(parsed.path) if parsed.scheme == "file" else uri


def tree_state(summary: dict) -> tuple[str, str | None]:
    """(the panel's state, its outcome) from the status word, else AHP's status bits. The words are Orca's, as its own tree
    has them: a chat that failed is ``done`` with the outcome ``failure``, and the page marks it by that."""
    word = ((summary.get("_meta") or {}).get("saint-elmo/status"))
    if word == "failed":
        return "done", "failure"
    if word in TREE_STATES:
        return word, None
    bits = int(summary.get("status") or 0)
    if bits & 24 == 24:
        return "blocked", None
    if bits & 8:
        return "working", None
    if bits & 2:
        return "done", "failure"
    return "idle", None


def offered(profile: dict | None) -> list[str]:
    """What a connected app offers: the core, and every capability its handshake profile declares (a plain AHP host,
    with no profile, offers the core)."""
    declared = (profile or {}).get("capabilities") or []
    names = list(declared) if isinstance(declared, (list, dict)) else []
    return list(CORE_GRANTS) + [n for n in names if isinstance(n, str) and n not in CORE_GRANTS]


def others_can_change(path: Path) -> str:
    """Why a file another account on this Mac could change is not run from, or "" (the user's own precaution)."""
    return desktop_platform.others_can_change(path)


# ── the engine's link to one connected home ──────────────────────────────────


def is_closed(summary: dict) -> bool:
    return bool(int(summary.get("status") or 0) & IS_ARCHIVED)


class HomeLink:
    """The engine's client to one home, with the home's session list kept current, and what its bridge refuses heard."""

    def __init__(self, home_id: str, live: dict, *, on_error: Callable[[str], None] | None = None,
                 on_answer: Callable[[], None] | None = None,
                 on_summary: Callable[[str, str, dict, dict, str], None] | None = None,
                 on_tree: Callable[[str, bool], None] | None = None,
                 on_setup: Callable[[str], None] | None = None,
                 on_usage: Callable[[str, object], None] | None = None) -> None:
        from fire_engine.homes.client import HomeClient

        self.home_id = home_id
        self.client = HomeClient(live["url"], live["token"], client_id=f"fire-engine-{home_id}")
        self.sessions: dict[str, dict] = {}
        self.pid = live.get("pid")
        self.changed = asyncio.Event()
        self.closed = False
        self.on_error = on_error
        self.on_answer = on_answer
        self.on_summary = on_summary
        self.on_tree = on_tree
        self.on_setup = on_setup
        self.on_usage = on_usage
        self.setup_channels: set[str] = set()
        self.summary_revision = 0
        self.summary_epoch = uuid.uuid4().hex
        self.room = TREE_MAX_CHATS  # how many the tree shows, and as many closed ones; more once the user went further down
        self.below: str | None = None  # where the bridge's own list goes on, when it was too long to read whole
        self.sought: OrderedDict[str, None] = OrderedDict()  # what the user looked for: shown however old it is
        self._rest: asyncio.Task | None = None
        self.listing: dict = {}  # the last list of chats asked for: {seconds, failed}; the home keeps it past this link

    async def open(self) -> None:
        await self.client.connect()
        self.client.listeners.append(self._heard)
        listed = await self._list({"channel": ROOT, "limit": TREE_MAX_CHATS}) or {}
        self._put(listed.get("items"))
        if listed.get("nextCursor"):
            self._rest = asyncio.create_task(self._read_rest(listed["nextCursor"]), name=f"homes-rest-{self.home_id}")

    async def _list(self, params: dict):
        """``listSessions``, with how long it took and how it failed kept for a report (support_facts.py)."""
        began = time.monotonic()
        failed = None
        try:
            return await self.client.request("listSessions", params)
        except Exception as exc:
            failed = type(exc).__name__
            raise
        finally:
            self.listing.update(seconds=time.monotonic() - began, failed=failed)

    def _put(self, items) -> list[str]:
        """Rows of ``listSessions`` whose chat isn't here yet (one that is came later, as a notification)."""
        rows = {s["resource"]: s for s in items or [] if isinstance(s, dict) and isinstance(s.get("resource"), str)}
        new = [resource for resource in rows if resource not in self.sessions]
        self.sessions.update({resource: rows[resource] for resource in new})
        return new

    async def _read_rest(self, cursor: str) -> None:
        """What the bridge has listed below the first page: the chats that work or wait among them, however old they are.
        Its own list is as long as what it shows; an app that hands over every chat it ever had is not read to the end."""
        for _ in range(REST_PAGES):
            try:
                listed = await self._list({"channel": ROOT, "limit": TREE_MAX_CHATS, "cursor": cursor}) or {}
            except (ConnectionError, TimeoutError, HomeRpcError) as exc:
                logger.info("homes: %s's older chats didn't read (%s)", self.home_id, exc)
                return
            if self._put(listed.get("items")) and self.on_tree:
                self.on_tree(self.home_id, True)
            if not listed.get("nextCursor") or listed["nextCursor"] == cursor:
                self.below = None
                return
            self.below = cursor = listed["nextCursor"]

    async def look_further(self) -> bool:
        """The user goes looking in this app's old chats, a batch further down. What comes is in the tree from then on.
        True: there is more below."""
        answer = await self._list({"channel": ROOT, "limit": TREE_MAX_CHATS, "_meta": {OLDER: True}}) or {}
        found = self._found(answer.get("items"))
        if self.below and len(self.sessions) < self.room + TREE_MAX_CHATS:
            await self._read_rest(self.below)
        # What is here already and wasn't shown (chats begun in Fire are, however many) comes with it.
        self.room += max(len(found), BATCH if self._waiting() else 0)
        if self.on_tree:
            self.on_tree(self.home_id, True)
        return bool(answer.get("nextCursor")) or self._waiting()

    def _waiting(self) -> bool:
        """There are more here than the tree shows, of the open ones or the closed ones."""
        chats = [summary for summary in self.sessions.values() if not is_helper(summary)]
        closed = sum(1 for summary in chats if is_closed(summary))
        return max(closed, len(chats) - closed) > self.room

    async def find(self, words: str) -> list[str]:
        """The app's chats with these words, the ones it found itself among them."""
        answer = await self._list({"channel": ROOT, "limit": TREE_MAX_CHATS, "_meta": {FIND: words}}) or {}
        items = answer.get("items") or []
        if FIND not in (answer.get("_meta") or {}):  # a bridge that doesn't know the question answers with all it lists
            items = [s for s in items if isinstance(s, dict) and matches(str(s.get("title") or ""), words)]
        return self._found(items)

    def _found(self, items) -> list[str]:
        """What the user looked for is in the tree, however old it is, until as much was looked for after it."""
        rows = [s for s in items or [] if isinstance(s, dict) and isinstance(s.get("resource"), str)][:TREE_MAX_CHATS]
        self._put(rows)
        for summary in rows:
            self.sought[summary["resource"]] = None
            self.sought.move_to_end(summary["resource"])
        while len(self.sought) > TREE_MAX_CHATS:
            self.sought.popitem(last=False)
        if rows and self.on_tree:
            self.on_tree(self.home_id, True)
        return [summary["resource"] for summary in rows]

    async def walk(self, step: str = "") -> tuple[list[dict], str]:
        """Every chat the app has, a batch at a time and newest first, none of it shown: the batch at ``step`` and the next."""
        answer = await self._list({"channel": ROOT, "limit": TREE_MAX_CHATS, "_meta": {WALK: step}}) or {}
        return ([s for s in answer.get("items") or [] if isinstance(s, dict) and isinstance(s.get("resource"), str)],
                str(answer.get("nextCursor") or ""))

    async def reach(self, session: str) -> bool:
        """A chat somebody opens, or has open, that isn't among the listed ones: its bridge asks the app for that one. False:
        the app doesn't have it. An app that can't say raises."""
        if session not in self.sessions:
            try:
                await self.client.subscribe(session)
            except HomeRpcError as exc:
                logger.info("homes: %s doesn't have %s (%s)", self.home_id, session, exc)
        if session not in self.sessions:
            return False
        self._found([self.sessions[session]])
        return True

    def _heard(self, message: dict) -> None:
        method = message.get("method")
        params = message.get("params") or {}
        closed_or_back = False  # a chat its app closed or opened again: the closed list is another one now
        if method == "root/sessionAdded" and isinstance(params.get("summary"), dict):
            self.sessions[params["summary"]["resource"]] = params["summary"]
        elif method == "root/sessionSummaryChanged" and params.get("session") in self.sessions:
            session = params["session"]
            before = self.sessions[session]
            summary = dict(before)
            for key, value in (params.get("changes") or {}).items():
                summary[key] = {**(summary.get("_meta") or {}), **value} if key == "_meta" and isinstance(value, dict) else value
            self.sessions[session] = summary
            closed_or_back = bool((int(before.get("status") or 0) ^ int(summary.get("status") or 0)) & IS_ARCHIVED)
            if self.on_summary and before != summary:
                self.summary_revision += 1
                self.on_summary(self.home_id, session, before, summary, f"{self.summary_epoch}:{self.summary_revision}")
        elif method == "root/sessionRemoved":
            self.sessions.pop(params.get("session"), None)
            self.sought.pop(params.get("session"), None)
        elif method == "action" and params.get("rejectionReason") and self.on_error is not None \
                and (params.get("origin") or {}).get("clientId") == self.client.client_id:
            self.on_error(str(params["rejectionReason"]))  # what the bridge said back, in its own words
        elif method == "action" and self.on_error is not None and not params.get("origin"):
            action = params.get("action") or {}
            if action.get("type") == "chat/error":
                error = (action.get("part") or {}).get("error") or {}
                if isinstance(error, dict) and error.get("message"):
                    self.on_error(" ".join(str(error.get(k) or "") for k in ("errorType", "message")).strip())
            elif action.get("type") == "chat/turnComplete" and self._answered(params.get("channel"), action.get("turnId")):
                self.on_answer()
        elif method == "x-saint-elmo/usageChanged" and self.on_usage is not None:
            self.on_usage(self.home_id, params.get("usage"))
        membership = closed_or_back or method in ("root/sessionAdded", "root/sessionRemoved")
        root_action = method == "action" and params.get("channel") == "ahp-root://"
        config = method == "action" and (params.get("action") or {}).get("type") in (
            "chat/configChanged", "session/configChanged", "session/metaChanged", "chat/moved",
        )
        if self.on_tree and (membership or method == "root/sessionSummaryChanged" or root_action or config):
            self.on_tree(self.home_id, membership or root_action)
        if self.on_setup and ((method == "action" and params.get("channel") in self.setup_channels)
                              or (method == "root/sessionSummaryChanged" and params.get("session") in self.setup_channels)):
            self.on_setup(self.home_id)
        self.changed.set()

    def _answered(self, channel: object, turn_id: object) -> bool:
        """The turn that just ended has something the app wrote (one that only carries a notice is no answer)."""
        turns = (self.client.states.get(channel) or {}).get("turns") or []
        return self.on_answer is not None and bool(turns) and turns[-1].get("id") == turn_id and bool(turns[-1].get("responseParts"))

    @property
    def alive(self) -> bool:
        return not self.closed and self.client.ws is not None and self.client._reader is not None and not self.client._reader.done()

    async def close(self) -> None:
        self.closed = True
        if self._rest is not None:
            self._rest.cancel()
        with contextlib.suppress(Exception):
            await self.client.close()


# ── one home ─────────────────────────────────────────────────────────────────


@dataclass(eq=False)
class Home:
    id: str
    entry: dict | None = None
    state: str = "waiting"  # waiting · starting · connected · unreachable · leaving
    reason: str = ""  # what the user reads, when something is in the way (said.py)
    cause: str = ""  # its name there
    own: str = ""  # the app's own reason for not starting, until it connects
    failed: str = ""  # what went wrong the last time, until it connects: kept in view while Fire tries again
    detail: str = ""  # what went wrong exactly, for the log
    # A bridge the engine started. A plain Popen, not an asyncio subprocess: closing an asyncio subprocess transport
    # kills a child still running, and a bridge left running for the next engine must outlive this one.
    proc: subprocess.Popen | None = None
    exited: asyncio.Event | None = None
    restarts: int = 0
    next_start: float = 0.0
    next_link: float = 0.0
    link_retries: int = 0
    link: HomeLink | None = None
    listing: dict = field(default_factory=dict)  # how long its last list of chats took, and how it failed (HomeLink._list)
    last_error: dict | None = None  # what the bridge last sent back when something didn't work: {text, at}
    setup_session: str | None = None  # the agent's own chat (entry setup.chat), once its bridge lists it
    adopted: dict | None = None  # a bridge an earlier engine started and left running: its ownership record
    adoption_pending: bool = False
    stale: bool = False  # its code differs from the shipped bridge's: swapped once its chats are idle
    idle_since: float | None = None
    window_checked: HomeLink | None = None  # the link whose profile's windowTools the log has looked at

    def bridge_running(self) -> bool:
        """A bridge this engine started, or took over from the engine before it, is still running."""
        if self.proc is not None:
            return self.proc.poll() is None
        return self.adopted is not None and handoff.proven(self.adopted) is not False  # unreadable: still running

    def bridge_pid(self) -> int | None:
        if self.proc is not None:
            return self.proc.pid
        return self.adopted.get("pid") if self.adopted is not None else None

    @property
    def name(self) -> str:
        return said.name_of(self.id, self.entry)

    def as_json(self) -> dict:
        entry = self.entry or {}
        connected = self.state == "connected" and self.link is not None
        profile = (self.link.client.profile if connected else None) or {}
        reasons = profile.get("notOffered") if isinstance(profile.get("notOffered"), dict) else {}
        out = {"id": self.id, "name": str(entry.get("name") or self.id), "agent": str(entry.get("agent") or self.id),
               "state": self.state, "reason": self.reason,
               "switchedOn": offered(profile) if connected else [],
               # each capability its bridge doesn't offer, in its own words (the + says it for start; the card shows it)
               "notOffered": {cap: str(why) for cap, why in reasons.items() if isinstance(cap, str) and why},
               "setupChat": self.setup_session is not None}
        if connected:
            if declared := read_sections(profile.get("sections")):  # what its bridge says, whatever Orca does
                out["sections"] = declared
            version = (profile.get("home") or {}).get("version")
            if isinstance(version, str):
                out["version"] = version
        if self.cause:
            out["cause"] = self.cause  # which step it needs (connection_setup.py's button)
        if self.own:
            out["own"] = self.own
        if self.state in ("waiting", "unreachable") or self.cause:  # behind Copy, beside the sentence
            out["details"] = f"{self.id} {self.state}: {clean(self.detail or self.reason or 'no reason known')}\n{about()}"
        if self.last_error:
            out["lastError"] = dict(self.last_error)
        return out


class Homes:
    """Every home in ``<root>/homes/``, for one engine (shared by every door)."""

    def __init__(self, root: Path, state_root: Path | None = None, *, tick_s: float = TICK_S, orca_home=None,
                 library=None, order: ConnectOrder | None = None) -> None:
        self.root = Path(root)
        #: The shipped connections (fire_engine/connections.py): found if present, one click; None: none (tests).
        self.library = library
        #: Orca's switch (fire_engine/orca_home.py); None: Orca is always listed, connected (tests of the homes alone).
        self.orca_home = orca_home
        self.homes_dir = self.root / "homes"
        self.tick_s = tick_s
        self.homes: dict[str, Home] = {}
        self.summary_listeners: set[Callable[[str, str, dict, dict, str], None]] = set()
        self.tree_listeners: set[Callable[[str, bool], None]] = set()
        self.usage_listeners: set[Callable[[str, object], None]] = set()
        self.on_change: Callable[[], None] = lambda: None
        self.on_setup: Callable[[str], None] = lambda _: None
        self._task: asyncio.Task | None = None
        self._registry_watch: asyncio.Task | None = None
        self._bridge_ready: dict[str, asyncio.Event] = {}
        self.changed = asyncio.Event()
        #: Set to run the watcher's next tick now rather than after tick_s (a Disconnect).
        self._wake = asyncio.Event()
        #: Who connects first (fire_engine/homes/order.py); each app's step runs beside the others', one per app.
        self.order = order if order is not None else ConnectOrder()
        self.order.on_change(self._wake.set)
        self._steps: dict[str, asyncio.Task] = {}
        self._ending: dict[str, asyncio.Task] = {}
        self._stepped = asyncio.Event()
        #: The bridges of an earlier engine whose end is listened for, by pid (a bridge this engine started: _watch_exit).
        self._listening: dict[int, asyncio.Task] = {}
        #: The engine's door, given to every bridge it starts: the chats they start reach Fire's window through it, as
        #: MCP tools (fire_engine/window_mcp.py). None: no door (tests of the homes alone).
        self.surface_url: str | None = None
        self.extra_bridge_env: dict[str, str] = {}
        #: Told when an app is connected or disconnected here (fire_engine/window_tools.py looks again at once).
        self.on_entries_changed: Callable[[], None] | None = None
        #: Until when a restart for an update is armed: the shutdown then leaves the bridges running (handoff.py).
        self._handoff_until = 0.0

    def _changed(self) -> None:
        self.changed.set()
        self.on_change()

    # ── the loop ─────────────────────────────────────────────────────────────

    async def start(self) -> None:
        registry.ensure_private_dir(self.root)
        registry.ensure_private_dir(self.homes_dir)
        for sub in ("bridges", "scratch"):
            registry.ensure_private_dir(self.root / sub)
        if self.library is not None:  # an agent-built bridge for a shipped app gives way to the shipped one
            await self.library.move_over()
        await self._retire_left_behind()
        self._registry_watch = asyncio.create_task(self._follow_registry(), name="fire-home-files")
        self._task = asyncio.get_running_loop().create_task(self._loop(), name="fire-homes")

    async def close(self) -> None:
        """Stop the bridges this engine started, or, when a restart for an update is armed (``arm_handoff``), leave
        them running for the next engine: only the links close. A plain Quit stops them, as before."""
        tasks = [task for task in (self._task, self._registry_watch, *self._steps.values(), *self._listening.values())
                 if task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        leave = self.handing_off()
        stopping = []
        for home in list(self.homes.values()):
            if leave and home.bridge_running() and handoff.read_owner(self.homes_dir, home.id) is not None:
                self._leave_running(home)  # said in its record first: with no client, it looks there
                await self._drop_link(home)
            else:
                stopping.append(home)
        # All at once: every bridge has its SIGTERM at the start, so a Quit stops them all within the app's 4 s.
        await asyncio.gather(*(self._teardown(home) for home in stopping), *self._ending.values(),
                             return_exceptions=True)

    # ── restarts that leave the bridges running (handoff.py) ──────────────────

    def arm_handoff(self, seconds: float = handoff.HANDOFF_S) -> None:
        """The next shutdown is a restart for an update: leave the bridges running for the next engine."""
        self._handoff_until = time.monotonic() + seconds
        self._mark_handoff(time.time() + seconds)

    def disarm_handoff(self) -> None:
        self._handoff_until = 0.0
        self._mark_handoff(None)

    def _mark_handoff(self, until: float | None) -> None:
        for home in self.homes.values():
            if home.bridge_running():
                handoff.mark_handoff(self.homes_dir, home.id, until)

    def handing_off(self) -> bool:
        return time.monotonic() < self._handoff_until

    def _leave_running(self, home: Home) -> None:
        pid = home.bridge_pid()
        record = handoff.read_owner(self.homes_dir, home.id) or {}
        handoff.write_owner(self.homes_dir, home.id, {**record, "leftRunningAt": handoff.now_iso()})
        home.proc = None  # dropped, not ended: a Popen that goes away leaves its child running
        home.adopted = None
        logger.info("homes: %s's bridge (pid %s) keeps running for the next engine", home.id, pid)

    async def _adopt(self, home: Home) -> None:
        """Take over a bridge an earlier engine started and left running, once its record is proven: the same
        process, leading its own group, and no other engine still running that owns it. When the Python environment
        it runs on may have changed under it since (a release with other packages started, whichever path started
        it), it's stopped instead, as a plain restart would have, and its app starts again from this release."""
        record = handoff.read_owner(self.homes_dir, home.id)
        home.adoption_pending = False
        if record is None:
            return
        proof = handoff.proven(record)
        if proof is None:
            home.adoption_pending = True
            self._hear_end(record["pid"])
            return  # alive, but its group and start couldn't be read just now: looked at again on the next tick
        if not proof:
            handoff.remove_owner(self.homes_dir, home.id, record.get("pid"))
            return
        if handoff.other_engine_alive(record):
            home.adoption_pending = True
            self._hear_end(record["pid"])
            return  # its engine is still running (shutting down, or a second engine on this folder): not ours yet
        if record.get("engine") == os.getpid() and not record.get("leftRunningAt"):
            return  # this process's own, still run by another watcher here (tests run several): not handed over
        if record.get("stoppingAt"):
            return await self._see_out(home, record)
        changed = handoff.runtime_changed(record)
        if changed:
            logger.warning("homes: %s's bridge (pid %s) is stopped, not taken over: %s", home.id, record.get("pid"),
                           changed)
            home.adopted = record
            await self._stop_bridge(home)
            return
        now = None
        deadline = time.monotonic() + LOOK_S
        while time.monotonic() < deadline:
            with registry.records_held(self.homes_dir) as held:  # nothing in here waits: the bridge may want it now
                if held:
                    now = handoff.read_owner(self.homes_dir, home.id)
                    if now == record:
                        kept = {key: value for key, value in record.items()
                                if key not in ("leftRunningAt", "handoffUntil")}
                        home.adopted = handoff.write_owner(self.homes_dir, home.id,
                                                           {**kept, "adoptedAt": handoff.now_iso()})
                    break
            await asyncio.sleep(0.02)  # this bridge, or another app's, is at the records: they need a moment
        if home.adopted is None:
            if now is not None and now.get("stoppingAt") and now.get("pid") == record["pid"]:
                return await self._see_out(home, now)  # it decided to stop since the look above
            home.adoption_pending = True  # another engine's since, or held for long: looked at again
            return
        self._hear_end(record["pid"])
        current = handoff.code_digest(self.library, home.id, home.entry)
        # Older code, or the same code run from another release folder (a record from before folders were kept names
        # none): either way it is swapped once idle, so every bridge runs from the current release.
        home.stale = current is not None and (record.get("code") != current
                                              or record.get("folder") != handoff.release_folder(self.library))
        home.idle_since = None
        logger.info("homes: %s's bridge (pid %s) carries on from the earlier engine%s", home.id, record.get("pid"),
                    "; it runs from an older release, so it is swapped once its chats are idle" if home.stale else "")

    async def _see_out(self, home: Home, record: dict) -> None:
        """A bridge that says it stops (its engine was gone) isn't taken over. Its app gets a new one the moment it has
        ended, never beside it: it ends itself within 3 s, and is stopped as any other when it doesn't."""
        logger.info("homes: %s's bridge (pid %s) is stopping: a new one starts after it", home.id, record["pid"])
        self._show(home, "starting", "")
        await self._drop_link(home)
        await self._adopted_exit(record["pid"], 3)
        await self._stop_bridge(Home(home.id, adopted=record))
        home.adoption_pending = handoff.proven(record) is not False

    def _hear_end(self, pid: int) -> None:
        """Wake the watcher when a bridge an earlier engine started ends, whatever ended it. It is no child of this
        engine, and its live file is gone before it is: without this nothing says so until the next repair look."""
        async def listen() -> None:
            with exit_notification(pid) as exited:
                if exited is not None:
                    await exited.wait()
                    await self._exited(lambda: registry.pid_alive(pid), 1)  # its pid can answer a moment longer
                else:
                    while registry.pid_alive(pid):
                        await asyncio.sleep(LOOK_S)
            self._wake.set()

        if pid not in self._listening:
            self._listening[pid] = task = asyncio.create_task(listen(), name=f"bridge-end-{pid}")
            task.add_done_callback(lambda _: self._listening.pop(pid, None))

    async def _retire_left_behind(self) -> None:
        """A bridge left running for an app whose entry is gone since (its agent removed it): stopped, once proven."""
        try:
            names = os.listdir(self.homes_dir)
        except FileNotFoundError:
            return
        for name in names:
            if not name.endswith(".owner.json") or not ID.fullmatch(name[:-len(".owner.json")]):
                continue
            home_id = name[:-len(".owner.json")]
            if (self.homes_dir / f"{home_id}.json").exists():
                continue
            record = handoff.read_owner(self.homes_dir, home_id)
            proof = handoff.proven(record)
            if proof is None:
                continue  # unreadable just now: kept, and looked at again at the next start
            if record is not None and proof and not handoff.other_engine_alive(record):
                await self._stop_bridge(Home(home_id, adopted=record))
            elif proof is False:
                handoff.remove_owner(self.homes_dir, home_id)

    async def _at_work(self, home: Home, link: HomeLink, *, only_busy: bool = False) -> bool | None:
        """Whether this older bridge has a turn or a waiting message to finish, from its chats themselves (at_work.py).
        ``only_busy``: only those its list has at work. None: it can't be known."""
        library = (home.entry or {}).get("library") or home.id
        from_files = self.library is not None and library in self.library and reads_files(self.library.bridge(library))
        busy = {session for session, summary in link.sessions.items() if tree_state(summary)[0] in BUSY}
        if busy and not from_files:
            return True
        live = self._live(home.id)
        began = _ms((home.adopted or {}).get("at"))
        if live is None or began is None:
            return True if busy else None
        return await at_work(live, dict(link.sessions), busy, from_files=from_files, began=began, ms=_ms, only_busy=only_busy)

    async def _swap_when_idle(self, home: Home) -> None:
        """A bridge on older code, once none of its chats has been in a turn for SWAP_QUIET_S and none has a message
        waiting: stopped, and the shipped one started in its place on the next tick (it picks its chats up from disk, as
        at any start). When its chats can't be asked, its list decides."""
        link = home.link

        def listed() -> bool:
            return any(tree_state(s)[0] in BUSY for s in link.sessions.values())

        def just_sent() -> bool:  # on its way: the bridge may not have it in a chat yet
            return link.client.sent_at is not None and time.monotonic() - link.client.sent_at < SWAP_QUIET_S

        busy = just_sent() or await self._at_work(home, link, only_busy=True)
        busy = listed() if busy is None else busy
        now = time.monotonic()
        if busy or home.idle_since is None:
            home.idle_since = None if busy else now
            return
        if now - home.idle_since < SWAP_QUIET_S:
            return
        busy = await self._at_work(home, link)
        if just_sent() or (listed() if busy is None else busy):
            home.idle_since = None
            return
        if home.link is link:  # still the bridge that was asked
            await self._swap(home)

    async def _swap(self, home: Home) -> None:
        logger.info("homes: %s's bridge runs older code and its chats are idle: starting the shipped one", home.id)
        home.stale, home.idle_since = False, None
        await self._drop_link(home)
        await self._stop_bridge(home)
        self._show(home, "starting", "")
        self._wake.set()

    async def _loop(self) -> None:
        while True:
            began = time.monotonic()
            self._wake.clear()
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - one bad entry never stops the watcher
                logger.exception("homes: the watcher's tick failed")
            while not self._wake.is_set():
                self._stepped.clear()
                waiting = [asyncio.ensure_future(event.wait()) for event in (self._wake, self._stepped)]
                try:
                    await asyncio.wait(waiting, timeout=self._until_next(began), return_when=asyncio.FIRST_COMPLETED)
                finally:
                    for wait in waiting:
                        wait.cancel()
                if not self._stepped.is_set():
                    break  # woken, or the next deadline came; a step that ended only moves the deadlines

    def _until_next(self, began: float) -> float | None:
        """Seconds until the watcher has something to do by itself; None: nothing, until it is woken."""
        deadlines = [deadline for home in self.homes.values() for deadline in (
            home.next_start, home.next_link, home.idle_since + SWAP_QUIET_S if home.idle_since is not None else 0,
        )]
        now = time.monotonic()
        future = [max(0.001, deadline - now) for deadline in deadlines if deadline > began]
        future.extend(max(0.001, left) for home_id in self.homes if (left := self.order.waits_in_line(home_id)) is not None)
        if any(home.link is None or home.stale or home.adoption_pending for home in self.homes.values()):
            future.append(self.tick_s)  # external launches and older bridges can have incomplete events
        if any(home.link is None and home.adoption_pending for home in self.homes.values()):
            future.append(LOOK_S)  # its app has no bridge until this one is taken over or gone
        return min(future) if future else None

    async def _follow_registry(self) -> None:
        def relevant(path: Path) -> bool:
            name = path.name.removesuffix(".live.json").removesuffix(".json")
            return path.name.endswith(".json") and ID.fullmatch(name) is not None

        async with contextlib.aclosing(store_changes(self.homes_dir, accept=relevant, recursive=False)) as changes:
            async for paths in changes:
                affected = {path.name.removesuffix(".live.json").removesuffix(".json") for path in paths or ()}
                for home, ready in self._bridge_ready.items():
                    if paths is None or home in affected:
                        ready.set()
                self._wake.set()

    def _entries(self) -> list[str]:
        try:
            names = os.listdir(self.homes_dir)
        except FileNotFoundError:
            return []
        # An id has no dots, so <id>.live.json and an agent's own <id>.check.json are never entries.
        return sorted(name[:-5] for name in names if name.endswith(".json") and ID.fullmatch(name[:-5]))

    def line_up(self) -> None:
        """Every app's place in the line, before the first one starts (Orca starts with the doors, ahead of this watcher)."""
        for home_id in self._entries():
            self.order.join(home_id)

    async def tick(self) -> None:
        """Starts what is due, and waits for none of it: an app that is slow holds up only itself."""
        present = self._entries()
        for home_id in [h for h in self.homes if h not in present and h not in self._steps]:
            home = self.homes.pop(home_id)  # an attempt under way ends first, and wakes the watcher
            self._ending[home_id] = asyncio.create_task(self._end(home), name=f"fire-home-end-{home_id}")
        for home_id in present:
            if home_id not in self.homes and home_id not in self._ending:
                self._meet(home_id)
        self.order.keep({*self.homes, ORCA_ID})
        for home_id in self.order.sort(h for h in present if h in self.homes):
            if home_id not in self._steps and self.order.waits_in_line(home_id) is None:
                self.order.begin(home_id)
                self._steps[home_id] = asyncio.create_task(self._take_step(self.homes[home_id]),
                                                           name=f"fire-home-{home_id}")

    def _meet(self, home_id: str) -> None:
        """An app's entry is new here: it is listed at once, under its name, and stands in the line for its turn."""
        home = self.homes[home_id] = Home(home_id)
        entry = registry.read_json(self.homes_dir / f"{home_id}.json")
        if isinstance(entry, dict):
            home.entry = entry
            if acp_agents.hidden(str(entry.get("library") or "")):
                home.state = "hidden"
        self.order.join(home_id)
        self._tree_changed(home_id, False)
        self._changed()

    async def _take_step(self, home: Home) -> None:
        try:
            await self._step(home)
        except Exception:  # noqa: BLE001 - one bad entry never stops the others
            logger.exception("homes: %s's step failed", home.id)
        finally:
            del self._steps[home.id]
            self.order.done(home.id)
            self._stepped.set()
            if not (self.homes_dir / f"{home.id}.json").exists():
                self._wake.set()  # disconnected meanwhile

    async def _end(self, home: Home) -> None:
        try:
            await self._teardown(home)
            logger.info("homes: %s was removed", home.id)
        finally:
            del self._ending[home.id]
            self.order.done(home.id)
            self._changed()
            self._wake.set()

    def go_first(self, apps: list[str], *, clicked: bool = False) -> None:
        """The apps on screen, the active pane's first; or the app the user clicked (``clicked``), then those. The first
        one connects now, beside any other under way. A click doesn't wait out the pause after a failed attempt."""
        home = self.homes.get(apps[0]) if clicked and apps and isinstance(apps[0], str) else None
        if home is not None and home.link is None:
            home.next_start = home.next_link = 0.0
            self._wake.set()
        self.order.go_first(apps)

    async def _step(self, home: Home) -> None:
        entry_file = self.homes_dir / f"{home.id}.json"
        try:
            entry = json.loads(entry_file.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            entry, why = None, f"{entry_file.name} isn't readable JSON yet ({exc})"
        else:
            why = "" if isinstance(entry, dict) else f"{entry_file.name} isn't a JSON object"
        if why:
            if home.entry is None:  # an entry being saved is read again on the next tick; what runs keeps running
                self._show(home, "waiting", "unfinished", why)
            return
        if entry != home.entry:
            home.entry = entry
            self._changed()
        if home.proc is not None:
            home.proc.poll()  # reaps a bridge that exited, so its pid no longer reads as alive
        elif home.adopted is None:
            await self._adopt(home)
        if acp_agents.hidden(str(entry.get("library") or "")):
            # An agent app connected before its row was checked end to end: its bridge doesn't run and its card doesn't
            # show until the row is verified (fire_engine/acp_agents.py). The entry stays, so it comes back then.
            if home.proc is not None or home.adopted is not None or home.link is not None:
                await self._teardown(home)
            return self._show(home, "hidden", "", "Not checked end to end yet.")
        # An agent's own bridge for the contract's old name: said on its card, never started. One the earlier engine left
        # running (home.adopted) carries its chats on until they are idle (_ensure_link marks it stale).
        if home.adopted is None and old_name.self_written(entry):
            if home.proc is not None or home.link is not None:
                await self._teardown(home)
            return self._show(home, "unreachable", "old", old_name.MAKE_AGAIN)
        live = self._live(home.id)
        if live is None:
            await self._drop_link(home)
            recipe = entry.get("recipe")
            if recipe is None:
                return self._show(home, "waiting", "unfinished", "No bridge yet: no live file, and no recipe to start one.")
            if home.adoption_pending:  # an earlier engine's bridge still runs and isn't ours yet: never a second one
                return self._show(home, "starting", "")
            why, detail = self._unrunnable(home, recipe, entry_file)
            if why:
                return self._show(home, "waiting", why, detail)
            if self._locked_by_other(home.id):
                return self._show(home, "starting", "agent")
            if not self._take_lock(home.id):
                return
            try:
                await self._ensure_running(home)
            finally:
                self._release_lock(home.id)
            live = self._live(home.id)
            if live is None:
                return
        await self._ensure_link(home, live)
        if home.link is not None:
            home.restarts = 0
            home.next_start = 0
            setup_session = self._find(home, (entry.get("setup") or {}).get("chat") if isinstance(entry.get("setup"), dict) else None)
            if setup_session != home.setup_session:
                home.setup_session = setup_session
                self.on_setup(home.id)
            self._show(home, "connected", "")
            self._check_window_tools(home)
            if home.stale:
                await self._swap_when_idle(home)

    def _check_window_tools(self, home: Home) -> None:
        """The contract's windowTools: a connected app whose chats would lack Fire's window tools is named in the log,
        once per connection (its bridge doesn't say windowTools: true; Fire may still have put them in the app's own
        settings, fire_engine/window_tools.py)."""
        if home.window_checked is home.link or home.link is None:
            return
        home.window_checked = home.link
        profile = home.link.client.profile if isinstance(home.link.client.profile, dict) else None
        said = (profile or {}).get("windowTools")
        if said is not True:
            logger.warning("homes: %s's chats would lack Fire's window tools: %s", home.id,
                           said if isinstance(said, str) and said else
                           "its bridge doesn't say windowTools (the contract's windowTools)")

    def _show(self, home: Home, state: str, why: str = "", detail: str = "", own: str = "") -> None:
        """Where an app stands. ``why`` names the sentence the user reads (said.py), ``own`` the app's own reason in it;
        ``detail`` is for the log only."""
        if home.state == "leaving" and not (self.homes_dir / f"{home.id}.json").exists():
            return  # disconnected while its attempt was under way: it stays off the rail
        sentence = said.ICON[why] if why else ""
        if state == "starting" and not why and home.failed:
            why, sentence = home.failed, said.trying(home.failed)
        elif state != "starting":
            home.failed = why if state == "unreachable" else ""
            home.own = own if why == "start" else ""
        reason = said.because(sentence.format(name=home.name), home.own if why == "start" else "")
        if home.state != state or home.detail != detail:
            logger.info("homes: %s %s%s", home.id, state, f": {detail or reason}" if detail or reason else "")
        home.detail = detail
        if home.state != state or home.reason != reason:
            before = home.state
            home.state, home.reason, home.cause = state, reason, why
            self._tree_changed(home.id, before != state and "connected" in (before, state))
            self._changed()

    def _unrunnable(self, home: Home, recipe, entry_file: Path) -> tuple[str, str]:
        """Why a recipe can't be run: the sentence's name and the detail for the log, or two "" (it can)."""
        command = recipe.get("command") if isinstance(recipe, dict) else None
        if not isinstance(command, list) or not command or not all(isinstance(a, str) and a for a in command):
            return "unfinished", "Its recipe's command isn't a list of arguments, so there's nothing to start."
        for path in (self.homes_dir, entry_file):
            detail = others_can_change(path)
            if detail:
                return "unsafe", f"Not started: {detail}."
        return "", ""

    def note_error(self, home_id: str, text: str) -> None:
        """What a bridge sent back when something didn't work (a refused action, a failed request), for its card."""
        home = self.homes.get(home_id)
        if home is None or not str(text or "").strip():
            return
        line = HEX.sub("…", " ".join(str(text).split()))
        home.last_error = {"text": line if len(line) <= ERROR_MAX else line[:ERROR_MAX - 1] + "…", "at": now_iso()}
        self._changed()

    def note_answer(self, home_id: str) -> None:
        """The app answered in a chat: a usage limit, a sign-out or another step it asked for before that is over."""
        home = self.homes.get(home_id)
        if home is not None and home.last_error and said.blocker(home.last_error["text"]) in said.BLOCKS:
            home.last_error = None
            self._changed()

    # ── one bridge start at a time (<id>.lock, shared with check.mjs) ──

    def _lock_file(self, home_id: str) -> Path:
        return self.homes_dir / f"{home_id}.lock"

    def _locked_by_other(self, home_id: str) -> bool:
        holder = registry.read_json(self._lock_file(home_id))
        if holder is None:
            return False
        if not registry.pid_alive(holder.get("pid", 0)):
            self._lock_file(home_id).unlink(missing_ok=True)
            return False
        return holder.get("pid") != os.getpid()

    def _take_lock(self, home_id: str, *, again: bool = True) -> bool:
        try:
            fd = os.open(self._lock_file(home_id), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            # A stale lock (its process gone) is cleared by _locked_by_other; then try once more.
            return again and not self._locked_by_other(home_id) and self._take_lock(home_id, again=False)
        with os.fdopen(fd, "w") as handle:
            json.dump({"pid": os.getpid(), "by": "engine", "at": now_iso()}, handle)
        return True

    def _release_lock(self, home_id: str) -> None:
        holder = registry.read_json(self._lock_file(home_id))
        if holder is not None and holder.get("pid") == os.getpid():
            self._lock_file(home_id).unlink(missing_ok=True)

    # ── the bridge ───────────────────────────────────────────────────────────

    def _live(self, home_id: str) -> dict | None:
        live = registry.read_json(self.homes_dir / f"{home_id}.live.json")
        if not isinstance(live, dict) or not registry.writer_alive(live):
            return None
        url = str(live.get("url") or "")
        if not (url.startswith("ws+unix:/") or url.startswith("ws://127.0.0.1:")) or not live.get("token"):
            return None
        return live

    def _log_of(self, home: Home) -> str:
        recipe = (home.entry or {}).get("recipe") or {}
        return str(Path(recipe["log"]).expanduser()) if isinstance(recipe.get("log"), str) and recipe["log"] \
            else str(self.homes_dir / f"{home.id}.log")

    async def _ensure_running(self, home: Home) -> None:
        if home.proc is not None and home.proc.poll() is None:
            return  # started; its live file is still coming
        if home.adopted is not None:
            if handoff.proven(home.adopted) is not False:
                return  # the earlier engine's bridge, still running (or unreadable just now); its live file is coming
            logger.warning("homes: %s's bridge (left running by an earlier engine) stopped", home.id)
            handoff.remove_owner(self.homes_dir, home.id, home.adopted.get("pid"))
            home.adopted = None
            home.next_start = time.monotonic() + RESTART_PAUSES[min(home.restarts, len(RESTART_PAUSES) - 1)]
            home.restarts += 1
            await self._drop_link(home)
        if home.proc is not None:
            logger.warning("homes: %s's bridge exited with %s", home.id, home.proc.returncode)
            handoff.remove_owner(self.homes_dir, home.id, home.proc.pid)
            home.proc = None
            home.exited = None
            home.next_start = time.monotonic() + RESTART_PAUSES[min(home.restarts, len(RESTART_PAUSES) - 1)]
            home.restarts += 1
            await self._drop_link(home)
        if time.monotonic() < home.next_start:
            if home.state != "unreachable":
                self._show(home, "starting", "again")
            return
        home.next_start = 0
        self._show(home, "starting", "")
        entry = home.entry
        if self.library is not None and entry.get("library") == home.id:
            updated = await asyncio.to_thread(self.library.refresh_recipe, home.id, entry,
                                              failed=home.restarts > 0, save=False)
            if self.library._entry(home.id) != entry:
                return  # A concurrent disconnect or edit won. Re-read it on the next tick.
            if updated != entry:
                self.library._write(home.id, updated)
                home.entry = updated
        recipe = home.entry["recipe"]
        log_path = self._log_of(home)
        cwd = str(Path(recipe["cwd"]).expanduser()) if isinstance(recipe.get("cwd"), str) and recipe["cwd"] \
            else str(self.root / "bridges" / home.id)
        try:
            Path(log_path).parent.mkdir(parents=True, exist_ok=True)
            log = os.open(log_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        except OSError as exc:
            self._show(home, "unreachable", "start", f"Can't open its bridge's log: {exc}")
            home.next_start = time.monotonic() + 60
            return
        command = list(recipe["command"])
        if not os.path.isabs(command[0]):
            # "an absolute path or a program on PATH": the engine's PATH may be short, so the usual places too
            extra = [str(Path.home() / ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"]
            found = shutil.which(command[0], path=os.pathsep.join([os.environ.get("PATH", ""), *extra]))
            if found:
                command[0] = found
        env = {**os.environ, **{str(k): str(v) for k, v in (recipe.get("env") or {}).items()},
               **self.extra_bridge_env,
               "SAINT_ELMO_HOME_ID": home.id, "SAINT_ELMO_HOMES": str(self.homes_dir),
               "SAINT_ELMO_LIVE_FILE": str(self.homes_dir / f"{home.id}.live.json"),
               **({"FIRE_SURFACE_URL": self.surface_url} if self.surface_url else {})}
        # Fire's window tools, for the bridge to give every chat it starts or resumes (the contract's windowTools)
        server = window_mcp.spec(env)
        if server is not None:
            env[window_mcp.SPEC_ENV] = json.dumps(server)
        env.setdefault(handoff.ORPHAN_ENV, str(handoff.ORPHAN_EXIT_S))
        env[handoff.ENGINE_ENV] = str(os.getpid())
        env[handoff.OWNER_ENV] = str(handoff.owner_path(self.homes_dir, home.id))
        begun = os.fstat(log).st_size
        try:
            # A shipped bridge ends itself once Fire is gone; an agent's own may not
            home.proc, outlives = desktop_platform.start_bridge(
                command, cwd=cwd, env=env, log=log,
                outlives=self.library is not None and entry.get("library") == home.id)
        except OSError as exc:
            # A program that is gone is the app's own; a shipped connection's program is Fire's.
            gone = isinstance(exc, FileNotFoundError) and not home.entry.get("library")
            self._show(home, "unreachable", "missing" if gone else "start", f"Its recipe couldn't start: {exc}")
            home.next_start = time.monotonic() + 60
            return
        finally:
            os.close(log)
        logger.info("homes: started %s's bridge (pid %s)", home.id, home.proc.pid)
        home.next_link, home.link_retries = 0.0, 0  # the wait was for the bridge before it
        ready = asyncio.Event()
        home.exited = self._watch_exit(home.proc, ready)
        self._bridge_ready[home.id] = ready
        if outlives:
            code = handoff.code_digest(self.library, home.id, home.entry)
            await asyncio.to_thread(handoff.record_start, self.homes_dir, home.id, home.proc.pid, code,
                                  handoff.release_folder(self.library))
        try:
            async with asyncio.timeout(START_WAIT_S):
                while not home.exited.is_set():
                    ready.clear()
                    live = self._live(home.id)
                    if live is not None and (live.get("pid") == home.proc.pid
                                             or await asyncio.to_thread(self._runs_under, live.get("pid"), home.proc.pid)):
                        return
                    with contextlib.suppress(TimeoutError):  # the folder's watch says so at once, where there is one
                        await asyncio.wait_for(ready.wait(), LOOK_S)
        except TimeoutError:
            pass
        finally:
            self._bridge_ready.pop(home.id, None)
        last = last_log_line(log_path, begun)
        after = f": {last}" if last else ""
        if home.proc.poll() is None and self._live(home.id) is None:
            await self._stop_bridge(home)
            self._show(home, "unreachable", "silent",
                       f"Its bridge wrote no live file within {START_WAIT_S:.0f} s{after} (see {log_path})")
        elif home.proc is not None and home.proc.returncode is not None:
            gone = self.library is not None and self.library.program_gone(home.id, home.entry or {})
            self._show(home, "unreachable", "old" if "mini_elmo" in last.lower() else "missing" if gone else said.cause(last, "start"),
                       f"Its bridge exited with code {home.proc.returncode}{after} (see {log_path})", start_said(log_path, begun))
            handoff.remove_owner(self.homes_dir, home.id, home.proc.pid)
            home.proc = None
            home.exited = None
        home.next_start = time.monotonic() + RESTART_PAUSES[min(home.restarts, len(RESTART_PAUSES) - 1)]
        home.restarts += 1

    @staticmethod
    def _runs_under(pid, child: int) -> bool:
        """Whether a process is run by the child the engine started: a virtual environment's python.exe on Windows only
        starts the real Python and waits for it, so the bridge writes another pid than the one the engine holds."""
        from fire_engine.machine_readings import process_table
        return process_table().get(pid, (0, ""))[0] == child

    def _watch_exit(self, proc: subprocess.Popen, ready: asyncio.Event) -> asyncio.Event:
        loop = asyncio.get_running_loop()
        exited = asyncio.Event()

        def ended() -> None:
            exited.set()
            ready.set()
            self._wake.set()

        def wait() -> None:
            proc.wait()
            with contextlib.suppress(RuntimeError):  # the starting engine can exit during a handoff
                loop.call_soon_threadsafe(ended)

        threading.Thread(target=wait, name=f"bridge-exit-{proc.pid}", daemon=True).start()
        return exited

    @staticmethod
    async def _exited(alive: Callable[[], bool], timeout_s: float) -> bool:
        deadline = time.monotonic() + timeout_s
        while alive():
            if time.monotonic() > deadline:
                return False
            await asyncio.sleep(0.05)
        return True

    async def _adopted_exit(self, pid: int, timeout: float) -> bool:
        with exit_notification(pid) as exited:
            if exited is None:
                return await self._exited(lambda: registry.pid_alive(pid), timeout)
            try:
                await asyncio.wait_for(exited.wait(), timeout)
            except TimeoutError:
                return False
            return await self._exited(lambda: registry.pid_alive(pid), 1)  # its pid can answer a moment longer

    async def _stop_bridge(self, home: Home) -> None:
        """Stop the bridge this engine started, or took over: its whole group (it leads its own session)."""
        proc, home.proc = home.proc, None
        exited, home.exited = home.exited, None
        adopted, home.adopted = home.adopted, None
        if proc is not None and proc.poll() is None:
            async def wait(alive, timeout: float) -> bool:
                """Until the bridge exits (its exit is heard, else looked at), or the time is up."""
                if exited is None:
                    return await self._exited(alive, timeout)
                try:
                    await asyncio.wait_for(exited.wait(), timeout)
                except TimeoutError:
                    return False
                return True

            await worker_process.stop_group(proc, wait)
        elif adopted is not None:
            proof = handoff.proven(adopted)
            if proof is None:
                # Alive but unreadable: never signal a process not proven ours. Its record stays for the next look.
                logger.warning("homes: %s's bridge (pid %s) couldn't be checked, so it wasn't stopped", home.id,
                               adopted.get("pid"))
                return
            if proof:
                group = adopted["pgid"]
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    await asyncio.to_thread(worker_process.signal_group, group)
                if not await self._adopted_exit(adopted["pid"], 3):
                    with contextlib.suppress(ProcessLookupError, PermissionError):
                        if handoff.proven(adopted):
                            await asyncio.to_thread(worker_process.signal_group, group, force=True)
                    await self._adopted_exit(adopted["pid"], 5)
        stopped = proc.pid if proc is not None else (adopted or {}).get("pid")
        if stopped is not None:
            handoff.remove_owner(self.homes_dir, home.id, stopped)

    # ── the agent's own chat ─────────────────────────────────────────────────

    @staticmethod
    def _find(home: Home, want) -> str | None:
        want = str(want or "")
        if not want or home.link is None:
            return None
        bare = want.split(":/", 1)[1].lstrip("/") if ":/" in want else want
        for resource, summary in home.link.sessions.items():
            ref = ((summary.get("_meta") or {}).get("saint-elmo/agentRef") or {}).get("id")
            if resource in (want, f"ahp-session:/{bare}") or resource.endswith(f"/{bare}") or ref == bare:
                return resource
        return None

    def chat_named(self, chat: str) -> str | None:
        """A connected app's chat (``<app>~<id>``, the app's own id too) by its id in Fire's list."""
        home = self.homes.get(chat.partition("~")[0])
        found = self._find(home, chat.partition("~")[2]) if home is not None else None
        return chat_id(home.id, found) if found else None

    async def setup_chat(self, home_id: str, limit: int = 8) -> dict | None:
        """The agent's own chat (entry ``setup.chat``, when it names one), read-only on the card: its title and its newest
        messages, as Fire's transcript has them (who, words). None until the bridge lists it."""
        from fire_engine.homes.chat import page_of

        home = self.homes.get(home_id)
        if home is None or home.link is None or not home.setup_session:
            return None
        link = home.link
        client = link.client
        session = home.setup_session
        try:
            if session not in client.states:
                await client.subscribe(session)
            state = client.states.get(session) or {}
            channel = state.get("defaultChat") or ((state.get("chats") or [{}])[0] or {}).get("resource")
            if channel and channel not in client.states:
                await client.subscribe(channel)
            chat = client.states.get(channel) or {}
            link.setup_channels = {session}
            if channel:
                link.setup_channels.add(channel)
        except Exception as exc:  # noqa: BLE001 - the card says so, the watcher goes on
            return {"title": "", "readOnly": True, "messages": [], "error": why(exc, "Couldn’t show this chat")}
        page = page_of(chat, 400)
        messages = [{"role": (i["body"].get("role") or ""), "text": "".join(b.get("text") or "" for b in i["body"].get("blocks") or [])[:2000]}
                    for i in page["items"] if i["body"].get("kind") == "message" and i["body"].get("role") in ("user", "assistant")]
        summary = link.sessions.get(session) or {}
        return {"title": short_title(summary.get("title"), "Its own chat"), "readOnly": True, "working": page["working"],
                "messages": messages[-limit:]}

    # ── the link ─────────────────────────────────────────────────────────────

    def _summary_changed(self, home: str, session: str, before: dict, summary: dict, revision: str) -> None:
        watched = self.homes.get(home)
        if watched is not None and watched.stale and tree_state(before) != tree_state(summary):
            self._wake.set()
        for listener in self.summary_listeners:
            try:
                listener(home, session, before, summary, revision)
            except Exception:
                logger.exception("homes: notification reader failed")

    def _tree_changed(self, home_id: str, membership: bool) -> None:
        home = self.homes.get(home_id)
        setup = (home.entry or {}).get("setup") if home is not None else None
        if membership and isinstance(setup, dict):
            session = self._find(home, setup.get("chat"))
            if session != home.setup_session:
                home.setup_session = session
                self.on_setup(home_id)
                self._changed()
        for listener in self.tree_listeners:
            listener(home_id, membership)

    def _usage_changed(self, home_id: str, usage: object) -> None:
        for listener in self.usage_listeners:
            listener(home_id, usage)

    async def _ensure_link(self, home: Home, live: dict) -> None:
        if home.link is not None and home.link.alive and home.link.pid == live.get("pid"):
            return
        await self._drop_link(home)
        if time.monotonic() < home.next_link:
            return
        link = HomeLink(home.id, live, on_error=lambda text, home_id=home.id: self.note_error(home_id, text),
                        on_answer=lambda home_id=home.id: self.note_answer(home_id),
                        on_summary=self._summary_changed, on_tree=self._tree_changed, on_setup=self.on_setup,
                        on_usage=self._usage_changed)
        link.listing = home.listing
        try:
            await link.open()
        except Exception as exc:  # noqa: BLE001
            logger.warning("homes: cannot reach %s's bridge: %s", home.id, exc)
            await link.close()
            home.next_link = time.monotonic() + RESTART_PAUSES[min(home.link_retries, len(RESTART_PAUSES) - 1)]
            home.link_retries += 1
            self._show(home, "unreachable", said.cause(exc, "error" if isinstance(exc, HomeRpcError) else "silent"),
                       f"Fire can't reach its bridge ({exc})")
            return
        if link.client.old_names and home.adopted is None:  # an agent's own bridge whose entry doesn't name a profile
            await link.close()
            await self._stop_bridge(home)
            home.next_start = home.next_link = time.monotonic() + RESTART_PAUSES[-1]
            self._show(home, "unreachable", "old", old_name.MAKE_AGAIN)
            return
        if link.client.old_names and not (home.entry or {}).get("library"):
            home.stale = True  # stopped once idle; its card then says it needs to be made again
        elif home.stale and home.adopted is not None \
                and not any((_ms(s.get("modifiedAt")) or 0) > (time.time() - SWAP_QUIET_S) * 1000 for s in link.sessions.values()) \
                and await self._at_work(home, link) is False:
            await link.close()  # nothing to finish, for certain: swapped before its list, as the older release made it, is shown
            await self._swap(home)
            return
        home.link = link
        home.next_link = 0
        home.link_retries = 0
        if link.client._reader is not None:
            link.client._reader.add_done_callback(lambda _: self._wake.set())
        self._changed()

    async def _drop_link(self, home: Home) -> None:
        link, home.link = home.link, None
        if link is not None:
            await link.close()
            self._tree_changed(home.id, True)
            self.on_setup(home.id)

    async def _teardown(self, home: Home) -> None:
        await self._drop_link(home)
        await self._stop_bridge(home)

    # ── what the doors read ──────────────────────────────────────────────────

    def disconnect(self, home_id: str) -> tuple[int, dict]:
        """Remove an app's entry (the rail's right-click, or apps.disconnect by voice): the watcher then stops the bridge it
        started and the app leaves the panel. Its bridge folder stays, so its agent can connect it again. Orca, built in,
        has no entry: its switch goes off, and the "+" card can connect it again."""
        if home_id in BUILT_IN and not (self.homes_dir / f"{home_id}.json").exists():
            return disconnect_built_in(self.orca_home, home_id)
        if not ID.fullmatch(home_id or ""):
            return 400, {"error": "That is not an app's id."}
        entry_file = self.homes_dir / f"{home_id}.json"
        entry = registry.read_json(entry_file)
        if entry is None and not entry_file.exists():
            return 404, {"error": f"No app {home_id} is connected."}
        name = str((entry or {}).get("name") or home_id)
        entry_file.unlink(missing_ok=True)
        logger.info("homes: %s disconnected from Fire", home_id)
        # At once (a second's wait reads as a failure): out of the listing and the
        # panel now, and the watcher woken to stop its bridge rather than on its next tick.
        if home_id in self.homes:
            self.homes[home_id].state, self.homes[home_id].reason = "leaving", "Disconnected"
            self._tree_changed(home_id, True)
        self._changed()
        self._wake.set()
        if self.on_entries_changed is not None:
            self.on_entries_changed()
        return 200, {"ok": True, "id": home_id, "name": name}

    def connect(self, home_id: str, *, program: str | None = None) -> tuple[int, dict]:
        """Connect a built-in app again (the "+" card's one click): its bridge comes with Fire, so there's no paste.
        Every other app's agent connects it, from the message on the "+" card."""
        if self.library is not None and home_id in self.library:  # a shipped connection: its entry, then the watcher
            status, body = self.library.connect(home_id, program=program)
            if status == 200:
                home = self.homes.get(home_id)
                if home is not None and home.link is not None and home.entry != self.library._entry(home_id):
                    home.stale = True  # its bridge runs with what the entry said before
                self._changed()
                self._wake.set()
                if self.on_entries_changed is not None:
                    self.on_entries_changed()
            return status, body
        return connect_built_in(self.orca_home, home_id)

    def listing(self, *, offers=None) -> list[dict]:
        """Every registered home, Orca first when it's on this Mac (its bridge comes with Fire)."""
        orca = dict(ORCA) if self.orca_home is None else self.orca_home.entry()
        out = [orca] if orca else []
        if self.library is not None:  # a shipped app on this Mac with no entry: the "+" card offers it
            out.extend(self.library.rows() if offers is None else offers)
        out.extend(home.as_json() for _, home in sorted(self.homes.items()) if home.state not in ("leaving", "hidden"))
        return out

    def expects(self, home_id: str) -> bool:
        """It has an entry the watcher hasn't met yet: the engine has only just started."""
        return home_id not in self.homes and (self.homes_dir / f"{home_id}.json").exists()

    def coming(self, home_id: str) -> bool:
        """Fire is connecting it by itself: the engine or its bridge has just started, or its link was lost this moment.
        Not while it waits for the person (a sign-in, an update), nor between two tries of one that can't start."""
        home = self.homes.get(home_id)
        if home is None:
            return self.expects(home_id)
        if home.state == "starting":
            return home.cause in ("", "again", "agent", *said.TRIES)
        return home.state == "connected" or (home.state == "waiting" and not home.reason)

    def away(self, home_id: str) -> str:
        """What a read or write of an app that isn't connected says."""
        home = self.homes.get(home_id)
        name = home.name if home is not None else said.name_of(home_id, None)
        if self.coming(home_id):
            return (home.reason if home is not None else "") or said.COMING.format(name=name)
        return said.AWAY.format(name=name)

    def refusal(self, home_id: str) -> AppAway:
        """``away`` to raise."""
        return AppAway(self.away(home_id), coming=self.coming(home_id))

    def connected(self, home_id: str) -> Home | None:
        home = self.homes.get(home_id)
        return home if home is not None and home.state == "connected" and home.link is not None else None

    def allows(self, home_id: str, what: str) -> bool:
        """Does this connected home offer ``what`` (the core, or a capability its bridge declares)?"""
        home = self.connected(home_id)
        return home is not None and what in offered(home.link.client.profile)

    @staticmethod
    def _placed(home_id: str, agent: str, shown: list[dict], hanging: list[dict] = []) -> dict[str, dict]:
        """These chats' rows, in their projects and workspaces; and the helpers ``hanging`` under one of them, beside it."""
        projects: dict[str, dict] = {}
        placed: dict[str, dict] = {}  # session -> its workspace
        below: dict[str, list[dict]] = {}
        for summary in hanging:
            below.setdefault(under(summary) or "", []).append(summary)
        shown, room = list(shown), TREE_MAX_CHATS
        for summary in shown:
            meta = summary.get("_meta") or {}
            folder = _folder(summary)
            project = summary.get("project") or {}
            project_id = f"{home_id}~{project.get('uri') or folder}"
            project_name = project.get("displayName") or Path(folder).name or home_id
            tree_meta = meta.get("saint-elmo/tree") if isinstance(meta.get("saint-elmo/tree"), dict) else {}
            workspace_key = str(tree_meta.get("workspace") or folder)
            state, outcome = tree_state(summary)
            row = {"sessionId": chat_id(home_id, summary["resource"]), "title": short_title(summary.get("title")),
                   "agent": agent, "state": state, "background": bool(tree_meta.get("background")),
                   "outcome": outcome, "lastActiveAt": _ms(tree_meta.get("lastActiveAt")) or _ms(summary.get("modifiedAt")),
                   "selectable": True, "home": home_id}
            if tree_meta.get("composerPrompts") is True:
                row["composerPrompts"] = True
            if isinstance(resume := meta.get("saint-elmo/resume"), dict) and isinstance(resume.get("sessionBranch"), str):
                row["branch"] = resume["sessionBranch"]  # the panel's filter finds a chat by it
            if FOLDER_PATH.match(folder):
                row["folder"] = folder  # where the chat runs: a door scoped to one folder shows it by this (tree-scope.ts)
            under_it = below.pop(summary["resource"], [])[:room]
            room -= len(under_it)
            shown += under_it
            if (beside := placed.get(under(summary) or "")) is not None and hanging:
                row["under"] = chat_id(home_id, under(summary))
                placed[summary["resource"]] = beside
                beside["chats"].append(row)
                continue
            node = projects.setdefault(project_id, {"id": project_id, "name": project_name, "workspaces": {}})
            workspace = node["workspaces"].setdefault(workspace_key, {
                "id": f"{home_id}~{workspace_key}",
                # a workspace that isn't a folder (a Hermes profile) carries its own name
                "name": str(tree_meta.get("workspaceName") or Path(workspace_key).name or workspace_key),
                "status": None, "lastActivityAt": None, "unread": False, "pinned": False, "unregistered": False,
                "chats": [], "closed": [], "children": []})
            if tree_meta.get("workspaceKind") == "cwd" and folder:
                workspace.update(kind="cwd", path=folder)
            workspace["chats"].append(row)
            placed[summary["resource"]] = workspace
        return projects

    @staticmethod
    def _ordered(projects: dict[str, dict]) -> list[dict]:
        """The projects, their workspaces and their chats, the last used first."""
        ordered = []
        for node in projects.values():
            workspaces = list(node["workspaces"].values())
            for w in workspaces:
                w["chats"].sort(key=lambda c: -(c.get("lastActiveAt") or 0))
            newest = lambda w: max((c.get("lastActiveAt") or 0 for c in w["chats"]), default=0)  # noqa: E731
            workspaces.sort(key=lambda w: -newest(w))
            ordered.append({"id": node["id"], "name": node["name"], "workspaces": workspaces,
                            "lastActiveAt": max((newest(w) for w in workspaces), default=0)})
        ordered.sort(key=lambda p: -p["lastActiveAt"])
        return ordered

    def tree(self, home_id: str, *, selected: str | None = None) -> dict | None:
        """The panel's tree for one home, shaped as Orca's (orca_chat.build_tree): projects › workspaces › chats,
        newest first, a chat its bridge marks as its own test chat (``saint-elmo/check``) left out. The app's helpers are no
        rows of their own (``saint_elmo_kit/helper_chats.py``): some hang under their chat (``under``), and ``helpers`` has them all
        in the same shape, so one that is open keeps its name and place."""
        home = self.connected(home_id)
        if home is None:
            return None
        agent = (home.entry or {}).get("agent") or home_id
        listed = [s for s in home.link.sessions.values() if not (s.get("_meta") or {}).get("saint-elmo/check")]
        def newest(summary: dict) -> int:
            tree_meta = (summary.get("_meta") or {}).get("saint-elmo/tree")
            return (_ms(tree_meta.get("lastActiveAt")) if isinstance(tree_meta, dict) else None) \
                or _ms(summary.get("modifiedAt")) or 0
        listed.sort(key=lambda summary: -newest(summary))
        listed, helpers = [s for s in listed if not is_helper(s)], [s for s in listed if is_helper(s)]
        room, sought = home.link.room, home.link.sought

        def first(kind: list[dict]) -> list[dict]:
            return kind[:room] + [s for s in kind[room:] if s["resource"] in sought or tree_state(s)[0] in BUSY]
        # no closed one takes an open one's place
        shown = first([s for s in listed if not is_closed(s)]) + first([s for s in listed if is_closed(s)])
        projects = self._placed(home_id, agent, shown, [s for s in helpers if under(s)])
        # An app's own agents (Hermes' profiles) are workspaces even before they hold a chat: the bridge names them in
        # its root agent (``saint-elmo/workspaces``, under ``saint-elmo/workspaceProject``), so each gets its row and +.
        # So are the projects an app keeps itself (Codex): ``saint-elmo/projects``, each with its folder.
        def keep(uri: str, project_name: str, key: str, name: str) -> None:
            node = projects.setdefault(f"{home_id}~{uri}", {"id": f"{home_id}~{uri}", "name": project_name, "workspaces": {}})
            node["workspaces"].setdefault(key, {
                "id": f"{home_id}~{key}", "name": name,
                "status": None, "lastActivityAt": None, "unread": False, "pinned": False, "unregistered": False,
                "chats": [], "closed": [], "children": []})["keep"] = True
        for info in ((home.link.client.states.get("ahp-root://") or {}).get("agents") or []):
            meta = info.get("_meta") if isinstance(info, dict) and isinstance(info.get("_meta"), dict) else {}
            for own in meta.get("saint-elmo/projects") or []:
                keep(own["uri"], own["displayName"], own["folder"], Path(own["folder"]).name or own["folder"])
            spaces, where = meta.get("saint-elmo/workspaces"), meta.get("saint-elmo/workspaceProject")
            if not isinstance(spaces, dict) or not isinstance(where, dict) or not where.get("uri"):
                continue
            for key, space in spaces.items():
                keep(where["uri"], str(where.get("displayName") or home_id), str(key), str((space or {}).get("name") or key))
        tree = {"capturedAt": int(time.time() * 1000), "selected": selected, "home": home_id, "projects": self._ordered(projects)}
        if "start" in offered(home.link.client.profile):
            # Where a new chat starts when the person names no folder (an app with no chat yet has no workspace to
            # start in): the Fire folder, as for every agent this engine starts (fire_engine/fire_folder.py).
            folder = str(fire_folder())
            tree["start"] = {"worktreeId": f"{home_id}~{folder}", "name": Path(folder).name or folder, "path": folder}
        if len(listed) > len(shown):
            tree["more"] = len(listed) - len(shown)  # older chats left out of the panel
        if helpers:
            tree["helpers"] = self._ordered(self._placed(home_id, agent, first(helpers)))
        return tree


__all__ = ["CORE_GRANTS", "Home", "HomeLink", "Homes", "chat_id", "fire_dir", "offered", "split_chat_id", "tree_state"]
