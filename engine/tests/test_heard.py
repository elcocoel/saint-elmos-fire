"""Unheard replies (audio replay R2a): Fire's queued-audio mark, and speaking it on select."""

from __future__ import annotations

import copy
import json

import pytest
from fastapi.testclient import TestClient

import fire_engine.app as app_module
from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack
from fire_engine.app import create_app
from fire_engine.heard import HeardMarks
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import ChatInfo
from fire_engine.speech_log import SpeechLog, speech_sequence

SECOND = "claude_25e1e0f9_dc89_4ed0_ad92_4a7e448ad788"
PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
WS = {"Origin": BASE, "Host": f"127.0.0.1:{PORT}"}


class Clock:
    def __init__(self, now: int = 1_000) -> None:
        self.now = now

    def __call__(self) -> int:
        return self.now


class Lane:
    def __init__(self, selected: str | None = None) -> None:
        self.selected = None if selected is None else type("Chat", (), {"session_id": selected})()


def tree(*rows: tuple[str, str, int]) -> dict:
    chats = [{"sessionId": s, "state": state, "lastActiveAt": at} for s, state, at in rows]
    return {"projects": [{"workspaces": [{"chats": chats[:1], "closed": [{"sessionId": "closed", "state": "done", "lastActiveAt": 9e12}],
                                          "children": [{"chats": chats[1:], "children": []}]}]}]}


def unheard_of(annotated: dict) -> dict:
    out = {}

    def walk(node):
        for chat in node.get("chats") or []:
            out[chat["sessionId"]] = chat.get("unheard")
        for key in ("projects", "workspaces", "children"):
            for child in node.get(key) or []:
                walk(child)

    walk(annotated)
    return out


# ── the marks ───────────────────────────────────────────────────────────────


def test_a_reply_finished_unseen_while_voice_was_on_is_unheard(tmp_path):
    clock = Clock(1_000)
    marks = HeardMarks(tmp_path, clock=clock)  # since = 1000: nothing older ever lights up
    assert not marks.unheard("a", 900)
    assert not marks.unheard("a", 1_200)        # voice was never on: Fire queued nothing
    clock.now = 2_000
    marks.voice_opened()
    clock.now = 3_000
    marks.voice_closed()
    assert marks.unheard("a", 2_500)            # finished while voice was on
    assert not marks.unheard("a", 3_500)        # after voice closed
    assert not marks.unheard("a", 2_500, done=False)  # still working: not a finished reply
    assert not marks.unheard("a", None)
    marks.heard("a")                            # selected: heard
    assert not marks.unheard("a", 2_500)


def test_a_chat_in_view_in_any_door_is_heard(tmp_path):
    clock = Clock(1_000)
    marks = HeardMarks(tmp_path, clock=clock)
    marks.watch(Lane("a"))
    marks.watch(Lane(None))
    marks.voice_opened()
    clock.now = 2_000
    assert not marks.unheard("a", 1_500) and marks.pending("a", 1_500)
    assert marks.unheard("b", 1_500)
    annotated = marks.annotate(tree(("a", "done", 1_500), ("b", "done", 1_500), ("c", "working", 1_500), ("d", "idle", 1_500)))
    assert unheard_of(annotated) == {"a": False, "b": True, "c": False, "d": False}
    assert "unheard" not in annotated["projects"][0]["workspaces"][0]["closed"][0]  # closed chats: no mark
    assert not marks.pending("a", 1_500)  # annotating heard the chat in view


def test_another_apps_reply_ended_when_it_was_seen_to_stop(tmp_path):
    """Its row says idle, and its time moves with a rename: only a chat that worked and stopped has a reply to hear."""
    clock = Clock(1_000)
    marks = HeardMarks(tmp_path, clock=clock)
    marks.watch(Lane("pi~seen"))
    marks.voice_opened()
    clock.now = 2_000
    idle, working, asking = {"status": 1}, {"status": 8}, {"status": 24}
    for chat in ("said", "seen", "renamed", "asks"):
        marks.home_changed("pi", f"ahp-session:/{chat}", idle, idle if chat == "renamed" else working)
    marks.home_changed("pi", "ahp-session:/asks", working, asking)
    clock.now = 3_000
    for chat in ("said", "seen", "renamed"):
        marks.home_changed("pi", f"ahp-session:/{chat}", idle if chat == "renamed" else working, idle)
    clock.now = 4_000
    rows = tree(("pi~said", "idle", 9), ("pi~seen", "idle", 9), ("pi~renamed", "idle", 3_500), ("pi~asks", "blocked", 9))
    assert unheard_of(marks.annotate(rows, "pi")) == {"pi~said": True, "pi~seen": False, "pi~renamed": False, "pi~asks": False}
    assert marks._chats == {"pi~seen": 4_000}  # heard as it came
    clock.now = 5_000
    marks.annotate(rows, "pi")
    assert marks._chats == {"pi~seen": 4_000}, "nothing new was heard, and nothing written"
    marks.heard("pi~said")
    assert unheard_of(marks.annotate(rows, "pi"))["pi~said"] is False


def test_heard_times_survive_a_restart_and_a_broken_file_starts_again(tmp_path):
    clock = Clock(1_000)
    marks = HeardMarks(tmp_path, clock=clock)
    clock.now = 5_000
    marks.heard("a", None, "")
    raw = json.loads((tmp_path / "speech" / "heard.json").read_text())
    assert raw == {"since": 1_000, "chats": {"a": 5_000}}
    again = HeardMarks(tmp_path, clock=Clock(9_000))
    assert again._since == 1_000 and again._chats == {"a": 5_000}
    (tmp_path / "speech" / "heard.json").write_text("{nope")
    assert HeardMarks(tmp_path, clock=Clock(9_000))._since == 9_000


