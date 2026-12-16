"""A new chat is answered for once Orca's tab list has it: the page selects it at once, and a chat that isn't listed yet
is refused and opens without its composer."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from fire_engine import lane as lane_module
from fire_engine.lane import ChatLane


class LateOrca:
    """An Orca whose tab list has the new chat only at the third look."""

    rpc = history = None
    looks = 0

    async def list_chats(self):
        self.looks += 1
        return [SimpleNamespace(session_id="new")] if self.looks >= 3 else []


@pytest.mark.parametrize("way", ["start", "hand-off"])
def test_a_new_chat_is_listed_before_the_page_hears_of_it(monkeypatch, way):
    async def started(*_args, **_kwargs):
        return {"ok": True, "sessionId": "new"}

    orca = LateOrca()
    lane = ChatLane(orca, allowed={"old"})
    monkeypatch.setattr(lane.lifecycle, "start", started)
    monkeypatch.setattr(lane_module, "launch_handoff", started)
    asyncio.run(lane.start_chat("w", "codex", model=None, effort=None, prompt=None) if way == "start"
                else lane.launch_handoff("old", "codex", "Go on."))
    assert orca.looks == 3 and "new" in lane.allowed
