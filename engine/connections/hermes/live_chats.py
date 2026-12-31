"""Hermes' chats on its own gateway, in the shared bridge: what ACP has no word for, on the forms Fire already has.

The turns, tools, questions, approvals, attachments and settings are ``AcpHome``'s, whichever way a chat runs. Here is the
rest, for a profile whose client is on the gateway: the queue Hermes keeps, turns begun in another program, names, closing and
reopening, the helpers' chats, and the chats Fire only reads. On ``hermes acp`` every method is the shared bridge's own."""
from __future__ import annotations

import asyncio
from contextlib import suppress
from pathlib import Path
import re
import sqlite3
from time import monotonic
from urllib.parse import unquote
import uuid

from fire_engine.acp_client import AcpError
from fire_engine.acp_home import AcpHome, GROUP_PREFIX, Chat, point_of
from fire_engine.fire_folder import fire_folder
from saint_elmo_kit import helper_chats
from saint_elmo_kit import usage as usage_shape
from saint_elmo_kit.attached import told_apart, with_paths
from saint_elmo_kit.chat_list import BATCH
from saint_elmo_kit.host import CONFLICT, INVALID_PARAMS, NOT_FOUND, PERMISSION_DENIED, RpcError, extension_error
from saint_elmo_kit.pictures import of_message
from saint_elmo_kit.retry import retry_part
from saint_elmo_kit.tool_facts import steered_id, steered_part
from gateway_client import OWN, STATUS_LINE, HermesClient, model_id
import hermes_usage
from world import chat_page, helpers, title_taken

#: What a profile on the gateway offers beyond its ACP (features.json).
ON_THE_GATEWAY = ("questions", "queueEdit", "rename", "closeReopen", "crew", "subagentChats", "live", "rewind")
#: How many of one chat's helpers have their chat in the list, the newest.
HELPERS_LISTED = 20
#: A helper's open chat is read again this often while it works; while Hermes' store changes, so is its list, and Hermes is looked for.
READ_AGAIN_S = 2.0
#: How long opening a chat waits for Hermes; the page gives up after ten.
OPEN_S = 6.0
ARCHIVED = 64
READ_ONLY = "This chat is read-only here."
#: Hermes' status line while it tries its request again (compute_error_backoff, agent/turn_recovery.py).
RETRY_SAID = re.compile(r"⏳ (?P<why>.+?)(?: —|,)? retrying in \d+s \(attempt (?P<attempt>\d+)/(?P<limit>\d+)\)")


def queued_as(row):
    """A waiting message's id in Fire: its own, whatever number of times it was edited, or Hermes'."""
    return str(row.get("input_id") or row["admission_id"]).partition("~")[0]


def hermes_own(row):
    """Nobody typed it: Hermes tells its agent something, such as that a helper is done."""
    return bool(row.get("automation") or row.get("display_kind") or str(row.get("input_id")).startswith(OWN))


