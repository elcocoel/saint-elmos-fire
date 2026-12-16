"""An utterance belongs to the pane it began in (voice-input fix).

Clicking another pane mid-sentence used to discard the words (the page's abortMic), and a final that landed after the
select was refused ("That chat is not the selected Orca chat."). Now the page lets the utterance finish on its own
socket, and the engine is the backstop: a socket's final, and its yes / no / steer, go to that socket's own chat,
selected or not. A socket that closes mid-utterance sends nothing half early: its words wait for the chat's next
socket as a Not sent row. Every utterance the page drew resolves: sent, answered, or Not sent with why.
"""

from __future__ import annotations

import copy

import pytest
from fastapi.testclient import TestClient

import fire_engine.app as app_module
from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack, run
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import ChatInfo
from fire_engine.voice_id_controller import VoiceIdController
from fire_engine.voice_pipeline import MiniVoicePipeline
from test_pipeline import APPROVAL_ID, _approval_page

OTHER = "opencode_00000000_0000_0000_0000_000000000000"
QUIET = {"items": [], "working": False, "fence": 1}
CARD = {"messageId": "q1", "body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "and add tests"}]}}


class PerChatOrca(FakeOrcaChat):
    """The fake Orca with a history page per chat (the lane reads a chat that isn't selected by its own history)."""

    def __init__(self, pages: dict[str, dict]) -> None:
        super().__init__([pages.get(THROWAWAY, QUIET)], chats=[
            ChatInfo(THROWAWAY, "Throwaway", "opencode", "Fire", None, True),
            ChatInfo(OTHER, "Other", "opencode", "Fire", None, True),
        ])
        self.by_chat = pages

    async def history(self, session_id: str, limit: int = 30) -> dict:
        return copy.deepcopy(self.by_chat.get(session_id, QUIET))


class Origin:
    """A voice socket on OTHER (the pane the user began in) while the lane has THROWAWAY (the pane clicked since)."""

    def __init__(self, pages: dict[str, dict]) -> None:
        self.chat = PerChatOrca(pages)
        self.lane = ChatLane(self.chat, allowed=None)
        self.frames: list[dict] = []
        self.stack = FakeStack()

    async def __aenter__(self):
        await self.lane.select(THROWAWAY)
        await self.lane.close()

        async def send(payload):
            self.frames.append(payload)

        self.pipeline = MiniVoicePipeline(send, lane=self.lane, resources=FakeResources(),
                                          voice_id=VoiceIdController(send_json=send), conversation_id=OTHER,
                                          stack=self.stack, stack_session=self.stack.session)
        await self.pipeline.start()
        self.frames.clear()
        return self

    async def __aexit__(self, *exc):
        await self.pipeline.shutdown()

    async def say(self, text: str) -> None:
        p = self.pipeline
        p._voice_input_key = "voice-input:origin"
        p._is_accumulating = True
        p._accumulated_text = text
        p.detector.segment_count += 1
        await p._finalize_and_send()

    def outcomes(self) -> list[tuple[str, str | None]]:
        return [(f["outcome"], f.get("reason")) for f in self.frames if f.get("event") == "utterance"]


# ── the lane: one named chat, selected or not ─────────────────────────────────


def test_submit_to_sends_into_the_named_chat_and_refuses_outside_the_allowlist():
    async def scenario():
        chat = PerChatOrca({})
        lane = ChatLane(chat, allowed={THROWAWAY, OTHER})
        await lane.select(THROWAWAY)
        await lane.close()
        sent = await lane.submit_to(OTHER, "to the other pane", origin="voice")
        lane.allowed = {THROWAWAY}
        refused = await lane.submit_to(OTHER, "not allowed", origin="voice")
        return chat.sent, sent, refused

    sent, receipt, refused = run(scenario())
    assert sent == [(OTHER, "to the other pane")]
    assert receipt.ok is True
    assert refused.ok is False and "FIRE_ALLOWED_CHATS" in (refused.error or "")


def test_pending_approvals_in_reads_a_chat_that_is_not_selected():
    async def scenario():
        lane = ChatLane(PerChatOrca({OTHER: _approval_page()}), allowed=None)
        await lane.select(THROWAWAY)
        await lane.close()
        return await lane.pending_approvals_in(THROWAWAY), await lane.pending_approvals_in(OTHER)

    selected, other = run(scenario())
    assert selected == []
    assert [view.item_id for view in other] == [APPROVAL_ID]


# ── F: the socket's own chat answers its yes / no / steer ────────────────────


def test_a_spoken_yes_answers_the_approval_of_the_socket_s_own_chat():
    async def scenario():
        async with Origin({OTHER: _approval_page()}) as o:
            await o.say("yes please")
            return o

    o = run(scenario())
    assert o.chat.approvals == [(OTHER, APPROVAL_ID, 1, "once")]
    assert o.chat.sent == []
    assert o.outcomes() == [("answered", "Approved.")]


def test_the_selected_chat_s_approval_never_swallows_words_meant_for_the_origin_pane():
    # The pane clicked since waits on an approval; the pane the user was talking to does not. The words are a message
    # for the origin pane, not "Please answer yes or no." for the other one.
    async def scenario():
        async with Origin({THROWAWAY: _approval_page()}) as o:
            await o.say("please also update the readme")
            return o

    o = run(scenario())
    assert o.chat.approvals == []
    assert o.chat.sent == [(OTHER, "please also update the readme")]
    assert o.outcomes() == [("sent", None)]


def test_a_spoken_steer_steers_the_first_card_of_the_socket_s_own_chat():
    queued = {"items": [], "working": True, "fence": 2, "queuedMessages": [CARD], "nextQueuedMessageId": "q1"}

    async def scenario():
        async with Origin({OTHER: queued}) as o:
            await o.say("steer it")
            return o

    o = run(scenario())
    assert o.chat.queued_actions == [(OTHER, "send", "q1")]
    assert o.chat.sent == []
    assert o.outcomes() == [("answered", "Sent to the running turn: and add tests")]


# ── E: a socket closing mid-utterance; the door hands the words to the chat's next socket ──


@pytest.fixture
def served(monkeypatch):
    stacks = {"nemotron_pvad_candidate": FakeStack("nemotron_pvad_candidate")}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stacks.get((sid or "nemotron_pvad_candidate").lower()))
    chat = PerChatOrca({})
    lane = ChatLane(chat, allowed={THROWAWAY, OTHER})
    guard, app = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url="http://127.0.0.1:8848") as client:
        yield client, chat, lane, app