# ── speaking it on select (the app) ─────────────────────────────────────────


class TwoChats(FakeOrcaChat):
    """Two chats, each with its own history page and its own state in the tree."""

    def __init__(self) -> None:
        super().__init__(chats=[ChatInfo(THROWAWAY, "Throwaway", "opencode", "Fire", "done", True),
                                ChatInfo(SECOND, "Second", "claude", "Fire", "done", False)])
        self.by_chat = {THROWAWAY: {"items": [], "working": False, "fence": 1, "epoch": "e1"},
                        SECOND: {"items": [], "working": False, "fence": 1, "epoch": "e2"}}
        self.finished = {THROWAWAY: 500, SECOND: 500}

    async def history(self, session_id: str, limit: int = 30) -> dict:
        return copy.deepcopy(self.by_chat[session_id])

    async def list_tree(self, *, allowed=None, selected=None):
        from fire_engine.orca_chat import build_tree

        tabs = [{"type": "agent-session", "sessionId": c.session_id, "title": c.title, "agent": c.agent,
                 "chatStatus": {"state": "done", "mainAgent": {"stateStartedAt": self.finished[c.session_id]}}}
                for c in self.chats]
        return build_tree([{"worktree": "r1::/tmp/Fire", "tabs": tabs}],
                          [{"id": "r1::/tmp/Fire", "repoId": "r1", "projectId": "repo:r1", "displayName": "Fire"}],
                          [{"id": "r1", "path": "/tmp/Fire", "displayName": "Fire"}],
                          allowed=allowed, selected=selected, captured_at=1)

    def finish_reply(self, session_id: str, at: int, text: str) -> None:
        """The chat's turn ends while it is not in view: Orca's tree says done, its history has the reply."""
        turn = {"itemId": "t-b", "sequence": 30, "revision": 1, "turnScope": {"kind": "thread"},
                "body": {"kind": "turn", "state": "completed", "outcome": "success", "completedAt": at}}
        reply = {"itemId": "a-b", "sequence": 31, "revision": 1, "turnScope": {"kind": "turn", "turnItemId": "t-b"},
                 "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": text}]}}
        self.by_chat[session_id] = {"items": [turn, reply], "working": False, "fence": 2, "epoch": "e2",
                                    "latestTurn": {"itemId": "t-b", "turn": turn["body"]}}
        self.finished[session_id] = at


@pytest.fixture
def two_chats(monkeypatch, tmp_path):
    stack = FakeStack("nemotron_pvad_candidate")
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stack)
    clock = Clock(1_000)
    orca = TwoChats()
    lane = ChatLane(orca, allowed={THROWAWAY, SECOND})
    marks = HeardMarks(tmp_path, clock=clock)
    log = SpeechLog(tmp_path)
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False, speech_log=log, heard=marks)
    with TestClient(guard, base_url=BASE) as client:
        yield client, orca, clock, stack, log


def _rows(client) -> dict:
    return unheard_of(client.get("/api/tree", headers=ORIGIN).json())


def _ws(chat: str) -> str:
    return f"/api/ws?instance={chat}&conversation_id={chat}&speech_pipeline=nemotron_pvad_candidate"


def _until_output_end(ws) -> list[dict]:
    frames = []
    while True:
        frame = ws.receive_json()
        frames.append(frame)
        if frame["event"] == "output_end":
            return frames


def test_an_unheard_reply_is_marked_and_spoken_when_its_chat_is_selected(two_chats):
    client, orca, clock, stack, log = two_chats
    assert client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN).json()["ok"]
    with client.websocket_connect(_ws(THROWAWAY), headers=WS) as first:
        assert first.receive_json()["event"] == "state"
        clock.now = 2_000
        orca.finish_reply(SECOND, 1_500, "All the tests pass now. The whole build is green.")
        assert _rows(client) == {THROWAWAY: False, SECOND: True}   # Fire's queued-audio dot

        assert client.post("/api/chats/select", json={"sessionId": SECOND}, headers=ORIGIN).json()["ok"]
        assert _rows(client)[SECOND] is False                       # selecting it hears it
        with client.websocket_connect(_ws(SECOND), headers=WS) as second:  # the page restarts its session (D3)
            frames = _until_output_end(second)
    media = [f for f in frames if f["event"] == "media"]
    assert [(f["speechId"], f["speechSequence"], f["turnId"]) for f in media] == [
        ("t-b#0", speech_sequence(30, 0), "t-b"), ("t-b#1", speech_sequence(30, 1), "t-b")]
    assert [text for text, _ in stack.session.spoken] == ["All the tests pass now.", "The whole build is green."]
    assert not any(f["event"] == "hermes" for f in frames)          # the text is already on the page
    assert [c.index for c in log.turn_cuts(SECOND, "t-b")] == [0, 1]  # now logged, with its first voice


def test_nothing_is_spoken_without_a_voice_session_or_for_a_heard_reply(two_chats):
    client, orca, clock, stack, _ = two_chats
    clock.now = 2_000
    orca.finish_reply(SECOND, 1_500, "Done here.")
    assert _rows(client)[SECOND] is False                           # voice was never on: nothing queued
    assert client.post("/api/chats/select", json={"sessionId": SECOND}, headers=ORIGIN).json()["ok"]
    with client.websocket_connect(_ws(SECOND), headers=WS) as ws:
        assert ws.receive_json()["event"] == "state"
        ws.send_json({"event": "dispatch", "mode": "auto"})
        assert ws.receive_json()["event"] == "dispatch_state"       # no speech came first
    assert stack.session.spoken == []
