"""The fixture home (Fire contract): a fake agent app with a bridge on the host kit.

The check is proven on it, and a test engine uses it as a second home. Its agent is deterministic:

- every turn streams its reply with a delta every ``delta_ms`` (default 40 ms);
- "date +%s%N" asks for approval with three choices (Allow, Always allow, Deny), then answers with the real value;
- "ask me" asks a question and answers with what was typed;
- "list" runs a tool that needs no approval; "background" shows background work for a moment;
- attachments are read back and named; steering words reach the running turn; queued words become the next turn;
- a chat is renamed by AHP's own session/titleChanged, and the usage meter answers with one provider, never read.

Two modes: ``full`` speaks saint-elmo/1.0 (the profile, the tree, status words, agent refs, items, the queue's pause,
every x-saint-elmo request but git); ``ahp`` is a plain AHP 1.1.0 host (no profile, no _meta, no x- names). Files live
in one temporary folder, and nothing is read or written outside it.

    python -m saint_elmo_kit.fixture_home --homes <registry folder> --folder <scratch folder> [--mode full|ahp] [--tcp]
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import contextlib
import fnmatch
import hashlib
import logging
import mimetypes
import os
import shutil
import signal
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import quote, unquote, urlparse

from saint_elmo_kit import registry
from saint_elmo_kit.host import (
    ALREADY_EXISTS, CONFLICT, INVALID_PARAMS, NOT_FOUND, PERMISSION_DENIED, ROOT, SESSION_EXISTS, Conn, Host, RpcError,
    extension_error,
)

logger = logging.getLogger(__name__)

PROVIDER = "fixture"
MODEL = "fixture-small"
IDLE, ERROR, IN_PROGRESS, INPUT_NEEDED, IS_READ = 1, 2, 8, 24, 32
ACTIVITY = 31
CONFIG_SCHEMA = {"type": "object", "properties": {
    "model": {"type": "string", "title": "Model", "enum": [MODEL, "fixture-large"], "chatMutable": True, "default": MODEL},
    "effort": {"type": "string", "title": "Effort", "enum": ["low", "high"], "chatMutable": True, "default": "low"},
    "permissions": {"type": "string", "title": "Permissions", "enum": ["ask", "auto"], "enumLabels": ["Ask", "Auto"],
                    "chatMutable": True, "default": "ask"},
}}
APPROVAL_OPTIONS = [
    {"id": "allow", "label": "Allow", "kind": "approve", "group": 0},
    {"id": "allow-always", "label": "Always allow", "kind": "approve", "group": 1},
    {"id": "deny", "label": "Deny", "kind": "deny", "group": 0},
]
FULL_CAPABILITIES = ["steer", "queueEdit", "queuePause", "questions", "start", "closeReopen", "handoff", "reveal",
                     "olderHistory", "outline", "attachments", "attachmentUpload", "files", "search", "backgroundWork",
                     "usage", "workspaces", "statusWords", "items", "where", "homeState", "pace", "agentRef", "crew",
                     "rename", "accountUsage", "models", "continue"]


def now_iso() -> str:
    t = time.time()
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int(t * 1000) % 1000:03d}Z"


def file_uri(path: Path) -> str:
    return "file://" + quote(str(path))


def uri_path(uri: str) -> Path:
    parsed = urlparse(uri)
    if parsed.scheme != "file" or parsed.netloc not in ("", "localhost"):
        raise RpcError(INVALID_PARAMS, f"Not a local file URI: {uri}")
    return Path(unquote(parsed.path))


@dataclass(eq=False)
class Chat:
    sid: str
    title: str
    folder: Path
    check: bool = False
    read_only: bool = False  # the app runs it in its own window: shown, and refused by the bridge itself
    task: asyncio.Task | None = None
    turn_id: str | None = None
    started: float = 0.0
    waiters: dict = field(default_factory=dict)  # toolCallId / requestId -> Future
    paused: str | None = None
    closed: bool = False
    status_word: str = "idle"
    status_bits: int = IDLE

    @property
    def session(self) -> str:
        return f"ahp-session:/{self.sid}"

    @property
    def chat(self) -> str:
        return f"ahp-chat:/{self.sid}"


class FixtureHome:
    def __init__(self, host: Host, folder: Path, *, mode: str = "full", delta_ms: int = 40,
                 home_id: str = "fixture") -> None:
        self.host = host
        self.folder = Path(folder).resolve()
        self.mode = mode
        self.full = mode == "full"
        self.delta_s = delta_ms / 1000
        self.home_id = home_id
        self.chats: dict[str, Chat] = {}  # chat URI -> Chat
        self.uploads: dict[str, tuple[str, bytearray]] = {}
        self.attachments = self.folder / ".attachments"
        self.prompts: list[str] = []  # every message the agent was given, in order (the check reads none of it)
        self.thin_continue = False  # the "thin-continue" flaw: a carried-on chat without its history
        host.on_dispatch = self.on_dispatch
        host.snapshot_view = self.snapshot_view
        host.add_channel(ROOT, {
            "agents": [{"provider": PROVIDER, "displayName": "Fixture", "description": "Fire's fixture agent",
                        "models": [{"id": MODEL, "provider": PROVIDER, "name": "Fixture small"},
                                   {"id": "fixture-large", "provider": PROVIDER, "name": "Fixture large"}]}],
            "activeSessions": 0,
            **({"config": {"schema": {"type": "object", "properties": {"saint-elmo/queueFollowUps": {
                "type": "boolean", "title": "Queue follow-ups while a turn runs", "default": True}}},
                "values": {"saint-elmo/queueFollowUps": True}}} if self.full else {}),
        })
        for name, fn in {
            "createSession": self.create_session, "disposeSession": self.dispose_session, "fetchTurns": self.fetch_turns,
            "resourceRead": self.resource_read, "resourceList": self.resource_list, "resourceResolve": self.resource_resolve,
            "resourceWrite": self.resource_write, "resourceMkdir": self.resource_mkdir, "resourceMove": self.resource_move,
            "resourceCopy": self.resource_copy, "resourceDelete": self.resource_delete,
        }.items():
            host.requests[name] = fn
        if self.full:
            for name, fn in {
                "x-saint-elmo/workspaces": self.x_workspaces, "x-saint-elmo/where": self.x_where,
                "x-saint-elmo/outline": self.x_outline, "x-saint-elmo/handoffContext": self.x_handoff,
                "x-saint-elmo/closed": self.x_closed, "x-saint-elmo/close": self.x_close, "x-saint-elmo/reopen": self.x_reopen,
                "x-saint-elmo/reveal": self.x_reveal, "x-saint-elmo/crew": self.x_crew, "x-saint-elmo/queueResume": self.x_queue_resume,
                "x-saint-elmo/accountUsage": self.x_account_usage, "x-saint-elmo/continue": self.x_continue,
                "x-saint-elmo/findPaths": self.x_find_paths, "x-saint-elmo/search": self.x_search,
                "x-saint-elmo/attachmentUploadStart": self.x_upload_start,
                "x-saint-elmo/attachmentUploadAppend": self.x_upload_append,
                "x-saint-elmo/attachmentUploadCommit": self.x_upload_commit,
                "x-saint-elmo/attachmentUploadAbort": self.x_upload_abort,
            }.items():
                host.requests[name] = fn
        self.folder.mkdir(parents=True, exist_ok=True)
        self.add_chat(Chat("fixture-check", "Fire check", self.folder, check=True))
        history = Chat("fixture-history", "An older chat", self.folder)
        self.add_chat(history, turns=[self._old_turn(i) for i in range(5)])
        # A chat the fixture app runs in its own window: read-only here (its bridge refuses writes, in its own words), a few
        # old turns, the same folder; continue carries it on in a chat this bridge runs.
        window = Chat("fixture-readonly", "A chat in the app's own window", self.folder, read_only=True)
        self.add_chat(window, turns=[self._old_turn(i) for i in range(3)])

    @staticmethod
    def profile(home_id: str = "fixture") -> dict:
        return {"profile": "saint-elmo/1.0", "home": {"id": home_id, "name": "Fixture", "agent": PROVIDER,
                                                    "version": "1.0.0"},
                "capabilities": FULL_CAPABILITIES, "windowTools": True,
                "notOffered": {"git": "The fixture's folder is not a git repository."},
                "dialect": {"steer": "inject", "queue": "bridge", "otherWriters": "none"}}

    # ── chats ────────────────────────────────────────────────────────────────

    def _old_turn(self, i: int) -> dict:
        return {"id": f"old-{i}", "startedAt": f"2026-11-17T10:0{i}:00.000Z", "duration": 1000,
                "message": {"text": f"Old question {i}", "origin": {"kind": "user"}},
                "responseParts": [{"kind": "markdown", "id": f"old-{i}-p", "content": f"Old answer {i}"}],
                "usage": None, "state": "complete"}

    def _summary(self, chat: Chat, created: str) -> dict:
        summary = {"resource": chat.session, "provider": PROVIDER, "title": chat.title, "status": chat.status_bits,
                   "createdAt": created, "modifiedAt": created, "workingDirectories": [file_uri(chat.folder)],
                   "project": {"uri": file_uri(self.folder), "displayName": self.folder.name}}
        if self.full:
            summary["_meta"] = {"saint-elmo/tree": {"workspace": self._workspace_id(chat.folder), "background": False,
                                                   "outcome": None, "lastActiveAt": int(time.time() * 1000),
                                                   "selectable": True},
                                "saint-elmo/status": chat.status_word,
                                "saint-elmo/agentRef": {"agent": PROVIDER, "id": chat.sid, "key": "sessionId"}}
            if chat.check:
                summary["_meta"]["saint-elmo/check"] = True
        return summary

    def add_chat(self, chat: Chat, *, turns: list | None = None, lifecycle: str = "ready") -> None:
        created = now_iso()
        self.chats[chat.chat] = chat
        chat_summary = {"resource": chat.chat, "title": chat.title, "status": chat.status_bits, "modifiedAt": created,
                        "interactivity": "read-only" if chat.read_only else "full", "workingDirectories": [file_uri(chat.folder)]}
        state = {**chat_summary, "turns": list(turns or []), "config": {"schema": CONFIG_SCHEMA,
                 "values": {"model": MODEL, "effort": "low", "permissions": "ask"}}}
        if self.full:
            state["_meta"] = {"saint-elmo/status": chat.status_word, "saint-elmo/queue": self._queue_meta(chat, [])}
        self.host.add_channel(chat.chat, state)
        self.host.add_channel(chat.session, {
            "provider": PROVIDER, "title": chat.title, "status": chat.status_bits, "lifecycle": lifecycle,
            "activeClients": [], "chats": [chat_summary], "defaultChat": chat.chat,
            "workingDirectories": [file_uri(chat.folder)],
            "project": {"uri": file_uri(self.folder), "displayName": self.folder.name}})
        self.host.add_session(self._summary(chat, created))

    def remove_chat(self, chat: Chat) -> None:
        if chat.task is not None:
            chat.task.cancel()
        self.chats.pop(chat.chat, None)
        self.host.remove_channel(chat.chat)
        self.host.remove_channel(chat.session)
        self.host.remove_session(chat.session)

    def _workspace_id(self, folder: Path) -> str:
        folder = folder.resolve()
        return "fixture" if folder == self.folder else "fixture/" + str(folder.relative_to(self.folder))

    def snapshot_view(self, conn: Conn, channel: str, state: dict, params: dict) -> dict:
        view = params.get("view") if isinstance(params.get("view"), dict) else {}
        keep = view.get("turns")
        if channel.startswith("ahp-chat:") and isinstance(keep, int) and len(state.get("turns") or []) > keep:
            turns = state["turns"]
            return {**state, "turns": turns[len(turns) - keep:] if keep else [], "turnsNextCursor": f"before:{len(turns) - keep}"}
        return state

    def state(self, chat: Chat) -> dict:
        return self.host.states[chat.chat]

    def _sync_status(self, chat: Chat) -> None:
        """Project the chat's status into the session catalogue (session/chatUpdated, root/sessionSummaryChanged)."""
        state = self.state(chat)
        bits = state["status"]
        activity = bits & ACTIVITY
        word = {INPUT_NEEDED: "blocked", IN_PROGRESS: "working", ERROR: "failed"}.get(
            activity, "done" if state.get("turns") else "idle")
        if bits == chat.status_bits and word == chat.status_word:
            return
        chat.status_bits, chat.status_word = bits, word
        self.host.emit(chat.session, {"type": "session/chatUpdated", "chat": chat.chat, "changes": {"status": bits}})
        changes: dict = {"status": bits, "modifiedAt": state["modifiedAt"]}
        if self.full:
            changes["_meta"] = {"saint-elmo/status": word}
        self.host.update_session(chat.session, changes)

    # ── client actions ───────────────────────────────────────────────────────

    async def on_dispatch(self, conn: Conn, channel: str, action: dict, client_seq) -> None:
        chat = self.chats.get(channel)
        kind = action.get("type")
        if chat is None and kind == "session/titleChanged" and self.full:
            # rename: AHP's own client action, on the session channel
            named = next((c for c in self.chats.values() if c.session == channel), None)
            title = action.get("title")
            if named is None or not isinstance(title, str) or not title.strip():
                self.host.reject(conn, channel, action, client_seq, "A chat's title is a non-empty string.")
                return
            self.host.accept(conn, channel, action, client_seq)
            named.title = title
            self.host.update_session(named.session, {"title": title})
            return
        if chat is None:
            self.host.reject(conn, channel, action, client_seq, f"{kind} is not taken on this channel.")
            return
        state = self.state(chat)
        active = state.get("activeTurn")
        reject = lambda reason: self.host.reject(conn, channel, action, client_seq, reason)  # noqa: E731
        if chat.closed and kind not in ("chat/isReadChanged",):
            return reject("This chat is closed.")
        if chat.read_only and kind not in ("chat/isReadChanged",):
            return reject("This chat runs in the fixture app's own window, so it's read-only here.")
        if kind == "chat/turnStarted":
            if active:
                return reject("A turn is already running; queue the message instead.")
            self.host.accept(conn, channel, action, client_seq)
            self._start(chat, action["turnId"], action["message"])
        elif kind == "chat/turnCancelled":
            if not active or active["id"] != action.get("turnId"):
                return reject("No active turn.")
            self._stop(chat)
            self.host.accept(conn, channel, action, client_seq)
            if self.full and state.get("queuedMessages"):
                chat.paused = "cancelled"
                self._publish_queue(chat)
            self._sync_status(chat)
        elif kind == "chat/pendingMessageSet":
            if action.get("kind") not in ("queued", "steering"):
                return reject("A pending message is queued or steering.")
            self.host.accept(conn, channel, action, client_seq)
            if self.full:
                self._publish_queue(chat)
            if not self.state(chat).get("activeTurn"):
                self._consume_queue(chat)
        elif kind == "chat/pendingMessageRemoved":
            items = state.get("queuedMessages") or []
            if not any(m["id"] == action.get("id") and m.get("kind", "queued") == action.get("kind") for m in items):
                return reject("No such pending message.")
            self.host.accept(conn, channel, action, client_seq)
            if self.full:
                self._publish_queue(chat)
        elif kind == "chat/queuedMessagesReordered":
            self.host.accept(conn, channel, action, client_seq)
            if self.full:
                self._publish_queue(chat)
        elif kind == "chat/toolCallConfirmed":
            waiter = chat.waiters.get(action.get("toolCallId"))
            if waiter is None or waiter.done():
                return reject("That tool call isn't waiting for confirmation.")
            self.host.accept(conn, channel, action, client_seq)
            waiter.set_result(action)
            self._sync_status(chat)
        elif kind in ("chat/inputAnswerChanged", "chat/inputCompleted"):
            waiter = chat.waiters.get(action.get("requestId"))
            if waiter is None or waiter.done():
                return reject("No input request with that id.")
            self.host.accept(conn, channel, action, client_seq)
            if kind == "chat/inputCompleted":
                waiter.set_result(action)
                self._sync_status(chat)
        elif kind == "chat/configChanged":
            props = CONFIG_SCHEMA["properties"]
            for key, value in (action.get("config") or {}).items():
                prop = props.get(key)
                if prop is None or not prop.get("chatMutable"):
                    return reject(f"{key} is not a chat setting.")
                if value not in prop["enum"]:
                    return reject(f"{value!r} is not a {key}.")
            self.host.accept(conn, channel, action, client_seq)
        elif kind in ("chat/isReadChanged", "chat/isArchivedChanged"):
            self.host.accept(conn, channel, action, client_seq)
        else:
            reject(f"{kind} is not supported by the fixture home.")

    # ── the agent ────────────────────────────────────────────────────────────

    def _start(self, chat: Chat, turn_id: str, message: dict) -> None:
        chat.turn_id = turn_id
        chat.started = time.monotonic()
        self.prompts.append(message.get("text", ""))
        self._sync_status(chat)
        chat.task = self.host.spawn(self._run(chat, turn_id, message))

    def _stop(self, chat: Chat) -> None:
        if chat.task is not None:
            chat.task.cancel()
        for waiter in chat.waiters.values():
            if not waiter.done():
                waiter.cancel()
        chat.waiters.clear()
        chat.task = None
        chat.turn_id = None

    def _emit(self, chat: Chat, action: dict) -> None:
        self.host.emit(chat.chat, action)

    def _item(self, chat: Chat, part_id: str, text: str, is_new: bool, sequence: int) -> None:
        if self.full:
            self._emit(chat, {"type": "x-saint-elmo/item", "isNew": is_new, "item": {
                "itemId": part_id, "revision": sequence, "sequence": sequence, "kind": "message", "role": "assistant",
                "text": text, "turnItemId": chat.turn_id, "observedAt": int(time.time() * 1000)}})

    async def _stream(self, chat: Chat, turn_id: str, part_id: str, text: str) -> None:
        words = text.split(" ")
        first, rest = words[0], words[1:]
        self._emit(chat, {"type": "chat/responsePart", "turnId": turn_id,
                          "part": {"kind": "markdown", "id": part_id, "content": first}})
        shown = first
        self._item(chat, part_id, shown, True, 0)
        for n, word in enumerate(rest, 1):
            await asyncio.sleep(self.delta_s)
            chunk = " " + word
            for steering in [m for m in self.state(chat).get("queuedMessages") or [] if m.get("kind") == "steering"]:
                self._emit(chat, {"type": "chat/pendingMessageRemoved", "kind": "steering", "id": steering["id"]})
                self.prompts.append(steering["message"].get("text", ""))
                chunk += f" (steered: {steering['message'].get('text', '')})"
                if self.full:
                    self._publish_queue(chat)
            self._emit(chat, {"type": "chat/delta", "turnId": turn_id, "partId": part_id, "content": chunk})
            shown += chunk
            if n == len(rest):
                self._item(chat, part_id, shown, False, n)

    async def _wait(self, chat: Chat, key: str) -> dict:
        future = asyncio.get_running_loop().create_future()
        chat.waiters[key] = future
        try:
            return await future
        finally:
            chat.waiters.pop(key, None)

    async def _run(self, chat: Chat, turn_id: str, message: dict) -> None:
        text = message.get("text") or ""
        try:
            await asyncio.sleep(self.delta_s)
            reply = f"ok: {text}" if text else "ok"
            if "date +%s%N" in text:
                call = f"{turn_id}-date"
                self._emit(chat, {"type": "chat/toolCallStart", "turnId": turn_id, "toolCallId": call,
                                  "toolName": "shell", "displayName": "Run command"})
                self._emit(chat, {"type": "chat/toolCallReady", "turnId": turn_id, "toolCallId": call,
                                  "invocationMessage": "date +%s%N", "toolInput": "date +%s%N",
                                  "confirmationTitle": "Run date +%s%N?", "options": APPROVAL_OPTIONS})
                self._sync_status(chat)
                answer = await self._wait(chat, call)
                if answer.get("approved") and answer.get("selectedOptionId") != "deny":
                    value = str(time.time_ns())
                    self._emit(chat, {"type": "chat/toolCallComplete", "turnId": turn_id, "toolCallId": call,
                                      "result": {"success": True, "pastTenseMessage": "Ran date +%s%N",
                                                 "content": [{"type": "text", "text": value}]}})
                    reply = f"The value is {value}."
                else:
                    reply = "I did not run it."
                self._sync_status(chat)
            elif "ask me" in text:
                request_id = f"{turn_id}-q"
                self._emit(chat, {"type": "chat/inputRequested", "request": {
                    "id": request_id, "message": "What should I call you?",
                    "questions": [{"id": "name", "kind": "text", "message": "Your name", "required": True}]}})
                self._sync_status(chat)
                answer = await self._wait(chat, request_id)
                value = ((answer.get("answers") or {}).get("name") or {}).get("value") or {}
                reply = f"Hello, {value.get('value', 'friend')}." if answer.get("response") == "accept" else "Fine, no name."
                self._sync_status(chat)
            elif "list" in text:
                call = f"{turn_id}-ls"
                self._emit(chat, {"type": "chat/toolCallStart", "turnId": turn_id, "toolCallId": call,
                                  "toolName": "list", "displayName": "List files"})
                self._emit(chat, {"type": "chat/toolCallReady", "turnId": turn_id, "toolCallId": call,
                                  "invocationMessage": "ls", "toolInput": "ls", "confirmed": "not-needed"})
                await asyncio.sleep(self.delta_s)
                names = sorted(p.name for p in chat.folder.iterdir() if not p.name.startswith("."))
                self._emit(chat, {"type": "chat/toolCallComplete", "turnId": turn_id, "toolCallId": call,
                                  "result": {"success": True, "pastTenseMessage": f"Listed {len(names)} files"}})
                reply = "Files: " + (", ".join(names) or "none")
            elif "background" in text:
                work = {"id": f"{turn_id}-bg", "label": "Waiting a moment", "startedAt": now_iso(), "kind": "shell",
                        "command": "sleep 0.3"}
                self._emit(chat, {"type": "chat/backgroundWorkSet", "work": work})
                await asyncio.sleep(0.3)
                self._emit(chat, {"type": "chat/backgroundWorkRemoved", "id": work["id"]})
            attachments = message.get("attachments") or []
            if attachments:
                seen = []
                for att in attachments:
                    try:
                        size = uri_path(att.get("uri", "")).stat().st_size
                        seen.append(f"{att.get('label')} ({size} bytes)")
                    except (OSError, RpcError):
                        seen.append(f"{att.get('label')} (unreadable)")
                reply += " I see " + ", ".join(seen) + "."
            await self._stream(chat, turn_id, f"{turn_id}-p1", reply + " That is all for now from the fixture.")
            self._emit(chat, {"type": "chat/usage", "turnId": turn_id, "usage": {
                "inputTokens": 100 + len(text), "outputTokens": 20, "model": MODEL}})
            duration = int((time.monotonic() - chat.started) * 1000)
            self._emit(chat, {"type": "chat/turnComplete", "turnId": turn_id, "duration": duration})
        except asyncio.CancelledError:
            return
        chat.task = None
        chat.turn_id = None
        chat.paused = None
        self._sync_status(chat)
        self._consume_queue(chat)

    def _consume_queue(self, chat: Chat) -> None:
        state = self.state(chat)
        if state.get("activeTurn") or chat.paused:
            return
        queued = next((m for m in state.get("queuedMessages") or [] if m.get("kind", "queued") == "queued"), None)
        if queued is None:
            return
        turn_id = f"t-{uuid.uuid4().hex[:8]}"
        self._emit(chat, {"type": "chat/pendingMessageRemoved", "kind": "queued", "id": queued["id"]})
        self._emit(chat, {"type": "chat/turnStarted", "turnId": turn_id, "startedAt": now_iso(),
                          "message": queued["message"], "queuedMessageId": queued["id"]})
        if self.full:
            self._publish_queue(chat)
        self._start(chat, turn_id, queued["message"])

    def _queue_meta(self, chat: Chat, items: list) -> dict:
        waiting = [m for m in items if m.get("kind", "queued") == "queued"]
        return {"queuePause": {"reason": chat.paused} if chat.paused else None,
                "nextQueuedMessageId": waiting[0]["id"] if waiting and not chat.paused else None,
                "cards": {m["id"]: {"state": "waiting", "position": i,
                                    **({"paused": True, "pausedReason": chat.paused} if chat.paused else {})}
                          for i, m in enumerate(waiting)}}

    def _publish_queue(self, chat: Chat) -> None:
        meta = self._queue_meta(chat, self.state(chat).get("queuedMessages") or [])
        if (self.state(chat).get("_meta") or {}).get("saint-elmo/queue") != meta:
            self._emit(chat, {"type": "x-saint-elmo/queue", "queue": meta})

    # ── sessions ─────────────────────────────────────────────────────────────

    async def create_session(self, conn: Conn, params: dict) -> dict:
        channel = params.get("channel") or ""
        if not channel.startswith("ahp-session:/"):
            raise RpcError(INVALID_PARAMS, "createSession needs a session URI.")
        sid = channel[len("ahp-session:/"):]
        if channel in self.host.states:
            raise RpcError(SESSION_EXISTS, "Session already exists")
        dirs = params.get("workingDirectories") or [file_uri(self.folder)]
        folder = self._inside(uri_path(dirs[0])).resolve()
        if not folder.is_dir():
            raise RpcError(INVALID_PARAMS, "The working directory doesn't exist.")
        chat = Chat(sid, "New chat", folder)
        self.add_chat(chat, lifecycle="creating")
        values = {k: v for k, v in (params.get("config") or {}).items() if k in CONFIG_SCHEMA["properties"]}
        if values:
            self.host.emit(chat.chat, {"type": "chat/configChanged", "config": values})
        self.host.emit(chat.session, {"type": "session/ready"})
        return {}

    async def dispose_session(self, conn: Conn, params: dict) -> dict:
        chat = self.chats.get(params.get("channel", "").replace("ahp-session:/", "ahp-chat:/", 1))
        if chat is None:
            raise RpcError(NOT_FOUND, "No such session.")
        if chat.check:
            raise RpcError(PERMISSION_DENIED, "The check chat stays.")
        self.remove_chat(chat)
        return {}

    async def fetch_turns(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        cursor = params.get("cursor") or ""
        turns = self.state(chat)["turns"]
        if not cursor.startswith("before:"):
            raise RpcError(INVALID_PARAMS, "Unknown cursor.")
        end = int(cursor.split(":", 1)[1])
        start = max(0, end - 2)
        action = {"type": "chat/turnsLoaded", "turns": turns[start:end]}
        if start > 0:
            action["turnsNextCursor"] = f"before:{start}"
        self.host.emit(chat.chat, action)
        return {}

    def _chat(self, params: dict) -> Chat:
        chat = self.chats.get(params.get("channel"))
        if chat is None:
            raise RpcError(NOT_FOUND, f"No such chat: {params.get('channel')}")
        return chat

    # ── files (AHP resource*), only inside the folder ───────────────────────

    def _inside(self, path: Path) -> Path:
        resolved = Path(os.path.abspath(path))
        try:
            real = resolved.resolve()
        except OSError:
            real = resolved
        if real != self.folder and self.folder not in real.parents:
            raise RpcError(PERMISSION_DENIED, "Outside the fixture's folder.", {"uri": file_uri(resolved)})
        return resolved

    def _path(self, params: dict, key: str = "uri") -> Path:
        return self._inside(uri_path(params.get(key) or ""))

    @staticmethod
    def _etag(path: Path) -> str:
        info = path.stat()
        return hashlib.sha256(f"{info.st_size}:{info.st_mtime_ns}".encode()).hexdigest()[:16]

    async def resource_read(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if not path.is_file():
            raise RpcError(NOT_FOUND, "No such file.")
        data = path.read_bytes()
        position = int(params.get("position") or 0)
        length = params.get("length")
        chunk = data[position: position + int(length)] if isinstance(length, int) else data[position:]
        encoding = params.get("encoding") or "base64"
        payload = chunk.decode("utf-8", "replace") if encoding == "utf-8" else base64.b64encode(chunk).decode()
        result = {"data": payload, "encoding": encoding, "size": len(data)}
        kind = mimetypes.guess_type(path.name)[0]
        if kind:
            result["contentType"] = kind
        return result

    async def resource_list(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if not path.is_dir():
            raise RpcError(NOT_FOUND, "No such folder.")
        return {"entries": [{"name": p.name, "type": "directory" if p.is_dir() else "file"}
                            for p in sorted(path.iterdir())]}

    async def resource_resolve(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if not path.exists():
            raise RpcError(NOT_FOUND, "No such file.")
        info = path.stat()
        result = {"uri": file_uri(path.resolve()), "type": "directory" if path.is_dir() else "file",
                  "size": info.st_size,
                  "mtime": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(info.st_mtime))}
        if path.is_file():
            result["etag"] = self._etag(path)
        return result

    async def resource_write(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if params.get("createOnly") and path.exists():
            raise RpcError(ALREADY_EXISTS, "The file exists.")
        if params.get("ifMatch") is not None and (not path.exists() or self._etag(path) != params["ifMatch"]):
            raise RpcError(CONFLICT, "The file changed since it was read.")
        raw = params.get("data") or ""
        data = raw.encode() if params.get("encoding") == "utf-8" else base64.b64decode(raw)
        mode = params.get("mode") or "truncate"
        if mode == "append" and path.exists():
            data = path.read_bytes() + data
        elif mode == "insert" and path.exists():
            old = path.read_bytes()
            at = int(params.get("position") or 0)
            data = old[:at] + data + old[at:]
        path.write_bytes(data)
        return {}

    async def resource_mkdir(self, conn: Conn, params: dict) -> dict:
        self._path(params).mkdir(parents=True, exist_ok=True)
        return {}

    async def resource_move(self, conn: Conn, params: dict) -> dict:
        source, target = self._path(params, "source"), self._path(params, "destination")
        if params.get("failIfExists") and target.exists():
            raise RpcError(ALREADY_EXISTS, "The destination exists.")
        if not source.exists():
            raise RpcError(NOT_FOUND, "No such file.")
        shutil.move(str(source), str(target))
        return {}

    async def resource_copy(self, conn: Conn, params: dict) -> dict:
        source, target = self._path(params, "source"), self._path(params, "destination")
        if params.get("failIfExists") and target.exists():
            raise RpcError(ALREADY_EXISTS, "The destination exists.")
        if source.is_dir():
            shutil.copytree(source, target, dirs_exist_ok=True)
        elif source.exists():
            shutil.copy2(source, target)
        else:
            raise RpcError(NOT_FOUND, "No such file.")
        return {}

    async def resource_delete(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if path == self.folder:
            raise RpcError(PERMISSION_DENIED, "The fixture's folder stays.")
        if path.is_dir():
            if not params.get("recursive") and any(path.iterdir()):
                raise RpcError(INVALID_PARAMS, "The folder is not empty.")
            shutil.rmtree(path)
        elif path.exists():
            path.unlink()
        else:
            raise RpcError(NOT_FOUND, "No such file.")
        return {}

    # ── the extension (full mode) ───────────────────────────────────────────

    async def x_workspaces(self, conn: Conn, params: dict) -> dict:
        folders = sorted({c.folder for c in self.chats.values()})
        return {"projects": [{"id": "fixture", "name": self.folder.name, "path": str(self.folder)}],
                "workspaces": [{"id": self._workspace_id(f), "name": f.name, "path": str(f),
                                "parent": None if f == self.folder else "fixture", "project": "fixture",
                                "branch": None, "flags": {"pinned": False, "unread": False, "status": None}}
                               for f in folders]}

    async def x_continue(self, conn: Conn, params: dict) -> dict:
        """Carry a chat on in one this bridge runs: its whole history as the copy's turns, tagged with its source; the
        source untouched."""
        source = self._chat(params)
        copy = Chat(f"cont-{uuid.uuid4().hex[:8]}", f"{source.title} (carried on)", source.folder)
        turns = [] if self.thin_continue else [dict(turn) for turn in self.state(source).get("turns") or []]
        self.add_chat(copy, turns=turns)
        self.host.update_session(copy.session, {"_meta": {"saint-elmo/continues": source.session}})
        return {"session": copy.session, "title": copy.title}

    async def x_account_usage(self, conn: Conn, params: dict) -> dict:
        """The usage meter: one provider, set up but not read yet (the fixture has no plan)."""
        return {"rateLimits": {PROVIDER: None}, "configured": {f"{PROVIDER}Configured": True}, "readAt": int(time.time() * 1000)}

    async def x_crew(self, conn: Conn, params: dict) -> dict:
        """Who runs whom (Orca's crew shape): the fixture's chats run on their own, so every section is empty."""
        self._chat(params)
        return {"status": "ok", "sections": {"managedBy": [], "managing": [], "talkingWith": []}}

    async def x_where(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        return {"sessionId": chat.sid, "machine": "fixture-host", "checkout": chat.folder.name, "kind": "folder",
                "branch": None, "head": None, "path": str(chat.folder), "worktreeId": self._workspace_id(chat.folder)}

    async def x_outline(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        entries = [{"itemId": t["id"], "sequence": i, "preview": t["message"]["text"][:200], "imageCount": 0}
                   for i, t in enumerate(self.state(chat)["turns"])]
        return {"sessionId": chat.sid, "entries": entries, "omittedEntries": 0}

    async def x_handoff(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        lines = [f"[user] {t['message']['text']}" for t in self.state(chat)["turns"]]
        return {"sessionId": chat.sid, "agent": PROVIDER, "agents": [PROVIDER], "title": chat.title, "status": "current",
                "capturedText": "\n".join(lines) or "(an empty chat)", "transcriptPath": None,
                "workingDirectory": str(chat.folder), "worktreeId": self._workspace_id(chat.folder), "error": None}

    async def x_closed(self, conn: Conn, params: dict) -> dict:
        closed: dict = {}
        for chat in self.chats.values():
            if chat.closed:
                closed.setdefault(self._workspace_id(chat.folder), []).append({
                    "sessionId": chat.sid, "title": chat.title, "agent": PROVIDER, "lastActiveAt": None,
                    "messageCount": len(self.state(chat)["turns"]), "model": None, "selectable": True})
        if params.get("workspace"):
            closed = {k: v for k, v in closed.items() if k == params["workspace"]}
        return {"closed": closed}

    async def x_close(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        if chat.check:
            raise extension_error(PERMISSION_DENIED, "The check chat can't be closed.", "saint-elmo/refused")
        stopped = False
        if self.state(chat).get("activeTurn"):
            if not params.get("stop"):
                raise extension_error(CONFLICT, "The chat is working; closing it stops the agent.", "saint-elmo/needsConfirm")
            turn = self.state(chat)["activeTurn"]["id"]
            self._stop(chat)
            self._emit(chat, {"type": "chat/turnCancelled", "turnId": turn, "duration": 0})
            stopped = True
        chat.closed = True
        self._emit(chat, {"type": "chat/isArchivedChanged", "isArchived": True})
        self._sync_status(chat)
        return {"ok": True, "sessionId": chat.sid, "stopped": stopped}

    async def x_reopen(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        chat.closed = False
        self._emit(chat, {"type": "chat/isArchivedChanged", "isArchived": False})
        return {"ok": True, "sessionId": chat.sid}

    async def x_reveal(self, conn: Conn, params: dict) -> dict:
        return {"ok": True, "action": params.get("action"), "selected": "chat" if params.get("channel", "").startswith("ahp-chat:") else None,
                "hint": "The fixture has no window; nothing came forward."}

    async def x_queue_resume(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        resumed = chat.paused is not None
        chat.paused = None
        self._publish_queue(chat)
        self._consume_queue(chat)
        return {"ok": True, "resumed": resumed}

    def _walk(self, chat: Chat):
        for root, dirs, files in os.walk(chat.folder):
            dirs[:] = [d for d in dirs if not d.startswith(".")]
            for name in files:
                yield Path(root) / name

    async def x_find_paths(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        query = str(params.get("query") or "").lower()
        limit = int(params.get("limit") or 100)
        found = [{"uri": file_uri(p), "relativePath": str(p.relative_to(chat.folder))}
                 for p in self._walk(chat) if query in str(p.relative_to(chat.folder)).lower()]
        return {"paths": found[:limit], "truncated": len(found) > limit}

    async def x_search(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        query = str(params.get("query") or "")
        include = params.get("include")
        matches = []
        for path in self._walk(chat):
            if include and not fnmatch.fnmatch(path.name, include):
                continue
            try:
                lines = path.read_text().splitlines()
            except (UnicodeDecodeError, OSError):
                continue
            for n, line in enumerate(lines, 1):
                if query in line:
                    matches.append({"uri": file_uri(path), "line": n, "column": line.index(query) + 1, "preview": line[:200]})
        limit = int(params.get("limit") or 200)
        return {"matches": matches[:limit], "truncated": len(matches) > limit}

    async def x_upload_start(self, conn: Conn, params: dict) -> dict:
        self._chat(params)
        upload_id = str(uuid.uuid4())
        self.uploads[upload_id] = (os.path.basename(str(params.get("name") or "file")), bytearray())
        return {"uploadId": upload_id}

    async def x_upload_append(self, conn: Conn, params: dict) -> dict:
        upload = self.uploads.get(params.get("uploadId"))
        if upload is None:
            raise RpcError(NOT_FOUND, "No such upload.")
        data = base64.b64decode(params.get("contentBase64") or "")
        if int(params.get("offset") or 0) != len(upload[1]):
            raise RpcError(INVALID_PARAMS, "Out of order.")
        upload[1].extend(data)
        return {"receivedBytes": len(upload[1])}

    async def x_upload_commit(self, conn: Conn, params: dict) -> dict:
        upload = self.uploads.pop(params.get("uploadId"), None)
        if upload is None:
            raise RpcError(NOT_FOUND, "No such upload.")
        folder = self.attachments / params["uploadId"]
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / upload[0]
        path.write_bytes(bytes(upload[1]))
        return {"path": str(path), "name": upload[0], "byteLength": len(upload[1])}

    async def x_upload_abort(self, conn: Conn, params: dict) -> dict:
        self.uploads.pop(params.get("uploadId"), None)
        return {"aborted": True}


# ── flaws: broken bridges on purpose, to prove the check refuses them ────────

FLAWS = ("no-token", "browser-ok", "echo-twice", "drift", "slow-live", "no-approval", "no-writers", "late-stop", "no-stop",
         "no-start", "cant-start", "bad-models", "thin-continue", "no-window-tools", "cant-window-tools")


def apply_flaw(host: Host, home: FixtureHome, flaw: str) -> None:
    """Break one thing the contract demands (tests only: packages/saint-elmo-contract/tools/test_check.py)."""
    if flaw == "no-token":
        async def admit(connection, request):
            return None if request.headers.get("Origin") is None else await Host._admit(host, connection, request)
        host._admit = admit
    elif flaw == "browser-ok":
        async def admit(connection, request):
            from http import HTTPStatus
            offered = request.headers.get("Authorization") or ""
            return None if offered == f"Bearer {host._token}" else connection.respond(HTTPStatus.UNAUTHORIZED, "no\n")
        host._admit = admit
    elif flaw == "echo-twice":
        accept = host.accept

        def twice(conn, channel, action, client_seq):
            envelope = accept(conn, channel, action, client_seq)
            if action.get("type") == "chat/turnStarted":  # the same echo again, as a careless bridge might
                host.server_seq += 1
                again = {**envelope, "serverSeq": host.server_seq}
                host.replay.append(again)
                host._broadcast(channel, {"jsonrpc": "2.0", "method": "action", "params": again})
            return envelope
        host.accept = twice
    elif flaw == "drift":
        run = home._run

        async def silent(chat, turn_id, message):  # a change made to the state with no action sent for it
            await run(chat, turn_id, message)
            state = host.states[chat.chat]
            host.states[chat.chat] = {**state, "title": state.get("title", "") + " (drifted)"}
        home._run = silent
    elif flaw == "slow-live":
        stream = home._stream

        async def slow(chat, turn_id, part_id, text):
            saved = home.delta_s
            if "(live)" in " ".join(home.prompts[-1:]):
                home.delta_s = 0.6
            try:
                await stream(chat, turn_id, part_id, text)
            finally:
                home.delta_s = saved
        home._stream = slow
    elif flaw == "no-approval":
        run = home._run

        async def unasked(chat, turn_id, message):
            text = (message.get("text") or "").replace("date +%s%N", "the date")
            return await run(chat, turn_id, {**message, "text": text})
        home._run = unasked
    elif flaw in ("late-stop", "no-stop"):
        # late-stop: the race a fast model makes, the turn ends in the app just before Stop arrives, so the first Stop is
        # refused and that turn completes on its own (the check must still pass). no-stop: every Stop is refused.
        dispatch = home.on_dispatch
        refused = {"n": 0}

        async def stop_refused(conn, channel, action, client_seq):
            if action.get("type") == "chat/turnCancelled" and (flaw == "no-stop" or refused["n"] == 0):
                refused["n"] += 1
                return host.reject(conn, channel, action, client_seq, "No active turn to interrupt.")
            return await dispatch(conn, channel, action, client_seq)
        home.on_dispatch = stop_refused
        host.on_dispatch = stop_refused
    elif flaw == "no-writers":  # says nothing about other writers
        host.profile = {**host.profile, "dialect": {k: v for k, v in host.profile["dialect"].items() if k != "otherWriters"}}
    elif flaw == "no-start":  # neither offers a new chat and the model choice, nor says why it can't
        host.profile = {**host.profile, "capabilities": [c for c in host.profile["capabilities"] if c not in ("start", "models")]}
    elif flaw == "cant-start":  # truly can't start chats, and says why
        host.profile = {**host.profile, "capabilities": [c for c in host.profile["capabilities"] if c != "start"],
                        "notOffered": {**host.profile["notOffered"], "start": "The fixture app has no way to make a new chat."}}
    elif flaw == "no-window-tools":  # doesn't say its chats get Fire's window tools
        host.profile = {k: v for k, v in host.profile.items() if k != "windowTools"}
    elif flaw == "cant-window-tools":  # its app can't take an MCP server, and says why
        host.profile = {**host.profile, "windowTools": "The fixture app takes no MCP server."}
    elif flaw == "thin-continue":  # carries a chat on without its history
        home.thin_continue = True
    elif flaw == "bad-models":  # offers a model choice that isn't among its agents' models
        for chat in home.chats.values():
            state = host.states[chat.chat]
            schema = state["config"]["schema"]
            model = {**schema["properties"]["model"], "enum": [*schema["properties"]["model"]["enum"], "fixture-ghost"]}
            host.states[chat.chat] = {**state, "config": {**state["config"], "schema": {**schema, "properties": {
                **schema["properties"], "model": model}}}}
    else:
        raise ValueError(f"unknown flaw {flaw!r}; known: {', '.join(FLAWS)}")


# ── running it as a bridge ───────────────────────────────────────────────────


def build(folder: Path, *, mode: str = "full", token: str | None = None, delta_ms: int = 40,
          home_id: str = "fixture") -> tuple[Host, FixtureHome]:
    host = Host(token=token or registry.new_token(), server_info={"name": "saint-elmo-fixture-home", "version": "1.0.0"},
                profile=FixtureHome.profile(home_id) if mode == "full" else None)
    return host, FixtureHome(host, folder, mode=mode, delta_ms=delta_ms, home_id=home_id)


async def run(homes: Path, folder: Path, *, mode: str, tcp: bool, home_id: str, delta_ms: int,
              flaw: str | None = None) -> None:
    registry.ensure_private_dir(homes)
    registry.clear_stale_live(homes, home_id)
    token = registry.new_token()
    host, home = build(folder, mode=mode, token=token, delta_ms=delta_ms, home_id=home_id)
    if flaw:
        apply_flaw(host, home, flaw)
    url = await (host.serve_tcp(0) if tcp else host.serve_unix(registry.socket_path_for(homes, home_id)))
    registry.write_live(homes, home_id, url=url, token=token, home_version="1.0.0")
    del token
    logger.info("fixture home %s (%s mode) serving", home_id, mode)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        with contextlib.suppress(NotImplementedError):
            loop.add_signal_handler(sig, stop.set)
    try:
        await stop.wait()
    finally:
        registry.remove_live(homes, home_id)
        await host.close()


def main() -> int:
    parser = argparse.ArgumentParser(prog="saint_elmo_kit.fixture_home")
    parser.add_argument("--homes", type=Path, default=None, help="the registry folder (default: SAINT_ELMO_HOMES)")
    parser.add_argument("--folder", type=Path, required=True, help="the check folder; nothing outside it is touched")
    parser.add_argument("--mode", choices=["full", "ahp"], default="full")
    parser.add_argument("--id", default="fixture")
    parser.add_argument("--tcp", action="store_true", help="ws://127.0.0.1:<free port> instead of a unix socket")
    parser.add_argument("--delta-ms", type=int, default=40)
    parser.add_argument("--flaw", choices=FLAWS, help="break one thing on purpose (tests of the check only)")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    asyncio.run(run(args.homes or registry.homes_dir(), args.folder, mode=args.mode, tcp=args.tcp,
                    home_id=args.id, delta_ms=args.delta_ms, flaw=args.flaw))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
