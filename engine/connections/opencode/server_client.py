"""OpenCode's chats over its own server (HTTP and live events), with the surface Fire's shared bridge has for an app's ACP
(``fire_engine/acp_client.AcpClient``): the same calls, and the same updates, approvals and questions. The bridge draws both
the same way. What only the server has goes to the bridge by name (``home``, OpenCode's own in ``bridge.py``): a turn the app
began, its queue, a chat's settings changed there.

Two servers can serve the chats. The user's own OpenCode windows share a background service: when it runs, Fire joins it, so
a chat open there is live here and the other way round. Fire never starts, changes or stops that one. Else it is the private
server Fire starts, which also answers the lists. Both read and write the same chats.

The events are live only. So a chat is read, then followed; and read again after a drop. Every word shown is kept by its
place in the app's own message (``Thread.shown``): reading again adds what is missing and never says a word twice."""
from __future__ import annotations

import asyncio
from contextlib import aclosing, suppress
from dataclasses import dataclass, field
import logging
import secrets
import string
import time
from urllib.parse import quote

from fire_engine import window_mcp
from fire_engine.acp_client import AcpError
from fire_engine.acp_home import over_acp
from saint_elmo_kit.tool_facts import OUTPUT_MAX, WORDS

import chat_forms as forms
from native import INVENTORY_EVENTS, NativeError, NativeHttpError, service_file, shared_service, start_server, stop_server

logger = logging.getLogger(__name__)

SESSION = "/api/session/{sessionID}"
#: What a chat needs of the server, by its own description. One that lacks any of it keeps ACP.
NEEDED = {"/api/event": {"get"}, "/api/session": {"get", "post"}, "/api/session/active": {"get"}, SESSION: {"get", "patch"},
          f"{SESSION}/prompt": {"post"}, f"{SESSION}/command": {"post"}, f"{SESSION}/compact": {"post"},
          f"{SESSION}/interrupt": {"post"}, f"{SESSION}/model": {"post"}, f"{SESSION}/agent": {"post"},
          f"{SESSION}/message": {"get"}, f"{SESSION}/message/{{messageID}}": {"get"}, f"{SESSION}/inbox": {"get"},
          f"{SESSION}/inbox/{{inboxID}}": {"delete", "patch"}, f"{SESSION}/form": {"get"}, f"{SESSION}/form/{{formID}}": {"delete"},
          f"{SESSION}/form/{{formID}}/reply": {"post"}, f"{SESSION}/permission": {"get"},
          f"{SESSION}/permission/{{requestID}}/reply": {"post"}, "/api/model": {"get"}, "/api/model/default": {"get"},
          "/api/agent": {"get"}, "/api/command": {"get"}, "/api/skill": {"get"}, "/api/provider": {"get"}}
WATCH_S = 5.0
PRINTS_S = 0.5
#: Going back to an earlier message: what the app sets aside, and that it goes.
REWIND = {f"{SESSION}/revert/stage": {"post"}, f"{SESSION}/revert/commit": {"post"}}
CATALOG_WAIT_S = 6.0
TRIES = 6
PAGE = 200
#: How long all of one stop may take when the app doesn't answer: what the user does next waits for it.
STOP_S = 30
#: Whose a server's (MCP) question is: OpenCode names the folder it is asked in, and no chat.
ANY_CHAT = "global"
GOAL_CHANGED = "rpc.opencode.goal.changed"
CATALOG_EVENTS = {"model.updated", "agent.updated", "command.updated", "skill.updated", "provider.updated"}
ENDS = {"execution.succeeded": "succeeded", "execution.failed": "failed", "execution.interrupted": "interrupted"}
STOPPED = "OpenCode stopped before it finished this turn."
LETTERS = string.digits + string.ascii_uppercase + string.ascii_lowercase


def new_id():
    """A message id of OpenCode's own form. Naming it here makes a send that got no answer safe to repeat."""
    new_id.last = max(int(time.time() * 1000) * 4096, new_id.last + 1)
    return f"msg_{new_id.last & (1 << 48) - 1:012x}" + "".join(secrets.choice(LETTERS) for _ in range(14))


new_id.last = 0


def offers_chats(routes, needed=NEEDED):
    return all(methods <= routes.get(path, set()) for path, methods in needed.items())


def path_of(sid, *rest):
    return "/".join(["/api/session", quote(sid, safe=""), *(quote(part, safe="") for part in rest)])


@dataclass
class Run:
    """One turn of a chat, as Fire shows it."""
    #: The user's message it answers; None for one the app began by itself, or a command whose message isn't known yet.
    id: str | None
    #: Fire sent it. Not begun: the app has it, or is about to, and hasn't taken it up.
    own: bool = False
    begun: bool = True
    stopping: bool = False
    #: The stop being sent, or the last one.
    stop: object = None
    #: Sends it again, for a server that went away before it took it (None: a "/" command, which has no id of ours).
    send: object = None
    sent: bool = False
    #: The app answered it, or the connection went: only what is read from then on says whether the app has it.
    answered: bool = False
    error: dict | None = None
    over: asyncio.Future = field(default_factory=lambda: asyncio.get_running_loop().create_future())


