"""Agent switching (Orca 1.4.309): another agent picked for a chat's next message, as Orca's composer does it.

The pick lives in the engine per chat (OrcaChat.set_agent_pick); the send carries it as Orca's wire does
(fire_engine/agent_pick.py, held to Orca's own code by test_agent_pick.py). A chat that never switched sends exactly
what it sent before, and asks Orca nothing more."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from conftest import THROWAWAY, run
from fire_engine import orca_live
from fire_engine.orca_chat import OrcaCallError, OrcaChat

SWITCHES = ["agent-session.switch-provider.v2", "agent-session.picked-agent-commands.v1"]


class FakeRpc:
    def __init__(self, capabilities: list[str] | None = None) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.capabilities = SWITCHES if capabilities is None else capabilities

    async def call(self, method: str, params: dict, *, timeout_s: float = 8.0) -> dict:
        self.calls.append((method, params))
        if method == "status.get":
            return {"ok": True, "result": {"appVersion": "1.4.309", "capabilities": self.capabilities}}
        if method == "agentSession.history":
            return {"ok": True, "result": {"page": {"fence": 4, "items": []}}}
        if method == "agentSession.send":
            return {"ok": True, "result": {"ok": True, "replayed": False, "fence": 5, "value": {"clientMessageId": "x"}}}
        raise AssertionError(f"unexpected call {method}")

    def sends(self) -> list[dict]:
        return [{k: v for k, v in params.items() if k != "envelope"} for method, params in self.calls
                if method == "agentSession.send"]

    def methods(self) -> list[str]:
        return [method for method, _ in self.calls]


@pytest.fixture
def live(monkeypatch):
    """Orca's live status: the chat runs codex until a test moves it."""
    state = SimpleNamespace(status={THROWAWAY: {"agent": "codex"}}, runtime_id="runtime-1")
    monkeypatch.setattr(orca_live, "hub", lambda: SimpleNamespace(state=state))
    return state


BODY = {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "hi"}]}


def test_a_chat_that_never_switched_sends_exactly_what_it_sent_before(live):
    async def scenario():
        rpc = FakeRpc()
        chat = OrcaChat(rpc)
        await chat.send(THROWAWAY, "hi", queue=True)
        await chat.send(THROWAWAY, "hi", queue=False)
        return rpc

    rpc = run(scenario())
    # Today's two bodies, byte for byte: no targetSelection, and the delivery only when asked.
    assert rpc.sends() == [{"body": BODY, "delivery": "queue-if-active"}, {"body": BODY}]
    # Nothing more asked of Orca for it: no capability read, no agent read.
    assert rpc.methods() == ["agentSession.history", "agentSession.send", "agentSession.history", "agentSession.send"]


def test_a_picked_agent_rides_the_next_send_and_queues_as_orca_does(live):
    async def scenario():
        rpc = FakeRpc()
        chat = OrcaChat(rpc)
        active, picked = await chat.set_agent_pick(THROWAWAY, "claude", {"model": "opus"}, "Opus")
        await chat.send(THROWAWAY, "hi", queue=False)
        return rpc, active, picked

    rpc, active, picked = run(scenario())
    assert active == "codex"
    assert picked == {"agent": "claude", "options": {"model": "opus"}, "modelLabel": "Opus", "pickedFromAgent": "codex"}
    # A message for another agent never joins the running turn (structured-agent-session-send-delivery.ts); the label
    # and the stamp stay home.
    assert rpc.sends() == [{"body": BODY, "delivery": "queue-if-active",
                            "targetSelection": {"agent": "claude", "options": {"model": "opus"}}}]


def test_picking_the_running_agent_clears_the_pick(live):
    async def scenario():
        rpc = FakeRpc()
        chat = OrcaChat(rpc)
        await chat.set_agent_pick(THROWAWAY, "claude")
        cleared = await chat.set_agent_pick(THROWAWAY, "codex")
        await chat.send(THROWAWAY, "hi")
        return rpc, cleared

    rpc, cleared = run(scenario())
    assert cleared == ("codex", None)
    assert rpc.sends() == [{"body": BODY}]


def test_once_the_chat_moves_the_pick_stops_applying(live):
    async def scenario():
        rpc = FakeRpc()
        chat = OrcaChat(rpc)
        await chat.set_agent_pick(THROWAWAY, "claude")
        live.status[THROWAWAY] = {"agent": "claude"}  # Orca switched the chat
        state = await chat.live_agent_pick(THROWAWAY)
        await chat.send(THROWAWAY, "hi")
        return rpc, chat, state

    rpc, chat, state = run(scenario())
    assert state == ("claude", None)
    assert THROWAWAY not in chat._picks
    assert rpc.sends() == [{"body": BODY}]


def test_an_orca_that_cannot_switch_takes_no_pick(live):
    async def scenario():
        chat = OrcaChat(FakeRpc(capabilities=[]))
        with pytest.raises(OrcaCallError):
            await chat.set_agent_pick(THROWAWAY, "claude")
        return chat

    assert THROWAWAY not in run(scenario())._picks


def test_orcas_capabilities_are_read_once_per_runtime(live):
    async def scenario():
        rpc = FakeRpc()
        chat = OrcaChat(rpc)
        await chat.switch_supported()
        await chat.switch_supported()
        live.runtime_id = "runtime-2"  # a new Orca
        await chat.switch_supported()
        return rpc

    assert run(scenario()).methods().count("status.get") == 2
