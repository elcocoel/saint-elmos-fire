"""An app's old chats, the newest first, a batch at a time: the one way for every connection, Orca's included.

How many chats somebody has doesn't matter. An app is connected, and takes a new chat, before one of them is read. Then:

* the newest are read first and shown as soon as each batch is here, until ``ROOM`` of them are; archived ones after those;
* what was read last stays shown while the app is asked again. After the first reading that stops at the first batch with
  nothing new in it;
* a batch that fails or never answers is asked for again, soon at first; nothing else waits for it, or ends with it;
* what is older is read when the user goes looking: a batch further down (``more``), by words (``find``), or the one chat that
  is opened (``reach``). None of the three waits behind a reading that is under way;
* what is held never grows with the app's list. The oldest go again as new ones come, but for those that ``stay``;
* the app's own helpers are not among them (``helper_chats``): not in a batch, a search, or a change the app tells of. One that
  works for a chat (``Row.parent``), or that somebody opens, is shown to the bridge all the same, marked, for the chat it hangs
  under, whichever of the two is read first. A stretch of nothing but helpers is read past; an app that can list them apart
  (``apart``) is asked for the user's chats first, so none of those waits behind them.

An app says how to read its next batch (``read``) and how to show chats (``show``); the rest is here. ``Lists`` puts a
bridge's lists behind AHP's own ``listSessions``.
"""

from __future__ import annotations

import asyncio
import inspect
import itertools
import logging
from collections import OrderedDict
from contextlib import suppress
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, NamedTuple

from saint_elmo_kit import helper_chats
from saint_elmo_kit.helper_chats import MARK, Marks, is_helper

logger = logging.getLogger(__name__)

#: How many of an app's chats are read before the user goes looking: what the side panel shows of an app.
ROOM = 200
#: How many are shown, and read further down, at a time.
BATCH = 50
#: How long the app may take over one batch, and over looking for something.
ANSWER_S, LOOK_S = 20.0, 8.0
#: How often the newest are asked for again, and how soon after a reading that failed (doubling up to that).
EVERY_S, RETRY_S = 120.0, 5.0
#: How soon the chats that couldn't be shown yet (one is being started) are read again (doubling up to ``RETRY_S``).
LATER_S = 0.3
#: How many found or opened chats stay, and how many one search brings.
ASKED, FOUND = 200, 50
#: An app that hands its chats over in no order is read this many batches far, and the newest of those are kept.
UNSORTED = 10
#: The end of a list that goes on without a chat that is new to it.
SAME = 3
#: How many helpers a list remembers having read past, so asking again stops where nothing is new.
PASSED = 5_000
#: How many helpers wait for the chat they hang under to be listed.
WAITING = 1_000


class Row(NamedTuple):
    """One chat as the app lists it. ``when``: when it was last used, in anything that sorts; ``said``: what else would
    make its row another one (its title, whether it is archived); ``text``: what a search looks in; ``item``: the app's own.
    ``marks``: the app's fields that tell its helpers from the user's chats; ``parent``: the key of the chat it works for. ``first``: what
    the user said first; ``spoken``: how many messages are the user's and how many there are, or what counts them."""
    key: str
    when: Any
    item: Any
    said: Any = None
    text: str = ""
    marks: dict | None = None
    parent: str | None = None
    first: str = ""
    spoken: tuple[int, int] | Callable[[], Awaitable[tuple[int, int] | None]] | None = None


@dataclass(frozen=True)
class _Within:
    """Further down in a batch that was larger than one of ours."""
    cursor: Any
    skip: int


@dataclass(frozen=True)
class _Apart:
    """In the helpers an app lists apart, which come after the rest."""
    cursor: Any = None


def matches(text: str, words: str) -> bool:
    text = text.casefold()
    return all(word in text for word in words.casefold().split())


async def _settled(value):
    return await value if inspect.isawaitable(value) else value


