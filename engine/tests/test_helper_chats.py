"""Only the user's own chats are in an app's list: Orca's rule (``saint_elmo_kit/helper_chats.py``) and the shared list that asks it
(``chat_list.py``). What every connection does with it is in ``test_every_list_has_only_chats.py``."""
from __future__ import annotations

import asyncio

import pytest

import every_connection
from saint_elmo_kit import chat_list, helper_chats
from saint_elmo_kit.chat_list import BATCH, FIND, OLDER, ROOM, WALK, ChatList, Lists, Row, page
from saint_elmo_kit.helper_chats import MARK, OPENINGS, Marks, is_a_run, is_helper, under
from saint_elmo_kit.host import Host

TOP = 10_000_000
MARKS = Marks(helper={"kind": frozenset({"helper"})}, under={"work": frozenset({"spawned"})})
CODEX = helper_chats.marks(every_connection.folder("codex") / "features.json")
SPAWNED = {"subAgent": {"thread_spawn": {"parent_thread_id": "p"}}}


def run(work):
    return asyncio.run(asyncio.wait_for(work, 20))


# ── the rule: Orca's own cases (session-scanner-codex-non-user-origin.ts, text-task-request-sessions.ts) ──


@pytest.mark.parametrize("said,helper", [
    ({"source": "cli"}, False), ({"source": "vscode"}, False), ({"source": "exec"}, False), ({"source": "appServer"}, False),
    ({"source": "unknown"}, False), ({"source": {"custom": "tool"}}, False), ({}, False), (None, False), ({"source": None}, False),
    ({"source": "vscode", "threadSource": "automation"}, False),
    ({"source": {"subagent": "review"}}, True), ({"source": {"subAgent": "compact"}}, True), ({"source": SPAWNED}, True),
    ({"source": {"subAgent": {"other": "guardian"}}}, True), ({"source": {"internal": "memory_consolidation"}}, True),
    ({"source": "subagent"}, True), ({"source": "vscode", "threadSource": "guardian_review"}, True),
    ({"source": "cli", "threadSource": " Memory_Consolidation "}, True), ({"threadSource": "subagent"}, True),
    ({"source": SPAWNED, "threadSource": "user"}, False),  # the app's plain word for whose it is comes first
    ({"source": {"subagent": "review", "cli": True}}, False),  # it can be read two ways: it stays
])
def test_codex_threads_as_orca_tells_them_apart(said, helper):
    assert CODEX(said) is helper


@pytest.mark.parametrize("said,hangs", [
    ({"source": SPAWNED, "work": SPAWNED["subAgent"], "threadSource": "subagent"}, True), ({"source": SPAWNED, "work": SPAWNED["subAgent"]}, True),
    ({"source": "vscode", "threadSource": "subagent"}, True), ({"source": {"subagent": "review"}, "work": "review", "threadSource": "subagent"}, False),
    ({"source": {"subagent": "compact"}, "work": "compact"}, False), ({"source": {"subagent": {"other": "guardian"}}, "work": {"other": "guardian"}}, False),
    ({"source": SPAWNED, "work": SPAWNED["subAgent"], "threadSource": "guardian_review"}, False), ({"source": "cli"}, False),
    ({"source": SPAWNED, "work": SPAWNED["subAgent"], "threadSource": "user"}, False)])
def test_only_the_agents_a_chat_started_hang_under_it(said, hangs):
    assert CODEX.hangs(said) is hangs


@pytest.mark.parametrize("first,mine,messages,run_", [
    (OPENINGS[0] + "\n\nReply with a title.", 1, 2, True), ("\n " + OPENINGS[1] + " um so", 1, 6, True),
    (OPENINGS[0], 2, 4, False), (OPENINGS[0], 1, 7, False), ("Please: " + OPENINGS[0], 1, 2, False), ("", 0, 0, False)])
def test_orcas_own_naming_and_dictation_runs(first, mine, messages, run_):
    assert is_a_run(first, mine, messages) is run_


# ── the list ──


