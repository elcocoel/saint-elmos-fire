"""The one way every connection reads an app's old chats (``saint_elmo_kit/chat_list.py``, ``chat_files.py``)."""
from __future__ import annotations

import asyncio
import os
import threading

import pytest

from saint_elmo_kit import chat_files, chat_list
from saint_elmo_kit.chat_files import Disk, NewestFiles, listing
from saint_elmo_kit.chat_list import BATCH, FIND, OLDER, ROOM, WALK, ChatList, Lists, Row, page
from saint_elmo_kit.helper_chats import Marks

TOP = 10_000_000


class App:
    """An app with a list: chat 0 is the newest. ``count`` None: it never ends."""

    def __init__(self, count, size=50):
        self.count, self.size, self.asked, self.shown, self.fail, self.moved = count, size, [], {}, 0, {}

    def row(self, n):
        return Row(f"c{n}", self.moved.get(n, TOP - n), n, text=f"Chat {n}")

    async def read(self, cursor):
        self.asked.append(cursor)
        if self.fail:
            self.fail -= 1
            raise ConnectionError("it didn't answer")
        start = cursor or 0
        end = start + self.size if self.count is None else min(start + self.size, self.count)
        return [self.row(n) for n in range(start, end)], None if end == self.count else end

    def show(self, items):
        self.shown.update(dict.fromkeys(items))

    def drop(self, key):
        self.shown.pop(int(key[1:]))

    def list(self, **which):
        return ChatList("App", self.read, self.show, **{"drop": self.drop, **which})


def run(work):
    return asyncio.run(asyncio.wait_for(work, 20))