def first_words(text) -> str:
    """What a chat is called until its app or the user names it: the words of its first message."""
    return " ".join(str(text or "").split())[:80].rstrip()


class ChatList:
    """One list of one app.

    ``read(cursor)`` answers ``(rows, next)``: the batch at ``cursor`` (None: the newest) and the cursor of the one after
    it, None at the end. ``show(items)`` puts chats on screen, or brings them up to date; it answers with the items it can't
    show yet, if any (they are read again soon). ``drop(key)`` takes one off;
    ``stays(key)`` says it must not go (it is open, works, or waits for the user). ``search(words, limit)`` and ``one(key)``
    ask the app itself, where it can answer that; else the list is gone through. ``after``: the list this one waits for (the
    archived chats wait for the others); a chat that moves between the two is in the one it was read in last. ``told``:
    the app says when its list changes, so it is not asked again by the clock. ``answer``: how long one batch may take.
    ``marks``: which of the app's markings make a chat a helper (its ``features.json``). ``apart``: reads as ``read`` does, but
    what the app began itself, where it can list that apart and ``read`` leaves it out. It is read after the others, as far
    down as they are, and nothing waits for it; one the user went on with is a chat like the others."""

    def __init__(self, name: str, read: Callable[[Any], Awaitable[tuple[list[Row], Any]]],
                 show: Callable[[list], Any], *, drop: Callable[[str], Any] | None = None,
                 stays: Callable[[str], bool] = lambda key: False,
                 search: Callable[[str, int], Awaitable[list[Row]]] | None = None,
                 one: Callable[[str], Awaitable[Row | None]] | None = None,
                 after: "ChatList | None" = None, told: bool = False, answer: float = ANSWER_S,
                 marks: Marks = Marks(), apart: Callable[[Any], Awaitable[tuple[list[Row], Any]]] | None = None) -> None:
        self.name = name
        self.read, self.show, self._drop, self._stays = read, show, drop, stays
        self._search, self._one, self._after, self._marks, self._apart = search, one, after, marks, apart
        self._apart_read = False  # as far down as the others
        self.lists: Lists | None = None
        self.room, self.every, self.answer = ROOM, None if told else EVERY_S, answer
        self._beside = after
        if after is not None:
            after._beside = self
        self.held: dict[str, tuple[Any, Any]] = {}  # key -> (when, said), what is shown
        self.helpers: dict[str, tuple[Any, Any]] = {}  # the same, for the helpers that are here for another chat
        self.passed: OrderedDict[str, tuple[Any, Any]] = OrderedDict()  # every helper read past
        self.hanging: dict[str, Row] = {}  # those of ``helpers`` with a row under their chat
        self.waiting: OrderedDict[str, Row] = OrderedDict()  # the ones left out: they come with their chat
        self.asked: OrderedDict[str, None] = OrderedDict()  # found or opened: they stay a while
        self.tried = asyncio.Event()  # the first reading is over, however it went
        self.failed: str | None = None  # why the last reading failed
        self._below: Any = None  # where the list goes on under what is held
        self._full = False  # read down to ``room``, or to the end
        self._gap = False  # some went again: what is held and what is below it no longer meet
        self._later = False  # some couldn't be shown yet
        self._changed = asyncio.Event()
        self._reading = asyncio.Lock()

    # ── following ────────────────────────────────────────────────────────────

    def changed(self) -> None:
        """Something in the app's list is another one now: ask for the newest again."""
        self._changed.set()

    def again(self) -> None:
        """The list is another one now (it is read some other way): the next reading goes down to ``room`` again."""
        self._full = False
        self.held = dict.fromkeys(self.held, (None, None))
        self.changed()

    async def follow(self) -> None:
        """Read the newest, and keep them as they are in the app. Never ends, whatever the app answers."""
        if self._after is not None:
            await self._after.tried.wait()
        retry, later = RETRY_S, LATER_S
        while True:
            self._changed.clear()
            self._later = False
            wait, retry = (self.every, RETRY_S) if await self.refresh() else (retry, min(retry * 2, EVERY_S))
            if self._later and self.failed is None:
                wait, later, self._full = later, min(later * 2, RETRY_S), False
            else:
                later = LATER_S
            with suppress(TimeoutError):
                await asyncio.wait_for(self._changed.wait(), wait)
            await asyncio.sleep(0.05)  # what comes in a bunch is read once

    async def came(self, rows: list[Row] | Awaitable[list[Row]]) -> None:
        """The app said of these that they changed: nothing else is read for it. ``rows`` can be the reading of them. When that
        or showing them fails, the newest are asked for again instead: the app says it once, and a list that is ``told`` has no clock."""
        try:
            await self._take((await self._read_past(await _settled(rows)))[0])
        except Exception as exc:  # noqa: BLE001 - whoever follows the app goes on
            logger.warning("%s: chats that changed didn't read (%s)", self.name, str(exc) or type(exc).__name__,
                           exc_info=not isinstance(exc, OSError))
            self.changed()
        if self._later:
            self.changed()
        self._trim()

    async def refresh(self) -> bool:
        """The newest once: down to ``room`` the first time, then as far as there is news. False: the app didn't answer."""
        try:
            async with self._reading:
                self._apart_read = self._apart_read and self._full
                await self._newest()
            self.tried.set()
            if self._apart is not None:
                await self._read_apart()
            self.failed = None
        except Exception as exc:  # noqa: BLE001 - whatever an app does here, its new chats and its open ones go on
            self.failed = str(exc) or type(exc).__name__
            logger.warning("%s: its list of chats didn't read (%s)", self.name, self.failed,
                           exc_info=isinstance(exc, (TypeError, AttributeError, LookupError)))
        finally:
            self.tried.set()
        return self.failed is None

    async def _newest(self) -> None:
        seen: set[str] = set()
        lowest, unsorted, same, batches, chats = None, False, 0, 0, 0
        async for rows, below in self._batches(None):
            unread = [row for row in rows if row.key not in seen]
            seen.update(row.key for row in unread)
            times = [row.when for row in unread if row.when is not None]
            unsorted = unsorted or bool(times) and lowest is not None and max(times) > lowest
            lowest = min(times) if times else lowest
            mine, news = await self._read_past(unread)
            chats += len(mine)
            batches += bool(mine) or not unread
            news = await self._take(mine) or news
            same = 0 if unread or not rows else same + 1
            if below is None or same >= SAME:
                self._below, self._full, self._gap = None, True, False
                break
            enough = batches >= UNSORTED if unsorted else chats >= self.room
            if enough or self._full and not news and not unsorted:
                if enough:
                    self._below, self._gap = below, False
                self._full = True
                break
        self._trim()

    async def _read_apart(self) -> None:
        """The helpers the app lists apart, as far down as the chats that are here."""
        times = [when for key, (when, _) in self.held.items() if when is not None and key not in self.asked]
        lowest = min(times, default=None) if self._below is not None else None
        before, self._apart_read = self._apart_read, True  # looking further meanwhile asks for it again
        try:
            async for rows, below in self._batches(None, self._apart):
                mine, news = await self._read_past(rows)
                news = await self._take(mine) or news
                passed = lowest is not None and any(row.when is not None and row.when < lowest for row in rows)
                if below is None or passed or before and not news:
                    break
        except BaseException:
            self._apart_read = False
            raise
        self._trim()

    async def _everything(self, cursor):
        """The list from ``cursor`` on, and what the app lists apart after it."""
        if not isinstance(cursor, _Apart):
            async for rows, below in self._batches(cursor):
                yield rows, _Apart() if below is None and self._apart is not None else below
            if self._apart is None:
                return
            cursor = _Apart()
        async for rows, below in self._batches(cursor.cursor, self._apart):
            yield rows, None if below is None else _Apart(below)

    async def _batches(self, cursor, read=None):
        """The list from ``cursor`` on, each batch with the cursor of the one after it."""
        read = read or self.read
        while True:
            at, skip = (cursor.cursor, cursor.skip) if isinstance(cursor, _Within) else (cursor, 0)
            rows, upcoming = await asyncio.wait_for(read(at), self.answer)
            upcoming = None if upcoming == at else upcoming
            if all(row.when is not None for row in rows):
                rows = sorted(rows, key=lambda row: row.when, reverse=True)
            for start in range(skip, max(len(rows), skip + 1), BATCH):
                end = start + BATCH
                yield rows[start:end], _Within(at, end) if end < len(rows) else upcoming
            if upcoming is None:
                return
            cursor = upcoming

    # ── the app's own helpers ────────────────────────────────────────────────

    async def only_chats(self, rows: list[Row]) -> list[Row]:
        """These without the app's helpers."""
        return [row for row, helper in zip(rows, await asyncio.gather(*map(self._is_helper, rows))) if not helper]

    async def _is_helper(self, row: Row) -> bool:
        if self._marks(row.marks):
            return True
        if not helper_chats.may_be_a_run(row.first):
            return False
        for known, answer in ((self.passed, True), (self.held, False)):
            if known.get(row.key) == (row.when, row.said):
                return answer
        spoken = row.spoken
        if callable(spoken):
            try:
                spoken = await asyncio.wait_for(spoken(), self.answer)
            except Exception as exc:  # noqa: BLE001 - a chat nobody could count stays
                logger.info("%s: %s couldn't be counted (%s)", self.name, row.key, str(exc) or type(exc).__name__)
                return False
        return spoken is not None and helper_chats.is_a_run(row.first, *spoken)

    async def _read_past(self, rows: list[Row]) -> tuple[list[Row], bool]:
        """The user's own chats among these, and whether there was a helper that is new, or another one now."""
        mine = await self.only_chats(rows)
        chats = {row.key for row in mine}
        for key in chats & self.passed.keys():  # somebody went on with it: it is a chat from now on
            self._no_helper(key)
        news = [row for row in rows if row.key not in chats and self.passed.get(row.key) != (row.when, row.said)]
        for row in news:
            self.passed[row.key] = (row.when, row.said)
            self.passed.move_to_end(row.key)
            if self.held.pop(row.key, None) is not None:
                if self._drop is not None and not self._stays(row.key):
                    self._drop(row.key)
        full = len(self.helpers) >= self.room and min((when for when, _ in self.helpers.values() if when is not None), default=None)
        come = [row for row in news if row.parent and (not full or row.key in self.helpers or row.when is not None and row.when > full
                                                       or self._marks.hangs(row.marks) and self._here(row.parent))]
        coming = {row.key for row in come}
        for row in news:
            if row.parent and row.key not in coming:
                self._wait(row)
        await self._show_helpers(come)
        self._trim_helpers()
        return mine, bool(news)

    def _here(self, key: str) -> bool:
        return self.lists is not None and f"ahp-session:/{key}" in self.lists.host.sessions

    def _wait(self, row: Row) -> None:
        if self._marks.hangs(row.marks):
            self.waiting[row.key] = row
            self.waiting.move_to_end(row.key)
            while len(self.waiting) > WAITING:
                self.waiting.popitem(last=False)

    async def _bring(self, chats: list[Row]) -> None:
        """The helpers that waited for these to be listed."""
        keys = {row.key for row in chats}
        for own in (self, self._beside):  # its chat can be in the other list: an archived one that is open again
            if own is not None and (rows := [row for row in own.waiting.values() if row.parent in keys]):
                await own._show_helpers(rows)
                own._trim_helpers()

    async def _show_helpers(self, rows: list[Row]) -> None:
        for row in rows:
            self.waiting.pop(row.key, None)
            if self.lists is not None:
                self.lists.helper(row.key, f"ahp-session:/{row.parent}" if self._marks.hangs(row.marks) else True)
        later = (await _settled(self.show([row.item for row in rows])) if rows else None) or ()
        self._later = self._later or bool(later)
        for row in rows:
            if any(row.item is item for item in later):
                self.passed.pop(row.key, None)
                continue
            self.helpers[row.key] = (row.when, row.said)
            if self._marks.hangs(row.marks) and row.parent:
                self.hanging[row.key] = row
            if self._beside is not None:
                self._beside.forget(row.key)
        if rows and self.waiting:
            await self._bring(rows)  # a helper's own helpers

    def _no_helper(self, key: str) -> None:
        for kept in (self.passed, self.helpers, self.hanging, self.waiting):
            kept.pop(key, None)
        if self.lists is not None:
            self.lists.helper(key, False)

    def _trim_helpers(self) -> None:
        while len(self.passed) > PASSED:
            self.passed.popitem(last=False)
        if self._drop is None or len(self.helpers) <= self.room + BATCH:
            return
        beside = lambda key: key in self.hanging and self._here(self.hanging[key].parent)  # noqa: E731
        for key in sorted(self._oldest(self.helpers), key=beside)[:len(self.helpers) - self.room]:
            if key not in self.asked and not self._stays(key):
                self.helpers.pop(key)
                if (row := self.hanging.pop(key, None)) is not None:
                    self._wait(row)
                self._drop(key)

    @staticmethod
    def _oldest(held: dict[str, tuple[Any, Any]]) -> list[str]:
        return sorted(held, key=lambda key: (held[key][0] is not None, held[key][0]))

    async def _take(self, rows: list[Row]) -> bool:
        """Show what is new or another one now."""
        news = [row for row in rows if self.held.get(row.key) != (row.when, row.said)]
        if news:
            later = await _settled(self.show([row.item for row in news])) or ()
            for row in news:
                if not any(row.item is item for item in later):
                    self.held[row.key] = (row.when, row.said)
                    if self._beside is not None:
                        self._beside.forget(row.key)
            self._later = self._later or bool(later)
            await self._bring(news)
        return bool(news)

    def _trim(self) -> None:
        if self._drop is None or len(self.held) <= self.room + BATCH:
            return
        for key in self._oldest(self.held)[:len(self.held) - self.room]:
            if key in self.asked or self._stays(key):
                continue
            self.forget(key)
            self._drop(key)
            self._gap = True

    def forget(self, key: str) -> None:
        """The chat is gone from the screen, for any reason."""
        for kept in (self.held, self.asked, self.helpers, self.passed, self.hanging, self.waiting):
            kept.pop(key, None)

    # ── the user goes looking ────────────────────────────────────────────────

    @property
    def has_more(self) -> bool:
        return not self._full or self._gap or self._below is not None

    async def more(self) -> None:
        """A batch further down."""
        if not self.has_more:
            return
        if self._apart is not None:  # those of the chats that come now: read beside them
            self._apart_read = False
            self.changed()
        async with asyncio.timeout(LOOK_S), self._reading:
            before = len(self.held)
            self.room = max(self.room, before) + BATCH
            if self._gap or not self._full:
                self._full = False
                return await self._newest()
            same = 0
            async for rows, below in self._batches(self._below):
                mine, _ = await self._read_past(rows)
                await self._take(mine)
                self._below = below
                same += bool(mine) or not rows
                if len(self.held) > before or same >= UNSORTED:
                    return

    async def batch(self, cursor=None) -> tuple[list[Row], Any]:
        """One batch, and where the next begins; nothing of it is shown or held (Fire's own search copy goes through all)."""
        async for rows, below in self._everything(cursor):
            return await self.only_chats(rows), below
        return [], None

    async def find(self, words: str, limit: int = FOUND) -> list[str]:
        """The chats these words are in, wherever they are in the list; they are held as if they were new."""
        if self._search is not None:
            rows = await self.only_chats(await asyncio.wait_for(self._search(words, limit), LOOK_S))
        else:
            rows = await self.through(words, limit)
        return await self.hold(rows)

    async def through(self, words: str, limit: int) -> list[Row]:
        """The chats with these words in what the list says of them."""
        return await self._through(lambda row: matches(row.text, words), limit, self.only_chats)

    async def passing(self, key: str) -> Row | None:
        """The one chat, as the list says it, a helper too."""
        return next(iter(await self._through(lambda row: row.key == key, 1)), None)

    async def reach(self, key: str) -> bool:
        """This one chat, which somebody opens: it is there at once, whatever else is being read. A helper is, marked."""
        if key in self.held or key in self.helpers:
            return True
        row = await (asyncio.wait_for(self._one(key), LOOK_S) if self._one is not None else self.passing(key))
        return row is not None and key in await self.hold([row])

    async def hold(self, rows: list[Row]) -> list[str]:
        """Rows somebody asked for: shown now, and they stay a while."""
        mine = await self.only_chats(rows)
        await self._take(mine)
        chats = {row.key for row in mine}
        await self._show_helpers([row for row in rows if row.key not in chats])
        for row in rows:
            self.asked[row.key] = None
            self.asked.move_to_end(row.key)
        while len(self.asked) > ASKED:
            self.asked.popitem(last=False)
        return [row.key for row in rows]

    async def _through(self, wanted: Callable[[Row], bool], limit: int, only=None) -> list[Row]:
        """The list gone through for some rows, for as long as somebody waits for that; nothing passed over is held."""
        found: dict[str, Row] = {}
        with suppress(TimeoutError):
            async with asyncio.timeout(LOOK_S):
                async for rows, _ in self._everything(None):
                    rows = [row for row in rows if wanted(row)]
                    for row in await only(rows) if only is not None else rows:
                        found.setdefault(row.key, row)
                    if len(found) >= limit:
                        break
        return list(found.values())[:limit]