class GatewayChats(AcpHome):
    def __init__(self, host, *args, **kwargs):
        #: (profile, chat) -> what Hermes' store says of a listed chat; and the chats that belong to another: chat -> its parent.
        self.listed = {}
        self.parents = {}
        #: chat -> the waiting messages Hermes has, in its order: id in Fire -> number in Hermes; and those of them that came
        #: from another program, of which Hermes tells the words only.
        self.rows, self.theirs, self.sending = {}, {}, {}
        self.queueing = {}  # chat -> what puts its messages there, while one of them is on its way (``sending``)
        #: chat -> the messages the running turn began with or took in: Hermes runs those that wait together as one turn.
        self.joined = {}
        self.looking, self.looked, self.read_at = set(), {}, {}
        super().__init__(host, *args, **kwargs)
        for name, handler in (("close", self.close_chat), ("reopen", self.reopen_chat), ("closed", self.closed_chats), ("crew", self.crew)):
            host.requests[f"x-saint-elmo/{name}"] = handler
        host.requests["x-saint-elmo/accountUsage"] = self.account_usage

    def add_lane(self, client, group=None):
        lane = super().add_lane(client, group)
        if isinstance(client, HermesClient):
            def of(answer):
                return lambda session, *rest: answer(chat, *rest) if (chat := self.by_vendor.get((lane.key, session))) else False
            client.on_turn, client.on_queue = of(self.turn_began), of(self.queue_changed)
            client.on_stale, client.on_helper = of(self.read_again), of(self.helper_changed)
            client.on_list = lambda: self.list_soon(lane)
        return lane

    def live(self, chat):
        """The chat's client, when it runs on the gateway."""
        lane = self.lane_of(chat)
        return lane.client if lane is not None and getattr(lane.client, "gateway", False) else None

    def announced(self):
        live = any(getattr(lane.client, "gateway", False) for lane in self.lanes.values())
        return {**super().announced(), **dict.fromkeys(ON_THE_GATEWAY, live)}

    # ── the list: Hermes' own store, so it is there with no gateway running ──

    def can_list(self, lane):
        return getattr(lane.client, "gateway", False) or super().can_list(lane)

    def list_lane(self, lane):
        if not getattr(lane.client, "gateway", False):
            return super().list_lane(lane)
        profile = lane.key or "default"

        def rows(found):
            return [self.listed_row(lane, row["id"], row["updated"], row["title"], row, row["archived"],
                                    marks=row["marks"], first=row["first"], spoken=row["spoken"]) for row in found]

        async def page(before=None, **which):
            found, below = await self.disk.run(profile + ("" if not which else str(sorted(which))), chat_page, self.data_root, profile, before, BATCH, **which)
            return rows(found), below

        async def read(cursor):
            if cursor is None:  # what Hermes says of the chats begun here, however old they are
                ours = [chat.vendor_id for chat in self.chats.values() if chat.lane == lane.key and chat.key in self.saved]
                for start in range(0, len(ours), 200):
                    self.show_listed(lane, [row.item for row in (await page(natives=ours[start:start + 200]))[0]])
            return await page(cursor)

        async def search(words, limit):
            named = [row for archived in (False, True) for row in (await page(words=words, archived=archived))[0]]
            known = {row.key for row in named}
            inside = await self.natives_with(profile, words)
            return (named + [row for row in (await page(natives=inside))[0] if row.key not in known])[:limit] if inside else named[:limit]

        async def one(key):
            known = self.chats.get(f"ahp-chat:/{key}")
            begins = f"acp-{lane.key}." if lane.key else "acp-"
            return next(iter((await page(natives=[known.vendor_id if known else unquote(key.removeprefix(begins))]))[0]), None)

        async def nothing(*_):  # the first list looks among the archived ones too
            return []

        def show(found):
            return self.show_listed(lane, found)

        marks = helper_chats.marks(Path(__file__).with_name("features.json"))
        chats = self.chat_list(lane, read, show, search=search, one=one, marks=marks)
        return chats, self.chat_list(lane, lambda cursor: page(cursor, archived=True), show, search=nothing, after=chats, marks=marks)

    def show_listed(self, lane, found):
        later = []
        for row in reversed(found):
            facts = self.listed.get((lane.key, row["id"]))
            if facts == row:
                continue
            self.listed[(lane.key, row["id"])] = row
            if not row["local"]:
                lane.client.only_read[row["id"]] = (row["id"], None)
            if not self.remember_session(lane, row["id"], row["cwd"] or str(fire_folder()), row["title"], row["updated"]):
                self.listed.pop((lane.key, row["id"]))
                later.append(row)
                continue
            chat = self.by_vendor.get((lane.key, row["id"]))
            if chat is not None and not row["local"]:
                self.read_says(chat, row["provider"], row["model"])
            if chat is not None and (facts is None or facts["archived"] != row["archived"]):
                self.show_archived(chat, row["archived"])
        return later

    def stays(self, key):
        chat = self.chats.get(f"ahp-chat:/{key}")
        return super().stays(key) or any(parent is chat and super(GatewayChats, self).stays(helper)
                                         for helper, parent in self.parents.items())

    def drop(self, chat):
        super().drop(chat)
        self.listed.pop((chat.lane, chat.vendor_id), None)
        self.parents.pop(chat.key, None)
        lane = self.lanes.get(chat.lane)
        getattr(getattr(lane, "client", None), "only_read", {}).pop(chat.vendor_id, None)
        for helper in [self.chats[f"ahp-chat:/{key}"] for key, parent in self.parents.items() if parent is chat]:
            self.drop(helper)

    def list_soon(self, lane):
        """Hermes says its list changed: read once for everything it says within a moment."""
        self.list_changed(lane)

    def store_changed(self, lane):
        """Something wrote in the profile: its list is read again, connected or not, because Hermes' gateway tells only of what
        went through it. If that is Hermes in the user's own terminal, its chats are followed from now on."""
        if not getattr(lane.client, "gateway", False) or lane.key in self.looking:
            return  # the look that waits reads what is written until then
        self.looking.add(lane.key)

        async def look():
            await asyncio.sleep(max(0, READ_AGAIN_S + self.looked.get(lane.key, -READ_AGAIN_S) - monotonic()))
            self.looking.discard(lane.key)
            self.looked[lane.key] = monotonic()
            self.list_soon(lane)  # it is in the store: it waits for no gateway
            await lane.client.look()
        self.host.spawn(look())

    def changed_elsewhere(self, chat, updated):
        client = self.live(chat)
        if client is None or (client.connected and chat.vendor_id not in client.only_read and chat.vendor_id not in client.attached):
            return super().changed_elsewhere(chat, updated)
        if chat.vendor_id in client.only_read and chat.loaded and updated and chat.updated and updated != chat.updated:
            self.read_again(chat)
        chat.updated = updated or chat.updated  # an open chat is followed as it goes

    def read_only(self, chat):
        lane = self.lanes.get(chat.lane)
        return chat.vendor_id in getattr(getattr(lane, "client", None), "only_read", {})

    def add(self, chat, *, turns=None, modified=None):
        super().add(chat, turns=turns, modified=modified)
        if self.read_only(chat):
            for state, key in ((self.host.states[chat.channel], None), (self.host.states[chat.session], "chats")):
                for summary in state[key] if key else [state]:
                    summary["interactivity"] = "read-only"
        if (self.listed.get((chat.lane, chat.vendor_id)) or {}).get("archived"):
            self.show_archived(chat, True)

    # ── a chat, opened and followed ──

    def update(self, lane, params):
        super().update(lane, params)
        chat = self.by_vendor.get((lane.key, params.get("sessionId")))
        update = params.get("update") or {}
        if (update.get("_meta") or {}).get("note") and chat is not None and chat.history and (active := chat.history.get("activeTurn")):
            message = {**active["message"], "origin": {"kind": "systemNotification"}}
            chat.history = {**chat.history, "activeTurn": {**active, "message": message}}

    async def choose_again(self, chat, lane, chosen):
        if self.live(chat) is None:  # its gateway keeps what a chat runs on
            await super().choose_again(chat, lane, chosen)

    @staticmethod
    def retry_in(update, text):
        line = (update.get("_meta") or {}).get(STATUS_LINE)
        said = RETRY_SAID.fullmatch(line) if isinstance(line, str) else None
        if said is None:
            return AcpHome.retry_in(update, text)
        return retry_part(said["why"][0].upper() + said["why"][1:], attempt=int(said["attempt"]), limit=int(said["limit"]))

    async def show(self, chat):
        """Hermes' gateway can take a while to start. The chat opens with what Fire kept of it by then; the rest follows."""
        async def load():
            try:
                await self.load(chat)
            except (AcpError, OSError, TimeoutError) as exc:
                return exc
        loading = self.host.spawn(load())
        done, _ = await asyncio.wait({loading}, timeout=OPEN_S)
        if done and (error := loading.result()):
            raise error

    async def load(self, chat):
        if self.read_only(chat) and not chat.loaded and self.host.states[chat.channel]["turns"]:
            self.host.emit(chat.channel, {"type": "chat/truncated"})  # it is read anew, whole
        await super().load(chat)
        if chat.loaded and (client := self.live(chat)) is not None:
            await client.follow(chat.vendor_id)
            if turns := self.host.states[chat.channel]["turns"]:
                self.host.spawn(self.count_context(chat, client, turns[-1]["id"]))

    async def count_context(self, chat, client, turn):
        """What fills the chat's context, part by part, as Hermes counts it after a turn: for the ring."""
        with suppress(AcpError, OSError, TimeoutError):
            if report := hermes_usage.context(await client.context(chat.vendor_id)):
                self.host.update_session(chat.session, {"_meta": {"saint-elmo/context": {"turn": turn, **report}}})

    async def account_usage(self, _conn, _params):
        """The limits of the accounts behind Hermes' models, from the profiles whose gateway runs. None is started for it."""
        found = {}
        for lane in self.lanes.values():
            if getattr(lane.client, "gateway", False):
                with suppress(AcpError, OSError, TimeoutError):
                    for limits in hermes_usage.limits(await lane.client.providers()):
                        found.setdefault(limits["provider"], limits)
        return usage_shape.account(*found.values())

    def read_again(self, chat):
        """Words may have been missed, or a chat Fire only reads went on: it is read as Hermes has it now."""
        if chat.loaded and chat.task is None:
            chat.loaded = False
            self.host.spawn(self.load(chat))

    def keeps_closed(self, path):
        """Hermes keeps the pictures of its chats beside its keys: of its folder only where those are is open, to its own chats."""
        with suppress(ValueError, OSError):
            inside = path.resolve().relative_to(self.data_root.resolve()).parts
            if (inside[2:] if inside[0] == "profiles" else inside)[:1] in (("cache",), ("image_cache",)):
                return False
        return super().keeps_closed(path)

    def turn_began(self, chat, row):
        """A turn starts in Hermes: the next of the queue, or one from another program. True: its end is waited for."""
        if chat.task is not None:
            self.join(chat, row)  # it began together with the user's words from here
            return False
        ident = queued_as(row)
        ours = next((message for message in self.queued(chat) if message["id"] == ident), None)
        note = "note" in row or hermes_own(row)
        message = ours["message"] if ours else {"text": row.get("note") or row.get("text") or "",
                                                "origin": {"kind": "systemNotification" if note else "user"}}
        if not message.get("attachments"):  # sent from another program: Hermes says where it has them
            kept = [self.picture_of(chat, ident, block.get("data"), block.get("uri")) for block in row.get("pictures") or []]
            if attached := [of_message(path) for path in kept if path]:
                message = {**message, "attachments": attached}
        self.rows.get(chat.key, {}).pop(ident, None)
        self.joined[chat.key] = {ident}
        self.begin_turn(chat, message, ours, prompt={"admission": row["admission_id"]})
        return True

    def join(self, chat, row):
        """A message the running turn took in as well: the user's words in it, as steered ones are."""
        ident, joined = queued_as(row), self.joined.setdefault(chat.key, set())
        state = self.host.states[chat.channel]
        if ident in joined or hermes_own(row) or not (active := state.get("activeTurn")):
            return
        joined.add(ident)
        card = next((message for message in state.get("queuedMessages") or [] if message["id"] == ident), None)
        if card:
            self.host.emit(chat.channel, {"type": "chat/pendingMessageRemoved", "kind": card.get("kind", "queued"), "id": ident})
        message = card["message"] if card else {"text": row.get("text") or ""}
        self.emit(chat, "responsePart", active["id"], part=steered_part(steered_id(ident), str(message.get("text") or ""),
                                                                                message.get("attachments")))

    @staticmethod
    async def prompt_blocks(message, *, images, folder=None):
        if "admission" in message:
            return [{"type": "admission", "id": message["admission"]}]
        if folder is not None and "@" in (text := message.get("text") or ""):
            message = {**message, "text": await asyncio.to_thread(with_paths, text, folder, "@file:{}".format)}
        return await AcpHome.prompt_blocks(message, images=images)

    async def prompt(self, chat, turn, message):
        client = self.live(chat)
        if "admission" not in message:
            self.joined[chat.key] = set()
        try:
            await super().prompt(chat, turn, message)
        finally:
            if client is not None:
                client.turn_over(chat.vendor_id)
                self.host.spawn(self.count_context(chat, client, turn))

    # ── the queue, which Hermes keeps ──

    def queue_changed(self, chat, rows, held):
        """The queue as Hermes has it now: a message added or taken back in another program shows here too."""
        if chat.channel not in self.host.states:
            return
        waiting = {queued_as(row): row for row in rows if row.get("status") == "queued" and not hermes_own(row)}
        for row in rows:
            if row.get("status") == "started" and not row.get("steering"):
                self.join(chat, row)
        begun = {queued_as(row) for row in rows if row.get("status") == "started"}
        known = self.rows.get(chat.key, {})
        self.rows[chat.key] = {ident: row["admission_id"] for ident, row in waiting.items()}
        shown = [message["id"] for message in self.queued(chat)]
        for ident in shown:
            if ident in known and ident not in waiting and ident not in begun:
                self.host.emit(chat.channel, {"type": "chat/pendingMessageRemoved", "kind": "queued", "id": ident})
        for ident, row in waiting.items():
            if ident not in shown and ident not in self.sending.get(chat.key, ()):
                self.theirs.setdefault(chat.key, set()).add(ident)
                self.host.emit(chat.channel, {"type": "chat/pendingMessageSet", "kind": "queued", "id": ident,
                                              "message": {"text": row.get("text") or "", "origin": {"kind": "user"}}})
        shown = [message["id"] for message in self.queued(chat)]
        order = [ident for ident in waiting if ident in shown] + [ident for ident in shown if ident not in waiting]
        if order != shown:
            self.host.emit(chat.channel, {"type": "chat/queuedMessagesReordered", "order": order})
        self.publish_queue(chat, "stopped" if held and waiting else None)

    def app_keeps_queue(self, chat):
        return self.live(chat) is not None

    async def send_now(self, chat, card):
        """Hermes runs what waits in one turn: this message first in it."""
        client, rows = self.live(chat), list(self.rows.get(chat.key, {}))
        if client is None or card["id"] not in rows:
            return await super().send_now(chat, card)
        with suppress(AcpError):  # one from another program can't be moved: the queue goes on as it stands
            if rows[0] != card["id"]:
                await self.place(chat, client, [card["id"], *(ident for ident in rows if ident != card["id"])])
        with suppress(AcpError):  # it went on meanwhile
            await client.release(chat.vendor_id)

    def advance_queue(self, chat):
        """Hermes runs its queue itself: here a message only goes into it."""
        if self.live(chat) is None:
            return super().advance_queue(chat)
        if chat.key not in self.sending and not chat.picked:
            self.sending[chat.key] = set()
            self.queueing[chat.key] = self.host.spawn(self.queue_up(chat))

    async def queue_up(self, chat):
        client = self.live(chat)
        try:
            while client is not None and not chat.picked:
                message = next((message for message in self.queued(chat) if message["id"] not in self.rows.get(chat.key, {})), None)
                if message is None:
                    return
                self.sending[chat.key].add(message["id"])
                blocks = await self.prompt_blocks(message["message"], images=True, folder=chat.folder)
                number = await client.enqueue(chat.vendor_id, blocks, f"{message['id']}~{uuid.uuid4().hex[:8]}")
                if any(other["id"] == message["id"] for other in self.host.states[chat.channel].get("queuedMessages") or []):
                    self.rows.setdefault(chat.key, {})[message["id"]] = number
        except (AcpError, OSError) as exc:  # it stays on its card, with the reason, and Resume tries again
            self.publish_queue(chat, str(exc))
        finally:
            self.sending.pop(chat.key, None)

    async def tell_app(self, chat, *, over=False):
        """Hermes changes a chat's permission between its turns only, and begins what waits in its queue at once. Until it has
        taken what the user picked, the messages sent here wait in Fire; the user's Stop still holds them."""
        await super().tell_app(chat, over=over)
        if (client := self.live(chat)) is None:
            return
        if chat.picked:
            await self.take_back(chat, client)
        elif chat.stopped:
            self.publish_queue(chat, "stopped")
        else:
            self.advance_queue(chat)

    async def take_back(self, chat, client):
        if (sending := self.queueing.get(chat.key)) is not None:
            await asyncio.wait({sending})
        for ident in [ident for ident in self.rows.get(chat.key, {}) if ident not in self.theirs.get(chat.key, ())]:
            if (number := self.rows[chat.key].pop(ident, None)) is not None:
                try:
                    await client.unqueue(chat.vendor_id, number)
                except AcpError:  # it began meanwhile
                    self.rows.setdefault(chat.key, {})[ident] = number

    async def resume_queue(self, conn, params):
        chat = self.chats.get(params.get("channel"))
        if chat is None or not chat.loaded or (client := self.live(chat)) is None:
            return await super().resume_queue(conn, params)
        try:
            await client.need()
            await client.release(chat.vendor_id)
        except AcpError as exc:
            raise RpcError(-32000, str(exc)) from exc
        self.publish_queue(chat)
        self.advance_queue(chat)
        return {}

    async def steer(self, chat, lane, way, turn, action):
        number = self.rows.get(chat.key, {}).pop(action["id"], None)
        if number is not None and (client := self.live(chat)) is not None:
            try:
                await client.unqueue(chat.vendor_id, number)  # out of the queue, and into the turn that runs
            except AcpError:  # it started meanwhile
                return self.host.emit(chat.channel, {"type": "chat/pendingMessageRemoved", "kind": "steering", "id": action["id"]})
        await super().steer(chat, lane, way, turn, action)
        if chat.task is not None and self.live(chat) is not None:
            self.advance_queue(chat)  # refused: into Hermes' queue

    async def stop(self, chat, lane):
        if chat.key not in self.sending:
            return await super().stop(chat, lane)
        self.host.spawn(self.stop_after(self.queueing[chat.key], chat, lane))  # nothing else waits for a slow picture

    async def stop_after(self, queueing, chat, lane):
        """A message on its way into the queue is there before the stop holds it."""
        await asyncio.wait({queueing})
        await super().stop(chat, lane)

    # ── back to an earlier message ──

    def rewinds(self, lane):
        return getattr(lane.client, "gateway", False)

    async def app_rewinds(self, chat, lane, at):
        """Hermes' own ``rewind``, as its /undo: it takes the message and what came after it out of the conversation."""
        said = await lane.client.said_by_user(chat.vendor_id)
        which = point_of(self.host.states[chat.channel]["turns"], at, [(told_apart(words)[0], n) for n, (words, _) in enumerate(said)])
        if which is None:
            return None
        await lane.client.back_to(chat.vendor_id, said[which][1])
        return said[:which]

    async def show_rewound(self, chat, stays):
        chat.loaded = False
        await self.show(chat)

    async def dispatch(self, conn, channel, action, seq):
        kind = action.get("type")
        if kind == "session/titleChanged":
            return await self.rename_chat(conn, channel, action, seq)
        chat = self.chats.get(channel)
        if chat is None or kind == "chat/isReadChanged":
            return await super().dispatch(conn, channel, action, seq)
        if self.read_only(chat):
            return self.host.reject(conn, channel, action, seq, READ_ONLY)
        if (client := self.live(chat)) is None:
            return await super().dispatch(conn, channel, action, seq)
        rows = self.rows.get(chat.key, {})
        number = rows.get(action.get("id"))
        moved = kind == "chat/queuedMessagesReordered"
        if moved or number is not None and action.get("kind") == "queued" and kind in ("chat/pendingMessageRemoved", "chat/pendingMessageSet"):
            try:
                if moved:
                    await self.place(chat, client, action.get("order") or [])
                elif kind == "chat/pendingMessageRemoved":
                    await client.unqueue(chat.vendor_id, number)
                elif self._sendable(action.get("message") or {}):
                    await self.place(chat, client, list(rows), action["id"], action["message"])
            except AcpError as exc:
                return self.host.reject(conn, channel, action, seq, str(exc))
            if kind == "chat/pendingMessageRemoved":
                self.rows.get(chat.key, {}).pop(action["id"], None)
        await super().dispatch(conn, channel, action, seq)

    async def place(self, chat, client, order, changed=None, message=None):
        """The waiting messages in this order, one of them with new words. Hermes puts a message given anew at the end of its
        queue, in one step: so every message from the first that isn't in its place any more is given anew, in turn."""
        rows, theirs = self.rows.get(chat.key, {}), self.theirs.get(chat.key, set())
        words = {entry["id"]: entry["message"] for entry in self.host.states[chat.channel].get("queuedMessages") or []}
        here, kept = iter(list(rows)), 0
        order = [ident for ident in order if ident in rows]
        while kept < len(order) and order[kept] != changed and order[kept] in here:
            kept += 1
        again = order[kept:]
        if theirs.intersection(again):
            if changed is None or changed in theirs:
                raise AcpError("A message from another program can only be removed here.")
            again = [changed]
        for ident in again:
            blocks = await self.prompt_blocks(message if ident == changed else words[ident], images=True, folder=chat.folder)
            await client.replace(chat.vendor_id, rows[ident], blocks, f"{ident}~{uuid.uuid4().hex[:8]}")

    # ── names, and closing and opening again (Hermes' archive) ──

    def chat_of(self, channel):
        chat = self.chats.get(str(channel or "").replace("ahp-session:/", "ahp-chat:/", 1))
        if chat is None:
            raise RpcError(NOT_FOUND, "No such chat.")
        return chat

    async def rename_chat(self, conn, channel, action, seq):
        title = " ".join(str(action.get("title") or "").split())
        try:
            chat = self.chat_of(channel)
        except RpcError as exc:
            return self.host.reject(conn, channel, action, seq, str(exc))
        client = self.live(chat)
        if client is None or self.read_only(chat):
            return self.host.reject(conn, channel, action, seq, READ_ONLY if client else "This Hermes doesn't rename a chat from another program.")
        if not title or len(title) > 100:
            return self.host.reject(conn, channel, action, seq, "Use a name of 1 to 100 characters.")
        try:
            await client.rename(chat.vendor_id, title)
        except (AcpError, OSError) as exc:
            taken = False
            with suppress(OSError, ValueError, sqlite3.Error):
                taken = title != chat.title and await asyncio.to_thread(title_taken, self.data_root, chat.lane or "default", title)
            return self.host.reject(conn, channel, action, seq, f"Another Hermes chat is already called “{title}”." if taken else str(exc))
        self.host.accept(conn, channel, {**action, "title": title}, seq)
        self.set_title(chat, title)

    def writable(self, params):
        chat = self.chat_of(params.get("channel"))
        if self.read_only(chat):
            raise RpcError(PERMISSION_DENIED, READ_ONLY)
        if (client := self.live(chat)) is None:
            raise RpcError(INVALID_PARAMS, "This Hermes doesn't close a chat from another program.")
        return chat, client

    def show_archived(self, chat, archived):
        if bool(self.host.states[chat.channel]["status"] & ARCHIVED) != archived:
            self.host.emit(chat.channel, {"type": "chat/isArchivedChanged", "isArchived": archived})
            self.publish_status(chat)

    async def archive(self, chat, client, archived):
        try:
            await client.archive(chat.vendor_id, archived)
        except (AcpError, OSError) as exc:
            raise RpcError(-32000, str(exc)) from exc
        if (facts := self.listed.get((chat.lane, chat.vendor_id))) is not None:
            facts["archived"] = archived
        self.show_archived(chat, archived)

    async def close_chat(self, _conn, params):
        chat, client = self.writable(params)
        stopped = chat.task is not None
        if stopped:
            if not params.get("stop"):
                raise extension_error(CONFLICT, "The chat is working; closing it stops Hermes.", "saint-elmo/needsConfirm")
            task = chat.task
            self.leave_unanswered(chat)
            await self.stop(chat, self.lane_of(chat))
            with suppress(TimeoutError):
                await asyncio.wait_for(asyncio.shield(task), 10)
        if self.listed.get((chat.lane, chat.vendor_id)) or self.host.states[chat.channel]["turns"]:
            await self.archive(chat, client, True)
        else:
            self.show_archived(chat, True)  # nothing was said in it: Hermes keeps no such chat
        return {"ok": True, "sessionId": chat.key, "stopped": stopped}

    async def reopen_chat(self, _conn, params):
        chat, client = self.writable(params)
        await self.archive(chat, client, False)
        return {"ok": True, "sessionId": chat.key}

    async def closed_chats(self, _conn, _params):
        found = {}
        for chat in self.chats.values():
            if self.host.states[chat.channel]["status"] & ARCHIVED:
                found.setdefault(GROUP_PREFIX + chat.lane if self.grouped else str(chat.folder), []).append(
                    {"sessionId": chat.key, "title": chat.title, "agent": "hermes", "lastActiveAt": self.host.states[chat.channel].get("modifiedAt")})
        return {"closed": found}

    def read_says(self, chat, provider, model):
        """The model of a chat that is only read here, from Hermes' own record of it: its gateway opens no such chat."""
        if model:
            chat.said["model"] = model_id(provider, model)
            self.sync_config(chat)

    # ── the helpers of a chat's agent, each with its own chat ──

    async def join_helpers(self, chat, children):
        """Each helper's row (``children_for``) with its chat: the newest are in the list, under the chat they work for."""
        client = self.live(chat)
        if client is None or not children:
            return
        profile = chat.lane or "default"
        natives = [key.partition(":")[2] for key, _ in sorted(children.items(), key=lambda item: -item[1]["startedAt"])][:HELPERS_LISTED]
        known = await self.disk.run("helpers", helpers, self.data_root, profile, natives)
        for native in natives:
            if (facts := known.get(native)) is None:
                continue
            row = children[f"{profile}:{native}"]
            if facts["goal"] and row["title"] == "Delegated agent":
                row["title"] = facts["goal"]
            helper = self.by_vendor.get((chat.lane, native))
            if helper is None:
                client.only_read[native] = (chat.vendor_id, facts["name"])
                helper = Chat(f"{chat.key}.{native}", native, chat.folder, row["title"], lane=chat.lane, listed=True)
                self.parents[helper.key] = chat
                self.host.lists.helper(helper.key, chat.session)  # its row is under that chat, and never by itself
                self.add(helper)
            self.app_title(helper, row["title"])  # Hermes can write its name after the first look
            self.read_says(helper, None, row.get("model"))
            row["chat"] = helper.session

    def helper_changed(self, chat, kind, facts):
        helper = self.by_vendor.get((chat.lane, facts.get("child_session_id")))
        if helper is None or kind == "complete":
            self.host.spawn(self.read_children(chat, active=chat.task is not None))
        if helper is not None and helper.loaded and (
                kind == "complete" or monotonic() - self.read_at.get(helper.key, 0) >= READ_AGAIN_S):
            self.read_at[helper.key] = monotonic()
            self.read_again(helper)

    async def crew(self, _conn, params):
        chat = self.chat_of(params.get("channel"))
        sections = {"managedBy": [], "managing": [], "talkingWith": []}

        def party(other, role, state):
            return {"partyKey": other.session, "role": role, "label": other.title, "agentKind": "hermes", "hostLabel": "Hermes",
                    "status": "unknown" if state == "unverifiable" else state, "openTarget": {"kind": "chat", "sessionId": other.session}}
        if (parent := self.parents.get(chat.key)) is not None:
            sections["managedBy"].append(party(parent, "manager", "working" if parent.task is not None else "unknown"))
        for native, row in self.child_state.get(chat.key, {}).items():
            if (helper := self.by_vendor.get((chat.lane, native.partition(":")[2]))) is not None:
                sections["managing"].append(party(helper, "worker", row["state"]))
        return {"status": "ok", "sections": sections}