class Thread:
    """One chat, followed: what happens in it, in order."""

    def __init__(self, client, sid, folder):
        self.client, self.id, self.folder = client, sid, str(folder)
        self.model = self.agent = None
        self.run = None
        #: The run the bridge's next ``session/prompt`` waits for: the app began it, there is nothing to send.
        self.joining = None
        #: What the app has waiting, by its id, in its order; and the page's own ids for what Fire sent there.
        self.waiting = {}
        self.pages = {}
        self.gone = set()  # what left that queue since the page was told
        self.removed = set()  # what the user took out of it: the app's word of that comes later
        #: Messages Fire already shows as the user's: its prompts.
        self.mine = set()
        self.handled = set()
        #: What is shown of each piece of a message: (message, "text" or "reasoning", its number there) -> the words.
        self.shown = {}
        #: The pieces whose every word was heard from their start: the others are read again until they end.
        self.live = set()
        self.tools = {}
        self.printing = {}  # a running command's call -> what reads its output
        self.done = set()
        #: The last message of a finished turn: what comes after it hasn't been shown.
        self.seen = self.last = None
        #: Why what waits is waiting for the user ("cancelled", "failed"); None while the app goes through it.
        self.paused = None
        self.doubted = False
        #: The app is shortening the chat: the id of its message that says so.
        self.shortening = None
        #: A waiting message the user is turning into a steer: the bridge's next ``hand_over`` is that one.
        self.promoting = None
        #: What the user does goes to the app one at a time, in the order they did it: nothing overtakes a stop, or is overtaken.
        self.order = asyncio.Lock()
        #: A "/" command the app hasn't answered: it runs the command's shell lines first, however long. A stop hangs up.
        self.command = None
        #: Done once the app has the message a turn began with, or won't get it: what is sent meanwhile goes after it.
        self.coming = None
        self.window = []
        self.queue = asyncio.Queue()
        #: Events wait here while the chat is being read: what was read goes first.
        self.held = []
        self.first = None
        self.worker = self.reading = None
        self.messages = {}  # one message being read again: its id -> the task
        #: The app's messages in the turn on screen, and in the turns before it: those say nothing new.
        self.current, self.closed = set(), set()
        #: One thing at a time: an event being shown, or words being handed to the app's queue.
        self.lock = asyncio.Lock()

    def heard(self, event):
        self.queue.put_nowait(event) if self.held is None else self.held.append(event)

    def follow(self):
        """From here on what happens is shown: first what was read, then what came meanwhile."""
        if self.worker is None and self.first is not None:
            self.let_go(self.first)
            self.worker = asyncio.create_task(self._work())

    def let_go(self, read):
        held, self.held, self.first = self.held or [], None, None
        for event in ({"type": "fire.read", "data": read}, *held):
            self.queue.put_nowait(event)

    def close(self):
        for task in (self.worker, self.reading, *self.messages.values(), *self.printing.values()):
            if task is not None:
                task.cancel()

    async def _work(self):
        while True:
            event = await self.queue.get()
            async with self.lock:
                try:
                    await self._hear(event["type"].removeprefix("session."), event.get("data") or {}, event)
                except (AcpError, NativeError, KeyError, TypeError, ValueError):
                    logger.exception("OpenCode's %s was unreadable", event.get("type"))

    def read_again(self, *, after=0.0):
        """Read the chat as it is now and show what is missing. What happens meanwhile waits for it."""
        if self.worker is None:
            return  # it is being opened
        if self.reading is not None:
            self.reading.cancel()
        self.reading = asyncio.create_task(self._read_again(after))

    async def _read_again(self, after):
        await asyncio.sleep(after)
        self.held = self.held or []
        answered = self.run if self.run and self.run.answered else None
        try:
            read = {**await self.client.read(self), "answered": answered}
        except NativeError as exc:
            read, silent = None, not isinstance(exc, NativeHttpError)  # the connection went: the chat is read when it is back
        if read is not None:
            return self.let_go(read)
        held, self.held = self.held, None
        for event in held:
            self.queue.put_nowait(event)
        if silent and self.client.connected.is_set():  # it didn't go: the app only didn't answer in time
            self.reading = None
            self.read_again(after=2)

    def read_message(self, message):
        """A message joined midway: its words so far can't be told from the ones that come, so it is read until they end."""
        if message not in self.messages:
            self.messages[message] = asyncio.create_task(self._read_message(message))

    async def _read_message(self, message):
        await asyncio.sleep(0.5)
        self.messages.pop(message, None)
        with suppress(NativeError):
            found = await self.client.server.ask("GET", path_of(self.id, "message", message))
            self.heard({"type": "fire.message", "data": found["data"]})

    # ── what happens in the chat ──

    async def _hear(self, name, data, event):
        message = data.get("assistantMessageID")
        if message in self.closed:
            return  # it waited for a read that had the end of its turn already: all of it is shown
        if name in ("text.started", "reasoning.started"):
            key = (message, name.partition(".")[0], data["ordinal"])
            if key not in self.shown:
                self.live.add(key)
                self.shown[key] = ""
        elif name in ("text.delta", "reasoning.delta"):
            key = (message, name.partition(".")[0], data["ordinal"])
            if key in self.live:
                await self._words(key, data["delta"])
            else:
                self.read_message(message)
        elif name in ("text.ended", "reasoning.ended"):
            key = (message, name.partition(".")[0], data["ordinal"])
            self.live.discard(key)
            await self._bring(key, data["text"])
        elif name == "tool.input.started":
            await self._tool(message, data["id"], data["name"])
        elif name == "tool.called":
            await self._tool(message, data["id"], None, {"status": "running", "input": data["input"]})
        elif name == "tool.progress":  # its server keeps what the command prints while it runs
            shell, key = (data.get("metadata") or {}).get("shellID"), (message, data["id"])
            if shell and key in self.tools and key not in self.printing:
                self.printing[key] = asyncio.create_task(self._prints(data["id"], shell))
        elif name in ("tool.success", "tool.failed"):
            await self._tool(message, data["id"], None, {**data, "status": "completed" if name == "tool.success" else "error"})
        elif name == "step.started":
            if self.run:
                self.run.error = None
            self.last = message
            self.current.add(message)
        elif name == "retry.scheduled":  # it tries its request again: told as its ACP tells it
            told = {"attempt": data.get("attempt"), "error": data.get("error")}
            self.client.update(self.id, "session_info_update", _meta={"opencode/retry": told})
        elif name == "compaction.started":
            self.shortening = data.get("inputID") or str(event.get("id") or "").replace("evt_", "msg_", 1)
        elif name == "compaction.ended":
            await self._shortened(self.shortening or str(event.get("id") or "").replace("evt_", "msg_", 1), data)
            self.shortening = None
        elif name == "step.ended":
            await self._usage(data.get("tokens"))
        elif name == "step.failed":
            if self.run:
                self.run.error = data["error"]
        elif name in ENDS:
            ident = str(event.get("id") or "").replace("evt_", "msg_", 1)
            if ident not in self.handled:
                self.handled.add(ident)
                await self._over(ENDS[name], data.get("error"))
        elif name == "inbox.enqueued":
            await self._enqueued({"id": data["inboxID"], **data["item"]})
        elif name == "inbox.delivered":
            await self._delivered(data["inboxID"])
        elif name == "inbox.cancelled":
            self.waiting.pop(data["inboxID"], None)
            self.gone.add(data["inboxID"])
            if self.run and self.run.id == data["inboxID"] and not self.run.begun:
                if self.run.stopping:
                    self.paused = "cancelled"
                await self._end({"stopReason": "cancelled"})
            self.client.home.queue_shown(self)
        elif name == "inbox.delivery.changed":
            if data["inboxID"] in self.waiting:
                self.waiting[data["inboxID"]]["delivery"] = data["delivery"]
                self.client.home.queue_shown(self)
        elif name in ("model.selected", "agent.selected"):
            self.model, self.agent = data.get("model") or self.model, data.get("agent") or self.agent
            await self.client.tell_settings(self)
        elif name == "renamed":
            self.client.update(self.id, "session_info_update", title=data["title"])
        elif name == GOAL_CHANGED:  # told as its ACP tells it
            self.client.update(self.id, "session_info_update", _meta={"opencode/goal": data["goal"]})
        elif name in ("permission.asked", "form.created"):
            self.client.ask(self, name.partition(".")[0], data)
        elif name == "fire.message":
            await self._assistant(data)
        elif name == "fire.read":
            await self._catch_up(data)

    async def _catch_up(self, read):
        """What was read of the chat, against what is shown: the turns, words and calls that are missing, and no others."""
        self.live.clear()
        self.take_state(read["session"])
        before, self.waiting = self.waiting, {item["id"]: item for item in read["inbox"]}
        self.gone |= before.keys() - self.waiting.keys()
        messages = read["messages"]
        if self.seen and not read.get("known"):
            messages = _split(messages, read["running"])[1]  # rewound in the app: only the turn that runs is new
        for message in messages:
            kind, ident = message["type"], message["id"]
            if kind == "assistant":
                await self._assistant(message)
            elif kind == "compaction":
                if message["status"] == "completed":
                    await self._shortened(ident, message)
            elif ident not in self.handled:
                self.handled.add(ident)
                if kind == "user" or self.run and self.run.id == ident:
                    await self._user({"id": ident, "type": kind, "payload": message, "delivery": (before.get(ident) or {}).get("delivery")})
                elif kind == "idle":
                    await self._over(message["outcome"], message.get("error"))
        await self._still_running(read["running"], read.get("answered"))
        for kind in ("permission", "form"):
            for data in read[kind]:
                self.client.ask(self, kind, data if kind == "permission" else {"form": data})
        self.client.home.queue_shown(self)

    async def _still_running(self, running, answered):
        """A turn on screen that the app isn't running: it ended while this was read, or its server went away. And words
        that wait where nothing runs: the app closed before their turn, and goes on when the user says so."""
        run, doubted, self.doubted = self.run, self.doubted, False
        if running or run is None and (self.paused or not self.waiting):
            return
        if run is None:
            if doubted:
                self.paused = "cancelled"
            else:
                self.doubted = True
                self.read_again(after=0.5)
        elif run.stopping and not run.begun and run is answered:  # else it is still on its way, and may begin
            self.paused = "cancelled"
            await self._end({"stopReason": "cancelled"})
        elif run.send and not run.begun:
            if run is not answered:
                self.read_again(after=0.5)  # it was still on its way when this was read: sent again, it would go twice
            elif run.id in self.waiting:  # the app has it, and its server went away before it began
                self.client.later(self.client.wake(self, run.id))
            else:
                run.send()  # the same message under the same id: the app takes it once
        elif run.begun or run.sent:
            if doubted:
                self.paused = "failed"
                await self._end(AcpError(STOPPED))
            else:
                self.doubted = True
                self.read_again(after=0.5)

    def take_state(self, session):
        self.model, self.agent = session.get("model") or self.model, session.get("agent") or self.agent

    # ── the user's messages: one of Fire's, or one written in the app itself ──

    async def _enqueued(self, item):
        run = self.run
        if item["type"] in ("user", "synthetic") and run and run.own and run.id is None and not run.begun and item["delivery"] == "steer":
            run.id = item["id"]  # a "/" command answers without the id of the message it became, a goal's in OpenCode's own words
            self.mine.add(item["id"])
        self.waiting[item["id"]] = item
        self.client.home.queue_shown(self)

    async def _delivered(self, ident):
        item = self.waiting.pop(ident, None)
        self.gone.add(ident)
        if ident in self.handled:
            return
        self.handled.add(ident)
        if item is None:  # it was handed over before the chat was followed
            try:
                message = (await self.client.server.ask("GET", path_of(self.id, "message", ident)))["data"]
            except NativeHttpError:
                return
            item = {"id": ident, "type": message["type"], "payload": message, "delivery": "steer"}
        if item["type"] == "user" or self.run and self.run.id == ident:
            await self._user(item)

    async def _user(self, item):
        run, ident = self.run, item["id"]
        if run and run.id == ident:
            run.begun = True
        elif run and run.begun and item["delivery"] == "queue":  # the turn before it is over, though the app goes straight on
            await self._end(self._outcome("succeeded", None))
            await self._begin(item)
        elif run:
            if ident not in self.mine:
                self.client.home.words_added(self, item)
        else:
            await self._begin(item)
        self.last = ident
        self.client.home.queue_shown(self)

    # ── a turn ──

    async def _begin(self, item=None):
        self.paused = None
        run = self.run = Run(item["id"] if item else None)
        if self.client.home.turn_began(self, item):
            self.joining = run

    async def _over(self, outcome, error):
        run = self.run
        if run is None:
            self._parked(outcome)
        elif run.begun:
            await self._end(self._outcome(outcome, error))
            self._parked(outcome)
        elif outcome == "failed":  # it never got as far as the message
            await self._end(self._outcome(outcome, error))
            self.client.later(self.client.drop_waiting(self, run.id))
        self.client.home.queue_shown(self)

    def _parked(self, outcome):
        """What waits stays waiting after a stop or an error, until the user goes on."""
        self.paused = {"interrupted": "cancelled", "failed": "failed"}.get(outcome)

    def _outcome(self, outcome, error):
        error = self.run.error or error
        if outcome == "interrupted" or error and error["type"] == "aborted":
            return {"stopReason": "cancelled"}
        if error and error["type"] != "provider.content-filter":
            return AcpError(error.get("message") or "OpenCode didn't finish the turn.", -32000 if error["type"] == "provider.auth" else None)
        return {"stopReason": "end_turn"}

    async def _end(self, result):
        run, self.run = self.run, None
        for (_, ident), tool in self.tools.items():  # an interrupted call says nothing more
            self.client.update(self.id, "tool_call_update", **forms.tool_failed(ident, tool["name"], tool["input"], [], {"message": "Cancelled"}))
        self.tools.clear()
        self.shown.clear()
        self.live.clear()
        self.closed |= self.current
        self.current.clear()
        self.seen = self.last
        if not run.over.done():
            run.over.set_exception(result) if isinstance(result, AcpError) else run.over.set_result(result)
        await self.client.home.turn_over(self)

    # ── the app's own words and calls ──

    async def _assistant(self, message):
        """A whole message as the app holds it now: whatever of it isn't shown yet."""
        if message["id"] in self.closed:
            return
        self.last, counted = message["id"], {}
        self.current.add(message["id"])
        for part in message["content"]:
            if part["type"] == "tool":
                if (message["id"], part["id"]) not in self.done:
                    await self._tool(message["id"], part["id"], part["name"])
                    if part["state"]["status"] != "streaming":
                        await self._tool(message["id"], part["id"], None, part["state"])
                continue
            key = (message["id"], part["type"], counted.setdefault(part["type"], 0))
            counted[part["type"]] += 1
            if key not in self.live:
                if not part["text"] and key not in self.shown and not message.get("finish"):  # its words come after later ones
                    await self._running()
                    self.client.say(self.id, *key, "")
                self.shown.setdefault(key, "")
                await self._bring(key, part["text"])
        if self.run:
            self.run.error = message.get("error")
            await self._usage(message.get("tokens"))

    async def _bring(self, key, text):
        """All the words of a piece: the ones not shown yet follow those that are."""
        shown = self.shown.get(key, "")
        if len(text) > len(shown) and text.startswith(shown):
            await self._words(key, text[len(shown):])

    async def _words(self, key, words):
        if not words:
            return
        await self._running()
        self.shown[key] = self.shown.get(key, "") + words
        message, kind, number = key
        self.client.say(self.id, message, kind, number, words)

    async def _tool(self, message, ident, name, state=None):
        key = (message, ident)
        if key in self.done:
            return
        if key not in self.tools:
            if name is None:  # its start was missed: the message says what it is
                return self.read_message(message)
            await self._running()
            tool = self.tools[key] = {"name": name, "input": {}}
            self.client.update(self.id, "tool_call", **forms.tool_call(ident, tool["name"]))
        if state is None:
            return
        tool = self.tools[key]
        tool["input"] = state.get("input") or tool["input"]
        if state["status"] == "running":
            started = forms.tool_call(ident, tool["name"], tool["input"])
            self.client.update(self.id, "tool_call_update", **{**started, "status": "in_progress"})
        else:
            self.done.add(key)
            del self.tools[key]
            if key in self.printing:
                self.printing.pop(key).cancel()
            self.client.update(self.id, "tool_call_update", **forms.tool_over(ident, tool["name"], tool["input"], state))

    async def _prints(self, ident, shell):
        """What a running command printed so far, read from the app's server until its call is over."""
        printed, cursor = "", 0
        with suppress(NativeError, KeyError, TypeError):  # the shell is gone: the call's end says what it printed
            while True:
                page = (await self.client.server.ask("GET", f"/api/shell/{quote(shell, safe='')}/output", cursor=cursor,
                                                     **{"location[directory]": self.folder}))["data"]
                if page["output"]:
                    printed = (printed + page["output"])[-OUTPUT_MAX:]
                    self.client.update(self.id, "tool_call_update", toolCallId=ident, status="in_progress",
                                       content=forms.tool_blocks([{"type": "text", "text": printed}]))
                cursor = page["cursor"]
                await asyncio.sleep(0 if cursor < page["size"] else PRINTS_S)

    async def _shortened(self, ident, compaction):
        if (key := ("compaction", ident)) not in self.handled and ident not in self.closed:
            self.handled.add(key)
            await self._running()
            self.client.home.shortened(self, compaction)

    async def _running(self):
        """The app says something: with no turn on screen it went on by itself (a sub-agent brought its result)."""
        if self.run is None:
            await self._begin()

    async def _usage(self, tokens):
        if tokens and self.run:
            await self.client.tell_usage(self, tokens)


