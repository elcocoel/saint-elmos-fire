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
from uuid import UUID, uuid4, uuid5

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from connections.nod.native import NodClient, NodError, uuid_text
from connections.nod.projection import inventory_rows, mirror
from connections.nod.scheduled import ScheduleCommands
from connections.nod.settings import SettingsCommands
from connections.nod.usage import plan_limits
from fire_engine import connection_features
from saint_elmo_kit import registry, usage as shape
from saint_elmo_kit.kit_platform import unix_sockets
from saint_elmo_kit.host import Host, INVALID_PARAMS, ROOT, RpcError

VERSION = "0.9.8"
ACTIVE = {"queued", "running"}
CHAT_OPENINGS = {
    "schedule": "Help me create a schedule. Ask me one question at a time to work out what to do and when.",
    "rules": "Show my rules",
}
logger = logging.getLogger(__name__)


def profile():
    return {
        "profile": "saint-elmo/1.0",
        "home": {"id": "nod", "name": "Nod", "agent": "nod", "version": VERSION},
        **connection_features.offers(connection_features.load(Path(__file__).with_name("features.json"))),
        "windowTools": ("Nod runs its agent in a server sandbox, which can't start a program on this machine, so it "
                        "can't reach Fire's window."),
        "dialect": {"otherWriters": "unknown"},
        "world": 1,
        "sections": json.loads(Path(__file__).with_name("sections.json").read_text(encoding="utf-8")),
    }


class NodBridge:
    def __init__(self, host, native, instance):
        self.host = host
        self.native = native
        self.instance = instance
        self.state = {}
        self.drafts = {}
        self.thread = self.session = self.channel = None
        self.lock = asyncio.Lock()
        self.host.states[ROOT]["agents"] = [{"provider": "nod", "displayName": "Nod", "description": "Nod assistant"}]
        self.host.on_dispatch = self.dispatch
        self.host.requests["x-saint-elmo/world"] = self.inventory
        self.host.requests["x-saint-elmo/ask"] = self.ask
        self.host.requests["x-saint-elmo/accountUsage"] = self.account_usage
        self.host.requests["x-saint-elmo/schedule"] = ScheduleCommands(native).handle
        self.host.requests["x-saint-elmo/settings"] = SettingsCommands(native).handle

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
        self.state = state
        turns = {t["id"]: t["status"] for t in state["turns"] if uuid_text(t.get("id"))}
        saved = {(m.get("turnId"), m.get("streamId")) for m in state["messages"] if m.get("streamId")}
        self.drafts = {key: value for key, value in self.drafts.items()
                       if turns.get(key[0]) in ACTIVE and key not in saved}
        self._publish()

    def _open(self, thread):
        if self.session:
            self.host.remove_session(self.session)
            self.host.remove_channel(self.channel)
            self.host.remove_channel(self.session)
        self.thread = thread
        self.drafts.clear()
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
                                   "saint-elmo/tree": {"workspace": self.instance, "workspaceName": "Nod Workspace"},
                                   "saint-elmo/agentRef": {"agent": "nod", "id": f"{self.instance}:{thread}",
                                                          "nativeId": thread, "transport": "nod-http",
                                                          "accountScope": self.instance},
                               }})

    def _emit(self, kind, **fields):
        self.host.emit(self.channel, {"type": f"chat/{kind}", **fields})

    def _publish(self):
        current = self.host.states[self.channel]
        past, active, children, status_word = mirror(self.state, self.drafts, (current.get("activeTurn") or {}).get("id"))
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
        model = self.state["configuration"].get("model")
        values = {"model": model} if isinstance(model, str) else {}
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
        for before, after in zip(old, new):
            if before != after and not (
                before["kind"] == after["kind"] == "markdown" and before["id"] == after["id"]
                and after["content"].startswith(before["content"])
                and {k: v for k, v in before.items() if k != "content"}
                == {k: v for k, v in after.items() if k != "content"}
            ):
                return False
        for before, after in zip(old, new):
            if before != after:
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
                    self.drafts[key] = self.drafts.get(key, "") + text
                    self._publish()
                if event.get("done") is True:
                    await self._refresh()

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
                if action.get("type") == "chat/pendingMessageSet":
                    raise NodError("Wait for this turn. Nod can start separate work for a second message.")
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
            if self.channel == channel:
                ack = {"type": "chat/isReadChanged", "isRead": False}
                if receipt:
                    ack["_meta"] = {"saint-elmo/userItemId": receipt}
                self.host.accept(connection, channel, ack, seq)

    async def _write(self, connection, action):
        kind = action.get("type")
        active = self.host.states[self.channel].get("activeTurn") or {}
        if kind == "chat/turnCancelled" and action.get("turnId") == active.get("id"):
            result = await self.native.request("POST", "/api/thread/stop")
            if not isinstance(result, dict) or result.get("ok") is not True:
                raise NodError("Nod did not confirm the stop.")
            return None

        body = {"threadId": self.thread}
        if kind == "chat/turnStarted":
            message = action.get("message") or {}
            text = message.get("text")
            if not self.state["configuration"].get("llmReady"):
                raise NodError("Connect a model in Nod before sending.")
            if not isinstance(text, str) or not text.strip() or message.get("attachments"):
                raise NodError("Send a nonempty text message to Nod.")
            if text.strip().lower() == "/clear":
                raise NodError("Clear the conversation from Nod itself.")
            if active:
                raise NodError("Wait for this turn. Nod can start separate work for a second message.")
            body["text"] = text
            identity = action.get("turnId")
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
        return message_id if kind == "chat/turnStarted" else None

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
    bridge = NodBridge(host, client, instance)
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
