"""Project one Nod server into Fire through the shared AHP host kit."""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
from pathlib import Path
import re
import signal
import sys
from time import monotonic
from urllib.parse import quote
from uuid import UUID, uuid4, uuid5

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from connections.nod.files import Files
from connections.nod.models import Models
from connections.nod.native import NodClient, NodError, uuid_text
from connections.nod.projection import inventory_rows, mirror
from connections.nod.questions import answer_body
from connections.nod.scheduled import ScheduleCommands
from connections.nod.settings import SettingsCommands
from connections.nod.steps import command_output, read_steps
from connections.nod.usage import plan_limits
from fire_engine import connection_features
from saint_elmo_kit import registry, usage as shape
from saint_elmo_kit.kit_platform import unix_sockets
from saint_elmo_kit.host import Host, INVALID_PARAMS, ROOT, RpcError

VERSION = "0.11.4"
ACTIVE = {"queued", "running"}
CHAT_OPENINGS = {
    "schedule": "Help me create a schedule. Ask me one question at a time to work out what to do and when.",
    "rules": "Show my rules",
}
#: What Nod's message box takes beside words (docs, use/chat.md: "Start a fresh chat").
COMMANDS = [{"name": "clear", "description": "Start fresh chat context"}]
#: How far back the chat goes, in Nod's pages of 60 messages.
OLDER_PAGES = 50
#: Nod's list of models and its choice are read again this often while its chat changes.
MODELS_AGE_S = 30
#: How many turns are asked for their steps at once.
STEPS_AT_ONCE = 6
logger = logging.getLogger(__name__)


def profile():
    return {
        "profile": "saint-elmo/1.0",
        "home": {"id": "nod", "name": "Nod", "agent": "nod", "version": VERSION},
        **connection_features.offers(connection_features.load(Path(__file__).with_name("features.json"))),
        "windowTools": ("Nod takes tools only from a server with an address, and Fire's window tool is a program the "
                        "app starts, so it can't reach Fire's window."),
        "dialect": {"otherWriters": "unknown"},
        "world": 1,
        "toolDetails": 1,
        "sections": json.loads(Path(__file__).with_name("sections.json").read_text(encoding="utf-8")),
    }


