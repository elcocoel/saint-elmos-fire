"""Who runs whom, from what Orca really records.

Research: Orca keeps a crew model (managedBy / managing / talkingWith, role manager | worker | peer). Orca 1.4.255
served it to paired devices as ``orchestration.crewSubscribe``; Orca 1.4.287 removed that stream and keeps the model
inside. 1.4.301 serves a coordinator's workers live, as ``orchestration.workerDockSubscribe`` (``live_crew``
below fills the live crew from it) and ``orchestration.sessionWorkers``. It is built on three records in Orca's orchestration store, unchanged through 1.4.301,
which this module reads, read-only:

- ``runs.coordinator_orca_session_id``: the chat that coordinates a Run;
- ``dispatch_contexts.creator_orca_session_id -> assignee_orca_session_id``: the chat that started a worker, and the
  worker's chat (Orca fills the creator from the dispatching chat's own injected ``ORCA_AGENT_SESSION_ID``);
- ``messages.from_handle -> to_handle``: mail between chats, a true "talks with" (peers, not a hierarchy).

Connected homes that offer "crew" answer for their own chats through the contract (x-saint-elmo/crew, the same shape,
their ids mapped to ``<home>~<id>``: fire_engine/homes/chat.py ``HomesChat.crews``); a home's record stands for its chats.

Launches through ``orca agent launch`` record no launcher, and Claude-to-Claude SendMessage never reaches Orca, so such
chats have no Orca marker. For them the user's own words (``chat_roles``) are the last fallback. Every relationship
carries its source: ``home`` (the app recorded it; here Orca) or ``user``. The home's record wins where both speak.

The shape is Orca's own (the contract carries the same
for other homes): one CrewSnapshot per chat, from that chat's point of view, with one field added per row (``source``)
and one per snapshot (``role``: manager when it manages anyone, worker when it is managed, else null):

    GET /api/crew   {ok, chats: {sessionId: {status, role, sections: {managedBy, managing, talkingWith}}}}
    a row: {partyKey, role: manager | worker | peer, label, agentKind, status, task?: {title, state},
            sendAddress, openTarget: {kind: "chat", sessionId}, source: home | user}
"""

from __future__ import annotations

import logging
import os
import sqlite3
import time
from pathlib import Path
from fire_engine.desktop_platform import app_data

logger = logging.getLogger(__name__)

DEFAULT_DB = app_data("orca") / "orchestration.db"
DB_ENV = "FIRE_ORCA_ORCHESTRATION_DB"
SESSION_PREFIX = "orca_session_id:"
MESSAGE_WINDOW = 20_000  # the newest mail rows read for "talks with"
CACHE_S = 3.0


def _empty() -> dict:
    return {"managers": {}, "coordinators": {}, "talks": {}, "dispatches": {}}


class OrcaCrew:
    """Orca's orchestration store, read-only: managers, coordinators and who talks with whom, by chat id."""

    def __init__(self, path: Path | str | None = None) -> None:
        self.path = Path(path or os.environ.get(DB_ENV) or DEFAULT_DB)
        self._cached: tuple[float, dict] | None = None

    def read(self, *, fresh: bool = False, max_age: float = CACHE_S) -> dict:
        now = time.monotonic()
        if not fresh and self._cached and now - self._cached[0] < max_age:
            return self._cached[1]
        crew = self._read()
        self._cached = (now, crew)
        return crew

    def coordinators_for_run(self, run_id: str) -> list[str]:
        """The bound coordinator first, followed by the Run's other recorded dispatch creators."""
        crew = self.read()
        bound = [session for session, row in crew["coordinators"].items()
                 if any(run["id"] == run_id for run in row["runs"])]
        creators = [row["manager"] for row in reversed(crew["managers"].values()) if row["run"] == run_id]
        return list(dict.fromkeys([*bound, *creators]))

    def _read(self) -> dict:
        from fire_engine import preview_mode

        # A read-only preview reads Orca through its RPC only: even a read-only SQLite reader marks Orca's -shm file.
        if not self.path.is_file() or preview_mode.on():
            return _empty()
        try:
            db = sqlite3.connect(f"file:{self.path}?mode=ro", uri=True, timeout=2.0)
        except sqlite3.Error as exc:
            logger.warning("crew: Orca's orchestration store is unreadable (%s)", exc)
            return _empty()
        try:
            return self._query(db)
        except sqlite3.Error as exc:  # a schema Orca changed, or a busy store: no crew rather than a wrong one
            logger.warning("crew: reading Orca's orchestration store failed (%s)", exc)
            return _empty()
        finally:
            db.close()

    def _query(self, db: sqlite3.Connection) -> dict:
        crew = _empty()
        titles = {task_id: title for task_id, title in db.execute("select id, task_title from tasks")}
        handles: dict[str, str] = {}
        for _id, run_id, task_id, status, handle, creator, assignee, _at in db.execute(
                "select id, run_id, task_id, status, assignee_handle, creator_orca_session_id, assignee_orca_session_id,"
                " created_at from dispatch_contexts order by created_at, rowid"):
            if assignee and handle:
                handles[handle] = assignee
            # A Dispatch's worker: its chat, else the mailbox handle it sends from (a terminal worker).
            crew["dispatches"][_id] = {"chat": assignee, "handle": handle}
            if not creator or not assignee or creator == assignee:
                continue
            # The newest dispatch of a worker says whom it works for now (a retry or a follow-up keeps the line).
            crew["managers"][assignee] = {"manager": creator, "source": "orca", "run": run_id,
                                          "task": titles.get(task_id), "state": status}
        run_coordinator: dict[str, str] = {}
        for run_id, objective, coordinator in db.execute(
                "select id, objective, coordinator_orca_session_id from runs"
                " where coordinator_orca_session_id is not null order by updated_at"):
            run_coordinator[run_id] = coordinator
            entry = crew["coordinators"].setdefault(coordinator, {"source": "orca", "runs": []})
            entry["runs"].append({"id": run_id, "title": objective})
        for worker, line in crew["managers"].items():
            crew["coordinators"].setdefault(line["manager"], {"source": "orca", "runs": []})

        def chat_of(handle: str | None) -> str | None:
            if not handle:
                return None
            if handle.startswith(SESSION_PREFIX):
                return handle[len(SESSION_PREFIX):] or None
            if handle.startswith("run:"):
                return run_coordinator.get(handle[4:])
            return handles.get(handle)

        managed = {(line["manager"], worker) for worker, line in crew["managers"].items()}
        talks: dict[str, dict[str, str]] = {}
        for sender, recipient, at in db.execute(
                "select from_handle, to_handle, created_at from messages order by rowid desc limit ?", (MESSAGE_WINDOW,)):
            a, b = chat_of(sender), chat_of(recipient)
            if not a or not b or a == b or (a, b) in managed or (b, a) in managed:
                continue
            for one, other in ((a, b), (b, a)):
                seen = talks.setdefault(one, {})
                if other not in seen or (at or "") > seen[other]:
                    seen[other] = at or ""
        crew["talks"] = {chat: sorted(others, key=lambda o: others[o], reverse=True) for chat, others in talks.items()}
        return crew