ORIGIN = {"Origin": "http://127.0.0.1:8848"}
WS = {"Origin": "http://127.0.0.1:8848", "Host": "127.0.0.1:8848"}


def _ws_url(conversation_id):
    return f"/api/ws?instance={conversation_id}&conversation_id={conversation_id}&speech_pipeline=nemotron_pvad_candidate"


def test_a_socket_closed_mid_utterance_hands_its_words_to_the_chat_s_next_socket_as_not_sent(served):
    client, chat, _, app = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    with client.websocket_connect(_ws_url(THROWAWAY), headers=WS) as first:
        assert first.receive_json()["event"] == "state"
        pipeline = app.state.voice.pipeline
        pipeline._voice_input_key = "voice-input:cut"
        pipeline._is_accumulating = True
        pipeline._accumulated_text = "please refactor the"
        # A newer socket for the same chat (a redial, a reload) replaces this one mid-sentence.
        with client.websocket_connect(_ws_url(THROWAWAY), headers=WS) as second:
            frames = [second.receive_json() for _ in range(3)]
    assert chat.sent == []  # never half a sentence sent early
    assert frames[0]["event"] == "state"
    assert frames[1] == {"event": "text", "role": "user", "text": "please refactor the", "complete": True,
                         "correlationKey": "voice-input:cut"}
    assert frames[2] == {"event": "utterance", "correlationKey": "voice-input:cut", "chat": THROWAWAY,
                         "outcome": "unsent", "text": "please refactor the", "reason": "Connection lost"}
    assert app.state.voice.unsent == {}


