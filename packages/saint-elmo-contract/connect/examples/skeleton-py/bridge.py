"""A Fire bridge skeleton, in Python, on Fire's host kit (kit-py/saint_elmo_kit).

It runs as it is: behind it is a toy "echo app" that answers every message by streaming it back. If you like, run the
self-test against it first, and see the four core parts work before you change anything:

    python3 -m venv .venv && .venv/bin/pip install 'websockets>=13'
    # write ~/.fire/homes/<your id>.json (see home.sample.json), then:
    node ~/.fire/connect/check.mjs <your id>

Then replace the toy with your app. Every place that is about your app is marked "# your app:". The kit does the
rest the same way for every bridge: the socket and the token, the handshake and version negotiation, serverSeq,
snapshots that always equal the reduced actions, the replay buffer for reconnect, and listSessions.

The toy app: a chat answers "ok: <your words>", streamed word by word. A message that asks to list the files runs a
tool that needs no approval; a message that asks to run a shell command asks for approval first, with the app's own
choices. A turn can be stopped. Messages sent while a turn runs wait in the queue, which this bridge holds.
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
from urllib.parse import quote, unquote, urlparse


def _find_kit() -> None:
    """kit-py sits in Fire's connect folder: beside the homes folder, beside this bridge's own folder (it lives in
    <Fire folder>/bridges/<id>/), or two levels up where the skeleton was published (or on PYTHONPATH already)."""
    import importlib.util

    if importlib.util.find_spec("saint_elmo_kit") is not None:
        return
    homes = os.environ.get("SAINT_ELMO_HOMES")
    here = Path(__file__).resolve()
    candidates = [Path(homes).parent / "connect" / "kit-py"] if homes else []
    candidates += [here.parents[2] / "connect" / "kit-py", here.parents[2] / "kit-py",
                   Path.home() / ".fire" / "connect" / "kit-py"]
    for path in candidates:
        if (path / "saint_elmo_kit" / "host.py").is_file():
            sys.path.insert(0, str(path))
            return
    raise SystemExit("Fire's kit-py is not found; it is in ~/.fire/connect/kit-py")


_find_kit()

from saint_elmo_kit import registry  # noqa: E402
from saint_elmo_kit.host import INVALID_PARAMS, NOT_FOUND, PERMISSION_DENIED, ROOT, Conn, Host, RpcError  # noqa: E402

logger = logging.getLogger("bridge")

IDLE, ERROR, IN_PROGRESS, INPUT_NEEDED = 1, 2, 8, 24  # AHP's session status bits
DELTA_S = 0.04  # a text delta at least every 250 ms: the voice reads the reply as it streams


def now_iso() -> str:
    t = time.time()
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int(t * 1000) % 1000:03d}Z"


def file_uri(path: Path) -> str:
    return "file://" + quote(str(path))


# ═══ your app ═══════════════════════════════════════════════════════════════════════════════════════════════════════
# your app: everything in this section is the toy. Replace it with calls to your app's own documented local protocol
# (its service, its SDK, its JSON-RPC). Keep the shapes the bridge below reads: chats, settings, approval choices and
# the events a turn yields.

@dataclass
class AppChat:
    id: str  # your app: the chat's id as your app knows it
    title: str
    folder: Path  # where the chat runs: Fire joins chats by folder
    check: bool = False  # the chat you made for Fire's check (the guide's step 4)
    read_only: bool = False  # another program writes it (your app's own window): shown, not written to


class EchoApp:
    name = "Echo"  # your app: its name as your user knows it
    agent = "echo"  # your app: the agent's id as Orca names it (codex, claude, opencode, hermes, pi…)
    version = "0.1.0"  # your app: its version, as you can read it
    models = [{"id": "echo-small", "name": "Echo small"}, {"id": "echo-large", "name": "Echo large"}]  # your app: the first is the cheapest
    # your app: its own approval choices, in Fire's words (saint_elmo_kit/approval_words.py). kind: approve or deny; group 0 is "this once", 1 is "always"
    approval_choices = [
        {"id": "yes", "label": "Allow", "kind": "approve", "group": 0},
        {"id": "always", "label": "Always allow", "kind": "approve", "group": 1},
        {"id": "no", "label": "Deny", "kind": "deny", "group": 0},
    ]
    # your app: the settings a chat can change (JSON Schema; chatMutable marks the ones Fire may write)
    settings = {"type": "object", "properties": {
        # your app: the chat's model choice (models), its ids as RootState.agents lists them
        "model": {"type": "string", "title": "Model", "enum": ["echo-small", "echo-large"], "enumLabels": ["Echo small", "Echo large"],
                  "chatMutable": True, "default": "echo-small"},
        "permissions": {"type": "string", "title": "Permissions", "enum": ["ask"], "enumLabels": ["Ask first"],
                        "chatMutable": True, "default": "ask"},
    }}

    def __init__(self, check_folder: Path, check_chat: str, setup_chat: str | None = None,
                 talk_chat: str | None = None) -> None:
        check_folder.mkdir(parents=True, exist_ok=True)
        self.chats = [AppChat(check_chat, "Fire check", check_folder, check=True),
                      AppChat("hello", "Say hello to Echo", check_folder)]  # your app: your user's own chats
        if talk_chat and talk_chat not in (setup_chat, "hello", check_chat):
            # your app: the chat your user talks to first (the guide's Talk level, the entry's talk.chat). The toy
            # can't take outside messages into the chat your user pasted into, so it hosts a fresh one, drivable.
            self.chats.append(AppChat(talk_chat, "Talk to Echo", check_folder))
        if setup_chat:
            # your app: the chat your user pasted the message into (the guide's step 2). Your app runs it, so the
            # bridge lists it read-only: Fire shows it, live, and doesn't write to it.
            self.chats.append(AppChat(setup_chat, "Your own chat", check_folder, read_only=True))

    def list_chats(self) -> list[AppChat]:
        return list(self.chats)  # your app: list its chats

    async def turn(self, chat: AppChat, text: str, ask) -> AsyncIterator[dict]:
        """your app: send one message to the agent and follow its reply. Yields, in order:
        {"text": "..."} for each new piece of the reply; {"tool": id, "name", "input", "state": "running"}, then
        {"tool": id, "state": "done", "result": "..."} for a tool call. ``await ask(tool)`` asks the user to approve
        one and returns the chosen option's id, or None when the turn was stopped."""
        lowered = text.lower()
        if "list the files" in lowered:
            call = f"ls-{uuid.uuid4().hex[:6]}"
            yield {"tool": call, "name": "list", "input": "ls", "state": "running", "approval": False}
            names = sorted(p.name for p in chat.folder.iterdir() if not p.name.startswith("."))
            yield {"tool": call, "state": "done", "result": f"{len(names)} files"}
        if "run the shell command" in lowered:
            command = text.split("run the shell command", 1)[1].split(" once")[0].strip() or "true"
            call = f"sh-{uuid.uuid4().hex[:6]}"
            yield {"tool": call, "name": "shell", "input": command, "state": "running", "approval": True}
            choice = await ask({"tool": call, "input": command})
            argv = shlex.split(command)
            if choice in ("yes", "always") and argv[:1] == ["date"]:  # the toy runs nothing but date, and no shell
                out = subprocess.run(argv, cwd=chat.folder, capture_output=True, text=True, timeout=10)
                yield {"tool": call, "state": "done", "result": out.stdout.strip()}
                text = out.stdout.strip()
            else:
                yield {"tool": call, "state": "denied", "result": "not run"}
        for word in f"ok: {text} That is all from the echo app.".split(" "):
            await asyncio.sleep(DELTA_S)
            yield {"text": word + " "}