def _party(session_id: str) -> str:
    """A chat's mail address, as Orca writes it (a connected home's chats keep their contract id)."""
    return f"chat:{session_id}" if "~" in session_id else f"{SESSION_PREFIX}{session_id}"


def crew_view(orca: dict, roles: dict[str, dict], chats: dict[str, dict] | None = None) -> dict[str, dict]:
    """Each chat's CrewSnapshot (Orca's shape): the home's record first, the user's words for chats it says nothing about.
    ``chats``: what the lane lists ({sessionId: {title, agent, state}}), for each row's label, agent and status."""
    chats = chats or {}
    line: dict[str, dict] = {}  # worker -> {manager, source, task, state}
    for worker, record in orca["managers"].items():
        line[worker] = {"manager": record["manager"], "source": "home", "task": record.get("task"), "state": record.get("state")}
    named_role: dict[str, str] = {}
    for chat, named in roles.items():
        role = "manager" if named.get("role") == "coordinator" else named.get("role")
        if chat in line or chat in orca["coordinators"]:
            continue  # the home says something about this chat: its record stands
        named_role[chat] = role
        lead = named.get("coordinator")
        if role == "worker" and lead and lead != chat:
            line[chat] = {"manager": lead, "source": "user", "task": None, "state": None}

    def row(chat: str, role: str, source: str, task: str | None = None, task_state: str | None = None) -> dict:
        info = chats.get(chat) or {}
        out = {"partyKey": _party(chat), "role": role, "label": info.get("title") or chat, "agentKind": info.get("agent") or "",
               "status": info.get("state") or "unknown", "sendAddress": _party(chat),
               "openTarget": {"kind": "chat", "sessionId": chat}, "source": source}
        if task:
            out["task"] = {"title": task, "state": task_state or "unknown"}
        return out

    view: dict[str, dict] = {}

    def snap(chat: str) -> dict:
        return view.setdefault(chat, {"status": "ok", "role": None,
                                      "sections": {"managedBy": [], "managing": [], "talkingWith": []}})

    for worker, edge in line.items():
        manager = edge["manager"]
        # The dispatch's task sits on both rows: the work the manager gave this worker.
        snap(worker)["sections"]["managedBy"].append(row(manager, "manager", edge["source"], edge["task"], edge["state"]))
        snap(manager)["sections"]["managing"].append(row(worker, "worker", edge["source"], edge["task"], edge["state"]))
    for chat, others in orca["talks"].items():
        for other in others:
            snap(chat)["sections"]["talkingWith"].append(row(other, "peer", "home"))
    for chat, role in named_role.items():
        snap(chat)
    for chat, entry in view.items():
        sections = entry["sections"]
        entry["role"] = ("worker" if sections["managedBy"] else "manager" if sections["managing"]
                         else named_role.get(chat) if named_role.get(chat) in ("manager", "worker")
                         else "manager" if chat in orca["coordinators"] else None)
    return view


