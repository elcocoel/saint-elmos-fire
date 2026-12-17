"""Who connects first: the app on screen, then the app the user clicks, then the rail's order; a slow app holds up
nobody. Real supervisor, toy bridges that answer after a set time."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import time

import pytest

from conftest import run
from fire_engine.homes.supervisor import Homes
from test_homes import REPO, _bridge, _entry, _until, root  # noqa: F401 - root is a fixture

SLOW = "import sys,time,runpy; time.sleep(float(sys.argv[1])); sys.argv=['bridge.py']; runpy.run_path('bridge.py', run_name='__main__')"


def _app(root, home_id: str, after_s: float) -> None:
    bridge = _bridge(root, home_id)
    _entry(root, {"id": home_id, "name": home_id.title(), "agent": "echo", "recipe": {
        "command": [sys.executable, "-c", SLOW, str(after_s)], "cwd": str(bridge), "log": str(bridge / "bridge.log"),
        "env": {"PYTHONPATH": os.pathsep.join([str(REPO / "engine"), str(bridge)])}}}, home_id)


class Watch:
    """When each app started and connected, in seconds from the start."""

    def __init__(self, homes: Homes) -> None:
        self.homes, self.at, self.seen = homes, time.monotonic(), {}
        homes.on_change = self.look

    def look(self) -> None:
        for row in self.homes.listing():
            if row["id"] != "orca":
                self.seen.setdefault((row["id"], row["state"]), time.monotonic() - self.at)

    def order(self, state: str) -> list[str]:
        return [home for (home, said), _ in sorted(self.seen.items(), key=lambda item: item[1]) if said == state]


def _world(root, apps: dict[str, float], scenario, **options):
    async def go():
        for home_id, after_s in apps.items():
            _app(root, home_id, after_s)
        homes = Homes(root, tick_s=0.1, **options)
        watch = Watch(homes)
        await homes.start()
        try:
            await scenario(homes, watch)
        finally:
            await homes.close()

    run(go())


def test_the_app_on_screen_starts_first_then_the_rails_order(root):
    from fire_engine.homes.order import ConnectOrder

    async def scenario(homes, watch):
        await _until(lambda: len(watch.order("connected")) == 4, 20, "all four")
        assert watch.order("starting") == ["mango", "apple", "berry", "zebra"]
        assert watch.order("connected")[0] == "mango"
        assert [row["id"] for row in homes.listing() if row["id"] != "orca"] == ["apple", "berry", "mango", "zebra"]

    _world(root, dict.fromkeys(("zebra", "apple", "mango", "berry"), 0.0), scenario, order=ConnectOrder(["mango"]))


def test_an_app_that_never_answers_holds_up_nobody(root):
    """Before: one app after the other, each for up to 30 s, so three of them could keep the rest waiting 90 s."""
    async def scenario(homes, watch):
        await _until(lambda: {"b", "e"} <= set(watch.order("connected")), 15, "the two that answer")
        assert watch.homes.homes["a"].state == "starting"

    _world(root, {"a": 60, "b": 0, "c": 60, "d": 60, "e": 0}, scenario)


def test_a_clicked_app_starts_at_once_and_the_one_under_way_carries_on(root):
    from fire_engine.homes.order import ConnectOrder

    async def scenario(homes, watch):
        await _until(lambda: "apple" in watch.order("starting") and homes.homes["apple"].proc, 5, "the first app's start")
        under_way = homes.homes["apple"].proc.pid
        assert watch.order("starting") == ["apple"]
        clicked = time.monotonic() - watch.at
        homes.go_first(["zebra", "apple"], clicked=True)
        await _until(lambda: homes.connected("zebra"), 8, "the clicked app")
        assert watch.seen["zebra", "starting"] - clicked < 0.5
        assert "berry" not in watch.order("connected")[:1]
        assert homes.homes["apple"].proc.pid == under_way and homes.homes["apple"].state == "starting"
        await _until(lambda: homes.connected("apple"), 10, "the first app, on its first attempt")
        assert homes.homes["apple"].proc.pid == under_way

    _world(root, {"apple": 4, "berry": 0, "zebra": 0}, scenario, order=ConnectOrder(["apple"], patience_s=30))


def test_a_click_does_not_wait_out_the_pause_after_a_failed_attempt(root):
    async def scenario(homes, watch):
        await _until(lambda: homes.connected("apple"), 10, "the app")
        home = homes.homes["apple"]
        home.restarts = 5  # its bridge has stopped again and again: the next start waits a minute
        os.killpg(home.proc.pid, 15)
        await _until(lambda: home.link is None and home.next_start > time.monotonic() + 5, 5, "the pause")
        homes.go_first(["apple"], clicked=True)
        await _until(lambda: homes.connected("apple"), 8, "the app again")

    _world(root, {"apple": 0}, scenario)


def test_an_app_disconnected_while_it_starts_goes_and_can_come_back(root):
    async def scenario(homes, watch):
        await _until(lambda: homes.homes.get("apple") and homes.homes["apple"].proc, 5, "its start")
        homes.disconnect("apple")
        assert "apple" not in [row["id"] for row in homes.listing()]
        await _until(lambda: "apple" not in homes.homes and not homes._ending, 10, "it to go")
        await _until(lambda: homes.connected("berry"), 8, "the other app")
        _app(root, "apple", 0)
        await _until(lambda: homes.connected("apple"), 8, "it to come back")

    _world(root, {"apple": 1.5, "berry": 0}, scenario)


def test_orca_takes_its_turn_like_the_others():
    from fire_engine.homes.order import ConnectOrder

    async def scenario():
        order = ConnectOrder(["hermes"], patience_s=0.3)
        order.join("hermes")
        order.begin("hermes")
        began = time.monotonic()
        await order.turn("orca")
        assert 0.2 < time.monotonic() - began < 1, "the app on screen goes first, for its while"
        order = ConnectOrder(["orca"], patience_s=30)
        order.join("hermes")
        await asyncio.wait_for(order.turn("orca"), 0.2)
        assert order.waits_in_line("hermes") is not None
        order.done("orca")
        assert order.waits_in_line("hermes") is None
        order = ConnectOrder(["hermes"], patience_s=30)
        order.join("hermes")
        turn = asyncio.create_task(order.turn("orca"))
        await asyncio.sleep(0)
        order.go_first(["orca", "hermes"])  # clicked
        await asyncio.wait_for(turn, 0.2)

    run(scenario())


def test_what_was_on_screen_is_read_from_the_record_fire_keeps():
    from fire_engine.homes.order import on_screen

    def chat(app, chat_id, pane):
        return {"app": app, "chat": chat_id, "workspace": None, "folder": None, "pane": pane}

    record = {"focused": chat("orca", "codex~1", "p2"), "open": [
        chat("orca", "claude_1", "p1"), chat("orca", "claude_2", "p1"), chat("orca", "codex~1", "p2"),
        chat("orca", "hermes~9", "p3"), chat("orca", "pi~3", "p3")],
        "panes": {"groups": {"p1": {"activeTabId": "claude_2"}, "p2": {"activeTabId": "codex~1"},
                             "p3": {"activeTabId": "hermes~9"}}}}
    assert on_screen(record) == ["codex", "orca", "hermes"]
    for nothing in (None, {}, {"focused": None, "open": []}, {"focused": "x", "open": [3], "panes": {"groups": []}}):
        assert on_screen(nothing) == []


@pytest.mark.parametrize("body,first", [({"apps": ["zebra"]}, "zebra"), ({"apps": "zebra"}, None), ([], None),
                                        ({"apps": [4, {"a": 1}], "clicked": True}, None)])
def test_the_page_says_what_is_on_screen(tmp_path, monkeypatch, body, first):
    from fastapi.testclient import TestClient

    from fire_engine.chat_voices import ChatVoices
    from fire_engine.doors import Door, Engine

    monkeypatch.setenv("FIRE_DIR", str(tmp_path / "fire"))
    (tmp_path / "state").mkdir()
    (tmp_path / "state" / "continuity.json").write_text(json.dumps({"version": 1, "seen": {}, "record": {
        "focused": {"app": "mango", "chat": "mango~1"}, "open": [], "panes": None}}))
    engine = Engine([Door("fire", "fire", 8848, tmp_path)], chat_voices=ChatVoices(tmp_path / "state"), warm=False, phone=None)
    order = engine.homes.homes.order
    assert order.front == ["mango"], "known before any page"
    client = TestClient(engine.by_name["fire"].app, base_url="http://127.0.0.1:8848")
    assert client.post("/api/homes/front", json=body).status_code == 200
    assert order.front == ([first] if first else ["mango"])