@pytest.mark.parametrize("count", [100_000, None])
@pytest.mark.parametrize("size", [20, 50, 1000])
def test_the_newest_are_read_and_no_more(count, size):
    app = App(count, size)
    chats = app.list()
    run(chats.refresh())
    assert sorted(app.shown) == list(range(ROOM)) and len(app.asked) == -(-ROOM // size) and chats.has_more


def test_asked_again_it_reads_one_batch_when_nothing_changed():
    async def go():
        app = App(100_000)
        chats = app.list()
        await chats.refresh()
        app.asked.clear()
        await chats.refresh()
        assert app.asked == [None]
        app.moved[70] = TOP + 1  # used just now: the app lists it first
        app.row, plain = (lambda n: plain({0: 70}.get(n, n if n > 70 else n - 1))), app.row
        await chats.refresh()
        assert app.asked[1:] == [None, 50] and chats.held["c70"][0] == TOP + 1
    run(go())


def test_what_is_held_does_not_grow():
    async def go():
        app = App(100_000)
        chats = app.list(stays=lambda key: key == "c199")
        await chats.refresh()
        await chats.came([Row(f"c{TOP + n}", TOP + n, TOP + n) for n in range(1, 1000)])
        assert len(chats.held) <= ROOM + BATCH and 199 in app.shown and chats.has_more
    run(go())


def test_further_down_by_words_and_the_one_that_is_opened():
    async def go():
        app = App(None)
        chats = app.list()
        await chats.refresh()
        await chats.more()
        assert max(app.shown) == ROOM + BATCH - 1
        assert await chats.find("chat 1234") == ["c1234"] or 1234 in app.shown
        assert await chats.reach("c3000") and 3000 in app.shown
        await chats.came([Row(f"c{TOP + n}", TOP + n, TOP + n) for n in range(1, 400)])
        assert {1234, 3000} <= set(app.shown), "what the user looked for stays"
    chat_list.LOOK_S, before = 1.0, chat_list.LOOK_S
    try:
        run(go())
    finally:
        chat_list.LOOK_S = before


def test_a_list_in_no_order_is_read_a_way_down_and_the_newest_kept():
    async def go():
        app = App(None)
        plain = app.row
        app.row = lambda n: plain(n)._replace(when=(n * 7919) % 1_000_003)
        await app.list().refresh()
        assert len(app.asked) == chat_list.UNSORTED and len(app.shown) == ROOM
        newest = sorted(((n * 7919) % 1_000_003 for n in range(500)), reverse=True)[:ROOM]
        assert sorted(((n * 7919) % 1_000_003 for n in app.shown), reverse=True) == newest
    run(go())


def test_a_list_that_hands_the_same_chats_over_for_ever_ends():
    async def go():
        app = App(None)
        async def read(cursor):
            app.asked.append(cursor)
            return [app.row(n) for n in range(10)], (cursor or 0) + 1
        chats = ChatList("App", read, app.show)
        await chats.refresh()
        assert len(app.asked) <= 1 + chat_list.SAME and len(app.shown) == 10
    run(go())


def test_a_batch_that_fails_or_hangs_is_asked_again_and_the_others_stay(monkeypatch):
    monkeypatch.setattr(chat_list, "RETRY_S", 0.05)

    async def go():
        app = App(1000)
        app.fail = 1
        chats = app.list()
        following = asyncio.create_task(chats.follow())
        await chats.tried.wait()
        assert chats.failed and not app.shown
        await _until(lambda: len(app.shown) == ROOM)
        assert chats.failed is None
        hang, chats.answer, plain = asyncio.Event(), 0.05, app.read
        async def silent(cursor):
            await hang.wait()
        chats.read = silent
        chats.changed()
        await _until(lambda: chats.failed)
        assert len(app.shown) == ROOM and not following.done()
        chats.read = plain
        await _until(lambda: chats.failed is None)
        following.cancel()
    run(go())


@pytest.mark.parametrize("fails", ["reading", "showing"])
def test_a_change_the_app_told_of_is_not_lost_when_it_did_not_read(fails):
    """The app says it once, and a list that is told has no clock to find it by later."""
    async def go():
        app = App(1000)
        chats = app.list(told=True)
        following = asyncio.create_task(chats.follow())
        await _until(lambda: len(app.shown) == ROOM)
        plain, broken = (app.row, app.show), [True]
        app.row = lambda n: plain[0](n)._replace(key=f"c{n - 1}", item=n - 1, when=TOP + 1 - n)  # c-1 is the newest now

        def show(items):
            if -1 in items and broken:
                raise KeyError(broken.pop())
            plain[1](items)

        async def read():
            raise ValueError("half a file")
        chats.show = show if fails == "showing" else plain[1]
        await chats.came(read() if fails == "reading" else [app.row(0)])
        await _until(lambda: -1 in app.shown)
        following.cancel()
    run(go())


async def _until(so):
    async with asyncio.timeout(5):
        while not so():
            await asyncio.sleep(0.01)


def test_chats_that_cannot_be_shown_yet_are_read_again_soon():
    """A new chat is being started while a batch is read: that batch isn't left out until the next reading."""
    async def go():
        app = App(100_000)
        busy, show = [True, True], app.show
        def not_now(items):
            if app.asked[-1] == 100 and busy:
                busy.pop()
                return items
            show(items)
        app.show = not_now
        chats = app.list(told=True)
        following = asyncio.create_task(chats.follow())
        await _until(lambda: len(app.shown) == ROOM)
        assert sorted(app.shown) == list(range(ROOM)) and not busy
        await asyncio.sleep(0.1)
        asked = len(app.asked)
        await asyncio.sleep(0.8)
        assert len(app.asked) == asked, "and then nothing goes on reading"
        following.cancel()
    run(go())


def test_the_archived_ones_come_after_the_others():
    async def go():
        app, old = App(60), App(60)
        chats = app.list()
        archive = old.list(after=chats)
        following = asyncio.create_task(archive.follow())
        await asyncio.sleep(0.05)
        assert not old.asked
        await chats.refresh()
        await _until(lambda: len(old.shown) == 60)
        following.cancel()
    run(go())


class Host:
    def __init__(self):
        self.sessions = {}


class Mostly(App):
    """An app that began most of its list itself (h…, one between every two chats), and lists those apart. Its helper 7 somebody went on with."""

    def __init__(self, count):
        super().__init__(count)
        self.apart, self.there = [], asyncio.Event()

    async def read_apart(self, cursor):
        await self.there.wait()
        self.apart.append(cursor)
        start, end = cursor or 0, min((cursor or 0) + self.size, self.count)
        return [Row(f"h{n}", TOP - n - 0.5, TOP + n, marks={"by": "user" if n == 7 else "agent"}) for n in range(start, end)], None if end == self.count else end

    def drop(self, key):
        self.shown.pop(int(key[1:]) + (TOP if key[0] == "h" else 0))

    def list(self, **which):
        return super().list(apart=self.read_apart, marks=Marks(helper={"by": frozenset({"agent"})}), **which)


def test_no_chat_waits_for_what_the_app_began_itself():
    async def go():
        app = Mostly(5000)
        chats = app.list()
        reading = asyncio.create_task(chats.refresh())
        await asyncio.wait_for(chats.tried.wait(), 1)
        assert sorted(app.shown) == list(range(ROOM)), "the user's are here, and nothing of the rest is"
        await asyncio.wait_for(chats.more(), 1)
        assert max(app.shown) == ROOM + BATCH - 1, "nor does looking further wait for it"
        app.there.set()
        await reading
        assert "h7" in chats.held and not {"h6", "h8"} & chats.held.keys() and {"h6", "h8"} <= chats.passed.keys()
        assert app.apart == [None, 50, 100, 150], "as far down as the chats, not to its end"
        await chats.refresh()  # looking further brought older chats: their helpers come too
        assert app.apart[-1] >= ROOM
        for asked in (app.asked, app.apart):
            asked.clear()
        await chats.refresh()
        assert app.asked == app.apart == [None], "nothing is new: one batch of each"
    run(go())


def test_going_through_everything_has_what_is_listed_apart_too():
    async def go():
        app, keys, cursor = Mostly(120), [], None
        app.there.set()
        while True:
            rows, cursor = await app.list().batch(cursor)
            keys += [row.key for row in rows]
            if cursor is None:
                return keys
    assert run(go()) == [*(f"c{n}" for n in range(120)), "h7"]


def test_what_the_engine_asks_a_bridge():
    async def go():
        app, host = App(100_000), Host()
        lists = Lists(host, lambda channel: (chats, channel.partition(":/")[2]))
        def show(items):
            host.sessions.update({f"ahp-session:/c{n}": {"resource": f"ahp-session:/c{n}", "title": f"Chat {n}",
                                                         "modifiedAt": f"{TOP - n:09d}"} for n in items})
        async def search(words, limit):
            return [app.row(int(words.split()[1]))]
        chats = lists.add(ChatList("App", app.read, show, search=search))
        await chats.refresh()
        older = await lists.answer({OLDER: True})
        assert len(older["items"]) == BATCH and older["nextCursor"]
        found = await lists.answer({FIND: "chat 70001"})
        assert [s["title"] for s in found["items"]] == ["Chat 70001"] and found["_meta"] == {FIND: True}
        held, step, walked = len(host.sessions), "", []
        for _ in range(20):
            answer = await lists.answer({WALK: step})
            walked += [s["title"] for s in answer["items"]]
            step = answer["nextCursor"]
        assert walked == [f"Chat {n}" for n in range(20 * BATCH)] and len(host.sessions) == held, "walking shows nothing"
    run(go())


def test_the_page_a_bridge_answers_with_has_every_chat_once():
    sessions = {f"s{n}": {"resource": f"s{n}", "modifiedAt": f"{n // 3:04d}"} for n in range(500)}
    seen, cursor = [], None
    while True:
        answer = page(sessions, 50, cursor)
        seen += [s["resource"] for s in answer["items"]]
        if (cursor := answer.get("nextCursor")) is None:
            break
    assert len(seen) == 500 and set(seen) == set(sessions)


# ── apps whose chats are files ──


def test_files_newest_first_in_batches(tmp_path, monkeypatch):
    monkeypatch.setattr(chat_files, "KEPT", 120)
    for n in range(500):
        path = tmp_path / f"c{n}.jsonl"
        path.write_text(f"Chat {n}")
        os.utime(path, (TOP - n,) * 2)
    (tmp_path / "notes.txt").write_text("Chat")

    async def go():
        files = NewestFiles(lambda: listing(tmp_path, lambda name: name.endswith(".jsonl")))
        seen, before = [], None
        while True:
            found, before = await files.page(before)
            seen += [path.stem for _, path in found]
            assert len(files.names) <= 120
            if before is None:
                break
        assert seen == [f"c{n}" for n in range(500)]
        rows = await files.having("chat 499", lambda when, path: path.read_text(), str, 50)
        assert rows == ["Chat 499"]
        assert (await files.named(lambda name: name == "c321.jsonl"))[1].stem == "c321"
    run(go())


def test_a_disk_that_hangs_holds_one_thread(tmp_path):
    async def go():
        disk, go_on = Disk(), threading.Event()
        before = threading.active_count()
        for _ in range(20):
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(disk.run("page", go_on.wait), 0.01)
        assert threading.active_count() == before + 1
        assert await disk.run("words", lambda *, limit: limit, limit=3) == 3, "another kind goes on"
        go_on.set()
        assert await disk.run("page", lambda: "read") == "read"
        with pytest.raises(OSError):
            await disk.run("page", os.stat, tmp_path / "none")
    run(go())