class App:
    """An app with a list, the newest first. ``helpers``: which of its chats are helpers (``parents``: of which chat; ``loose``:
    the ones that never hang under it)."""

    def __init__(self, count, helpers=frozenset(), parents=None, size=50, begins=None, spoken=None, loose=frozenset()):
        self.loose = loose
        self.count, self.helpers, self.parents, self.size = count, helpers, parents or {}, size
        self.begins, self.spoken, self.asked, self.counted = begins or {}, spoken or {}, [], []
        self.host = Host(token="t", server_info={})
        self.lists = Lists(self.host, lambda channel: (self.list, channel.partition(":/")[2]))
        self.list = self.lists.add(ChatList("App", self.read, self.show, drop=self.drop, marks=MARKS,
                                            one=self.one))

    def row(self, n, when=None, title=None):
        async def count():
            self.counted.append(n)
            return self.spoken[n]
        return Row(f"c{n}", when or TOP - n, n, said=title, text=title or f"Chat {n}", 
                   marks={"kind": "helper" if n in self.helpers else "chat", "work": "review" if n in self.loose else "spawned"},
                   parent=self.parents.get(n), first=self.begins.get(n, ""), spoken=count)

    async def read(self, cursor):
        self.asked.append(cursor)
        start = cursor or 0
        end = min(start + self.size, self.count)
        return [self.row(n) for n in range(start, end)], None if end == self.count else end

    async def one(self, key):
        return self.row(int(key[1:]))

    def show(self, items):
        for n in items:
            if f"ahp-session:/c{n}" not in self.host.sessions:
                self.host.add_session({"resource": f"ahp-session:/c{n}", "title": f"Chat {n}", "modifiedAt": f"{TOP - n:09d}"})

    def drop(self, key):
        self.host.remove_session(f"ahp-session:/{key}")

    def shown(self, helpers=False):
        return sorted(int(s["title"][5:]) for s in self.host.sessions.values() if is_helper(s) is helpers)


def test_a_thousand_helpers_ahead_of_the_first_chat():
    async def go():
        app = App(1500, helpers=range(1000), parents={n: "c1200" for n in range(0, 1000, 2)})
        await app.list.refresh()
        assert app.shown() == list(range(1000, 1200)), "the newest chats, as many as without a helper"
        assert app.shown(helpers=True) == list(range(0, 400, 2)), "the newest helpers, for the chat they hang under"
        app.asked.clear()
        await app.list.refresh()
        assert app.asked == [None], "asked again it stops where nothing is new"
        for _ in range(8):
            await app.list.more()
        assert app.shown() == list(range(1000, 1500)) and not app.list.has_more, "every chat, further down"
    run(go())


def test_helpers_between_older_chats_are_read_past():
    async def go():
        app = App(1300, helpers=range(200, 1250))
        await app.list.refresh()
        assert app.shown() == list(range(200)) and app.list.has_more
        await app.list.more()
        assert app.shown() == [*range(200), *range(1250, 1300)], "one step further is a step to the next chats"
    run(go())


def test_a_list_of_nothing_but_helpers_ends():
    async def go():
        app = App(700, helpers=range(700))
        assert await app.list.refresh() and not app.list.has_more and not app.host.sessions
    run(go())


def test_a_helper_that_starts_never_comes_into_the_list():
    async def go():
        app = App(10, helpers={77, 78}, parents={77: "c3"})
        told = []
        app.host.notify = lambda method, params: told.append(params.get("summary") or params)
        await app.list.refresh()
        await app.list.came([app.row(77, TOP + 1), app.row(78, TOP + 2), app.row(9, TOP + 3)])
        assert app.shown() == list(range(10)) and app.shown(helpers=True) == [77]
        [new] = [s for s in told if str(s.get("resource")).endswith("c77")]
        assert new["_meta"] == {MARK: "ahp-session:/c3"}, "marked as it comes, not a moment later"
        assert not any(str(s.get("resource")).endswith("c78") for s in told)
        for n in range(500):
            app.helpers.add(1000 + n)
            app.parents[1000 + n] = "c3"
            await app.list.came([app.row(1000 + n, TOP + 10 + n)])
        assert len(app.shown(helpers=True)) <= ROOM + BATCH and app.shown() == list(range(10)), "they take no chat's place"
    run(go())


