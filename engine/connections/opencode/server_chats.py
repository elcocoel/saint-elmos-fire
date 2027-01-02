"""What OpenCode's own server adds to its chats in Fire, on the shared bridge: the queue lives in the app, a turn can begin
there, a chat is followed wherever it runs, and it is renamed by the shared form. A chat on ACP is the shared bridge's as is.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging

from fire_engine import acp_dialect
from fire_engine.acp_client import AcpError
from fire_engine.acp_home import AcpHome, goal_word, point_of, told_apart
from fire_engine.fire_folder import fire_folder
from saint_elmo_kit.host import RpcError
from saint_elmo_kit.notice import notice_part
from saint_elmo_kit.plain_error import app_reason
from saint_elmo_kit.pictures import of_message
from saint_elmo_kit.tool_facts import steered_id, steered_part

import chat_forms as forms
from native import NativeError, NativeHttpError
from server_client import ServerClient

logger = logging.getLogger(__name__)
CONTINUED = {"text": "OpenCode continued on its own.", "origin": {"kind": "systemNotification"}}


def goals_given(messages, typed):
    """Where a goal began: the message OpenCode wrote in its own words for a "/goal", and the user's line (of ``typed``) whose
    words it repeats. It marks each with its goal; those after the first only go on with it."""
    found, known = {}, set()
    given = sorted((line for line in set(typed) if (forms.slash(line) or ("", ""))[0] == "goal" and forms.slash(line)[1]), key=len, reverse=True)
    for n, message in enumerate(messages):
        mark = message.get("metadata") or {}
        if message["type"] != "synthetic" or mark.get("source") != "goal" or mark.get("goalID") in known:
            continue
        known.add(mark.get("goalID"))
        words = " ".join(forms.said(message).split())
        if line := next((line for line in given if forms.slash(line)[1] in words), None):
            found[n] = line
    return found


class ServerChats(AcpHome):
    def __init__(self, host, client, *args, **kwargs):
        super().__init__(host, client, *args, **kwargs)
        #: OpenCode's own server, when this version's carries a chat; None: ACP.
        self.server = client if isinstance(client, ServerClient) else None
        #: One change at a time to what the app's lists show, and how many there were: a page read before one says nothing
        #: any more (it has the old name).
        self.census_lock, self.edits = asyncio.Lock(), 0
        #: Chats running in the app that the list doesn't name yet.
        self.unlisted = set()
        if self.server:
            self.server.home = self

    def thread_of(self, chat):
        return self.server.threads.get(chat.vendor_id) if self.server and chat else None

    def chat_of(self, sid):
        return self.by_vendor.get((self.primary.key, sid))

    # ── opening and following ──

    async def start(self):
        await super().start()
        if self.server:
            await self.follow_running()
            with contextlib.suppress(NativeError):  # what a new chat would start with, before there is one
                self.learn({"configOptions": (await self.server.catalog(str(fire_folder()))).options(None, None)})

    async def create_session(self, conn, params):
        answer = await super().create_session(conn, params)
        self.follow(self.chats["ahp-chat:/" + params["channel"].removeprefix("ahp-session:/")])
        return answer

    async def load(self, chat):
        await super().load(chat)
        self.follow(chat)

    def follow(self, chat):
        if chat.loaded and (thread := self.thread_of(chat)):
            thread.follow()

    def lists_changed(self):
        self.list_changed(self.primary)

    def runs(self, sid):
        """A turn began in the app: its chat is opened and followed, so its row and its words are live."""
        chat = self.chat_of(sid)
        if chat is None:
            self.unlisted.add(sid)
            if self.primary.list is None:
                return
            self.host.spawn(self.bring(sid))
        elif not chat.loaded:
            self.host.spawn(self.open_running(chat))

    async def bring(self, sid):
        """A chat that runs has its row at once, however old it is; one that isn't in the lists yet has it with them."""
        with contextlib.suppress(AcpError, NativeError, OSError, TimeoutError, KeyError):
            if await self.primary.list.reach(self.key_of(self.primary, sid)) and self.chat_of(sid):
                self.unlisted.discard(sid)
                return self.runs(sid)
        self.lists_changed()

    async def open_running(self, chat):
        with contextlib.suppress(AcpError, OSError, TimeoutError):
            await self.load(chat)

    async def follow_running(self):
        """After the lists were read: the chats that run now, those that began before Fire knew them included."""
        try:
            running = await self.server.running()
        except NativeError:
            return
        for sid in running | self.unlisted:
            if self.chat_of(sid) or sid not in self.unlisted:
                self.unlisted.discard(sid)
                self.runs(sid)

    def changed_elsewhere(self, chat, updated):
        thread = self.thread_of(chat)
        if thread is None:
            return super().changed_elsewhere(chat, updated)
        if updated and updated != chat.updated:
            chat.updated = updated
            if chat.task is None and thread.run is None:
                thread.read_again()  # another OpenCode, on neither server Fire hears, may have written in it

    def app_title(self, chat, title):
        if self.server:
            chat.named = False  # a name the user gave is the app's own name there
        super().app_title(chat, title)

    # ── back to an earlier message ──

    def announced(self):
        return {**super().announced(), **({"rewind": True} if self.rewinds(self.primary) else {})}

    def rewinds(self, lane):
        return bool(self.server and self.server.rewinds)

    async def app_rewinds(self, chat, lane, at):
        """The server names every message: its own id is asked for, and the chat goes on after the last one that stays."""
        try:
            messages, _ = await self.server._messages(chat.vendor_id, None)
        except NativeError as exc:
            raise AcpError(getattr(exc, "said", None) or "OpenCode's server didn't answer.") from exc
        turns = self.host.states[chat.channel]["turns"]
        goals = goals_given(messages, [turn["message"]["text"] for turn in turns])
        which = point_of(turns, at, [(goals.get(n) or told_apart(forms.said(message))[0], n) for n, message in enumerate(messages)
                                     if message["type"] == "user" or n in goals])
        if which is None:
            return None
        await self.server.rewind(chat.vendor_id, messages[which]["id"])
        self.server.forget(chat.vendor_id)  # what it followed is gone
        chat.seen, chat.loaded = messages[which - 1]["id"] if which else None, False
        return messages[:which]

    async def show_rewound(self, chat, stays):
        await self.load(chat)

    # ── what Fire has shown of a chat, across its restarts ──

    def seen(self, sid):
        chat = self.chat_of(sid)
        return chat.seen if chat else None

    def save(self, chat, **kept):
        if thread := self.thread_of(chat):
            chat.seen = thread.seen
        elif not self.server:
            chat.seen = None  # over ACP nothing says it: the server reads the chat whole next time
        super().save(chat, **kept)

    def replayed_continuation(self, thread, message):
        chat = self.chat_of(thread.id)
        self.end_replayed_turn(chat)
        chat.said_at = acp_dialect.said_at({"_meta": {"saidAt": (message.get("time") or {}).get("created")}})
        self.emit(chat, "turnStarted", f"history-{len(chat.replayed)}", startedAt=self.replayed_at(chat),
                  message=CONTINUED if message["type"] == "assistant" else {**CONTINUED, "text": ""})  # a /compact is the user's

    def shortened(self, thread, compaction):
        """OpenCode shortened the chat: the words of its own window."""
        chat = self.chat_of(thread.id)
        if turn := self.state_of(chat).get("activeTurn"):
            words = "Provider compaction" if (compaction.get("native") or {}).get("messages") else "Compaction"
            self.emit(chat, "responsePart", turn["id"], part=notice_part(words, "compaction"))

    # ── the turn's own message goes first ──

    def _start_prompt(self, chat, turn, message):
        super()._start_prompt(chat, turn, message)
        if message is not None and (thread := self.thread_of(chat)):
            thread.coming = coming = asyncio.get_running_loop().create_future()
            chat.task.add_done_callback(lambda _: self.first_is_there(thread, coming))
            self.publish_queue(chat)  # a turn runs: what waits goes on after it

    def first_is_there(self, thread, coming=None):
        """The app has the message the turn began with (or the turn is over without): what the user sent since may go."""
        coming = coming or thread.coming
        if coming and not coming.done():
            coming.set_result(None)
            self.queue_shown(thread)

    def stopped(self, thread):
        """Whether the user stopped the turn before its message was ready to go."""
        chat = self.chat_of(thread.id)
        return chat is not None and chat.stopped

    def asks_in(self, thread):
        """Whether the turn a question was in is still there: then no answer is the user's own."""
        chat = self.chat_of(thread.id)
        return chat is not None and not chat.stopped and self.turn_of(chat) is not None

    # ── turns the app began, and the user's words written there ──

    def turn_began(self, thread, item):
        """A turn begins in the app: a message from its queue (Fire's or the app's own), one typed in the app, or none.
        False when Fire's own prompt is on its way to the app: the words go into that turn."""
        chat = self.chat_of(thread.id)
        if chat.aside:  # one is there for a sub-agent's request: it goes on in that
            chat.aside = False
            thread.run.over.add_done_callback(lambda over: _pass_on(over, chat.own_turn))
        if chat.task is not None:
            if item is not None:
                self.words_added(thread, item)
            return False
        page = thread.pages.get(item["id"], item["id"]) if item else None
        waiting = next((m for m in self.host.states[chat.channel].get("queuedMessages") or [] if m["id"] == page), None)
        message = (CONTINUED if item is None else waiting["message"] if waiting
                   else self.typed_there(item))
        self.begin_turn(chat, message, waiting)
        return True

    def typed_there(self, item):
        """A message written in the app itself, with its pictures."""
        words, seen = forms.said_with(item["payload"])
        kept = [path for block in seen if (path := self.pictures.keep(block["data"], block["uri"]))]
        return {"text": words, "origin": {"kind": "user"}, **({"attachments": [of_message(path) for path in kept]} if kept else {})}

    def words_added(self, thread, item):
        """The app took words into the running turn: those the user added in Fire, or some written in the app itself."""
        chat, page = self.chat_of(thread.id), thread.pages.get(item["id"])
        if (turn := self.turn_of(chat)) is None:
            return
        if any(m["id"] == page for m in self.steering(chat)):
            self.taken_in(chat, turn, page)
        else:
            self.emit(chat, "responsePart", turn, part=steered_part(steered_id(item["id"]), (said := self.typed_there(item))["text"], said.get("attachments")))

    async def hand_over(self, chat, lane, way, turn, message):
        """Words for the running turn. OpenCode says itself when it takes them in: ``words_added``."""
        thread = self.thread_of(chat)
        if thread is None:
            return await super().hand_over(chat, lane, way, turn, message)
        ident, thread.promoting = thread.promoting, None
        if thread.coming:
            await asyncio.wait({thread.coming})
        try:
            if ident is not None:
                await self.server.promote(thread, ident)
            else:
                page = next(m["id"] for m in self.steering(chat) if m["message"] == message and m["id"] not in thread.pages.values())
                await self.server.send_words(thread, await self.prompt_blocks(message, images=True, folder=chat.folder), "steer", page=page)
        except NativeError:
            return False
        return None

    def say(self, chat, turn, kind, text, message):
        """The server names every piece of a message: its words go on where it began, whatever came after that."""
        part = next((part for part in turn["responseParts"] if message and chat.messages.get(part.get("id")) == message), None)
        if self.server is None or part is None:
            return super().say(chat, turn, kind, text, message)
        self.emit(chat, "delta" if kind == "markdown" else "reasoning", turn["id"], partId=part["id"], content=text)

    async def turn_over(self, thread):
        """The bridge has closed the turn: the next one may begin."""
        chat = self.chat_of(thread.id)
        while chat is not None and chat.task is not None and not chat.aside:  # one that stays for a sub-agent's request holds nothing up
            await asyncio.wait({chat.task}, timeout=0.05)

    async def choose_again(self, chat, lane, chosen):
        if (thread := self.thread_of(chat)) is None or not thread.model:  # its server keeps a chat's own model and agent
            await super().choose_again(chat, lane, chosen)

    def settings_are(self, thread, catalog):
        """The model, effort and agent this chat has in the app, wherever they were chosen."""
        chat, options = self.chat_of(thread.id), {"configOptions": catalog.options(thread.model, thread.agent)}
        if not options["configOptions"]:
            return
        self.learn({"configOptions": catalog.options(None, None)}, new=self.primary.model_default is None)
        if chat is None:
            return
        self.read_effort(chat, options)
        said = [option for option in options["configOptions"] if (thread.agent if option["id"] == "mode" else thread.model)]
        self.hear(chat, {"configOptions": said})  # not what the catalogue fills in for one the app didn't name
        if (thread.model or {}).get("variant"):
            chat.settings[acp_dialect.EFFORT] = chat.said.get(acp_dialect.EFFORT)
        self.keep(chat)
        if chat.channel in self.host.states:
            self.sync_config(chat)

    # ── the queue: the app's own ──

    @staticmethod
    def inbox_id(thread, page):
        """The app's id for a message the page shows as waiting; None for one that never went there."""
        return next((ident for ident, shown in thread.pages.items() if shown == page), None)

    def queue_shown(self, thread):
        """The page's queue is the app's: messages queued in the app itself are in it, and those gone from there leave."""
        chat = self.chat_of(thread.id)
        if chat is None or chat.channel not in self.host.states or chat.history is not None:
            return
        stopped = thread.paused and thread.run is None
        for message in self.steering(chat) if stopped else ():
            if self.inbox_id(thread, message["id"]) in thread.waiting:
                self.keep_steered(chat, message["id"])  # the turn ended before it took them in: they wait there, and here
        waiting = {thread.pages.get(ident, ident): item for ident, item in thread.waiting.items()
                   if item["type"] == "user" and ident not in thread.removed and (stopped or item["delivery"] == "queue")}
        on_page, sent = [m["id"] for m in self.queued(chat)], {m["id"] for m in self.steering(chat)}
        for ident, page in list(thread.pages.items()):
            if ident in thread.gone or ident in thread.handled:
                del thread.pages[ident]
                if page in on_page:
                    self.host.emit(chat.channel, {"type": "chat/pendingMessageRemoved", "kind": "queued", "id": page})
        for page, item in waiting.items():
            if page not in on_page and page not in sent:  # the user sent it, and the app hasn't said so yet
                thread.pages[item["id"]] = page
                self.host.emit(chat.channel, {"type": "chat/pendingMessageSet", "kind": "queued", "id": page,
                                              "message": self.typed_there(item)})
        self.publish_queue(chat, thread.paused if thread.run is None and chat.task is None else None)
        thread.gone.clear()
        if not thread.doubted and any(m["id"] not in waiting for m in self.queued(chat)):
            self.advance_queue(chat)

    def app_keeps_queue(self, chat):
        return self.thread_of(chat) is not None

    def advance_queue(self, chat):
        thread = self.thread_of(chat)
        if thread is None:
            return super().advance_queue(chat)
        self.host.spawn(self.queue_words(chat, thread))

    async def queue_words(self, chat, thread, resumed=False):
        """What the page queued goes to the app's own queue, in its order. A "/" command can't wait there: it waits here
        with what follows it, and goes when the chat is free. ``resumed``: what waits there goes on, as the user says."""
        async with thread.lock:
            if resumed and chat.task is None and thread.run is None and any(
                    item["type"] == "user" and ident not in thread.removed for ident, item in thread.waiting.items()):
                return await self.server.go_on(thread)
            for message in self.queued(chat):
                ident = self.inbox_id(thread, message["id"])
                if ident in thread.waiting or ident in thread.handled or message not in self.queued(chat):
                    continue
                command = forms.slash(str(message["message"].get("text") or ""))
                try:
                    catalog = await self.server.catalog(thread.folder)
                    if command and command[0] in {forms.COMPACT, *(row["name"] for row in catalog.commands)}:
                        if thread.run is None and chat.task is None and not thread.waiting and not thread.paused:
                            super().advance_queue(chat)
                        return
                    blocks = await self.prompt_blocks(message["message"], images=True, folder=chat.folder)
                    if thread.coming and not thread.coming.done():
                        return  # they go once the turn's own message is there
                    await self.server.send_words(thread, blocks, "queue", page=message["id"], ident=ident)
                except NativeError as exc:
                    logger.warning("OpenCode didn't take a waiting message: %s", exc)
                    return  # it stays on the page, and goes when the server is back

    async def resume_queue(self, conn, params):
        chat = self.chats.get(params.get("channel"))
        thread = self.thread_of(chat)
        if thread is None:
            return await super().resume_queue(conn, params)
        thread.paused = None
        try:
            await self.queue_words(chat, thread, resumed=True)
        except NativeError as exc:
            if getattr(exc, "status", None) in (404, 409):
                return {}  # taken up already: it goes on
            raise RpcError(-32000, app_reason(getattr(exc, "said", None), "OpenCode didn't go on with the queue.")) from exc
        return {}

    async def change_goal(self, chat, lane, change):
        thread = self.thread_of(chat)
        if thread is None:
            return await super().change_goal(chat, lane, change)
        try:
            await self.server.change_goal(thread, goal_word(change))
        except NativeError as exc:
            raise AcpError(app_reason(getattr(exc, "said", None), "OpenCode didn’t change the goal.")) from exc

    async def dispatch(self, conn, channel, action, seq):
        kind = action.get("type")
        if kind == "session/titleChanged":
            return await self.rename(conn, channel, action, seq)
        chat = self.chats.get(channel)
        thread = self.thread_of(chat)
        if thread is None or not chat.loaded or kind not in ("chat/pendingMessageSet", "chat/pendingMessageRemoved",
                                                             "chat/queuedMessagesReordered"):
            return await super().dispatch(conn, channel, action, seq)
        if kind == "chat/queuedMessagesReordered":
            return self.host.reject(conn, channel, action, seq, "OpenCode keeps the order its messages were queued in.")
        if action["id"] not in {message["id"] for message in self.queued(chat)}:
            return await super().dispatch(conn, channel, action, seq)
        async with thread.lock:  # it may be on its way to the app: only then is it known what waits there
            if action["id"] not in {message["id"] for message in self.queued(chat)}:
                return self.host.reject(conn, channel, action, seq, "OpenCode has already taken the message.")
            await self.change_waiting(conn, chat, thread, action, seq)

    async def change_waiting(self, conn, chat, thread, action, seq):
        """The user takes a waiting message out of the queue, or sends it now."""
        channel, ident = chat.channel, self.inbox_id(thread, action["id"])
        if action["type"] == "chat/pendingMessageRemoved":
            if ident:
                try:
                    await self.server.drop_waiting(thread, ident)
                except NativeError:
                    return self.host.reject(conn, channel, action, seq, "OpenCode didn't remove the message.")
                thread.removed.add(ident)
        elif ident:
            if action.get("kind") != "steering":
                return self.host.reject(conn, channel, action, seq, "OpenCode can't change a waiting message.")
            if thread.run is None:  # after a stop: it goes now, and the rest follows
                thread.paused = None
                try:
                    await self.server.go_on(thread, ident)
                except NativeError:
                    return self.host.reject(conn, channel, action, seq, "OpenCode didn't send the message.")
                return self.host.accept(conn, channel, {**action, "kind": "queued"}, seq)
            thread.promoting = ident
        await super().dispatch(conn, channel, action, seq)

    # ── the name: the app's own, by the shared form ──

    async def rename(self, conn, channel, action, seq):
        chat, title = next((c for c in self.chats.values() if c.session == channel), None), str(action.get("title") or "").strip()
        if chat is None or not 0 < len(title) <= 300:
            return self.host.reject(conn, channel, action, seq, "Give the chat a name of up to 300 characters.")
        async with self.census_lock:
            try:
                title = await self.name_in_app(chat, title)
            except (NativeError, KeyError, TypeError) as exc:
                said = exc.said if isinstance(exc, NativeHttpError) else None
                return self.host.reject(conn, channel, action, seq, said or "OpenCode didn't take the name.")
            self.edits += 1
            self.host.accept(conn, channel, {**action, "title": title}, seq)
            self.set_title(chat, title)

    async def name_in_app(self, chat, title):
        """Give the chat its name in the app, and say what it is called there now."""
        raise NotImplementedError

    # ── approvals and questions answered in the app itself ──

    def ask_settled(self, thread, kind, data, answer):
        """The card shows what the user answered in the app; one withdrawn there closes as cancelled."""
        chat = self.chat_of(thread.id)
        active = self.host.states[chat.channel].get("activeTurn") if chat else None
        if not active:
            return
        if kind == "permission":
            call = data["id"] if not data.get("source") else data["source"]["id"]
            call = forms.child_call(data) if data["sessionID"] != thread.id else call
            future, _ = chat.permissions.get(call) or (None, None)
            if future and not future.done():
                self.emit(chat, "toolCallConfirmed", active["id"], toolCallId=call, approved=answer != "reject",
                          selectedOptionId=answer, **({"confirmed": "user-action"} if answer != "reject" else {"reason": "denied"}))
                future.set_result(answer)
            return
        future = chat.questions.get(data["id"])
        if future and not future.done():
            if answer is not None:
                self.host.emit(chat.channel, {"type": "chat/inputCompleted", "requestId": data["id"], "response": "accept",
                                              "answers": forms.form_given(data, answer)})
                self.publish_status(chat)
            future.set_result(None)


def _pass_on(over, own_turn):
    """How the app's turn ended is how the one on screen ends."""
    if own_turn is None or own_turn.done():
        return
    if error := over.exception():
        own_turn.set_exception(error)
    else:
        own_turn.set_result(over.result()["stopReason"])
