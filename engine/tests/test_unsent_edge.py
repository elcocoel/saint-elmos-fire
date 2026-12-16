"""Unsent words live only at the live edge: Send, Discard, or they join the next message.

Every way words fail to go out becomes the same waiting row: the mic muted mid-sentence, an engine Not sent outcome
(an approval open, a refused send, an exit phrase, a repeat, one word), a socket closing mid-sentence, and the rows
the page itself gives up on (a final no Orca row matched, a stalled line). The engine keeps their words per chat
(``voice_held.py``) so the next message in that chat takes them in front: a spoken one by itself (``held_joined``),
a typed one by naming them (``joins``: the page draws the joined message as their rows leave). Discard forgets them.
"""

from __future__ import annotations

import pytest

from conftest import THROWAWAY, run
from voice.pipeline import SpeechState
from test_pipeline import Harness, _approval_page
from test_voice_held import _reselect, _say
from test_voice_origin import OTHER, ORIGIN, WS, _ws_url, served  # noqa: F401  (the fixture)


def _hearing(h: Harness, key: str, text: str) -> None:
    """Mid-sentence: the words heard so far, the detector still in the utterance (no frame has ended it)."""
    p = h.pipeline
    p._voice_input_key = key
    p._is_accumulating = True
    p._accumulated_text = text
    p.detector.state = SpeechState.SPEAKING


# ── the mic muted mid-sentence (the first case) ────────────────────────────────────


def test_mute_mid_sentence_keeps_the_words_waiting_and_ends_the_utterance():
    async def scenario():
        async with Harness() as h:
            _hearing(h, "voice-input:best", "What are the best")
            await h.pipeline.hold_heard()
            return h

    h = run(scenario())
    p = h.pipeline
    # Nothing is sent; the row resolves Not sent with its whole words, and they wait for the next message.
    assert h.chat.sent == []
    assert [(f["outcome"], f["correlationKey"], f["text"]) for f in h.events("utterance")] == [
        ("unsent", "voice-input:best", "What are the best")]
    assert p.held_words.waiting(THROWAWAY) == [("voice-input:best", "What are the best")]
    # The utterance is over: unmuting starts a new one, so the old words are never sent again later.
    assert p.detector.state is SpeechState.QUIET
    assert not p._is_accumulating and p._accumulated_text == ""


def test_mute_with_nothing_heard_does_nothing():
    async def scenario():
        async with Harness() as h:
            await h.pipeline.hold_heard()
            return h

    h = run(scenario())
    assert h.events("utterance") == [] and h.pipeline.held_words.waiting(THROWAWAY) == []


def test_mute_then_a_spoken_message_carries_the_half_sentence_in_front():
    async def scenario():
        async with Harness() as h:
            _hearing(h, "voice-input:best", "What are the best")
            await h.pipeline.hold_heard()
            h.frames.clear()
            await _say(h, "voice-input:next", "Ways to cache this.")
            return h

    h = run(scenario())
    assert h.chat.sent == [(THROWAWAY, "What are the best, ways to cache this.")]
    assert h.events("held_joined")[0]["held"] == ["voice-input:best"]


def test_the_door_mutes_the_chat_s_voice(served):  # noqa: F811
    client, chat, _, app = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    with client.websocket_connect(_ws_url(THROWAWAY), headers=WS) as ws:
        assert ws.receive_json()["event"] == "state"
        pipeline = app.state.voice.pipeline
        pipeline._voice_input_key = "voice-input:best"
        pipeline._is_accumulating = True
        pipeline._accumulated_text = "What are the best"
        muted = client.post("/api/heard", json={"sessionId": THROWAWAY, "action": "mute"}, headers=ORIGIN)
        assert muted.status_code == 200 and muted.json() == {"ok": True}
        frame = ws.receive_json()
        while frame.get("event") != "utterance":
            frame = ws.receive_json()
    assert (frame["outcome"], frame["text"]) == ("unsent", "What are the best")
    assert app.state.voice.held.waiting(THROWAWAY) == [("voice-input:best", "What are the best")]
    assert chat.sent == []


# ── every engine Not sent waits ──────────────────────────────────────────────


@pytest.mark.parametrize("case,words,reason", [
    ("approval", "maybe later?", "Approval open"),
    ("refused", "please ship it", "Orca is not reachable"),
    ("exit", "Stop Jarvis.", "Voice off"),
    ("word", "Yeah.", "One word"),
])
def test_every_engine_not_sent_waits_for_the_next_message(case, words, reason):
    async def scenario():
        async with Harness() as h:
            if case == "approval":
                h.chat.pages[0] = _approval_page()
                await _reselect(h)
            if case == "refused":
                h.chat.send_error = "Orca is not reachable"
            await _say(h, "voice-input:x", words)
            return h

    h = run(scenario())
    assert [(f["outcome"], f["text"], f.get("reason")) for f in h.events("utterance")] == [("unsent", words, reason)]
    assert h.pipeline.held_words.waiting(THROWAWAY) == [("voice-input:x", words)]
    # Only a one-word reply is marked held (the page shows no reason for it); the others keep their reason.
    assert ("held" in h.events("utterance")[0]) == (case == "word")


def test_a_repeat_waits_too():
    async def scenario():
        async with Harness() as h:
            await _say(h, "voice-input:a", "Deploy the staging build.")
            h.pipeline._last_voice_time += 10  # within the repeat window this time
            h.frames.clear()
            await _say(h, "voice-input:b", "Deploy the staging build.")
            return h

    h = run(scenario())
    assert [(f["outcome"], f.get("reason")) for f in h.events("utterance")] == [("unsent", "Repeat")]
    assert h.pipeline.held_words.waiting(THROWAWAY) == [("voice-input:b", "Deploy the staging build.")]


