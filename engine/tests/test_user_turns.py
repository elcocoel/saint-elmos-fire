"""HUD v1: Fire's own record of the chats the user talks in. Every message the user sends through the lane,
typed or spoken, into the selected chat or another, marks its chat with the time; a refused message marks nothing. The
record survives a restart (state/user_turns.json) and is served at GET /api/user-turns."""

from __future__ import annotations

import asyncio
import json

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeOrcaChat, FakeResources
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import ChatInfo
from fire_engine.user_turns import STATE_FILE, UserTurns

OTHER = "codex_other_chat"


class Clock:
    def __init__(self) -> None:
        self.t = 1_800_000_000.0

    def __call__(self) -> float:
        return self.t


def test_marks_survive_a_restart_and_keep_only_times(tmp_path):
    clock = Clock()
    turns = UserTurns(tmp_path, clock=clock)
    turns.mark("a")
    clock.t += 5
    turns.mark("b")
    turns.mark(None)
    assert turns.read() == {"a": 1_800_000_000_000, "b": 1_800_000_005_000}
    assert UserTurns(tmp_path).read() == turns.read()
    assert json.loads((tmp_path / STATE_FILE).read_text()) == {"version": 1, "chats": turns.read()}


def test_an_unreadable_record_starts_empty(tmp_path):
    (tmp_path / STATE_FILE).write_text("{not json")
    assert UserTurns(tmp_path).read() == {}


def test_the_lane_marks_every_message_the_user_sends_and_none_orca_refused(tmp_path):
    chat = FakeOrcaChat(chats=[ChatInfo(THROWAWAY, "Throwaway", "opencode", "Fire", None, True),
                               ChatInfo(OTHER, "Other", "codex", "Fire", None, True)])
    lane = ChatLane(chat, allowed={THROWAWAY, OTHER})
    lane.user_turns = UserTurns(tmp_path)

    async def run():
        await lane.select(THROWAWAY)
        assert (await lane.submit("typed", origin="typed")).ok
        assert (await lane.submit_to(OTHER, "spoken", origin="voice")).ok
        chat.send_error = "refused"
        await lane.submit_to("codex_refused", "never", origin="typed")
        await lane.deselect()

    asyncio.run(run())
    assert set(lane.user_turns.read()) == {THROWAWAY, OTHER}


def test_the_route_serves_the_record(tmp_path):
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    lane.user_turns = UserTurns(tmp_path, clock=Clock())
    lane.user_turns.mark(THROWAWAY)
    _, app = create_app(port=8848, resources=FakeResources(), lane=lane, warm=False)
    with TestClient(app) as client:
        assert client.get("/api/user-turns").json() == {"ok": True, "chats": {THROWAWAY: 1_800_000_000_000}}
