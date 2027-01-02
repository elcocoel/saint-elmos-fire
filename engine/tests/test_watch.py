"""Split panes: the watched pane's read-only live mirror (fire_engine/watch.py, /api/chats/{id}/watch)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest

from conftest import THROWAWAY, run
from fire_engine.orca_chat import AppAway, OrcaCallError
from fire_engine.orca_home import NOT_OPEN, OrcaOff
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.watch import ChatWatch, TooManyWatches, WatchHub
from test_app import ORIGIN, OTHER, served  # noqa: F401  (fixture)


def _msg(item_id, seq, text, rev=1, role="assistant"):
    return {"itemId": item_id, "sequence": seq, "revision": rev,
            "body": {"kind": "message", "role": role, "blocks": [{"type": "text", "text": text}]}}


class Pages:
    """A scripted history: each call returns the next page (the last one repeats)."""

    def __init__(self, *pages):
        self.pages = list(pages)
        self.calls: list[tuple[str, int]] = []

    async def __call__(self, session_id, limit):
        self.calls.append((session_id, limit))
        page = self.pages[min(len(self.calls) - 1, len(self.pages) - 1)]
        if isinstance(page, Exception):
            raise page
        return page


def test_first_poll_then_only_what_changed():
    one = {"items": [_msg("u1", 1, "hi", role="user"), _msg("a1", 2, "Hel")], "working": True}
    grown = {"items": [_msg("u1", 1, "hi", role="user"), _msg("a1", 2, "Hello there", rev=2)], "working": True}
    done = {"items": grown["items"], "working": False, "actionablePromptIds": []}
    history = Pages(one, one, grown, done)
    watch = ChatWatch("opencode_x", history)
    first = run(watch.poll_once())
    assert [f["event"] for f in first] == ["watch_item", "watch_item", "watch_state"]
    assert run(watch.poll_once()) == []
    grew = run(watch.poll_once())
    assert [(f["event"], f["item"]["itemId"]) for f in grew] == [("watch_item", "a1")]
    assert run(watch.poll_once()) == [{"event": "watch_state", "sessionId": "opencode_x", "working": False, "actionablePromptIds": []}]
    snap = watch.snapshot()
    assert [i["itemId"] for i in snap["items"]] == ["u1", "a1"] and snap["working"] is False
    assert history.calls[0] == ("opencode_x", 50)


def test_removed_items_and_errors_are_reported_once():
    history = Pages({"items": [_msg("a1", 1, "x"), _msg("a2", 2, "y")]},
                    {"items": [_msg("a2", 2, "y")], "removedItemIds": ["a1"]},
                    OrcaCallError("no such chat"), OrcaCallError("no such chat"),
                    {"items": [_msg("a2", 2, "y")]})
    watch = ChatWatch("c", history)
    run(watch.poll_once())
    removed = run(watch.poll_once())
    assert removed == [{"event": "watch_removed", "sessionId": "c", "itemIds": ["a1"]}]
    assert [f["event"] for f in run(watch.poll_once())] == ["watch_error"]
    assert run(watch.poll_once()) == []
    assert run(watch.poll_once()) == [{"event": "watch_error", "sessionId": "c", "error": None}]
    assert watch.error is None


def test_an_app_fire_is_connecting_is_no_error_and_no_empty_chat():
    coming, away = AppAway("Connecting Mango.", coming=True), AppAway("Mango isn’t connected. Press its icon", coming=False)
    watch = ChatWatch("mango~c", Pages(coming, away, away, coming, coming, {"items": []}))
    assert run(watch.poll_once()) == [] and (watch.snapshot()["error"], watch.snapshot()["read"]) == (None, False)
    assert [f["error"] for f in run(watch.poll_once())] == [str(away)] and run(watch.poll_once()) == []
    assert [f["error"] for f in run(watch.poll_once())] == [None], "Fire tries again: the line leaves at once"
    assert run(watch.poll_once()) == [] and watch.snapshot()["read"] is False
    assert [f["event"] for f in run(watch.poll_once())] == ["watch_state"] and watch.snapshot()["read"] is True


def test_an_apps_chat_told_again_under_other_ids_stands_there_once():
    history = Pages({"items": [_msg("a1", 1, "x"), _msg("a2", 2, "y")], "telling": 0},
                    {"items": [_msg("b2", 2, "y")], "telling": 1}, {"items": [_msg("b1", 1, "x"), _msg("b2", 2, "y")], "telling": 1})
    watch = ChatWatch("c", history)
    run(watch.poll_once())
    frames = run(watch.poll_once())
    assert [(f["event"], sorted(f["itemIds"])) for f in frames if f["event"] == "watch_removed"] == [("watch_removed", ["a1", "a2"])]
    assert [i["itemId"] for i in watch.snapshot()["items"]] == ["b1", "b2"], "the older one is read as well"
    assert run(watch.poll_once()) == []


def test_orca_that_cannot_be_reached_is_said_plainly_and_logged(caplog):
    caplog.set_level("INFO")
    history = Pages(OrcaUnavailable("Orca did not answer agentSession.history within 8s"), OrcaOff(NOT_OPEN))
    watch = ChatWatch("c", history)
    run(watch.poll_once())
    assert watch.error == "Orca didn’t answer. Open it" and "within 8s" in caplog.text
    run(watch.poll_once())
    assert watch.error == NOT_OPEN


def test_the_hub_shares_one_watch_per_chat_and_caps_them():
    async def scenario():
        hub = WatchHub(Pages({"items": []}), limit=2)
        w1, q1 = hub.subscribe("a")
        w2, q2 = hub.subscribe("a")
        assert w1 is w2 and len(hub.watches) == 1
        hub.subscribe("b")
        with pytest.raises(TooManyWatches):
            hub.subscribe("c")
        await hub.ready(w1)
        assert w1.task is not None and not w1.task.done()
        hub.unsubscribe("a", q1)
        assert "a" in hub.watches
        hub.unsubscribe("a", q2)
        await asyncio.sleep(0)
        assert "a" not in hub.watches and w1.task.cancelled()
        await hub.close()
    run(scenario())


def test_a_slow_app_does_not_hold_the_snapshot_and_the_chat_follows(monkeypatch):
    monkeypatch.setattr("fire_engine.watch.FIRST_READ_S", 0.01)

    async def scenario():
        there, asked = asyncio.Event(), []

        async def history(session_id, _limit):
            asked.append(session_id)
            await there.wait()
            return {"items": [_msg("a1", 1, "Hello")]}

        hub = WatchHub(history)
        watch, queue = hub.subscribe("mango~c")
        await hub.ready(watch)
        assert (watch.snapshot()["read"], watch.snapshot()["error"], watch.snapshot()["items"]) == (False, None, [])
        _same, second = hub.subscribe("mango~c")
        await hub.ready(watch)
        assert asked == ["mango~c"], "one read, also for a second page"
        there.set()
        for frames in (queue, second):
            assert [(await asyncio.wait_for(frames.get(), 1))["event"] for _ in range(2)] == ["watch_item", "watch_state"]
        await hub.close()
    run(scenario())


def test_the_watch_never_writes():
    """The only Orca call a watch makes is history."""
    source = (Path(__file__).resolve().parents[1] / "fire_engine" / "watch.py").read_text()
    for write in ("respond_approval", "agentSession.send", "agentSession.cancel", "setOption",
                  "chat.send(", "chat.cancel(", "_mutate("):
        assert write not in source


def test_watch_route_refuses_outside_allowlist(served):
    client, chat, *_ = served
    refused = client.get(f"/api/chats/{OTHER}/watch", headers=ORIGIN)
    assert refused.status_code == 403 and chat.sent == []


def test_watch_route_refuses_past_the_cap(served):
    client, chat, _lane, app = served
    hub = app.state.watches
    held = [hub.subscribe(f"opencode_{n:032d}") for n in range(6)]
    refused = client.get(f"/api/chats/{THROWAWAY}/watch", headers=ORIGIN)
    assert refused.status_code == 429 and "at most 6" in refused.json()["error"]
    for (watch, queue) in held:
        hub.unsubscribe(watch.session_id, queue)
    assert hub.watches == {} and chat.sent == []


def test_watch_uses_live_updates_and_returns_to_polling_on_close(monkeypatch):
    from fire_engine import orca_live

    async def scenario():
        live = orca_live.OrcaLive(None)
        monkeypatch.setattr(orca_live, "_hub", live)
        history = Pages({"items": []})
        hub = WatchHub(history)
        watch, queue = hub.subscribe("c")
        assert live.chats() == ["c"]
        event = {"t": "frame", "stream": "agentSession.subscribe", "key": "chat:c"}
        live.on_event({**event, "result": {"type": "snapshot", "sessionId": "c", "page": {
            "items": [_msg("a1", 1, "Hello")], "working": True,
        }}})
        await hub.ready(watch)
        await asyncio.sleep(0)
        assert history.calls == []
        assert watch.snapshot()["items"][0]["itemId"] == "a1"

        live.on_event({**event, "result": {"type": "batch", "sessionId": "c", "working": False,
                                          "batch": {"removedItemIds": ["a1"]}}})
        assert watch.snapshot()["items"] == []
        assert not watch.working
        assert history.calls == []

        live.on_event({"t": "close", "key": "chat:c"})
        for _ in range(20):
            if history.calls:
                break
            await asyncio.sleep(0.01)
        assert history.calls == [("c", 50)]
        hub.unsubscribe("c", queue)
        assert live.chats() == []
        await hub.close()

    run(scenario())


def test_a_failed_read_while_the_paired_stream_reports_orca_publishes_no_error(tmp_path, monkeypatch):
    """Orca's own chat, read while the paired status stream reports Orca's health: one failed read (the socket going
    away a moment before the stream says so) is no outage of its own; the shared connection indicator covers it."""
    from types import SimpleNamespace

    from fire_engine import orca_live
    from fire_engine.orca_rpc import OrcaUnavailable

    async def refused(*_):
        raise OrcaUnavailable("Orca runtime socket error during agentSession.history: FileNotFoundError")

    live = orca_live.OrcaLive(tmp_path / "offer")
    live.proc = SimpleNamespace(returncode=None)
    live.on_event({"t": "frame", "key": "status", "stream": "agentSession.subscribeStatus", "runtimeId": "scratch",
                   "result": {"type": "snapshot", "sessions": []}})
    monkeypatch.setattr(orca_live, "_hub", live)
    watch = ChatWatch("codex_c", refused)
    assert run(watch.poll_once()) == [] and watch.error is None
    monkeypatch.setattr(orca_live, "_hub", None)
    assert [f["event"] for f in run(watch.poll_once())] == ["watch_error"], "unpaired, the read's failure is the news"