def test_a_helper_hangs_under_its_chat_whichever_is_read_first():
    async def go():
        parents = {5: "c170", 6: "c5", 7: "c171", **{n: "c5000" for n in range(200, 600)}, 601: "c900"}
        app = App(1000, helpers={5, 6, 7, *range(200, 600), 601}, parents=parents, loose={7})
        hangs = lambda: {int(s["title"][5:]): under(s) for s in app.host.sessions.values() if under(s)}  # noqa: E731
        await app.list.refresh()
        assert {5: "ahp-session:/c170", 6: "ahp-session:/c5"}.items() <= hangs().items(), "its chat came batches later"
        assert 7 in app.shown(helpers=True) and 7 not in hangs(), "a review has no row, whatever chat it names"
        assert 170 in app.shown() and 900 not in app.shown()
        for _ in range(40):
            await app.list.more()
        assert 900 in app.shown() and hangs()[601] == "ahp-session:/c900", "it waited, though many others were read before it"
        assert {5, 6} <= set(app.shown(helpers=True)) and len(app.shown(helpers=True)) <= app.list.room + BATCH
    run(go())


def test_words_find_no_helper_and_opening_one_works():
    async def go():
        app = App(400, helpers={0, 1, 350}, parents={1: "c2"})
        await app.list.refresh()
        found = await app.lists.answer({FIND: "chat 35"})
        titles = [s["title"] for s in found["items"]]
        assert "Chat 35" in titles and "Chat 351" in titles and "Chat 350" not in titles and app.shown(helpers=True) == [1]
        assert "Chat 1" not in [s["title"] for s in (await app.lists.answer({FIND: "chat 1"}))["items"]], "one that is here neither"
        assert await app.list.reach("c350") and 350 in app.shown(helpers=True) and 350 not in app.shown()
        walked, step = [], ""
        while True:
            answer = await app.lists.answer({WALK: step})
            walked += [s["title"] for s in answer["items"]]
            if not (step := answer.get("nextCursor", "")):
                break
        assert len(walked) == 397 and not {"Chat 0", "Chat 1", "Chat 350"} & set(walked), "nor is it in Fire's own search copy"
        assert not any(is_helper(s) for s in (await app.lists.answer({OLDER: True}))["items"])
    run(go())


def test_orcas_runs_leave_every_list_and_a_chat_somebody_goes_on_with_stays():
    async def go():
        app = App(6, begins={1: OPENINGS[0], 2: OPENINGS[0], 3: OPENINGS[1], 4: "Hello"}, spoken={1: (1, 2), 2: (2, 4)})
        await app.list.refresh()
        assert app.shown() == [0, 2, 3, 4, 5], "3 couldn't be counted: it stays"
        app.counted.clear()
        await app.list.refresh()
        assert app.counted == [], "counted once, until it changes"
        app.spoken[1] = (2, 4)
        await app.list.came([app.row(1, TOP + 1)])
        assert 1 in app.shown(), "the user goes on in it"
    run(go())


def test_a_chat_that_turns_out_to_be_a_run_goes():
    async def go():
        app = App(3)
        await app.list.refresh()
        app.begins[1], app.spoken[1] = OPENINGS[0], (1, 2)
        await app.list.came([app.row(1, TOP + 1)])
        assert app.shown() == [0, 2]
    run(go())


def test_the_engine_gets_every_chat_before_a_helper():
    sessions = {f"s{n}": {"resource": f"s{n}", "modifiedAt": f"{n:04d}", "_meta": {MARK: n >= 100}} for n in range(400)}
    first = page(sessions, 50, None)
    assert [s["resource"] for s in first["items"]] == [f"s{n}" for n in range(99, 49, -1)] and first["nextCursor"]
    rest = page(sessions, 50, first["nextCursor"])
    assert len(rest["items"]) == 350 and "nextCursor" not in rest


def test_a_list_without_an_order_is_read_ten_batches_of_chats_far():
    async def go():
        app = App(3000, helpers=range(0, 1000))
        plain = app.row
        app.row = lambda n: plain(n, TOP + (n * 7919) % 3001)
        await app.list.refresh()
        assert len(app.asked) >= 20 + chat_list.UNSORTED - 1 and app.shown()
    run(go())