def test_kept_words_wait_for_their_own_chat_and_not_forever():
    voice = app_module._Voice()

    class Closed:
        conversation_id = OTHER
        unsent_at_close = ("voice-input:k", "half a thought", False)

    voice.keep_unsent(Closed())
    assert voice.take_unsent(THROWAWAY) is None  # another chat's socket never gets them
    assert voice.take_unsent(OTHER) == ("voice-input:k", "half a thought", False)
    assert voice.take_unsent(OTHER) is None  # once
    voice.keep_unsent(type("C", (), {"conversation_id": OTHER, "unsent_at_close": ("k", "late", False)})())
    voice.unsent[OTHER] = (*voice.unsent[OTHER][:3], 0.0)  # past its deadline
    assert voice.take_unsent(OTHER) is None


# ── Send here, and typed words while an approval waits ───────────────────────


def test_send_here_sends_the_row_s_words_into_its_pane_s_chat_selected_or_not(served):
    client, chat, _, _ = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    chat.by_chat[OTHER] = _approval_page()  # its approval never takes the words as an answer
    sent = client.post("/api/turn", json={"text": "maybe later?", "sessionId": OTHER, "resend": True}, headers=ORIGIN)
    assert sent.status_code == 200 and sent.json()["ok"] is True
    assert chat.sent == [(OTHER, "maybe later?")] and chat.approvals == []
    nothing = client.post("/api/turn", json={"text": "", "sessionId": OTHER, "resend": True}, headers=ORIGIN)
    assert nothing.status_code == 400


def test_typed_words_that_answer_nothing_while_an_approval_waits_come_back(served):
    client, chat, lane, _ = served
    chat.pages[0] = _approval_page()
    chat.by_chat[THROWAWAY] = _approval_page()
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    refused = client.post("/api/turn", json={"text": "also add a test"}, headers=ORIGIN)
    assert refused.status_code == 409
    assert refused.json()["error"] == "Please answer yes or no."
    assert chat.sent == [] and chat.approvals == []
    assert lane.pending_approval() is not None


# ── the outcome of an utterance whose socket closed as it ended ──────────────


def test_an_outcome_its_own_socket_can_no_longer_carry_goes_to_the_door():
    # The page moves the voice to the clicked pane the moment the final arrives, so the origin socket is closed by
    # the time Orca's send comes back (seen in the e2e: the next socket opened 36 ms after the final).
    from fire_engine.playback_generation import _detach_transport

    relayed: list[dict] = []

    async def scenario():
        async with Origin({}) as o:
            o.pipeline.relay_outcome = lambda frame, source: relayed.append(frame) if source is o.pipeline else None
            original = o.pipeline._lane.submit_to

            async def submit_while_the_page_moves_on(*args, **kwargs):
                _detach_transport(o.pipeline)
                return await original(*args, **kwargs)

            o.pipeline._lane.submit_to = submit_while_the_page_moves_on
            await o.say("please refactor the parser")
            return o

    o = run(scenario())
    assert o.chat.sent == [(OTHER, "please refactor the parser")]
    assert [(f["event"], f["outcome"], f["chat"]) for f in relayed] == [("utterance", "sent", OTHER)]


def test_the_door_keeps_relayed_outcomes_for_its_next_socket_and_not_forever():
    voice = app_module._Voice()
    frame = {"event": "utterance", "correlationKey": "k", "chat": OTHER, "outcome": "sent", "text": "x"}
    closing = type("Closing", (), {"shut_down": False})()
    voice.pipeline = closing  # the door still names the closing socket: it never carries its own outcome
    voice.relay_outcome(frame, closing)
    voice.pipeline = None
    assert voice.take_outcomes() == [frame]
    assert voice.take_outcomes() == []  # once
    voice.relay_outcome(frame)
    voice.outcomes = [(held, 0.0) for held, _ in voice.outcomes]  # past their deadline
    assert voice.take_outcomes() == []