#: What Fire adds to AHP's ``listSessions`` (``_meta``): go one batch further down, look for these words, or go through
#: everything a batch at a time without showing it ("" at first, then the ``nextCursor`` of the answer before).
OLDER, FIND, WALK = "saint-elmo/older", "saint-elmo/find", "saint-elmo/walk"
ASKS = (OLDER, FIND, WALK)


class Lists:
    """A bridge's lists behind AHP's ``listSessions``: what is held comes newest first, in pages when the client asks for
    pages (``limit``, ``cursor``); ``_meta`` goes looking. ``key_of(channel)``: whose list a chat's channel is in, and its key there."""

    def __init__(self, host, key_of: Callable[[str], tuple[ChatList, str] | None]) -> None:
        self.host, self.key_of = host, key_of
        self.lists: list[ChatList] = []
        self.helpers: dict[str, str | bool] = {}  # the sessions that are here for another chat -> their ``MARK`` (``Host.add_session``)
        #: Chats whose row is here while their words are still to be read: channel -> what reads them. Who opens one waits for it.
        self.unread: dict[str, Callable[[], Awaitable]] = {}
        self._walks: OrderedDict[str, tuple[int, Any]] = OrderedDict()  # the last few walks' next batches
        self._steps = itertools.count(1)
        host.lists = self

    def add(self, chats: ChatList) -> ChatList:
        self.lists.append(chats)
        chats.lists = self
        return chats

    def helper(self, key: str, mark: str | bool = True) -> None:
        """This chat of the app's is a helper, before it is shown (``mark``: the session it hangs under, if it does); False: it is
        none any more."""
        resource = f"ahp-session:/{key}"
        if mark:
            self.helpers[resource] = mark
        else:
            self.helpers.pop(resource, None)
        if (shown := self.host.sessions.get(resource)) is not None and (shown.get("_meta") or {}).get(MARK, False) != mark:
            self.host.update_session(resource, {"_meta": {MARK: mark}})

    def remove(self, chats: ChatList) -> None:
        with suppress(ValueError):
            self.lists.remove(chats)

    async def reach(self, channel: str) -> None:
        found = self.key_of(channel)
        if found is not None:
            with suppress(Exception):  # the one who asked is told that there is no such chat
                await found[0].reach(found[1])

    async def _each(self, ask: Callable[[ChatList], Awaitable]) -> list[tuple[ChatList, Any]]:
        lists = list(self.lists)
        answers = await asyncio.gather(*(ask(chats) for chats in lists), return_exceptions=True)
        for answer in answers:
            if isinstance(answer, Exception):
                logger.info("looking further didn't work (%s)", str(answer) or type(answer).__name__)
        return [(chats, answer) for chats, answer in zip(lists, answers) if not isinstance(answer, BaseException)]

    async def answer(self, meta: dict) -> dict:
        """What the user went looking for: the chats that weren't here, or the ones the words are in."""
        if WALK in meta:
            return await self._walk(str(meta[WALK] or ""))
        sessions, words = self.host.sessions, meta.get(FIND)
        if isinstance(words, str) and words.strip():
            answers = await self._each(lambda chats: chats.find(words.strip()[:512]))
            found = {resource for chats, keys in answers for resource in self._resources(chats, keys)}
            return {"items": [s for s in newest_first(sessions) if not is_helper(s) and (
                s["resource"] in found or matches(str(s.get("title") or ""), words))][:FOUND * 2], "_meta": {FIND: True}}
        before = set(sessions)
        await self._each(lambda chats: chats.more())
        more = any(chats.has_more for chats in self.lists)
        return {"items": [s for s in newest_first(sessions) if s["resource"] not in before and not is_helper(s)], **({"nextCursor": "older"} if more else {})}

    async def _walk(self, step: str) -> dict:
        at, cursor = self._walks.pop(step, (len(self.lists), None)) if step else (0, None)
        if at >= len(self.lists):
            return {"items": []}
        rows, below = await self.lists[at].batch(cursor)
        upcoming = (at, below) if below is not None else (at + 1, None)
        answer = {"items": [{"resource": f"ahp-session:/{row.key}", "title": row.text, "modifiedAt": str(row.when or "")} for row in rows]}
        if upcoming[0] < len(self.lists):
            answer["nextCursor"] = str(next(self._steps))
            self._walks[answer["nextCursor"]] = upcoming
            while len(self._walks) > 4:
                self._walks.popitem(last=False)
        return answer

    def _resources(self, chats: ChatList, keys) -> set[str]:
        return {resource for resource in self.host.sessions if (at := self.key_of(resource)) is not None and at[0] is chats and at[1] in keys}