class NodBridge:
    def __init__(self, host, native, instance, store=None):
        self.host = host
        self.native = native
        self.instance = instance
        self.state = {}
        self.drafts = {}  # (turn, stream) -> (when its first words came, its words so far)
        self.older = {}  # the messages before those of Nod's newest page, by their id
        self.older_turns = {}
        self.read_back = False
        self.steps = {}  # turn -> what Nod did in it
        self.steps_done = set()
        self.made = {}  # finished turns as the chat shows them
        self.files = Files(native, store or Path(os.environ.get("SAINT_ELMO_HOMES") or ".").parent / "attachments" / "nod")
        self.models = Models(native)
        self.models_for, self.models_at = None, 0.0
        self.thread = self.session = self.channel = None
        self.lock = asyncio.Lock()
        self.host.states[ROOT]["agents"] = [self._agent()]
        self.host.on_dispatch = self.dispatch
        self.host.requests["x-saint-elmo/world"] = self.inventory
        self.host.requests["x-saint-elmo/ask"] = self.ask
        self.host.requests["x-saint-elmo/toolDetail"] = self.tool_detail
        self.host.requests["x-saint-elmo/composerPrompts"] = self.commands
        self.host.requests.update(self.files.requests())
        self.host.reader = lambda channel: self.read_older if channel == self.channel and not self.read_back else None
        self.host.requests["x-saint-elmo/accountUsage"] = self.account_usage
        self.host.requests["x-saint-elmo/schedule"] = ScheduleCommands(native).handle
        self.host.requests["x-saint-elmo/settings"] = SettingsCommands(native).handle

    def _agent(self):
        """Nod among the apps, with the models it lists. The choice is Nod's own, for all its work: Fire pins none over it."""
        picked = self.models.choice()
        return {"provider": "nod", "displayName": "Nod", "description": "Nod assistant", "models": self.models.listed(),
                "_meta": {"saint-elmo/defaultHeldBy": "app", **({"saint-elmo/defaultModel": picked[0]} if picked else {})}}

    async def commands(self, _connection, params):
        if params.get("operation") != "list" or params.get("arguments") != {} or params.get("target") != f"nod~{self.thread}":
            raise RpcError(INVALID_PARAMS, "Choose Nod’s chat to list its commands.", {"status": 404})
        return {"commands": COMMANDS}

    async def tool_detail(self, _connection, params):
        """What a row of the chat opens to: a command's output, asked for now, or what the row itself holds."""
        ident = params.get("toolCallId")
        state = self.host.states.get(self.channel) or {}
        call = next((part["toolCall"] for turn in (*(state.get("turns") or []), state.get("activeTurn") or {})
                     for part in turn.get("responseParts") or []
                     if part.get("kind") == "toolCall" and part["toolCall"]["toolCallId"] == ident), None)
        if call is None:
            raise RpcError(INVALID_PARAMS, "Choose a tool in Nod’s chat.")
        try:
            found = await command_output(self.native, ident) if call["toolName"] == "execute" else None
        except NodError as exc:
            raise RpcError(INVALID_PARAMS, str(exc), {"status": 503}) from exc
        said = "\n".join(block["text"] for block in call.get("content") or []) or call.get("toolInput")
        return found or ({"text": said, "partial": False} if said else None)

    async def inventory(self, _connection, params):
        return await inventory_rows(self.native, self.state, self.instance, set(params.get("kinds") or []))

    async def account_usage(self, _connection, _params):
        try:
            return shape.account(plan_limits(await self.native.request("GET", "/api/trust")))
        except NodError as exc:
            return shape.account(refused=str(exc))

    async def ask(self, _connection, params):
        args = params.get("arguments")
        opening = args.get("opening") if isinstance(args, dict) else None
        if (params.get("operation") != "open" or params.get("target") is not None
                or not isinstance(opening, str) or args.keys() != {"opening"} or opening not in CHAT_OPENINGS):
            raise RpcError(INVALID_PARAMS, "Choose a Nod chat shortcut.")
        async with self.lock:
            try:
                await self._refresh()
                chat = f"nod~{self.thread}"
                if self.state["configuration"].get("llmReady"):
                    await self._submit_message({"threadId": self.thread, "text": CHAT_OPENINGS[opening],
                                                "clientMessageId": str(uuid4())})
                    with contextlib.suppress(NodError):
                        await self._refresh()
            except NodError as exc:
                raise RpcError(INVALID_PARAMS, str(exc), {"status": exc.status or 504}) from exc
        return {"chat": chat}

    async def refresh(self):
        async with self.lock:
            await self._refresh()

    async def _refresh(self):
        state = await self.native.state_read()
        if state["threadId"] != self.thread:
            self._open(state["threadId"])
        self._keep(state)
        self.state = state
        turns = {t["id"]: t["status"] for t in state["turns"] if uuid_text(t.get("id"))}
        await asyncio.gather(self._read_models(state["configuration"]), self._read_steps(state["turns"]))
        saved = {(m.get("turnId"), m.get("streamId")) for m in state["messages"] if m.get("streamId")}
        self.drafts = {key: value for key, value in self.drafts.items()
                       if turns.get(key[0]) in ACTIVE and key not in saved}
        self._publish()

    def _keep(self, state):
        """Messages that left Nod's newest page stay in the chat; one gone from inside the page is gone in Nod too."""
        before, now = self.state, state["messages"]
        ids = {message["id"] for message in now}
        first = min(((m["createdAt"], m["id"]) for m in now), default=None)
        for message in before.get("messages") or []:
            if first and message["id"] not in ids and (message["createdAt"], message["id"]) < first:
                self.older[message["id"]] = message
        for ident in ids & self.older.keys():
            del self.older[ident]
        self.older_turns.update({turn["id"]: turn for turn in before.get("turns") or []
                                 if turn["status"] not in ACTIVE or turn["id"] in self.older_turns})
        for turn in state["turns"]:
            self.older_turns.pop(turn["id"], None)

    def _whole(self):
        """The conversation as far as it was read: older messages, then Nod's newest page."""
        messages = [*sorted(self.older.values(), key=lambda m: (m["createdAt"], m["id"])), *self.state["messages"]]
        turns = {turn["id"]: turn for turn in (*self.older_turns.values(), *self.state["turns"])}
        spans = {}
        for message in self.older.values():
            turn = message.get("turnId")
            if uuid_text(turn) and turn not in turns:
                # Nod sends an older page without its turns: a turn is known there by its messages.
                first, last = spans.get(turn, (message["createdAt"], message["createdAt"]))
                spans[turn] = min(first, message["createdAt"]), max(last, message["createdAt"])
        turns.update({ident: {"id": ident, "status": "succeeded", "source": "user", "createdAt": first, "finishedAt": last}
                      for ident, (first, last) in spans.items()})
        return {**self.state, "messages": messages, "turns": list(turns.values())}

    async def read_older(self):
        """Before the chat is first shown: the messages from before Nod's newest page, back to the first or as far as
        ``OLDER_PAGES`` goes. A page that fails leaves what was read, and the next opening reads on."""
        async with self.lock:
            if self.read_back:
                return
            more = self.state.get("hasEarlierMessages") is True
            for _ in range(OLDER_PAGES):
                known = [*self.older.values(), *self.state["messages"]]
                first = min(known, default=None, key=lambda m: (m["createdAt"], m["id"]))
                if not more or first is None:
                    break
                try:
                    page = await self.native.request("GET", f"/api/messages?before={quote(first['createdAt'])}&beforeId={first['id']}")
                except NodError:
                    self._publish()
                    return
                found = [m for m in (page or {}).get("messages") or [] if uuid_text(m.get("id")) and isinstance(m.get("text"), str)
                         and isinstance(m.get("createdAt"), str) and m.get("role") in ("user", "assistant")]
                self.older.update({message["id"]: message for message in found})
                more = (page or {}).get("hasMore") is True and bool(found)
            self.read_back = True
            await self._read_steps(self._whole()["turns"])
            self._publish()

    async def _read_models(self, configuration):
        now = monotonic()
        if configuration == self.models_for and now - self.models_at < MODELS_AGE_S:
            return
        self.models_at = now
        with contextlib.suppress(NodError):
            await self.models.refresh()
            self.models_for = configuration

    async def _read_steps(self, turns):
        """What Nod did in each turn: once for a finished one, again for the one at work. Without them the chat still shows."""
        gate = asyncio.Semaphore(STEPS_AT_ONCE)

        async def read(turn):
            ident = turn["id"]
            async with gate:
                with contextlib.suppress(NodError):
                    self.steps[ident] = await read_steps(self.native, ident, self.steps.get(ident, ()))
                    if turn["status"] not in ACTIVE:
                        self.steps_done.add(ident)

        await asyncio.gather(*(read(turn) for turn in turns if uuid_text(turn.get("id")) and not turn.get("botId")
                               and turn["status"] != "queued" and turn["id"] not in self.steps_done))

    def _open(self, thread):
        if self.session:
            self.host.remove_session(self.session)
            self.host.remove_channel(self.channel)
            self.host.remove_channel(self.session)
        self.thread = thread
        for kept in (self.drafts, self.older, self.older_turns, self.steps, self.steps_done, self.made):
            kept.clear()
        self.state, self.read_back = {}, False
        self.session = f"ahp-session:/{thread}"
        self.channel = f"ahp-chat:/{thread}"
        stamp = registry.now_iso()
        chat = {"resource": self.channel, "title": "Chat", "status": 1,
                "interactivity": "full", "modifiedAt": stamp}
        self.host.add_channel(self.channel, {**chat, "turns": []})
        self.host.add_channel(self.session, {"provider": "nod", "title": "Chat", "status": 1,
                                             "lifecycle": "ready", "activeClients": [],
                                             "chats": [chat], "defaultChat": self.channel})
        self.host.add_session({"resource": self.session, "provider": "nod", "title": "Chat", "status": 1,
                               "createdAt": stamp, "modifiedAt": stamp, "defaultChat": self.channel,
                               "_meta": {
                                   "saint-elmo/tree": {"workspace": self.instance, "workspaceName": "Nod Workspace",
                                                        "composerPrompts": True},
                                   "saint-elmo/agentRef": {"agent": "nod", "id": f"{self.instance}:{thread}",
                                                          "nativeId": thread, "transport": "nod-http",
                                                          "accountScope": self.instance},
                               }})

    def _emit(self, kind, **fields):
        self.host.emit(self.channel, {"type": f"chat/{kind}", **fields})

    def _publish(self):
        current = self.host.states[self.channel]
        past, active, children, status_word = mirror(
            self._whole(), self.drafts, (current.get("activeTurn") or {}).get("id"),
            files=self.files, steps=self.steps, kept=self.made)
        previous = current.get("activeTurn") or None
        result = next((t for t in past if previous and t["id"] == previous["id"]), None)
        if (result and not result.get("_meta") and previous["message"] == result["message"]
                and previous["responseParts"] == result["responseParts"]):
            status = result["state"]
            if status in ("complete", "cancelled"):
                self._emit("turnComplete" if status == "complete" else "turnCancelled",
                           turnId=result["id"], duration=result["duration"])
                previous = None
        current = self.host.states[self.channel]
        if (current["turns"] != past or (previous and (
                not active or previous["id"] != active["id"] or previous["message"] != active["message"]
                or not self._append_parts(previous["responseParts"], active["responseParts"], active["id"])))):
            self._emit("truncated")
            if past:
                self._emit("turnsLoaded", turns=past)
            previous = None
        if active and previous is None:
            self._emit("turnStarted", turnId=active["id"], startedAt=active["startedAt"], message=active["message"])
            self._append_parts([], active["responseParts"], active["id"])
        if (agents := [self._agent()]) != self.host.states[ROOT].get("agents"):
            self.host.emit(ROOT, {"type": "root/agentsChanged", "agents": agents})
        schema, values = self.models.config()
        model = self.state["configuration"].get("model")
        if not values and isinstance(model, str):  # a model set where Nod runs, in none of its lists
            values = {"model": model}
        if (self.host.states[self.channel].get("config") or {}).get("schema") != schema:
            self._emit("moved", schema=schema)
        if (self.host.states[self.channel].get("config") or {}).get("values") != values:
            self._emit("configChanged", config=values, replace=True)
        bits = {"idle": 1, "done": 1, "failed": 2, "working": 8, "blocked": 24, "waiting": 8}[status_word]
        changes = {"status": bits, "_meta": {"saint-elmo/status": status_word, "saint-elmo/childWork": children}}
        self.host.update_session(self.session, changes)

    def _append_parts(self, old, new, turn):
        # The reducer can append text and new parts. An edit, a withdrawn card, or a changed
        # focus rebuilds from the authoritative snapshot.
        if len(old) > len(new):
            return False
        def ended(before, after):
            """The same call, now finished."""
            first, now = before.get("toolCall") or {}, after.get("toolCall") or {}
            return (first.get("status"), now.get("status")) == ("running", "completed") and all(
                first.get(key) == now.get(key) for key in ("toolCallId", "toolName", "displayName", "toolInput"))

        for before, after in zip(old, new):
            if before != after and not ended(before, after) and not (
                before["kind"] == after["kind"] == "markdown" and before["id"] == after["id"]
                and after["content"].startswith(before["content"])
                and {k: v for k, v in before.items() if k != "content"}
                == {k: v for k, v in after.items() if k != "content"}
            ):
                return False
        for before, after in zip(old, new):
            if ended(before, after):
                call = after["toolCall"]
                self._emit("toolCallComplete", turnId=turn, toolCallId=call["toolCallId"],
                           result={key: call[key] for key in ("success", "pastTenseMessage", "content")})
            elif before != after:
                self._emit("delta", turnId=turn, partId=after["id"], content=after["content"][len(before["content"]):])
        for part in new[len(old):]:
            self._emit("responsePart", turnId=turn, part=part)
        return True

    async def event(self, event):
        kind = event.get("type")
        if kind in {"refresh", "activity"}:
            await self.refresh()
        elif kind == "delta" and event.get("threadId") == self.thread:
            turn, stream, text = (event.get(k) for k in ("turnId", "streamId", "text"))
            if not uuid_text(turn) or not isinstance(stream, str) or not stream or not isinstance(text, str):
                return
            async with self.lock:
                if not any(t.get("id") == turn for t in self.state["turns"]):
                    await self._refresh()
                if (not any(t.get("id") == turn and t.get("status") in ACTIVE for t in self.state["turns"])
                        or any(m.get("turnId") == turn and m.get("streamId") == stream for m in self.state["messages"])):
                    return
                if text:
                    key = (turn, stream)
                    began, said = self.drafts.get(key) or (self._latest(turn), "")
                    self.drafts[key] = began, said + text
                    self._publish()
                if event.get("done") is True:
                    await self._refresh()

    def _latest(self, turn):
        """When the last thing known in a turn happened, by Nod's own clock: words that begin now come after it."""
        return max([t["createdAt"] for t in self.state["turns"] if t["id"] == turn]
                   + [step["at"] for step in self.steps.get(turn, ())]
                   + [m["createdAt"] for m in self.state["messages"] if m.get("turnId") == turn], default="")

    async def follow(self):
        while True:
            try:
                # Nod's stream starts with refresh and has no replay cursor. Any partial
                # seen before a disconnect may be missing text and is replaced by saved state.
                self.drafts.clear()
                async for event in self.native.events():
                    await self.event(event)
            except (NodError, ValueError):
                logger.warning("Nod’s live connection dropped. Reconnecting.")
            await asyncio.sleep(1)

    async def dispatch(self, connection, channel, action, seq):
        async with self.lock:
            try:
                if channel != self.channel:
                    raise NodError("This Nod conversation is no longer available.")
                if action.get("type") == "chat/isReadChanged":
                    self.host.accept(connection, channel, action, seq)
                    return
                await self._refresh()
                if channel != self.channel:
                    raise NodError("Nod changed its active conversation. Select it again.")
                receipt = await self._write(connection, action)
            except NodError as exc:
                self.host.reject(connection, channel, action, seq, str(exc))
                return
            # A native write receipt is authoritative even when the follow-up GET fails.
            with contextlib.suppress(NodError):
                await self._refresh()
            receipt = self._shown(receipt)
            if self.channel == channel and action.get("type") == "chat/pendingMessageSet":
                self.host.accept(connection, channel, {**action, "_meta": {"saint-elmo/userItemId": receipt}}, seq)
                self.host.emit(channel, {"type": "chat/pendingMessageRemoved", "kind": action.get("kind"), "id": action.get("id")})
            elif self.channel == channel:
                ack = {"type": "chat/isReadChanged", "isRead": False}
                if receipt:
                    ack["_meta"] = {"saint-elmo/userItemId": receipt}
                self.host.accept(connection, channel, ack, seq)

    def _shown(self, message):
        """The row a message of the user's has in the chat: a turn's opening, or a part of the turn it went into."""
        state = self.host.states.get(self.channel) or {}
        for turn in (*(state.get("turns") or []), state.get("activeTurn") or {}):
            if any(part.get("id") == message for part in turn.get("responseParts") or [] if message):
                return f"{turn['id']}:{message}"
        return message

    async def _write(self, connection, action):
        kind = action.get("type")
        active = self.host.states[self.channel].get("activeTurn") or {}
        if kind == "chat/turnCancelled" and action.get("turnId") == active.get("id"):
            result = await self.native.request("POST", "/api/thread/stop")
            if not isinstance(result, dict) or result.get("ok") is not True:
                raise NodError("Nod did not confirm the stop.")
            return None

        body = {"threadId": self.thread}
        typed = kind in ("chat/turnStarted", "chat/pendingMessageSet")
        if kind == "chat/configChanged":
            await self.models.change(action.get("config") or {})
            return None
        if kind == "chat/inputCompleted":
            question = next((m for m in self.state["messages"] if m["id"] == action.get("requestId")
                             and m.get("answerChoicesPending") is True), None)
            if question is None:
                raise NodError("That question is no longer waiting.")
            if action.get("response") != "accept":
                result = await self.native.request("POST", f"/api/messages/{question['id']}/dismiss")
                if not isinstance(result, dict) or result.get("status") != "cancelled":
                    raise NodError("Nod did not close the question.")
                return None
            body.update(answer_body(question, action.get("answers")))
            identity = f"{question['id']}:{body['text']}"
        elif typed:
            message = action.get("message") or {}
            text, attached = message.get("text"), message.get("attachments") or []
            clears = isinstance(text, str) and text.strip().lower() == "/clear"
            if not clears and not self.state["configuration"].get("llmReady"):
                raise NodError("Connect a model in Nod before sending.")
            if not isinstance(text, str) or not (text.strip() or attached):
                raise NodError("Send Nod a message or a file.")
            # Beside work that goes on, Nod itself takes the words in after its current step; typed while a question
            # waits, they are its answer.
            body["text"] = text
            if attached:
                body["attachmentIds"] = await self.files.send(attached)
            identity = action.get("turnId") or action.get("id")
        elif kind == "chat/toolCallConfirmed" and action.get("turnId") == active.get("id"):
            approval = action.get("toolCallId")
            card = next((m for m in self.state["messages"] if m.get("turnId") == active["id"]
                         and (m.get("approval") or {}).get("id") == approval
                         and m["approval"].get("state") == "pending"), None)
            call = next((p["toolCall"] for p in active["responseParts"]
                         if p["kind"] == "toolCall" and p["toolCall"]["toolCallId"] == approval), None)
            option = next((o for o in (call or {}).get("options", [])
                           if o["id"] == action.get("selectedOptionId")), None)
            if not card or not option:
                raise NodError("That Nod approval choice is no longer waiting.")
            if option["id"] == "stop-task":
                task = card["work"]["id"]
                if not uuid_text(task):
                    raise NodError("That Nod task is no longer available.")
                result = await self.native.request("POST", f"/api/tasks/{task}/stop")
                if not isinstance(result, dict) or result.get("ok") is not True:
                    raise NodError("Nod did not confirm the task stop.")
                return None
            body.update(text=option["label"], replyToMessageId=card["id"],
                        approvalAnswer={"approvalId": approval, "approved": option["kind"] == "approve"})
            identity = f"{approval}:{option['id']}"
        else:
            raise NodError("Nod does not offer this action in the current conversation.")
        if not isinstance(identity, str) or not identity:
            raise NodError("This Nod submission needs a message identity.")
        body["clientMessageId"] = str(uuid5(UUID(self.thread), f"{connection.client_id}:{identity}"))
        message_id = await self._submit_message(body)
        return message_id if typed else None

    async def _submit_message(self, body):
        result = await self.native.request("POST", "/api/messages", body)
        if (not isinstance(result, dict) or result.get("threadId") != self.thread
                or not uuid_text(result.get("messageId")) or not uuid_text(result.get("turnId"))):
            raise NodError("Nod changed the conversation or did not confirm the message.")
        return result["messageId"]


