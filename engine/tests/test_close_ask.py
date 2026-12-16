""""Stop and close" asks first while a chat works, and the user can answer by voice.

When the page asks "Stop the running agent and close?", it tells the engine which chat it asks about. For a short while
a spoken yes ("yes", "stop it", "stop and close") stops and closes that chat, and a spoken no ("no", "keep it") leaves
it running; other words get "say yes or no", as Fire's spoken consent does. Only the mic path answers it: an agent's
call can't spend the user's confirmation (research, "Route each effect to its owner")."""

from __future__ import annotations

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources, run
from fire_engine.app import create_app
from fire_engine.chat_lifecycle import ChatLifecycle
from fire_engine.close_ask import ASK_TTL_S, CloseAsk, close_choice, consume_spoken_close
from fire_engine.hidden_chats import HiddenChats
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat
from test_chat_lifecycle import BASE, ORIGIN, ScriptedOrca

CLOSES = {"agentSession.close", "session.tabs.close"}


class Clock:
    def __init__(self) -> None:
        self.t = 1_800_000_000.0

    def __call__(self) -> float:
        return self.t


async def _no_open() -> None:
    return None


def _lane(tmp_path, *, working=True, clock=None):
    rpc = ScriptedOrca(working=working)
    lane = ChatLane(OrcaChat(rpc=rpc), allowed={THROWAWAY})
    lane.lifecycle = ChatLifecycle(opener=_no_open)
    lane.hidden_chats = HiddenChats(tmp_path)
    lane.close_ask = CloseAsk(now=clock or Clock())
    return lane, rpc


def test_the_words_that_answer_the_question():
    for words in ("yes", "Yes.", "stop it", "stop and close", "close it", "go ahead"):
        assert close_choice(words) == "close", words
    for words in ("no", "keep it", "cancel", "keep it running", "don't stop it"):
        assert close_choice(words) == "keep", words
    for words in ("stop", "yes?", "what is it doing", "maybe"):  # "stop" alone could mean either; a question isn't an answer
        assert close_choice(words) is None, words


def test_nothing_asked_means_speech_goes_on_as_usual(tmp_path):
    lane, rpc = _lane(tmp_path)
    assert run(consume_spoken_close(lane, "yes")) is None
    assert not CLOSES & {m for m, _ in rpc.calls}


def test_a_spoken_yes_stops_and_closes_the_chat_that_was_asked_about(tmp_path):
    lane, rpc = _lane(tmp_path)
    lane.close_ask.ask(THROWAWAY, title="Worker A")
    notice = run(consume_spoken_close(lane, "stop it"))
    assert notice["text"] == "Stopped and closed Worker A."
    assert CLOSES <= {m for m, _ in rpc.calls}
    assert lane.close_ask.pending() is None
    assert lane.close_ask.answered == {"sessionId": THROWAWAY, "outcome": "closed"}


def test_a_spoken_no_keeps_it_running(tmp_path):
    lane, rpc = _lane(tmp_path)
    lane.close_ask.ask(THROWAWAY, title="Worker A")
    notice = run(consume_spoken_close(lane, "no"))
    assert notice["text"] == "Kept Worker A running."
    assert not CLOSES & {m for m, _ in rpc.calls}
    assert lane.close_ask.answered == {"sessionId": THROWAWAY, "outcome": "kept"}


def test_other_words_while_asked_get_the_question_again(tmp_path):
    lane, rpc = _lane(tmp_path)
    lane.close_ask.ask(THROWAWAY, title="Worker A")
    notice = run(consume_spoken_close(lane, "what is it doing"))
    assert notice["text"] == "Say yes to stop and close Worker A, or no to keep it."
    assert lane.close_ask.pending() is not None and not CLOSES & {m for m, _ in rpc.calls}


def test_the_question_expires(tmp_path):
    clock = Clock()
    lane, rpc = _lane(tmp_path, clock=clock)
    lane.close_ask.ask(THROWAWAY, title="Worker A")
    clock.t += ASK_TTL_S + 1
    assert run(consume_spoken_close(lane, "yes")) is None  # an old question is no longer open
    assert not CLOSES & {m for m, _ in rpc.calls}


def test_the_page_asks_and_clears_through_its_routes(tmp_path):
    lane, rpc = _lane(tmp_path)
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        assert client.post("/api/close-ask", json={"sessionId": "claude_other"}, headers=ORIGIN).status_code == 403
        asked = client.post("/api/close-ask", json={"sessionId": THROWAWAY, "title": "Worker A"}, headers=ORIGIN)
        assert asked.status_code == 200 and asked.json()["pending"]["sessionId"] == THROWAWAY
        assert client.get("/api/close-ask").json()["pending"]["title"] == "Worker A"
        cleared = client.post("/api/close-ask/clear", json={"sessionId": THROWAWAY}, headers=ORIGIN)
        assert cleared.json() == {"ok": True, "pending": None, "answered": None}
        # The question stays the user's: the agent's surface route has no way to answer it, and no route says yes.
        assert client.post("/api/close-ask/answer", json={"sessionId": THROWAWAY}, headers=ORIGIN).status_code in (404, 405)
    assert not CLOSES & {m for m, _ in rpc.calls}


def test_on_the_mic_path_a_spoken_yes_answers_the_question_and_is_never_sent():
    from test_pipeline import Harness

    closed: list[tuple[str, bool]] = []

    async def scenario():
        async with Harness(page={"items": [], "working": True, "fence": 2}) as h:
            lane = h.pipeline._lane
            lane.close_ask = CloseAsk()
            lane.close_ask.ask(THROWAWAY, title="Worker A")

            async def close_chat(session_id, *, stop):
                closed.append((session_id, stop))
                return {"ok": True, "sessionId": session_id, "stopped": True}

            lane.close_chat = close_chat
            await h.say("yes stop it")
            return h

    h = run(scenario())
    assert closed == [(THROWAWAY, True)]
    assert h.chat.sent == []  # the answer is not a turn
    assert h.notices() == [{"type": "notice", "level": "info", "code": "close", "delivered": True,
                            "text": "Stopped and closed Worker A."}]
    # The row resolves as the answer it was (never a stuck "sent" bubble).
    assert [f["outcome"] for f in h.events("utterance")] == ["answered"]