def test_a_socket_closed_mid_sentence_waits_at_once():
    async def scenario():
        async with Harness() as h:
            _hearing(h, "voice-input:cut", "remember to")
            store = h.pipeline.held_words
        return store

    # The words wait from the moment the socket closes: a typed send before the next socket opens can take them.
    assert run(scenario()).waiting(THROWAWAY) == [("voice-input:cut", "remember to")]


def test_the_chat_s_next_socket_redraws_every_waiting_row_with_its_reason(served):  # noqa: F811
    client, _, _, app = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    app.state.voice.held.hold(THROWAWAY, "voice-input:ship", "please ship it", "Orca is not reachable")
    with client.websocket_connect(_ws_url(THROWAWAY), headers=WS) as ws:
        assert ws.receive_json()["event"] == "state"
        drawn = ws.receive_json()
    assert drawn == {"event": "utterance", "correlationKey": "voice-input:ship", "chat": THROWAWAY, "outcome": "unsent",
                     "text": "please ship it", "reason": "Orca is not reachable", "again": True}


# ── Discard, and the rows the page gives up on ───────────────────────────────


def test_discard_forgets_the_words_so_nothing_joins_later(served):  # noqa: F811
    client, chat, _, app = served
    store = app.state.voice.held
    store.hold(THROWAWAY, "voice-input:best", "What are the best")
    gone = client.post("/api/heard", json={"sessionId": THROWAWAY, "action": "discard", "key": "voice-input:best"},
                       headers=ORIGIN)
    assert gone.status_code == 200 and gone.json() == {"ok": True}
    assert store.waiting(THROWAWAY) == []
    assert chat.sent == []


def test_the_page_s_own_not_sent_rows_wait_too(served):  # noqa: F811
    client, _, _, app = served
    kept = client.post("/api/heard", json={"sessionId": THROWAWAY, "action": "wait", "key": "voice-input:late",
                                           "text": "deploy the staging build"}, headers=ORIGIN)
    assert kept.status_code == 200
    assert app.state.voice.held.waiting(THROWAWAY) == [("voice-input:late", "deploy the staging build")]
    refused = client.post("/api/heard", json={"sessionId": "not-a-chat", "action": "wait", "key": "k", "text": "x"},
                          headers=ORIGIN)
    assert refused.status_code == 403


# ── a typed send takes them in front ─────────────────────────────────────────


def test_a_typed_send_naming_the_waiting_words_takes_them(served):  # noqa: F811
    client, chat, _, app = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    store = app.state.voice.held
    store.hold(THROWAWAY, "voice-input:best", "What are the best")
    store.hold(THROWAWAY, "voice-input:yeah", "Yeah.", "One word")
    # The page joins the words in front (it draws the joined message as their rows leave) and names them.
    sent = client.post("/api/turn", json={"text": "What are the best, yeah, how do I cache this?",
                                          "joins": ["voice-input:best", "voice-input:yeah"]}, headers=ORIGIN)
    assert sent.status_code == 200 and sent.json()["ok"] is True
    assert chat.sent == [(THROWAWAY, "What are the best, yeah, how do I cache this?")]
    assert store.waiting(THROWAWAY) == []
    # A Send pressed on one of them as it went: nothing twice.
    assert store.release(THROWAWAY, "voice-input:best") == "joined"


def test_a_refused_typed_send_leaves_them_waiting(served):  # noqa: F811
    client, chat, _, app = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    store = app.state.voice.held
    store.hold(THROWAWAY, "voice-input:best", "What are the best")
    chat.send_error = "Orca is not reachable"
    sent = client.post("/api/turn", json={"text": "What are the best, how?", "joins": ["voice-input:best"]},
                       headers=ORIGIN)
    assert sent.status_code == 502
    assert store.waiting(THROWAWAY) == [("voice-input:best", "What are the best")]


def test_a_typed_send_with_a_live_voice_socket_takes_them_the_same_way(served):  # noqa: F811
    client, chat, _, app = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    with client.websocket_connect(_ws_url(THROWAWAY), headers=WS) as ws:
        assert ws.receive_json()["event"] == "state"
        app.state.voice.held.hold(THROWAWAY, "voice-input:best", "What are the best")
        sent = client.post("/api/turn", json={"text": "What are the best, how?", "joins": ["voice-input:best"]},
                           headers=ORIGIN)
        assert sent.status_code == 200
    assert chat.sent == [(THROWAWAY, "What are the best, how?")]
    assert app.state.voice.held.waiting(THROWAWAY) == []


def test_a_refused_send_holds_the_words_again(served):  # noqa: F811
    client, chat, _, app = served
    store = app.state.voice.held
    store.hold(THROWAWAY, "voice-input:best", "What are the best")
    chat.send_error = "Orca is not reachable"
    sent = client.post("/api/turn", json={"text": "What are the best", "sessionId": THROWAWAY, "resend": True,
                                          "held": "voice-input:best"}, headers=ORIGIN)
    assert sent.status_code == 502
    # Still waiting: the row stays Not sent, and the next message takes it.
    assert store.waiting(THROWAWAY) == [("voice-input:best", "What are the best")]


def test_other_chats_keep_theirs(served):  # noqa: F811
    client, chat, _, app = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    store = app.state.voice.held
    store.hold(OTHER, "voice-input:other", "Sure.")
    client.post("/api/turn", json={"text": "hello", "joins": ["voice-input:other"]}, headers=ORIGIN)
    assert store.waiting(OTHER) == [("voice-input:other", "Sure.")]