class ServerClient:
    steers = True

    def __init__(self, program):
        self.program, self.home = program, None
        self.on_update = lambda params: None
        self.on_permission = self.on_question = None
        self.capabilities = {"loadSession": True, "promptCapabilities": {"image": True, "embeddedContext": True}}
        #: Fire's private server (also the lists'), its process, and the one the chats are on: that, or the user's own.
        self.own = self.process = self.server = None
        #: This version goes back to an earlier message.
        self.rewinds = False
        self.connected = asyncio.Event()
        #: Ends when no server can be had any more: the bridge ends with it, and the supervisor starts it again.
        self.reader = self.watcher = self.stream = None
        self.refused = None
        self.threads = {}
        self.parents, self.titles = {}, {}
        self.busy = set()  # the chats that run now, the sub-agents' own included
        self.catalogs, self.windows = {}, {}
        #: Approvals and questions on screen: (chat, their id) -> (kind, the app's request); and the ids answered.
        self.asks, self.settled = {}, set()
        self.tasks = set()
        self.refreshing = None
        self.calls = {"session/new": self._new, "session/load": self._load, "session/prompt": self._prompt,
                      "session/set_config_option": self._set}

    async def start(self):
        """Raises NativeError when the installed OpenCode's server doesn't carry a chat."""
        try:
            self.own, self.process = await start_server(self.program)
            routes = await self.own.routes()
            if not offers_chats(routes):
                raise NativeError("This OpenCode's server doesn't offer everything a chat needs.")
            self.rewinds = offers_chats(routes, REWIND)
            self.server = await self._service() or self.own
            self.reader = asyncio.create_task(self._keep())
            await asyncio.wait_for(self.connected.wait(), 8)
            self.watcher = asyncio.create_task(self._watch())
        except BaseException:
            await self.close()
            raise

    # ── the server the chats are on ──

    async def _service(self):
        """The background service the user's own OpenCode windows share, when it runs and carries a chat."""
        try:
            note = await asyncio.to_thread(service_file().read_text, "utf-8")
        except (OSError, ValueError):
            return None
        if note == self.refused or (service := await shared_service()) is None:
            return None
        try:
            if offers_chats(await service.routes()):
                return service
            self.refused = note
        except NativeError:
            pass
        return None

    async def _keep(self):
        """Listen, and come back after a drop. Whatever happened meanwhile is read from the chats themselves."""
        failed = 0
        while failed < TRIES:
            self.stream = asyncio.create_task(self._listen())
            await asyncio.wait({self.stream})
            failed = 0 if self.connected.is_set() else failed + 1
            self.connected.clear()
            await asyncio.sleep(min(failed, 4) * 0.5)
            service = await self._service()
            if service is None and self.server is not self.own and failed < TRIES - 2:
                continue  # the user's service may only be slow to answer: what runs there runs on
            self.server = service or self.own
            if self.server is self.own and self.process.returncode is not None:
                with suppress(NativeError, OSError, TimeoutError, ValueError):
                    self.own, self.process = await start_server(self.program)
                    self.server = self.own
        for thread in self.threads.values():
            if thread.run and not thread.run.over.done():
                thread.run.over.set_exception(AcpError(STOPPED))

    async def _listen(self):
        with suppress(NativeError):
            async with aclosing(self.server.events()) as stream:
                async for event in stream:
                    if event is None:
                        self.windows.clear()
                        self.catalogs.clear()
                        self.connected.set()
                        for thread in self.threads.values():
                            thread.read_again()
                            self.later(self.tell_goal(thread))
                        if self.home:
                            self.home.lists_changed()
                    else:
                        self._heard(event)

    async def _watch(self):
        """The user's own OpenCode starts later: the chats move to its service, between turns."""
        while True:
            await asyncio.sleep(WATCH_S)
            if self.server is self.own:
                if not any(thread.run for thread in self.threads.values()) and await self._service():
                    self.stream.cancel()
            elif self.process.returncode is not None:  # the lists' server
                with suppress(NativeError, OSError, TimeoutError, ValueError):
                    self.own, self.process = await start_server(self.program)

    async def close(self):
        """Nothing of Fire's stays running: its own server ends, and a turn it started on the user's is stopped there."""
        tasks = [task for task in (self.watcher, self.reader, self.stream, self.refreshing, *self.tasks) if task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        ours = [thread for thread in self.threads.values() if thread.run and thread.run.own] if self.server is not self.own else []
        for thread in self.threads.values():
            thread.close()
        with suppress(TimeoutError):
            await asyncio.wait_for(asyncio.gather(*(self._interrupt(thread, thread.run) for thread in ours), return_exceptions=True), 3)
        if self.process is not None:
            await stop_server(self.process)

    async def startup_error(self):
        return ""

    def later(self, work):
        task = asyncio.create_task(work)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        return task

    # ── what the server says ──

    def _heard(self, event):
        kind, data = event["type"], event.get("data") or {}
        sid = data.get("sessionID") or (data.get("form") or {}).get("sessionID")
        thread = self.threads.get(sid)
        if kind == "session.execution.started":
            self.busy.add(sid)
        elif kind.removeprefix("session.") in ENDS:
            self.busy.discard(sid)
        if kind == "session.created" and data.get("parentID"):
            self.knows_child(sid, data["parentID"], data.get("title"))
        elif kind in ("permission.replied", "form.replied", "form.cancelled"):
            self._answered(data.get("requestID") or data.get("id"), data.get("reply") or data.get("answer"))
        elif kind in CATALOG_EVENTS and (self.refreshing is None or self.refreshing.done()):
            self.refreshing = asyncio.create_task(self._refresh())
        if thread is not None:
            thread.heard(event)
        elif kind == "session.execution.started" and self.home:
            self.home.runs(sid)
        if kind == "form.created" and sid == ANY_CHAT:
            for thread in self.threads.values():
                if thread.folder == (event.get("location") or {}).get("directory"):
                    thread.heard(event)
        if kind in ("permission.asked", "form.created"):  # a sub-agent asks: the chat that waits for it shows it too
            while (sid := self.parents.get(sid)) is not None:
                if sid in self.threads:
                    self.threads[sid].heard(event)
        if kind in INVENTORY_EVENTS and self.home:
            self.home.lists_changed()

    def knows_child(self, sid, parent, title):
        self.parents[sid], self.titles[sid] = parent, title

    def update(self, sid, name, /, **said):
        self.on_update({"sessionId": sid, "update": {"sessionUpdate": name, **said}})

    def say(self, sid, message, kind, number, words, **more):
        self.update(sid, "agent_message_chunk" if kind == "text" else "agent_thought_chunk", content={"type": "text", "text": words},
                    messageId=f"{message}:{kind}:{number}", **more)

    async def read(self, thread):
        """The chat as the server has it now: what came after the last finished turn shown, or all of it."""
        def ask(*rest):
            return self.server.ask("GET", path_of(thread.id, *rest))
        running = thread.id in await self.running()
        # what it asks comes before the messages: they have the call it is about by then, with its command
        permission, form, asked = await asyncio.gather(ask("permission"), ask("form"), self._servers_forms(thread))
        session, inbox, (messages, known) = await asyncio.gather(ask(), ask("inbox"), self._messages(thread.id, thread.seen))
        if not running and messages and messages[-1]["type"] != "idle":  # a turn may have begun between the two answers
            running = thread.id in await self.running()
        return {"running": running, "session": session["data"], "inbox": inbox["data"], "permission": permission["data"],
                "form": [*form["data"], *asked], "messages": messages, "known": known}

    async def tell_goal(self, thread):
        """The chat's goal as it is now, told as its ACP tells it; nothing for a version that keeps none."""
        with suppress(NativeError):
            said = await self.server.ask("POST", "/api/rpc/opencode.goal/get", {"input": {"sessionID": thread.id}}, **{"location[directory]": thread.folder})
            self.update(thread.id, "session_info_update", _meta={"opencode/goal": said["output"]})

    async def change_goal(self, thread, word):
        """Its own command, taken in the middle of a turn too: it does what it says, and begins the turns it needs itself."""
        await self.server.ask("POST", path_of(thread.id, "command"), {"name": "goal", "text": word, "files": [], "delivery": "steer"})

    async def _servers_forms(self, thread):
        """What the connected servers (MCP) ask in the chat's folder."""
        try:
            forms_there = (await self.server.ask("GET", "/api/form", **{"location[directory]": thread.folder}))["data"]
        except NativeError:
            return []
        return [form for form in forms_there if form["sessionID"] == ANY_CHAT]

    async def _messages(self, sid, since):
        """Its messages, oldest first: those after ``since``, and whether that one is still there; else all."""
        found, query = [], {"order": "desc"}
        while True:
            page = await self.server.ask("GET", path_of(sid, "message"), limit=PAGE, **query)
            for message in page["data"]:
                if message["id"] == since:
                    return found[::-1], True
                found.append(message)
            if not (cursor := (page.get("cursor") or {}).get("next")):
                return found[::-1], False
            query = {"cursor": cursor}

    # ── what the bridge asks ──

    async def call(self, method, params, *, timeout=None):
        if method not in self.calls:
            raise AcpError(f"OpenCode's server has no {method}.")
        try:
            return await self.calls[method](params)
        except NativeHttpError as exc:
            raise AcpError(exc.said or str(exc)) from exc
        except NativeError as exc:
            raise AcpError("OpenCode's server didn't answer.") from exc

    async def send(self, *, method, params):
        thread = self.threads.get(params["sessionId"])
        if method == "session/cancel" and thread and (run := thread.run):
            run.stopping = True
            if thread.command:
                thread.command.cancel()
            if run.stop is None or run.stop.done():  # else it is on its way already
                run.stop = self.later(self._interrupt(thread, run))
                self.later(self._stop(thread, run))

    async def _new(self, params):
        made = (await self.server.ask("POST", "/api/session", {"location": {"directory": params["cwd"]}}))["data"]
        thread = self.threads[made["id"]] = Thread(self, made["id"], params["cwd"])
        thread.window = params.get("mcpServers") or []
        thread.take_state(made)
        thread.first = {"running": False, "session": made, "inbox": [], "permission": [], "form": [], "messages": []}
        self.later(self._give_window(thread))
        return await self._ready(thread)

    async def _load(self, params):
        sid = params["sessionId"]
        self.forget(sid)
        thread = self.threads[sid] = Thread(self, sid, params["cwd"])
        try:
            thread.window, thread.seen = params.get("mcpServers") or [], self.home.seen(sid)
            thread.first = read = await self.read(thread)
            thread.folder = read["session"]["location"]["directory"]
            thread.take_state(read["session"])
            if not read["known"]:
                old, read["messages"] = _split(read["messages"], read["running"])
                self._replay(thread, old)
                if tokens := next((message["tokens"] for message in reversed(old) if message["type"] == "assistant" and message.get("tokens")), None):
                    await self.tell_usage(thread, tokens)
                shown = {message["id"] for message in old}
                thread.closed |= shown  # what was heard of them while they were read says nothing new
                thread.handled |= shown
                thread.seen = old[-1]["id"] if old else None
            thread.last = thread.seen
            self.later(self.tell_goal(thread))
            return await self._ready(thread)
        except BaseException:
            self.forget(sid)
            raise

    async def _ready(self, thread):
        catalog = await self.catalog(thread.folder)
        self.home.settings_are(thread, catalog)
        self.update(thread.id, "available_commands_update", availableCommands=catalog.slash())
        return {"sessionId": thread.id, "configOptions": catalog.options(thread.model, thread.agent)}

    def forget(self, sid):
        if thread := self.threads.pop(sid, None):
            thread.close()

    def _replay(self, thread, messages):
        """An old chat, told the way ACP tells it, with a turn of its own for what the app did by itself."""
        opened = False
        for message in messages:
            kind, ident, times = message["type"], message["id"], message.get("time") or {}
            said = {"_meta": {"saidAt": times.get("completed") or times.get("created")}}
            if kind == "user":
                opened = True
                words, seen = forms.said_with(message)
                for content in ({"type": "text", "text": words}, *seen):
                    self.update(thread.id, "user_message_chunk", messageId=ident, content=content, **said)
            elif kind == "idle":
                opened = False
            elif kind == "compaction" and message["status"] == "completed":
                if not opened:
                    opened = True
                    self.home.replayed_continuation(thread, message)
                self.home.shortened(thread, message)
            elif kind == "assistant" and message["content"]:
                if not opened:
                    opened = True
                    self.home.replayed_continuation(thread, message)
                counted = {}
                for part in message["content"]:
                    if part["type"] == "tool":
                        given = part["state"].get("input")
                        given = given if isinstance(given, dict) else {}
                        self.update(thread.id, "tool_call", **forms.tool_call(part["id"], part["name"], given), **said)
                        if part["state"]["status"] in ("completed", "error"):
                            over = forms.tool_over(part["id"], part["name"], given, part["state"])
                            self.update(thread.id, "tool_call_update", **{**over, "_meta": {**over.get("_meta", {}), **said["_meta"]}})
                    elif part["text"]:
                        self.say(thread.id, ident, part["type"], counted.get(part["type"], 0), part["text"], **said)
                    counted[part["type"]] = counted.get(part["type"], 0) + 1

    async def _prompt(self, params):
        thread = self.threads[params["sessionId"]]
        if run := thread.joining:
            thread.joining = None
            return await run.over
        ident, paused = new_id(), thread.paused
        thread.mine.add(ident)
        if (run := thread.run) is None:  # else the app's own words came first, and these go into that turn
            run = thread.run = Run(ident, own=True, begun=False, stopping=self.home.stopped(thread))
            thread.paused = None
        words, files = await asyncio.to_thread(forms.words_and_files, params["prompt"])
        catalog = await self.catalog(thread.folder)
        name, rest = forms.slash(words) or (None, "")
        await self._give_window(thread)
        if run.stopping:
            return self._never_began(thread)
        if name == forms.COMPACT:
            sending = ("compact", {"id": ident})
        elif name in {command["name"] for command in catalog.commands}:
            sending = ("command", {"name": name, "text": rest, "files": files, "delivery": "steer"})
            if run.id == ident:
                run.id = None
        else:
            skills = [{"id": name}] if name in {skill["id"] for skill in catalog.skills} else []
            sending = ("prompt", {"id": ident, "text": words, "files": files, "delivery": "steer", **({"skills": skills} if skills else {})})
        if sending[0] != "command" and run.id == ident:
            run.send = lambda: self.later(self._post(thread, run, *sending))
        if (refused := await self._post(thread, run, *sending)) is not None:
            if thread.run is run:
                thread.run, thread.paused = None, paused
            raise refused
        if run.stopping and not run.sent and not run.id:  # a "/" command it hung up on
            return self._never_began(thread)
        self.home.first_is_there(thread)
        if name == "goal" and rest.strip().lower() in ("pause", "clear") and thread.run is run and not run.begun:
            thread.run, thread.paused = None, paused  # done, with no turn of the app's
            return {"stopReason": "end_turn"}
        return await run.over

    @staticmethod
    def _never_began(thread):
        thread.run, thread.paused = None, "cancelled"
        return {"stopReason": "cancelled"}

    async def _post(self, thread, run, way, body):
        """Hand a prompt over. With the server gone meanwhile it goes again once the chat is read (``Run.send``)."""
        run.answered = False
        try:
            if way == "command":
                run.sent = await self._command(thread, run, body)
            else:
                await self._change(thread, "POST", path_of(thread.id, way), body)
                run.sent = True
        except NativeHttpError as exc:
            return AcpError(exc.said or str(exc))
        except NativeError:
            if run.send is None:
                return AcpError("OpenCode's server didn't answer.")
            thread.read_again()  # that says whether the app has it
        finally:
            run.answered = True
        return None

    async def _command(self, thread, run, body):
        """The app answers a "/" command after its shell lines, and nothing else can stop those: False, the user did."""
        async with thread.order:
            pass
        if run.stopping:
            return False
        thread.command = asked = asyncio.ensure_future(self.server.ask("POST", path_of(thread.id, "command"), body, timeout=None))
        try:
            await asyncio.wait({asked})
            if not asked.cancelled():
                asked.result()
                return True
            await asyncio.wait({run.stop})  # its turn may have begun just before
            return False
        finally:
            asked.cancel()
            thread.command = None

    async def _stop(self, thread, run):
        await asyncio.wait({run.stop})
        await asyncio.sleep(2)
        if thread.run is run:
            thread.read_again()

    async def _change(self, thread, method, path, body=None):
        async with thread.order:
            await self.server.ask(method, path, body)

    async def _interrupt(self, thread, run):
        async with thread.order:
            with suppress(TimeoutError, NativeError):
                async with asyncio.timeout(STOP_S):
                    if not run.begun and run.id:
                        with suppress(NativeError):  # or what waits would begin in its place
                            await self.server.ask("POST", path_of(thread.id, "interrupt"))
                        with suppress(NativeError):  # begun already, or the answer was lost: the last one stops it
                            await self.server.ask("DELETE", path_of(thread.id, "inbox", run.id))
                    await self.server.ask("POST", path_of(thread.id, "interrupt"))

    async def rewind(self, sid, ident):
        """Back to before the user's message ``ident``, for good, as the app's own "undo messages only" does it: the files stay."""
        thread = self.threads[sid]
        try:
            await self._change(thread, "POST", path_of(sid, "revert", "stage"), {"messageID": ident, "files": False})
            await self._change(thread, "POST", path_of(sid, "revert", "commit"))
        except NativeHttpError as exc:
            raise AcpError(exc.said or str(exc)) from exc
        except NativeError as exc:
            raise AcpError("OpenCode's server didn't answer.") from exc

    async def promote(self, thread, ident):
        """A waiting message goes into the running turn."""
        try:
            await self._change(thread, "PATCH", path_of(thread.id, "inbox", ident), {"delivery": "steer"})
        except NativeHttpError as exc:
            if exc.status not in (404, 409):  # taken up already: it is where it was meant to go
                raise

    async def send_words(self, thread, blocks, delivery, page, ident=None):
        """Words for a chat that is running: into its turn, or into the app's queue (``page``: the page's id for them;
        ``ident``: the id they were sent under before, when it isn't sure they arrived)."""
        words, files = await asyncio.to_thread(forms.words_and_files, blocks)
        ident = ident or new_id()
        thread.pages[ident] = page
        try:
            async with thread.order:
                await self.server.ask("POST", path_of(thread.id, "prompt"), {
                    "id": ident, "text": words, "files": files, "delivery": delivery,
                    # words that reach a chat the user has just stopped wait there, and don't wake it
                    **({"resume": False} if thread.paused or thread.run and thread.run.stopping else {})})
        except NativeHttpError:
            thread.pages.pop(ident, None)
            raise

    async def drop_waiting(self, thread, ident):
        await self._change(thread, "DELETE", path_of(thread.id, "inbox", ident))

    async def go_on(self, thread, ident=None):
        """A chat whose queue waits for the user: its first message (or ``ident``) wakes it, and the app goes through the
        rest. Becoming a steer is what wakes it, so one that was a steer already is queued first."""
        async with thread.order:
            ident = ident or next((i for i, item in thread.waiting.items() if item["type"] == "user" and i not in thread.removed), None)
            if ident is None:
                return
            if (thread.waiting.get(ident) or {}).get("delivery") == "steer":
                await self.server.ask("PATCH", path_of(thread.id, "inbox", ident), {"delivery": "queue"})
            await self.server.ask("PATCH", path_of(thread.id, "inbox", ident), {"delivery": "steer"})

    async def wake(self, thread, ident):
        with suppress(NativeError):  # begun meanwhile, or the server is gone again: the chat is read again then
            await self.go_on(thread, ident)

    async def running(self):
        self.busy = set((await self.server.ask("GET", "/api/session/active"))["data"])
        return set(self.busy)

    # ── what a folder offers: models, agents, "/" commands ──

    async def catalog(self, folder):
        if folder in self.catalogs:
            return self.catalogs[folder]
        until = time.monotonic() + CATALOG_WAIT_S
        while True:  # a server that just started lists nothing yet
            answers = await asyncio.gather(*(self.server.ask("GET", f"/api/{name}", **{"location[directory]": folder})
                                             for name in ("model", "model/default", "agent", "command", "skill", "provider")))
            found = forms.Catalog(*(answer["data"] for answer in answers))
            if found.ready:
                self.catalogs[folder] = found
            if found.ready or time.monotonic() > until:
                return found
            await asyncio.sleep(0.3)

    async def _refresh(self):
        await asyncio.sleep(1)  # they come in bunches
        self.catalogs.clear()
        with suppress(NativeError):
            for thread in list(self.threads.values()):
                if thread.worker is not None:
                    await self.tell_settings(thread)
                    self.update(thread.id, "available_commands_update", availableCommands=(await self.catalog(thread.folder)).slash())

    async def tell_settings(self, thread):
        self.home.settings_are(thread, await self.catalog(thread.folder))

    async def tell_usage(self, thread, tokens):
        """How full the context is: the last step's tokens of the model's own limit, as its ACP counts it. Both versions
        have these numbers; only the newer one has a route for them."""
        used = tokens["input"] + tokens["output"] + tokens["reasoning"] + tokens["cache"]["read"] + tokens["cache"]["write"]
        if used and (size := (await self.catalog(thread.folder)).limit(thread.model)):
            self.update(thread.id, "usage_update", used=used, size=size)

    async def _set(self, params):
        thread, value = self.threads[params["sessionId"]], params["value"]
        catalog = await self.catalog(thread.folder)
        if params["configId"] == "mode":
            await self.server.ask("POST", path_of(thread.id, "agent"), {"agent": value})
            thread.agent = value
        else:
            try:
                model = (catalog.pick_model(value, thread.model) if params["configId"] == "model"
                         else {**catalog.chosen(thread.model), "variant": value})
            except ValueError as exc:
                raise AcpError(str(exc)) from exc
            await self.server.ask("POST", path_of(thread.id, "model"), {"model": model})
            thread.model = model
        return {"configOptions": catalog.options(thread.model, thread.agent)}

    async def _give_window(self, thread):
        """Fire's window tools for the chat, as over ACP. Only on Fire's own server: the user's has them from the settings
        (``fire_engine/window_tools.py``), and what it runs is theirs. OpenCode keeps them by folder, for every chat in it:
        so they name the app, and each call its own chat (``window_mcp.CALL_CHAT``)."""
        if self.server is not self.own or not thread.window or thread.folder in self.windows:
            return
        self.windows[thread.folder] = thread.window
        for server in thread.window:
            environment = {entry["name"]: entry["value"] for entry in server["env"]}
            if chat := environment.pop(window_mcp.CHAT_ENV, None):
                environment[window_mcp.APP_ENV] = chat.partition("~")[0]
            config = {"type": "local", "command": [server["command"], *server["args"]], "environment": environment}
            try:
                await self.own.ask("PUT", f"/api/experimental/mcp/{quote(server['name'], safe='')}", {"config": config},
                                   **{"location[directory]": thread.folder})
            except NativeError as exc:
                logger.warning("OpenCode didn't take Fire's window tools: %s", exc)

    # ── approvals and questions: the user's alone, in every chat that shows them, and still there for who comes later ──

    def ask(self, thread, kind, data):
        data = data["form"] if kind == "form" else data
        key = (thread.id, data["id"])
        helper = self._by_helper(thread, data)
        if key in self.asks or data["id"] in self.settled or thread.run is None and not helper:
            return
        named = f"{self.titles.get(data['sessionID']) or 'Sub-agent'}: " if helper and data["sessionID"] != ANY_CHAT else ""
        self.asks[key] = (kind, data)
        task = self.later((self._permission if kind == "permission" else self._question)(thread, data, named, helper))
        task.add_done_callback(lambda _: self.asks.pop(key, None))

    def _by_helper(self, thread, data):
        """Whether a sub-agent of this chat asks. A server's question names no chat: it can be one's that works for this one."""
        def works_here(sid):
            while (sid := self.parents.get(sid)) is not None:
                if sid == thread.id:
                    return True
            return False
        return any(map(works_here, self.busy)) if data["sessionID"] == ANY_CHAT else data["sessionID"] != thread.id

    async def _shown(self, thread, data, helper, ask, given):
        """The user's answer in this chat. A sub-agent goes on asking when the chat's turn is over: it is asked again there.
        None: the user stopped it."""
        while not given(answer := await ask()) and helper and data["id"] not in self.settled and \
                self.threads.get(thread.id) is thread and not self.home.stopped(thread):
            await self.home.turn_over(thread)
            await asyncio.sleep(0.2)  # a chat that can't show it now isn't asked in a circle
        return answer

    async def _permission(self, thread, data, named, helper):
        call = (data.get("source") or {}).get("id")
        tool = next((tool for (_, ident), tool in thread.tools.items() if ident == call), None) if not named else None
        request = forms.approval(data, tool, thread.folder)
        if named:
            request["toolCall"].update(title=named + request["toolCall"]["title"], toolCallId=forms.child_call(data))
        outcome = await self._shown(thread, data, helper, lambda: self.on_permission({"sessionId": thread.id, "fireHelper": helper, **request}),
                                    lambda answer: answer["outcome"].get("optionId"))
        outcome = outcome["outcome"]
        answer, words = outcome.get("optionId"), (outcome.get("_meta") or {}).get(WORDS)
        if answer is None and named and self.home.stopped(thread):
            answer = "reject"  # the user stopped the chat with a sub-agent's request on it
        if answer is not None and data["id"] not in self.settled:  # no answer: it goes on waiting for the user
            await self._reply(data, "POST", path_of(data["sessionID"], "permission", data["id"], "reply"),
                              {"decision": answer, **({"message": forms.SAID_NO + words} if words else {})})

    async def _question(self, thread, data, named, helper):
        asked = forms.server_question(data) or {"requestedSchema": forms.form_schema(data), "message": data["title"]}
        answer = (asked.get("url") or asked["requestedSchema"]) and await self._shown(
            thread, data, helper, lambda: self.on_question("elicitation/create", {
                "mode": "form", "sessionId": thread.id, **asked, "message": named + asked["message"], "fireId": data["id"], "fireHelper": helper}),
            lambda answer: not answer or answer["action"] != "cancel" or self.home.asks_in(thread))
        path = path_of(data["sessionID"], "form", data["id"])
        place = {"location[directory]": thread.folder} if data["sessionID"] == ANY_CHAT else {}
        if data["id"] in self.settled:
            return
        if not answer:
            logger.warning("a question of OpenCode's can't be shown: %s", (data.get("metadata") or {}).get("kind"))
            if self.server is self.own:  # nobody else can show it either: the agent is told, as over ACP
                question = (data.get("metadata") or {}).get("kind") == "question"
                await self._reply(data, "DELETE", path, **place, **({"message": forms.UNSHOWN} if question else {}))
        elif answer["action"] == "accept":
            given = {asked["elicitationId"]: True} if asked.get("url") else forms.form_answer(data, answer["content"])
            await self._reply(data, "POST", f"{path}/reply", {"answer": given}, **place)
        elif answer["action"] == "decline" or self.home.asks_in(thread) or helper and self.home.stopped(thread):
            await self._reply(data, "DELETE", path, **place)  # the user put it away; a turn that ends leaves it as it is

    async def _reply(self, data, method, path, body=None, **query):
        self.settled.add(data["id"])
        try:
            await self.server.ask(method, path, body, **query)
        except NativeHttpError as exc:
            if exc.status not in (404, 409):  # those: answered elsewhere just before
                logger.warning("OpenCode refused the user's answer: %s", exc.said or exc)
        except NativeError:
            self.settled.discard(data["id"])  # it is asked again when the server is back

    def _answered(self, ident, answer):
        """Answered or withdrawn, here or in the app itself: every chat that shows it says so."""
        self.settled.add(ident)
        for (sid, asked), (kind, data) in list(self.asks.items()):
            if asked == ident and sid in self.threads:
                self.home.ask_settled(self.threads[sid], kind, data, answer)


def _split(messages, running):
    """A chat being read: its finished turns, and the one still running."""
    if not running:
        return messages, []
    start = next((i + 1 for i in range(len(messages) - 1, -1, -1) if messages[i]["type"] == "idle"), 0)
    start = next((i for i in range(len(messages) - 1, start - 1, -1) if messages[i]["type"] == "user"), start)
    return messages[:start], messages[start:]


async def connect(program, **which):
    """OpenCode's own server for Fire's chats, or its ACP: a version whose server lacks something a chat needs keeps that."""
    client = ServerClient(program)
    try:
        await client.start()
    except (NativeError, OSError, TimeoutError, ValueError, KeyError, TypeError) as exc:
        logger.info("OpenCode's chats go over ACP: %s", exc or type(exc).__name__)
        return await over_acp(program, **which)
    return client