def merge_home_crews(view: dict[str, dict], home_crews: dict[str, dict]) -> dict[str, dict]:
    """Lay connected homes' own crews (HomesChat.crews: the contract's x-saint-elmo/crew, in the panel's ids) over the
    view: a home's record stands for its chats; an empty snapshot adds nothing, so the user's words stay there."""
    merged = dict(view)
    for chat, snapshot in home_crews.items():
        if any(snapshot["sections"][key] for key in ("managedBy", "managing", "talkingWith")):
            merged[chat] = snapshot
    return merged


# Orca 1.4.301's worker dock states (shared/orchestration/dock/worker-dock.ts WorkerDockState), in the words the
# crew parts read (Orca's crew model, packages/orca-client/src/crew.ts): working lights the row, permission asks for
# you, done with a failed task shows the failure. Orca's own state stays in the row's task, as its dock names it.
DOCK_STATUS = {
    "starting": "working", "running": "working", "stopping": "working",
    "needs-you": "permission",
    "saving": "done", "failed": "done", "unexpected": "done",
    "waiting": "idle", "coordinator": "idle", "idle": "idle",
    "unavailable": "unknown",
}


def live_crew(session_id: str, dock: dict, orca: dict, chats: dict[str, dict] | None = None) -> dict:
    """A coordinator's live CrewSnapshot from Orca 1.4.301's worker dock (``orchestration.workerDockSubscribe``, the
    feed Orca's own composer dock reads): its workers and their state. What the dock does not carry, whom this chat
    works for and whom it talks with, stays as Fire reads it from Orca's orchestration store (``orca``, OrcaCrew.read).
    ``chats``: {sessionId: {title, agent, state}} for labels."""
    chats = chats or {}
    stored = crew_view(orca, {}, chats).get(session_id) or {}
    sections = stored.get("sections") or {}
    by_chat = {row["openTarget"]["sessionId"]: row for row in sections.get("managing") or []}
    managing = []
    for entry in dock.get("rows") or []:
        if not isinstance(entry, dict) or entry.get("kind", "worker") != "worker" or not entry.get("dispatchId"):
            continue
        worker = (orca.get("dispatches") or {}).get(entry["dispatchId"]) or {}
        chat, handle = worker.get("chat"), worker.get("handle")
        state = str(entry.get("state") or "unavailable")
        row = {
            "role": "worker", "label": (chats.get(chat) or {}).get("title") or entry.get("name") or entry.get("title")
            or entry["dispatchId"], "agentKind": entry.get("agent") or "",
            "status": DOCK_STATUS.get(state, "unknown"),
            "task": {"title": entry.get("title") or entry.get("name") or "",
                     "state": "failed" if state in ("failed", "unexpected") else state},
            "source": "home",
            # The dock's dispatch, so the worker chip's row opens this worker's chat (Orca's dispatch target).
            "dispatchId": entry["dispatchId"],
        }
        if entry.get("progressNote"):
            row["progress"] = entry["progressNote"]
        if chat:
            row.update(partyKey=_party(chat), sendAddress=_party(chat), openTarget={"kind": "chat", "sessionId": chat})
            if chat in by_chat and not (chats.get(chat) or {}).get("title"):
                row["label"] = by_chat[chat]["label"]
        elif handle:
            row.update(partyKey=handle, sendAddress=handle, openTarget={"kind": "terminal", "handle": handle})
        else:
            row.update(partyKey="dispatch:" + entry["dispatchId"],
                       openTarget={"kind": "dispatch", "address": entry["dispatchId"]})
        managing.append(row)
    return {"status": "ok", "sections": {"managedBy": list(sections.get("managedBy") or []), "managing": managing,
                                         "talkingWith": list(sections.get("talkingWith") or [])}}


def mount(app, roles) -> None:
    """GET /api/crew: the relationship for every chat Orca or the user named."""
    crew = OrcaCrew()
    app.state.crew = crew

    @app.get("/api/crew")
    async def crew_read():
        lane = getattr(app.state, "lane", None)
        chats: dict[str, dict] = {}
        try:
            for info in await lane.list_chats() if lane is not None else []:
                chats[info.session_id] = {"title": info.title, "agent": info.agent, "state": info.state}
        except Exception:  # Orca unreachable: the rows keep their ids, labels come back on the next read
            pass
        # Orca switched off, not on this Mac, or closed (fire_engine/orca_home.py): its store isn't read.
        orca_home = getattr(app.state, "orca_home", None)
        view = crew_view(_empty() if orca_home is not None and orca_home.quiet() else crew.read(), roles.view(), chats)
        # Connected homes that offer "crew" answer for their own chats (the contract's x-saint-elmo/crew).
        homes_chat = getattr(lane, "_chat", None) if lane is not None else None
        if homes_chat is not None and "crews" in type(homes_chat).__dict__:
            try:
                view = merge_home_crews(view, await homes_chat.crews())
            except Exception as exc:  # a home's trouble never takes Orca's crew away
                logger.warning("crew: connected homes' crews failed (%s)", exc)
        return {"ok": True, "chats": view}


__all__ = ["OrcaCrew", "crew_view", "live_crew", "merge_home_crews", "mount"]