# ═══ the bridge ═════════════════════════════════════════════════════════════════════════════════════════════════════
# The mapping from your app to the contract. Most of it stays as it is; what changes with your app is marked.


@dataclass(eq=False)
class Live:
    """A chat as the bridge follows it."""
    chat: AppChat
    task: asyncio.Task | None = None
    waiting: dict = field(default_factory=dict)  # toolCallId -> Future (an approval waiting for the user)

    @property
    def session(self) -> str:
        return f"ahp-session:/{self.chat.id}"

    @property
    def channel(self) -> str:
        return f"ahp-chat:/{self.chat.id}"


class Bridge:
    def __init__(self, host: Host, app: EchoApp, home_id: str) -> None:
        self.host = host
        self.app = app
        self.home_id = home_id
        self.live: dict[str, Live] = {}  # chat channel -> Live
        host.on_dispatch = self.on_dispatch
        # your app: a new chat (start), and closing one Fire started (the check cleans up)
        host.requests["createSession"] = self.create_session
        host.requests["disposeSession"] = self.dispose_session
        host.add_channel(ROOT, {"agents": [{"provider": app.agent, "displayName": app.name, "description": app.name,
                                            "models": [{**m, "provider": app.agent} for m in app.models]}],
                                "activeSessions": 0})
        for chat in app.list_chats():
            self.add(chat)

    @staticmethod
    def profile(app: EchoApp, home_id: str) -> dict:
        # your app: declare what you offer, and give a reason for each optional capability you don't (the guide's
        # table of capabilities). These three need nothing more than what the bridge already does.
        reason = "Not mapped yet in this bridge."
        return {"profile": "saint-elmo/1.0",
                "home": {"id": home_id, "name": app.name, "agent": app.agent, "version": app.version},
                "capabilities": ["usage", "statusWords", "agentRef", "start", "models"],
                # your app: give FIRE_WINDOW_MCP (Fire's window tools, a stdio MCP server as JSON) to every chat you
                # start or resume, the app's own way, with env.FIRE_CHAT = "<home id>~<chat id>" (GUIDE.md). The toy
                # echo app runs no agent, so there is no chat for it to reach.
                "windowTools": True,
                "notOffered": {cap: reason for cap in (
                    "steer", "queueEdit", "queuePause", "questions", "closeReopen", "handoff", "reveal",
                    "olderHistory", "outline", "attachments", "attachmentUpload", "files", "search", "git",
                    "backgroundWork", "workspaces", "items", "where", "homeState", "pace", "crew",
                    "rename", "accountUsage", "continue")},
                # your app: one writer per chat. "none": only this bridge writes the chats it lists (the toy hosts its
                # own); "marked": you mark a chat another program runs as interactivity "read-only"; "unknown": you
                # can't tell. It's for the reader: Fire shows each chat as you mark it.
                "dialect": {"queue": "bridge", "otherWriters": "none"}}

    # ── the tree ─────────────────────────────────────────────────────────────

    def _summary(self, chat: AppChat, status: int, word: str) -> dict:
        created = now_iso()
        meta = {"saint-elmo/status": word, "saint-elmo/agentRef": {"agent": self.app.agent, "id": chat.id}}
        if chat.check:
            meta["saint-elmo/check"] = True  # your self-test's chat: Fire leaves it out of the panel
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
                   "interactivity": "read-only" if chat.read_only else "full",
                   "workingDirectories": [file_uri(chat.folder)]}
        defaults = {k: p["default"] for k, p in self.app.settings["properties"].items()}
        self.host.add_channel(live.channel, {**summary, "turns": [],  # your app: its past turns, if it keeps them
                                             "config": {"schema": self.app.settings, "values": defaults}})
        self.host.add_channel(live.session, {"provider": self.app.agent, "title": chat.title, "status": IDLE,
                                             "lifecycle": "ready", "activeClients": [], "chats": [summary],
                                             "defaultChat": live.channel,
                                             "workingDirectories": [file_uri(chat.folder)]})
        self.host.add_session(self._summary(chat, IDLE, "idle"))

    async def create_session(self, conn: Conn, params: dict) -> dict:
        """your app: start a chat of your agent in the folder asked for, with the model asked for (config.model), as
        your app makes one. Fire's + uses it, and the check, which closes it after (disposeSession)."""
        channel = str(params.get("channel") or "")
        if not channel.startswith("ahp-session:/") or channel in self.host.states:
            raise RpcError(INVALID_PARAMS, "createSession needs a new ahp-session:/ URI.")
        dirs = params.get("workingDirectories") or []
        folder = Path(unquote(urlparse(dirs[0]).path)) if dirs else self.app.chats[0].folder
        if not folder.is_dir():
            raise RpcError(INVALID_PARAMS, "The working directory doesn't exist.")
        chat = AppChat(channel.split(":/", 1)[1], "New chat", folder)
        self.app.chats.append(chat)  # your app: make the chat in your app
        self.add(chat)
        values = {k: v for k, v in (params.get("config") or {}).items() if k in self.app.settings["properties"]}
        if values:
            self.host.emit(f"ahp-chat:/{chat.id}", {"type": "chat/configChanged", "config": values})
        return {}

    async def dispose_session(self, conn: Conn, params: dict) -> dict:
        live = self.live.get(str(params.get("channel") or "").replace("ahp-session:/", "ahp-chat:/", 1))
        if live is None:
            raise RpcError(NOT_FOUND, "No such chat.")
        if live.chat.check:
            raise RpcError(PERMISSION_DENIED, "The check chat stays.")
        self._stop(live)
        self.live.pop(live.channel, None)
        self.app.chats.remove(live.chat)  # your app: close the chat in your app
        self.host.remove_channel(live.channel)
        self.host.remove_channel(live.session)
        self.host.remove_session(live.session)
        return {}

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
            future.set_result(action.get("selectedOptionId") if action.get("approved") else "no")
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

    async def _follow(self, live: Live, turn_id: str, message: dict) -> None:
        """Your app's events for one turn, as AHP actions on the chat channel."""
        emit = lambda action: self.host.emit(live.channel, {**action, "turnId": turn_id})  # noqa: E731
        part = None
        started = time.monotonic()

        async def ask(tool: dict):
            future = asyncio.get_running_loop().create_future()
            live.waiting[tool["tool"]] = future
            emit({"type": "chat/toolCallReady", "toolCallId": tool["tool"], "invocationMessage": tool["input"],
                  "toolInput": tool["input"], "confirmationTitle": f"Run {tool['input']}?",
                  "options": self.app.approval_choices})
            self._status(live)
            try:
                return await future
            finally:
                live.waiting.pop(tool["tool"], None)

        try:
            async for event in self.app.turn(live.chat, message.get("text") or "", ask):
                if "text" in event:
                    if part is None:
                        part = f"{turn_id}-text"
                        emit({"type": "chat/responsePart", "part": {"kind": "markdown", "id": part, "content": event["text"]}})
                    else:
                        emit({"type": "chat/delta", "partId": part, "content": event["text"]})
                elif event.get("state") == "running":
                    part = None  # text after a tool call is a new part
                    emit({"type": "chat/toolCallStart", "toolCallId": event["tool"], "toolName": event["name"],
                          "displayName": event["name"]})
                    if not event.get("approval"):
                        emit({"type": "chat/toolCallReady", "toolCallId": event["tool"], "invocationMessage": event["input"],
                              "toolInput": event["input"], "confirmed": "not-needed"})
                else:
                    emit({"type": "chat/toolCallComplete", "toolCallId": event["tool"],
                          "result": {"success": event["state"] == "done", "pastTenseMessage": event.get("result") or "",
                                     "content": [{"type": "text", "text": event.get("result") or ""}]}})
            emit({"type": "chat/usage", "usage": {"inputTokens": 10, "outputTokens": 10, "model": self.app.models[0]["id"]}})
            emit({"type": "chat/turnComplete", "duration": int((time.monotonic() - started) * 1000)})
        except asyncio.CancelledError:
            return  # stopped: the bridge already said so (chat/turnCancelled)
        except Exception as exc:  # noqa: BLE001 - the app failed: say so in the chat
            logger.exception("the turn failed")
            emit({"type": "chat/error", "error": {"errorType": "home", "message": str(exc)}})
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


