"""The bridge's core on Fire's host kit (engine/saint_elmo_kit): chats, turns, the queue and the handshake.

The Codex bridge (bridge.py) was built on Fire's Python bridge skeleton; this is that skeleton's core, with the
skeleton's toy app taken out. The kit does what every bridge does the same way: the socket and the token, the
handshake and version negotiation, serverSeq, snapshots that always equal the reduced actions, the replay buffer for
reconnect, and listSessions. Shipped with Fire in engine/connections/codex/.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import shlex
import signal
import subprocess
import sys
import time
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from pathlib import Path


def _find_kit() -> None:
    """The kit is engine/saint_elmo_kit: this bridge ships in engine/connections/codex/."""
    import importlib.util

    if importlib.util.find_spec("saint_elmo_kit") is not None:
        return
    path = Path(__file__).resolve().parents[2]
    if (path / "saint_elmo_kit" / "host.py").is_file():
        sys.path.insert(0, str(path))
        return
    raise SystemExit(f"Fire's kit is not found beside this bridge (looked in {path})")


_find_kit()

from saint_elmo_kit import registry  # noqa: E402
from saint_elmo_kit.host import ROOT, Conn, Host  # noqa: E402
from saint_elmo_kit.live_output import LiveOutput  # noqa: E402
from app_pages import of_result  # noqa: E402
from saint_elmo_kit.tool_facts import ASKED_BECAUSE, GIVEN, changes_meta, found_meta, output  # noqa: E402

logger = logging.getLogger("bridge")

IDLE, ERROR, IN_PROGRESS, INPUT_NEEDED = 1, 2, 8, 24  # AHP's session status bits
DELTA_S = 0.04  # a text delta at least every 250 ms: the voice reads the reply as it streams


def now_iso() -> str:
    t = time.time()
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int(t * 1000) % 1000:03d}Z"


def file_uri(path: Path) -> str:
    from fire_engine.desktop_platform import file_uri as uri
    return uri(path)


# ═══ your app ═══════════════════════════════════════════════════════════════════════════════════════════════════════
# your app: everything in this section is the toy. Replace it with calls to your app's own documented local protocol
# (its service, its SDK, its JSON-RPC). Keep the shapes the bridge below reads: chats, settings, approval choices and
# the events a turn yields.

@dataclass
class AppChat:
    id: str  # your app: the chat's id as your app knows it
    title: str
    folder: Path  # where the chat runs: Fire joins chats by folder
    check: bool = False  # in the scratch folder earlier versions ran their test chats in: kept out of Fire's lists
    read_only: bool = False  # the app's own chat, followed from its record until Fire first writes it (then shared)
    runs: dict = field(default_factory=dict)  # what the app says it runs with, in the names of its settings


# ═══ the bridge ═════════════════════════════════════════════════════════════════════════════════════════════════════
# The mapping from your app to the contract. Most of it stays as it is; what changes with your app is marked.


@dataclass(eq=False)
class Live:
    """A chat as the bridge follows it."""
    chat: AppChat
    task: asyncio.Task | None = None
    waiting: dict = field(default_factory=dict)  # toolCallId -> Future (an approval waiting for the user)
    read_whole: bool = False  # its file was read to the end once: what comes now happens now

    @property
    def session(self) -> str:
        return f"ahp-session:/{self.chat.id}"

    @property
    def channel(self) -> str:
        return f"ahp-chat:/{self.chat.id}"


class Bridge:
    def __init__(self, host: Host, app, home_id: str) -> None:
        self.host = host
        self.app = app
        self.home_id = home_id
        self.live: dict[str, Live] = {}  # chat channel -> Live
        host.on_dispatch = self.on_dispatch
        host.add_channel(ROOT, {"agents": [{"provider": app.agent, "displayName": app.name, "description": app.name,
                                            "models": [{**m, "provider": app.agent} for m in app.models],
                                            "_meta": {"saint-elmo/chatSettings": app.settings}}],
                                "activeSessions": 0})
        for chat in app.list_chats():
            self.add(chat)

    @staticmethod
    def profile(app, home_id: str) -> dict:
        # your app: declare what you offer, and give a reason for each optional capability you don't (the guide's
        # table of capabilities). These three need nothing more than what the bridge already does.
        reason = "Not mapped yet in this bridge."
        return {"profile": "saint-elmo/1.0",
                "home": {"id": home_id, "name": app.name, "agent": app.agent, "version": app.version},
                "capabilities": ["usage", "statusWords", "agentRef"],
                # every thread it starts or resumes gets Fire's window in its config (native.window)
                "windowTools": True,
                "notOffered": {cap: reason for cap in (
                    "steer", "queueEdit", "queuePause", "questions", "start", "closeReopen", "handoff", "reveal",
                    "olderHistory", "outline", "attachments", "attachmentUpload", "files", "search", "git",
                    "backgroundWork", "workspaces", "items", "where", "homeState", "pace", "crew",
                    "rename", "accountUsage")},
                # your app: one writer per chat. "none": only this bridge writes the chats it lists (the toy hosts its
                # own); "marked": you mark a chat another program runs as interactivity "read-only"; "unknown": you
                # can't tell, and Fire keeps your chats read-only but the check chat.
                "dialect": {"queue": "bridge", "otherWriters": "none"}}

    # ── the tree ─────────────────────────────────────────────────────────────

    def _summary(self, chat: AppChat, status: int, word: str) -> dict:
        created = now_iso()
        meta = {"saint-elmo/status": word, "saint-elmo/agentRef": {"agent": self.app.agent, "id": chat.id}}
        if chat.check:
            meta["saint-elmo/check"] = True  # Fire hides it from the panel
        return {"resource": f"ahp-session:/{chat.id}", "provider": self.app.agent, "title": chat.title,
                "status": status, "createdAt": created, "modifiedAt": created,
                "workingDirectories": [file_uri(chat.folder)],
                # your app: if it has projects, name the project; otherwise the folder is the project
                "project": {"uri": file_uri(chat.folder), "displayName": chat.folder.name},
                "_meta": meta}

    def add(self, chat: AppChat) -> None:
        live = Live(chat)
        self.live[live.channel] = live
        stamp = now_iso()
        summary = {"resource": live.channel, "title": chat.title, "status": IDLE, "modifiedAt": stamp,
                   "interactivity": "full",  # an app's own chat too: the same chat, continued here
                   "workingDirectories": [file_uri(chat.folder)]}
        defaults = {k: p["default"] for k, p in self.app.settings["properties"].items()} | chat.runs
        self.host.add_channel(live.channel, {**summary, "turns": [],  # your app: its past turns, if it keeps them
                                             "config": {"schema": self.app.settings, "values": defaults}})
        self.host.add_channel(live.session, {"provider": self.app.agent, "title": chat.title, "status": IDLE,
                                             "lifecycle": "ready", "activeClients": [], "chats": [summary],
                                             "defaultChat": live.channel,
                                             "workingDirectories": [file_uri(chat.folder)]})
        self.host.add_session(self._summary(chat, IDLE, "idle"))

    def _status(self, live: Live) -> None:
        """Project the chat's status into the session and the catalogue."""
        state = self.host.states[live.channel]
        bits = state["status"]
        word = {INPUT_NEEDED: "blocked", IN_PROGRESS: "working", ERROR: "failed"}.get(bits & 31) or (
            "done" if state.get("turns") else "idle")
        self.host.emit(live.session, {"type": "session/chatUpdated", "chat": live.channel, "changes": {"status": bits}})
        self.host.update_session(live.session, {"status": bits, "modifiedAt": state["modifiedAt"],
                                                "_meta": {"saint-elmo/status": word}})

    # ── Fire's actions ──────────────────────────────────────────────────

    async def on_dispatch(self, conn: Conn, channel: str, action: dict, client_seq) -> None:
        live = self.live.get(channel)
        kind = action.get("type")
        if live is None:
            return self.host.reject(conn, channel, action, client_seq, f"{kind} is not taken on this channel.")
        state = self.host.states[channel]
        running = state.get("activeTurn")
        refuse = lambda why: self.host.reject(conn, channel, action, client_seq, why)  # noqa: E731
        if live.chat.read_only and kind not in ("chat/isReadChanged", "chat/isArchivedChanged"):
            return refuse("Another program runs this chat; it's read-only here.")  # one writer per chat
        if kind == "chat/turnStarted":
            if running:
                return refuse("A turn is already running; queue the message instead.")
            self.host.accept(conn, channel, action, client_seq)
            self._run(live, action["turnId"], action["message"])
        elif kind == "chat/turnCancelled":
            if not running or running["id"] != action.get("turnId"):
                return refuse("No running turn.")
            self._stop(live)  # your app: stop the turn in your app
            self.host.accept(conn, channel, action, client_seq)
            self._status(live)
        elif kind == "chat/pendingMessageSet":
            if action.get("kind") != "queued":
                return refuse("Only queued messages are taken (steer is not mapped yet).")
            self.host.accept(conn, channel, action, client_seq)  # the bridge holds the queue, Orca's way
            if not self.host.states[channel].get("activeTurn"):
                self._next_queued(live)
        elif kind == "chat/pendingMessageRemoved":
            if not any(m["id"] == action.get("id") for m in state.get("queuedMessages") or []):
                return refuse("No such waiting message.")
            self.host.accept(conn, channel, action, client_seq)
        elif kind == "chat/queuedMessagesReordered":
            self.host.accept(conn, channel, action, client_seq)
        elif kind == "chat/toolCallConfirmed":
            future = live.waiting.get(action.get("toolCallId"))
            if future is None or future.done():
                return refuse("That tool call isn't waiting for an answer.")
            self.host.accept(conn, channel, action, client_seq)
            future.set_result(action.get("selectedOptionId") or ("yes" if action.get("approved") else "no"))
            self._status(live)
        elif kind == "chat/configChanged":
            props = self.app.settings["properties"]
            for key, value in (action.get("config") or {}).items():
                if key not in props or not props[key].get("chatMutable") or value not in props[key]["enum"]:
                    return refuse(f"{key}={value!r} is not a setting this chat can take.")
            self.host.accept(conn, channel, action, client_seq)  # your app: change the chat's settings
        elif kind in ("chat/isReadChanged", "chat/isArchivedChanged"):
            self.host.accept(conn, channel, action, client_seq)
        else:
            refuse(f"{kind} is not taken by this bridge.")

    # ── a turn ───────────────────────────────────────────────────────────────

    def _run(self, live: Live, turn_id: str, message: dict) -> None:
        self._status(live)
        live.task = self.host.spawn(self._follow(live, turn_id, message))

    def _stop(self, live: Live) -> None:
        if live.task is not None:
            live.task.cancel()
            live.task = None
        for future in live.waiting.values():
            if not future.done():
                future.set_result(None)
        live.waiting.clear()
        for key in [key for key in self.input_waiting if key[0] == live.channel]:  # a question ends with its turn
            self.input_waiting.pop(key).cancel()

    async def _follow(self, live: Live, turn_id: str, message: dict, events=None) -> None:
        """Your app's events for one turn, as AHP actions on the chat channel."""
        emit = lambda action: self.host.emit(live.channel, {**action, "turnId": turn_id})  # noqa: E731
        part = None
        ended = "chat/turnComplete"
        live_output = LiveOutput(emit)
        thinking = set()  # the reasoning parts already shown: their next words are added to them
        started = time.monotonic()

        async def ask(tool: dict):
            future = asyncio.get_running_loop().create_future()
            live.waiting[tool["tool"]] = future
            meta = {**changes_meta(tool.get("changes") or []), **({ASKED_BECAUSE: tool["reason"]} if tool.get("reason") else {}),
                    **({GIVEN: tool["given"]} if tool.get("given") is not None else {})}
            emit({"type": "chat/toolCallReady", "toolCallId": tool["tool"], "invocationMessage": tool["input"],
                  **({"_meta": meta} if meta else {}), "toolInput": tool["input"], "confirmationTitle": tool["title"],
                  "options": tool.get("options",self.app.approval_choices)})
            self._status(live)
            try:
                return await future
            finally:
                live.waiting.pop(tool["tool"], None)

        try:
            async for event in (events or self.app.turn)(live.chat, message, ask):
                if 'question' in event:
                    p=event['question'];req={'id':p['itemId'],'questions':[]}
                    for q in p['questions']:
                        question={'id':q['id'],'title':q['header'],'message':q['question'],'kind':'text','required':False}
                        if q.get('options'):
                            question.update(kind='single-select',options=[{'id':o['label'],'label':o['label'],'description':o['description']}for o in q['options']],allowFreeformInput=q.get('isOther') is True)
                        req['questions'].append(question)
                    self.input_waiting[(live.channel,req['id'])]=event['answer']
                    emit({'type':'chat/inputRequested','request':req});self._status(live)
                elif "asks" in event:  # a connected server's form or page: the shared cards take it as it is
                    self.input_waiting[(live.channel, event["asks"]["id"])] = event["answer"]
                    emit({"type": "chat/inputRequested", "request": event["asks"]})
                    self._status(live)
                elif "withdrawn" in event:
                    self.input_waiting.pop((live.channel, event["withdrawn"])).cancel()
                    emit({"type": "chat/inputCompleted", "requestId": event["withdrawn"], "response": "cancel"})
                    self._status(live)
                elif "usage" in event:
                    u=event["usage"];told=event.get("usageMeta",{})
                    # what fills the window and how large it is, in the shared names (homes/chat.py _context_of)
                    room={k:v for k,v in {"contextTokens":u.get("totalTokens"),"contextWindow":told.get("modelContextWindow")}.items() if v is not None}
                    emit({"type":"chat/usage","usage":{"inputTokens":u.get("inputTokens",0),"outputTokens":u.get("outputTokens",0),"cacheReadTokens":u.get("cachedInputTokens",0),"model":self.app.configs[live.chat.id]["model"],"_meta":{**told,**room}}})
                elif "interrupted" in event:
                    ended = "chat/turnCancelled"
                elif "steered" in event:
                    self.queue.taken_in(live, turn_id, event["steered"])
                elif "reasoning" in event:
                    known = event["partId"] in thinking
                    thinking.add(event["partId"])
                    emit({"type": "chat/reasoning", "partId": event["partId"], "content": event["reasoning"]} if known else
                         {"type": "chat/responsePart", "part": {"kind": "reasoning", "id": event["partId"],
                                                                "content": event["reasoning"], "startedAt": now_iso()}})
                elif "retry" in event:
                    emit({"type": "chat/responsePart", "part": event["retry"]})
                elif "notice" in event:
                    emit({"type": "chat/responsePart", "part": event["notice"]})
                elif "text" in event:
                    if part is None or (event.get("partId") and part != event["partId"]):
                        part = event.get("partId") or f"{turn_id}-text-{uuid.uuid4().hex[:6]}"
                        # said to the user while it goes on (a question it doesn't wait for): stays in view when the turn is over
                        emit({"type": "chat/responsePart", "part": {"kind": "markdown", "id": part, "content": event["text"],
                              **({"_meta": {"saint-elmo/delivery": "async"}} if event.get("delivery") == "async" else {})}})
                    else:
                        emit({"type": "chat/delta", "partId": part, "content": event["text"]})
                elif "printed" in event:
                    live_output.add(event["tool"], event["printed"])
                elif event.get("state") == "running":
                    part = None  # text after a tool call is a new part
                    emit({"type": "chat/toolCallStart", "toolCallId": event["tool"], "toolName": event["name"],
                          "displayName": event.get("label") or event["name"],
                          **({"_meta": {"mcpServer": event["mcpServer"]}} if "mcpServer" in event else {})})
                    if not event.get("approval"):
                        emit({"type": "chat/toolCallReady", "toolCallId": event["tool"], "invocationMessage": event["input"],
                              "toolInput": event["input"], "confirmed": "not-needed"})
                else:
                    done = event["state"] == "done"
                    live_output.done(event["tool"])
                    content, cut = output(event.get("result") or "")
                    meta = {**changes_meta(event.get("changes") or [] if done else []), **found_meta(event.get("found")), **cut}
                    emit({"type": "chat/toolCallComplete", "toolCallId": event["tool"], **({"_meta": meta} if meta else {}),
                          "result": {"success": done, "pastTenseMessage": (event.get("result") or "")[:300],
                                     "content": [*content, *of_result(event.get("pictures") or [])]}})
            emit({"type": ended, "duration": int((time.monotonic() - started) * 1000)})
        except asyncio.CancelledError:
            return  # stopped: the bridge already said so (chat/turnCancelled)
        except Exception as exc:  # noqa: BLE001 - the app failed: say so in the chat
            logger.exception("the turn failed")
            emit({"type":"chat/error","duration":int((time.monotonic()-started)*1000),"part":{"kind":"error","id":turn_id+"-error","error":{"errorType":"home","message":str(exc)}}})
        finally:
            live_output.close()
        live.task = None
        self._status(live)
        self._next_queued(live)

    def _next_queued(self, live: Live) -> None:
        """When a turn ends, the first waiting message becomes the next turn."""
        state = self.host.states[live.channel]
        waiting = next((m for m in state.get("queuedMessages") or [] if m.get("kind", "queued") == "queued"), None)
        if state.get("activeTurn") or waiting is None:
            return
        turn_id = f"t-{uuid.uuid4().hex[:8]}"
        self.host.emit(live.channel, {"type": "chat/pendingMessageRemoved", "kind": "queued", "id": waiting["id"]})
        self.host.emit(live.channel, {"type": "chat/turnStarted", "turnId": turn_id, "startedAt": now_iso(),
                                      "message": waiting["message"], "queuedMessageId": waiting["id"]})
        self._run(live, turn_id, waiting["message"])