async def main():
    homes = Path(os.environ["SAINT_ELMO_HOMES"])
    instance = os.environ["FIRE_NOD_INSTANCE"]
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", instance):
        raise NodError("Use a stable, lowercase Nod instance name.")
    token = Path(os.environ["FIRE_NOD_TOKEN_FILE"]).read_text(encoding="utf-8").strip()
    client = NodClient(os.environ["FIRE_NOD_URL"], token)
    bridge_token = uuid4().hex + uuid4().hex
    host = Host(token=bridge_token, server_info={"name": "nod-fire-bridge", "version": VERSION}, profile=profile())
    bridge = NodBridge(host, client, instance, homes.parent / "attachments" / "nod")
    try:
        await bridge.refresh()
        registry.clear_stale_live(homes, "nod")
        url = await host.serve_unix(registry.socket_path_for(homes, "nod")) if unix_sockets() else await host.serve_tcp()
        registry.write_live(homes, "nod", url=url, token=bridge_token, home_version=VERSION)
        stopped = asyncio.Event()
        for sig in (signal.SIGINT, signal.SIGTERM):
            asyncio.get_running_loop().add_signal_handler(sig, stopped.set)
        worker = asyncio.create_task(bridge.follow())
        try:
            await stopped.wait()
        finally:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)
    finally:
        await host.close()
        registry.remove_live(homes, "nod")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main())