# ═══ start and stop ═════════════════════════════════════════════════════════════════════════════════════════════════

async def main() -> None:
    home_id = os.environ.get("SAINT_ELMO_HOME_ID") or "echo"  # Fire sets these three when it runs the recipe
    beside = Path(__file__).resolve().parents[2] / "homes"  # run by hand from <Fire folder>/bridges/<id>/
    homes = Path(os.environ.get("SAINT_ELMO_HOMES") or (beside if beside.is_dir() else Path.home() / ".fire" / "homes"))
    entry = registry.read_json(registry.entry_path(homes, home_id)) or {}
    check = entry.get("check") or {}
    app = EchoApp(Path(check.get("folder") or homes.parent / "scratch" / home_id), check.get("chat") or "check",
                  (entry.get("setup") or {}).get("chat"), (entry.get("talk") or {}).get("chat"))

    registry.ensure_private_dir(homes)
    registry.clear_stale_live(homes, home_id)
    token = registry.new_token()  # fresh at every start; it lives only in the live file, not in the log
    host = Host(token=token, server_info={"name": f"{home_id}-fire-bridge", "version": "0.1.0"},
                profile=Bridge.profile(app, home_id))
    Bridge(host, app, home_id)
    url = await host.serve_unix(registry.socket_path_for(homes, home_id))
    registry.write_live(homes, home_id, url=url, token=token, home_version=app.version)
    del token
    logger.info("bridge for %s serving", app.name)
    stop = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        with contextlib.suppress(NotImplementedError):
            asyncio.get_running_loop().add_signal_handler(sig, stop.set)
    try:
        await stop.wait()
    finally:
        registry.remove_live(homes, home_id)
        await host.close()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    asyncio.run(main())
