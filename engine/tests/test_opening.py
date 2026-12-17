"""Fire's splash stays until the chat on screen works (fire_engine/opening.py): it waits for one thing, the app of that
chat, says its name, and always ends."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from conftest import FakeOrcaChat, FakeResources, run
from fire_engine import surface
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.opening import LIMIT_S, PAGE_ASKED_S, PAGE_LOAD_S, PAGE_S, Opening

ON_SCREEN = {"focused": {"chat": "mango~1", "app": "mango"}, "open": [{"chat": "apple~1", "app": "apple"}],
             "panes": {"groups": {"g": {"activeTabId": "apple~1"}}}}


class Clock:
    def __init__(self) -> None:
        self.at = 1000.0

    def __call__(self) -> float:
        return self.at


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def said():
    return []


def _opening(tmp_path, clock, said, record=ON_SCREEN, secret="one launch"):
    return Opening(tmp_path, secret, record, say=said.append, now=clock)


def _row(state, home="mango", **more):
    return {"id": home, "name": home.title(), "state": state, **more}


LISTED = {"trees": {"mango": {}}, "errors": {}}
NOTHING = {"trees": {}, "errors": {}}


@pytest.mark.parametrize("record", [None, {}, {"focused": None, "open": []}])
def test_nothing_on_screen_is_no_wait(tmp_path, clock, said, record):
    opening = _opening(tmp_path, clock, said, record)
    assert not opening.holding() and opening.page_ms() == 0 and said == []


def test_it_waits_for_the_app_of_the_chat_on_screen_and_says_its_name_once(tmp_path, clock, said):
    opening = _opening(tmp_path, clock, said)
    for state in ("waiting", "starting", "reconnecting", "starting"):
        opening.look(_row(state), NOTHING)
        clock.at += 3
        assert opening.holding(), state
    opening.look(_row("connected"), NOTHING)  # connected, its chats not read yet: the names aren't there
    assert opening.holding()
    assert said == ["Connecting to Mango"]
    opening.look(_row("connected"), LISTED)
    assert not opening.holding()
    assert opening.page_ms() == PAGE_S * 1000  # the page it opens may keep the splash for the chat's words
    clock.at += PAGE_ASKED_S + 1
    assert opening.page_ms() == 0  # any later page is another one: a reload, an update


def test_another_app_that_is_ready_is_not_an_answer(tmp_path, clock, said):
    opening = _opening(tmp_path, clock, said)
    opening.look(_row("starting"), {"trees": {"apple": {}}, "errors": {}})
    assert opening.holding()


@pytest.mark.parametrize("row", [
    None,  # disconnected in Fire since
    _row("available"),
    _row("missing", reason="Mango isn't installed"),
    _row("unreachable", reason="Mango didn't start"),
    _row("waiting", reason="Sign in to Mango"),
    _row("refused"),
    _row("some later state"),
])
def test_an_app_that_cannot_opens_the_window_at_once(tmp_path, clock, said, row):
    opening = _opening(tmp_path, clock, said)
    opening.look(row, NOTHING)
    assert not opening.holding() and opening.page_ms() == 0 and said == []


def test_an_app_that_answers_with_an_error_opens_the_window_at_once(tmp_path, clock, said):
    opening = _opening(tmp_path, clock, said)
    opening.look(_row("connected"), {"trees": {}, "errors": {"mango": {"state": "starting"}}})
    assert opening.holding()  # still on its way
    opening.look(_row("connected"), {"trees": {}, "errors": {"mango": {"message": "its list failed"}}})
    assert not opening.holding() and opening.page_ms() == 0


def test_the_limit_holds_by_the_clock_alone(tmp_path, clock, said):
    opening = _opening(tmp_path, clock, said)  # nobody ever looks: a watch that is stuck or gone
    clock.at += LIMIT_S - PAGE_LOAD_S - 0.1
    assert opening.holding()
    clock.at += 0.1
    assert not opening.holding()


def test_ready_just_before_the_limit_leaves_the_page_what_is_left(tmp_path, clock, said):
    opening = _opening(tmp_path, clock, said)
    clock.at += LIMIT_S - PAGE_LOAD_S - 0.5
    opening.look(_row("connected"), LISTED)
    assert opening.page_ms() == 2500


def test_an_engine_that_starts_again_under_the_same_shell(tmp_path, clock, said):
    first = _opening(tmp_path, clock, said)
    clock.at += 20
    again = _opening(tmp_path, clock, said)  # during the wait: it goes on, and the limit is the first one's
    assert again.holding()
    clock.at += 8
    assert not again.holding()
    again.end("it didn't answer")
    assert not _opening(tmp_path, clock, said).holding()  # in the middle of use: no splash
    assert _opening(tmp_path, clock, said, secret="the next launch").holding()
    assert first.path.name == "opening.json" and "one launch" not in first.path.read_text()


@pytest.mark.parametrize("kept", ["", "[]", '{"shell": 3}', '{"shell": "x", "began": "y", "over": true}'])
def test_a_broken_file_is_a_first_start(tmp_path, clock, said, kept):
    (tmp_path / "opening.json").write_text(kept)
    assert _opening(tmp_path, clock, said).holding()


def test_a_clock_set_back_cannot_make_it_longer(tmp_path, clock, said):
    _opening(tmp_path, clock, said)
    clock.at -= 5000
    opening = _opening(tmp_path, clock, said)
    clock.at += LIMIT_S
    assert not opening.holding()


# ── the watch ──


class Projection:
    """The shared snapshot (companion_projection.py's reading), scripted."""

    def __init__(self, value=NOTHING, stuck=False) -> None:
        self.value, self.stuck, self.readers = value, stuck, set()

    def listen(self):
        queue = asyncio.Queue()
        self.readers.add(queue)
        return queue

    async def snapshot(self):
        if self.stuck:
            await asyncio.Event().wait()
        return self.value


class Homes:
    def __init__(self, *rows) -> None:
        self.rows, self.coming = list(rows), set()

    def listing(self, offers=None):
        return self.rows

    def expects(self, home_id):
        return home_id in self.coming


def _follow(tmp_path, homes, projection, *, orca=None, limit_s=LIMIT_S, record=ON_SCREEN, scenario=None):
    said = []

    async def go():
        opening = Opening(tmp_path, "one launch", record, say=said.append, limit_s=limit_s)
        watch = asyncio.create_task(opening.follow(homes, orca, projection))
        if scenario is not None:
            await scenario(opening)
        await asyncio.wait_for(watch, 5)
        assert not projection.readers, "the watch still listens"
        return opening

    return run(go()), said


def test_the_watch_ends_when_the_app_is_there(tmp_path):
    homes, projection = Homes(), Projection()
    homes.coming.add("mango")  # its entry isn't read yet: not "gone"

    async def scenario(opening):
        await asyncio.sleep(0.1)
        assert opening.holding()
        homes.rows, homes.coming = [_row("starting")], set()
        await asyncio.sleep(0.6)
        assert opening.holding()
        homes.rows, projection.value = [_row("connected")], LISTED
        for queue in projection.readers:
            queue.put_nowait(1)

    opening, said = _follow(tmp_path, homes, projection, scenario=scenario)
    assert said == ["Connecting to Mango"] and opening.page_ms() > 0


@pytest.mark.parametrize("projection", [Projection(stuck=True), Projection()])
def test_the_watch_ends_when_nothing_answers(tmp_path, projection):
    opening, _ = _follow(tmp_path, Homes(_row("starting")), projection, limit_s=PAGE_LOAD_S + 0.4)
    assert not opening.holding() and opening.page_ms() == 0
    assert json.loads(opening.path.read_text())["over"] is True


def test_a_watch_that_fails_opens_the_window(tmp_path):
    opening, _ = _follow(tmp_path, SimpleNamespace(), Projection())
    assert not opening.holding() and opening.why == "the watch failed"


def test_orca_on_its_way_is_waited_for_and_orca_closed_is_not(tmp_path):
    """Orca's row says it isn't open in the moment before Fire starts its server: not an answer yet."""
    class Orca:
        starting = True

        async def refresh(self):
            pass

        def settling(self):
            return self.starting

    orca = Orca()
    record = {"focused": {"chat": "0f3c", "app": "orca"}}

    async def scenario(opening):
        await asyncio.sleep(0.2)
        assert opening.holding()
        orca.starting = False

    opening, said = _follow(tmp_path, Homes(_row("missing", "orca", builtIn=True, reason="Orca isn't open")), Projection(),
                            orca=orca, record=record, scenario=scenario)
    assert said == ["Connecting to Orca"] and opening.why == "Orca: Orca isn't open"


# ── what the shell asks ──


def test_only_the_shells_own_question_waits(tmp_path, clock, said):
    relay = surface.SurfaceRelay(doors=["fire", "other"])
    relay.opening = _opening(tmp_path, clock, said)

    def door(name):
        guard, _ = create_app(port=8848, lane=ChatLane(FakeOrcaChat()), resources=FakeResources(), warm=False, name=name,
                              surface=relay)
        return TestClient(guard, base_url="http://127.0.0.1:8848")

    fire = door("fire")
    shell = fire.get("/api/surface")
    assert shell.status_code == 503 and shell.json() == {"opening": "mango"}
    assert door("other").get("/api/surface").status_code == 200
    assert fire.get("/api/surface", headers={"authorization": "Bearer x"}).status_code == 200  # an agent's
    assert fire.get("/api/surface", headers={"sec-fetch-site": "same-origin"}).status_code == 200  # a page's
    relay.opening.end("over")
    assert fire.get("/api/surface").status_code == 200


def test_the_page_is_told_only_just_after_the_wait(tmp_path, clock, said):
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<!doctype html><html><head></head><body></body></html>")
    relay = surface.SurfaceRelay()
    relay.opening = _opening(tmp_path, clock, said)
    guard, _ = create_app(port=8848, lane=ChatLane(FakeOrcaChat()), resources=FakeResources(), warm=False, surface=relay,
                          web_dist=web)
    page = TestClient(guard, base_url="http://127.0.0.1:8848")
    assert "fire-opening" not in page.get("/").text
    relay.opening.look(_row("connected"), LISTED)
    assert '<meta name="fire-opening" content="3000">' in page.get("/").text
    clock.at += PAGE_ASKED_S + 1
    assert "fire-opening" not in page.get("/").text