def newest_first(sessions: dict[str, dict]) -> list[dict]:
    return sorted(sessions.values(), key=lambda s: str(s.get("modifiedAt") or ""), reverse=True)


def page(sessions: dict[str, dict], limit: int | None, cursor: str | None) -> dict:
    """AHP's own paging over what is held: a page begins after the chat the cursor names, by when it was used."""
    everything = newest_first(sessions)
    rows = [s for s in everything if not is_helper(s)]
    helpers = [s for s in everything if is_helper(s)]  # with the last page: no chat waits for them
    if cursor:
        rows = [s for s in rows if str(s.get("modifiedAt") or "") < cursor.partition(" ")[0]]
    if limit is None or len(rows) <= limit:
        return {"items": rows + helpers}
    # Chats of the very same moment stay together, so none is left out between two pages.
    end = limit
    while end < len(rows) and rows[end].get("modifiedAt") == rows[end - 1].get("modifiedAt"):
        end += 1
    last = rows[end - 1]
    if end >= len(rows):
        return {"items": rows + helpers}
    return {"items": rows[:end], "nextCursor": f"{last.get('modifiedAt') or ''} {last['resource']}"}


__all__ = ["ASKS", "BATCH", "ChatList", "EVERY_S", "FIND", "FOUND", "Lists", "OLDER", "ROOM", "Row", "WALK", "first_words", "matches", "page"]
