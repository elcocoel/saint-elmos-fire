"""The selected chat's lane fed by Orca's live journal (headless-Orca batch 1): frames from a recorded scratch-profile
Codex run (fixtures/orca-live-frames.jsonl), through OrcaLive's frame hook, into the lane's events."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
import json
from pathlib import Path

from conftest import FakeOrcaChat, run
from fire_engine import orca_live
from fire_engine.lane import ChatLane, ChatState, ItemChanged, LaneNotice, live_page
from fire_engine.orca_chat import ChatInfo, item_text
from fire_engine.orca_live import OrcaLive
from fire_engine.orca_rpc import OrcaUnavailable

FRAMES = Path(__file__).parent / "fixtures/orca-live-frames.jsonl"
CHAT = "codex_03425f56_3769_4313_97f9_1ba72cfe0500"


def _frames() -> list[dict]:
    return [json.loads(line) for line in FRAMES.read_text().splitlines() if line.strip()]


def _drain(queue) -> list:
    out = []
    while not queue.empty():
        out.append(queue.get_nowait())
    return out


class CountingChat(FakeOrcaChat):
    def __init__(self) -> None:
        super().__init__([{"items": [], "working": False, "fence": 1}],
                         chats=[ChatInfo(CHAT, "Scratch", "codex", "test-repo", None, True)])
        self.reads = 0

    async def history(self, session_id: str, limit: int = 30) -> dict:
        self.reads += 1
        return await super().history(session_id, limit)


async def _lane() -> tuple[ChatLane, CountingChat, asyncio.Queue]:
    chat = CountingChat()
    lane = ChatLane(chat, allowed=None)
    queue = lane.subscribe()
    await lane.select(CHAT)
    _drain(queue)
    return lane, chat, queue


def test_selected_lane_sleeps_after_its_last_owner_disconnects(monkeypatch):
    monkeypatch.setattr("fire_engine.lane.POLL_SLOW_S", 0.01)

    async def go():
        chat = CountingChat()
        lane = ChatLane(chat, allowed=None, require_owner=True)
        first, second = lane.subscribe(), lane.subscribe()
        try:
            await lane.select(CHAT)
            lane.unsubscribe(first)
            await asyncio.sleep(0.05)
            assert chat.reads > 1
            lane.unsubscribe(second)
            await asyncio.sleep(0.02)
            reads = chat.reads
            await asyncio.sleep(0.05)
            assert chat.reads == reads
            assert lane.selected.session_id == CHAT
            lane.subscribe()
            await asyncio.sleep(0.05)
            assert chat.reads > reads
        finally:
            await lane.close()

    run(go())


def test_the_journal_reaches_the_lane_as_it_arrives():
    async def go():
        lane, _, queue = await _lane()
        live = OrcaLive(None)
        changed = []
        for event in _frames():
            live.on_event(event)
            changed += [e for e in _drain(queue) if isinstance(e, ItemChanged)]
        await lane.close()
        return lane, live, changed

    lane, live, changed = run(go())
    assert lane._sel.live is True
    held = live.state.chats[CHAT]
    assistants = [i for i in held["items"].values() if (i.get("body") or {}).get("role") == "assistant"]
    assert assistants, "the recording has a reply"
    last = assistants[-1]
    # Every growth of the reply was its own event, and the last one carries the whole text.
    grown = [e for e in changed if e.item.get("itemId") == last["itemId"]]
    assert len(grown) >= 1
    assert grown[-1].item.get("text") == item_text(last)


def test_a_closed_stream_hands_the_chat_back_to_the_poller():
    async def go():
        lane, chat, queue = await _lane()
        live = OrcaLive(None)
        orca_live._hub = live
        try:
            for event in _frames():
                live.on_event(event)
            assert lane._sel.live
            await asyncio.sleep(0.05)
            reads = chat.reads
            await asyncio.sleep(0.7)  # past a slow poll: no history read while the journal feeds it
            assert chat.reads == reads
            live.on_event({"t": "close", "key": "chat:" + CHAT})
            assert lane._sel.live is False
            await asyncio.sleep(0.3)
            assert chat.reads > reads  # the poller reads again
        finally:
            orca_live._hub = None
            await lane.close()

    run(go())


def test_other_chats_and_a_restart():
    async def go():
        lane, _, queue = await _lane()
        live = OrcaLive(None)
        lane.on_live(live, {"type": "chat", "replace": True, "chat": {"sessionId": "someone-else"}})
        assert lane._sel.live is False and not _drain(queue)
        for event in _frames():
            live.on_event(event)
        assert lane._sel.live
        lane.on_live(live, {"type": "runtime", "runtimeId": "new", "restarted": True})
        assert lane._sel.live is False
        await lane.close()

    run(go())


def test_working_follows_the_journal():
    async def go():
        lane, _, queue = await _lane()
        live = OrcaLive(None)
        states = []
        for event in _frames():
            live.on_event(event)
            states += [e.working for e in _drain(queue) if isinstance(e, ChatState)]
        await lane.close()
        return states

    states = run(go())
    assert True in states


def test_live_page_is_the_newest_tail():
    chat = {"items": {f"i{n}": {"itemId": f"i{n}", "sequence": n} for n in range(40)}, "working": True,
            "queuedMessages": [], "cursor": 9}
    page = live_page(chat, 30)
    assert [i["sequence"] for i in page["items"]] == list(range(10, 40))
    assert page["working"] is True and page["queuedMessages"] == [] and "cursor" not in page


def test_no_hook_left_after_close():
    async def go():
        lane, _, _ = await _lane()
        assert lane.on_live in orca_live._hooks
        await lane.close()
        assert lane.on_live not in orca_live._hooks

    run(go())


def test_the_tree_advertises_the_paired_status_stream(tmp_path):
    async def go():
        lane, _, _ = await _lane()
        off = await lane.list_tree()
        orca_live._hub = OrcaLive(tmp_path / "offer")
        orca_live._hub.proc = SimpleNamespace(returncode=None)
        orca_live._hub.on_event({"t": "frame", "key": "status", "stream": "agentSession.subscribeStatus",
                                 "runtimeId": "scratch", "result": {"type": "snapshot", "sessions": []}})
        try:
            on = await lane.list_tree()
        finally:
            orca_live._hub = None
            await lane.close()
        return off, on

    off, on = run(go())
    assert "live" not in off and on["live"] is True


def test_a_single_history_failure_does_not_publish_a_paired_orca_outage(tmp_path, monkeypatch):
    async def go():
        lane, chat, queue = await _lane()
        live = OrcaLive(tmp_path / "offer")
        live.proc = SimpleNamespace(returncode=None)
        live.on_event({"t": "frame", "key": "status", "stream": "agentSession.subscribeStatus", "runtimeId": "scratch",
                       "result": {"type": "snapshot", "sessions": []}})
        monkeypatch.setattr(orca_live, "_hub", live)
        tried = asyncio.Event()

        async def refused(*args):
            tried.set()
            raise OrcaUnavailable("Orca closed the socket during agentSession.history")

        monkeypatch.setattr(chat, "history", refused)
        try:
            lane._wake.set()
            await asyncio.wait_for(tried.wait(), timeout=2)
            assert lane.reachable
            assert not any(isinstance(event, LaneNotice) for event in _drain(queue))
        finally:
            await lane.close()

    run(go())


def _live_snapshot(**page):
    return {"t": "frame", "key": "chat:" + CHAT, "stream": "agentSession.subscribe", "runtimeId": "scratch",
            "result": {"type": "snapshot", "sessionId": CHAT, "page": {"items": [], **page}}}


def _request_update(version, items):
    return {"t": "approvals", "key": "chat:" + CHAT, "marker": {"sessionId": CHAT, "version": version}, "items": items}


def test_approval_outside_history_restores_on_open_and_reconnect():
    async def go():
        lane, chat, _ = await _lane()
        live = OrcaLive(None)
        orca_live._hub = live
        request = {"itemId": "permit", "sequence": 1, "revision": 3, "body": {
            "kind": "approval", "title": "Run command?", "options": [{"id": "deny", "label": "Deny"}],
            "resolution": {"state": "pending"}}}
        try:
            snap = _live_snapshot(working=True, actionablePromptIds=["permit"])
            snap["result"]["currentRequests"] = {"sessionId": CHAT, "version": "one"}
            live.on_event(snap)
            assert lane.pending_approval() is None
            live.on_event(_request_update("one", [request]))
            assert lane.pending_approval().item_id == "permit"
            assert "permit" in {item["itemId"] for item in lane.snapshot_items()}
            assert "permit" in {item["itemId"] for item in (await lane.history(CHAT, 50))["items"]}
            live.on_event({"t": "close", "key": "chat:" + CHAT})
            assert not lane.actionable
            snap["result"]["currentRequests"] = {"sessionId": CHAT, "version": "two"}
            live.on_event(snap)
            live.on_event(_request_update("one", [request]))
            assert lane.pending_approval() is None
            live.on_event(_request_update("two", [request]))
            assert lane.pending_approval().revision == 3
            await lane.deselect()
            live.on_event({"t": "open", "key": "chat:" + CHAT})
            await lane.select(CHAT)
            assert lane.pending_approval().item_id == "permit"
            assert await lane.answer_approval_in(CHAT, "permit", "deny")
            assert chat.approvals[-1] == (CHAT, "permit", 3, "deny")
            live.on_event(_request_update("two", []))
            assert lane.pending_approval() is None
        finally:
            orca_live._hub = None
            await lane.close()

    run(go())


def test_live_latest_turn_settles_a_turn_outside_the_tail():
    raw = {"itemId": "turn", "sequence": 1, "revision": 0,
           "body": {"kind": "turn", "turnId": "inner", "state": "running", "startedAt": 10}}
    latest = {"itemId": "turn", "observedAt": 10,
              "turn": {"turnId": "inner", "state": "interrupted", "startedAt": 10, "completedAt": 100}}
    chat = {"items": {"turn": raw, **{f"i{n}": {"itemId": f"i{n}", "sequence": n} for n in range(2, 5)}},
            "latestTurn": latest}
    page = live_page(chat, 2)
    turn = next(item for item in page["items"] if item["itemId"] == "turn")
    assert turn["body"]["state"] == "interrupted"
    assert turn["liveTurn"] is True
    assert raw["body"]["state"] == "running"


def test_delayed_marker_after_a_restarted_read_keeps_recovered_approval():
    live = OrcaLive(None)
    marker = {"sessionId": CHAT, "version": "one", "publisher": "host", "revision": 1}
    updated = {**marker, "version": "two", "revision": 2}
    snap = _live_snapshot(working=True)
    snap["result"]["currentRequests"] = marker
    live.on_event(snap)
    live.on_event({"t": "requestMarker", "key": "chat:" + CHAT, "marker": updated, "previousVersion": "one"})
    live.on_event(_request_update("two", [{"itemId": "permit", "body": {"kind": "approval"}}]))
    live.on_event({**snap, "result": {"type": "batch", "sessionId": CHAT, "batch": {}, "currentRequests": marker}})
    assert live_page(live.state.chats[CHAT])["actionablePromptIds"] == ["permit"]


def test_a_watch_with_live_off_reads_the_unmodified_history():
    async def go():
        chat = CountingChat()
        lane = ChatLane(chat, allowed=None)
        try:
            assert await lane.history(CHAT, 50) == chat.page
        finally:
            await lane.close()

    run(go())
