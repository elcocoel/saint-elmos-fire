"""Read-only live mirror of one Orca chat, for a watched pane (split panes).

The lane follows the one selected chat: the one voice and typing go to. A watched
pane shows another chat beside it. Its journal streams through the same hub or
falls back to polling `agentSession.history` when the stream is unavailable.
Both paths publish the lane's item views (`normalize_item`).

One watch per chat, shared by every page watching it, stopped when the last one
leaves. At most MAX_WATCHED chats are watched at once.

A chat's state in a pane that isn't selected (queued messages and anything else about the
state of that chat): the history page's own queue (``queuedMessages``, ``queuePause``, ``nextQueuedMessageId``, as
the lane reads it for the selected chat) goes out as a ``watch_queue`` frame each time it changes and in the
snapshot, beside the approvals waiting (``actionablePromptIds``), so a watched pane draws Orca's queued cards and the
approval card as Orca draws them in every pane. Still read-only: the cards' actions are the engine's card routes.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Awaitable, Callable

from fire_engine import orca_connection, orca_live
from fire_engine.homes.supervisor import split_chat_id
from fire_engine.lane import EMPTY_QUEUE, item_change_key, live_page, queue_of, view_item
from fire_engine.orca_chat import AppAway, OrcaCallError, item_text
from fire_engine.orca_home import SILENT, OrcaOff, OrcaReconnecting
from fire_engine.orca_rpc import OrcaUnavailable

logger = logging.getLogger(__name__)

WATCH_POLL_S = 1.0
WATCH_LIMIT = 50  # the lane's BASELINE_LIMIT: the same window a selected chat starts from
MAX_WATCHED = 6
FIRST_READ_S = 2.0  # a pane waits this long for its chat; then it hears that the app hasn't given it yet

History = Callable[[str, int], Awaitable[dict]]


class TooManyWatches(RuntimeError):
    """Every watch slot is in use."""


class ChatWatch:
    def __init__(self, session_id: str, history: History) -> None:
        self.session_id = session_id
        self._history = history
        self.items: dict[str, dict] = {}
        self._seen: dict[str, tuple] = {}
        self.working = False
        self.actionable: tuple[str, ...] = ()
        self.queue: dict = dict(EMPTY_QUEUE)  # Orca's queued cards for this chat
        self.error: str | None = None
        self.polled = False
        self.read = False  # its app has given the chat: until then no items means nothing is known, not an empty chat
        self.live = False
        self.telling: int | None = None  # an app's chat: which telling its items are from (homes/chat.py)
        self._wake = asyncio.Event()
        self.subscribers: list[asyncio.Queue] = []
        self.first: asyncio.Task | None = None  # the first read, shared by every page that waits for it
        self.task: asyncio.Task | None = None

    def snapshot(self) -> dict:
        items = sorted(self.items.values(), key=lambda i: (i.get("sequence") or 0))
        return {"event": "watch_snapshot", "sessionId": self.session_id, "items": items,
                "working": self.working, "actionablePromptIds": list(self.actionable), "queue": self.queue,
                "error": self.error, "read": self.read}

    async def poll_once(self) -> list[dict]:
        """One history read; the frames for what changed since the last one."""
        frames: list[dict] = []
        try:
            page = await self._history(self.session_id, WATCH_LIMIT)
            if self.polled and page.get("telling") != self.telling:  # its app started again: the same turns, other ids
                page = await self._history(self.session_id, max(WATCH_LIMIT, len(self.items)))
                page["removedItemIds"] = list(set(self.items) - {item.get("itemId") for item in page["items"]})
            self.telling = page.get("telling")
        except OrcaReconnecting:
            return frames  # the shared connection indicator covers this pause
        except (OrcaUnavailable, OrcaCallError) as exc:
            if self.live:
                return []
            if isinstance(exc, AppAway) and exc.coming:
                return self._no_error()  # Fire connects it by itself: the chat and the panel say so already
            if (isinstance(exc, OrcaUnavailable) and split_chat_id(self.session_id) is None
                    and orca_connection.available(orca_live.hub())):
                return frames  # one failed read is not an outage: the paired status stream says whether Orca is up
            # Orca being off, closed or on its way is plain words already; a socket's own words go to the log.
            raw = isinstance(exc, OrcaUnavailable) and not isinstance(exc, OrcaOff)
            error = SILENT if raw else str(exc)
            if self.error != error:
                if raw:
                    logger.info("watch: Orca's chat can't be read: %s", exc)
                self.error = error
                frames.append({"event": "watch_error", "sessionId": self.session_id, "error": self.error})
            self.polled = True
            return frames
        return [] if self.live else self.apply_page(page)

    def _no_error(self) -> list[dict]:
        if self.error is None:
            return []
        self.error = None
        return [{"event": "watch_error", "sessionId": self.session_id, "error": None}]

    def apply_page(self, page: dict) -> list[dict]:
        frames = self._no_error()
        for item in page.get("items") or []:
            item_id = item.get("itemId")
            if not item_id:
                continue
            key = item_change_key(item, item_text(item))
            if self._seen.get(item_id) == key:
                continue
            self._seen[item_id] = key
            view = view_item(item)
            self.items[item_id] = view
            frames.append({"event": "watch_item", "sessionId": self.session_id, "item": view})
        removed = [i for i in page.get("removedItemIds") or [] if i in self.items]
        for item_id in removed:
            self.items.pop(item_id, None)
            self._seen.pop(item_id, None)
        if removed:
            frames.append({"event": "watch_removed", "sessionId": self.session_id, "itemIds": removed})
        working = bool(page.get("working"))
        actionable = tuple(page.get("actionablePromptIds") or ())
        if working != self.working or actionable != self.actionable or not self.read:
            self.working, self.actionable = working, actionable
            frames.append({"event": "watch_state", "sessionId": self.session_id,
                           "working": working, "actionablePromptIds": list(actionable)})
        queue = queue_of(page)
        if queue != self.queue:
            self.queue = queue
            frames.append({"event": "watch_queue", "sessionId": self.session_id, **queue})
        self.polled = self.read = True
        return frames

    def use_journal(self, chat: dict, frame: dict) -> None:
        self.live = True
        self._wake.set()
        page = live_page(chat, WATCH_LIMIT)
        if frame.get("replace"):
            # The stream's new tail is authoritative in its window. Preserve older items already on screen.
            new_ids = {item["itemId"] for item in page["items"]}
            oldest = next((item["sequence"] for item in page["items"] if item.get("sequence") is not None), 0)
            page["removedItemIds"] = [
                i for i, item in self.items.items()
                if i not in new_ids and (frame.get("reset") or item.get("sequence") is None or item["sequence"] >= oldest)
            ]
        else:
            page["removedItemIds"] = frame.get("removedItemIds")
        self.publish(self.apply_page(page))

    def resume_polling(self) -> None:
        self.live = False
        self._wake.set()

    def publish(self, frames: list[dict]) -> None:
        for queue in list(self.subscribers):
            for frame in frames:
                queue.put_nowait(frame)

    def stop(self) -> None:
        for task in (self.first, self.task):
            if task is not None:
                task.cancel()

    async def run(self, sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
                  first: asyncio.Task | None = None) -> None:
        if first is not None:
            self.publish(await first)  # the snapshot went out without it
        while True:
            self._wake.clear()
            if not self.live:
                self.publish(await self.poll_once())
            if self.live:
                await self._wake.wait()
            else:
                await sleep(WATCH_POLL_S)


class WatchHub:
    def __init__(self, history: History, *, limit: int = MAX_WATCHED) -> None:
        self._history = history
        self._limit = limit
        self.watches: dict[str, ChatWatch] = {}
        self._live: orca_live.OrcaLive | None = None
        self._live_client = f"watches-{id(self)}"

    def subscribe(self, session_id: str) -> tuple[ChatWatch, asyncio.Queue]:
        watch = self.watches.get(session_id)
        if watch is None:
            if len(self.watches) >= self._limit:
                raise TooManyWatches(f"at most {self._limit} chats can be watched at once")
            watch = ChatWatch(session_id, self._history)
            self.watches[session_id] = watch
            if self._live is None and (live := orca_live.hub()) is not None:
                self._live = live
                orca_live.add_hook(self.on_live)
            if self._live is not None:
                self._live.want(self._live_client, list(self.watches))
                if (chat := self._live.state.chats.get(session_id)) is not None:
                    watch.use_journal(chat, {"replace": True})
        queue: asyncio.Queue = asyncio.Queue()
        watch.subscribers.append(queue)
        return watch, queue

    async def ready(self, watch: ChatWatch) -> None:
        """Read the chat once before its first snapshot, then keep it live. An app that is slow to answer (it is still
        starting) doesn't hold the snapshot: that says the chat isn't read yet, and the chat follows by itself."""
        late = None
        if not watch.polled:
            if watch.first is None:
                watch.first = asyncio.create_task(watch.poll_once(), name=f"fire-watch-first-{watch.session_id}")
            if (await asyncio.wait({watch.first}, timeout=FIRST_READ_S))[0]:
                watch.first.result()  # the snapshot that follows carries it all
            else:
                late = watch.first
        if watch.task is None or watch.task.done():
            watch.task = asyncio.create_task(watch.run(first=late), name=f"fire-watch-{watch.session_id}")

    def unsubscribe(self, session_id: str, queue: asyncio.Queue) -> None:
        watch = self.watches.get(session_id)
        if watch is None:
            return
        if queue in watch.subscribers:
            watch.subscribers.remove(queue)
        if not watch.subscribers:
            watch.stop()
            self.watches.pop(session_id, None)
            self._sync_live()

    def _sync_live(self) -> None:
        if self._live is None:
            return
        self._live.want(self._live_client, list(self.watches))
        if not self.watches:
            orca_live.remove_hook(self.on_live)
            self._live = None

    def on_live(self, hub: orca_live.OrcaLive, frame: dict) -> None:
        if hub is not self._live:
            return
        kind = frame.get("type")
        if kind == "runtime" and frame.get("restarted"):
            for watch in self.watches.values():
                watch.resume_polling()
        elif kind == "stream" and frame.get("state") != "open":
            key = frame.get("key", "")
            if key.startswith("chat:") and (watch := self.watches.get(key[5:])) is not None:
                watch.resume_polling()
        elif kind == "chat":
            session_id = frame.get("sessionId") or (frame.get("chat") or {}).get("sessionId")
            if (watch := self.watches.get(session_id)) is not None and (chat := hub.state.chats.get(session_id)) is not None:
                watch.use_journal(chat, frame)

    async def close(self) -> None:
        for watch in list(self.watches.values()):
            watch.stop()
        self.watches.clear()
        self._sync_live()
