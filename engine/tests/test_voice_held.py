"""A held one-word reply waits for the next spoken message in its chat.

In conversation mode a lone "Yeah." is held back: its row stays Not sent with one button, Send. Unless the user presses
it, the word goes in front of the next spoken message in that chat ("Yeah, let's do the lists"), and the page takes its
row away in the same frame that shows the joined words. every other Not sent waits the same way, and a typed
send takes the words the page names (test_unsent_edge.py).
"""

from __future__ import annotations

import pytest

from conftest import THROWAWAY, run
from fire_engine.voice_held import HeldWords, joined_message
from test_pipeline import Harness, _approval_page
from test_voice_origin import OTHER, ORIGIN, WS, _ws_url, served  # noqa: F401  (the fixture)


@pytest.mark.parametrize("held,text,joined", [
    (["Yeah."], "Let's do the lists.", "Yeah, let's do the lists."),
    (["Yeah."], "let's do the lists", "Yeah, let's do the lists"),
    (["Yeah"], "Let's go.", "Yeah, let's go."),
    (["Yeah.", "Okay."], "Let's go.", "Yeah, okay, let's go."),       # several, in order
    (["Really?"], "That's odd.", "Really? That's odd."),              # a question keeps its mark
    (["Wait!"], "Not that one.", "Wait! Not that one."),
    (["Yeah."], "I think so.", "Yeah, I think so."),                  # "I" keeps its capital
    (["Yeah."], "I'm in.", "Yeah, I'm in."),
    (["Yeah."], "OK then.", "Yeah, OK then."),                        # so does a word with more capitals
    (["..."], "Let's go.", "Let's go."),                              # nothing to put in front
])
def test_held_words_go_in_front_as_one_message(held, text, joined):
    assert joined_message(held, text) == joined


def test_the_store_holds_per_chat_takes_in_order_and_remembers_what_went():
    held = HeldWords()
    held.hold(THROWAWAY, "k1", "Yeah.")
    held.hold(THROWAWAY, "k2", "Okay.")
    held.hold(THROWAWAY, "k1", "Yeah.")  # once per utterance
    held.hold(OTHER, "k3", "Sure.")
    assert held.take(THROWAWAY) == [("k1", "Yeah."), ("k2", "Okay.")]
    assert held.take(THROWAWAY) == []
    assert held.waiting(OTHER) == [("k3", "Sure.")]  # another chat's words stay
    assert held.release(THROWAWAY, "k1") == "joined"  # a Send pressed as it went in front: not again
    assert held.release(OTHER, "k3") == "held" and held.waiting(OTHER) == []
    assert held.release(OTHER, "k9") == "unknown"  # never held here (the engine restarted): the page sends it
    held.hold(OTHER, "k4", "Right.")
    taken = held.take(OTHER)
    held.restore(OTHER, taken)  # the message did not go after all
    assert held.waiting(OTHER) == [("k4", "Right.")] and held.release(OTHER, "k4") == "held"


async def _reselect(h: Harness) -> None:
    """The lane reads the chat's page again (an approval parked, a turn running)."""
    await h.lane.deselect()
    await h.lane.select(THROWAWAY)
    await h.lane.close()


async def _say(h: Harness, key: str, text: str) -> None:
    p = h.pipeline
    p._voice_input_key = key
    p._is_accumulating = True
    p._accumulated_text = text
    p.detector.segment_count += 1
    p._last_voice_time -= 10  # outside the repeat window
    await p._finalize_and_send()


def test_the_next_spoken_message_carries_the_held_word_in_front_and_its_row_leaves_in_the_same_frame():
    async def scenario():
        async with Harness() as h:
            await _say(h, "voice-input:yeah", "Yeah.")
            held = list(h.frames)
            h.frames.clear()
            await _say(h, "voice-input:lists", "Let's do the lists.")
            return h, held

    h, held = run(scenario())
    # The word waits: Not sent, marked held (the page draws Send alone).
    assert [f for f in held if f.get("event") == "utterance"] == [{
        "event": "utterance", "correlationKey": "voice-input:yeah", "chat": THROWAWAY, "outcome": "unsent",
        "text": "Yeah.", "reason": "One word", "held": True}]
    # One message, the word in front.
    assert h.chat.sent == [(THROWAWAY, "Yeah, let's do the lists.")]
    # First the frame that takes the waiting row away as this row shows the joined words, then the final and sent.
    events = [f["event"] for f in h.frames if f.get("event") in {"held_joined", "text", "utterance"} and f.get("partial") is not True]
    assert events == ["held_joined", "text", "utterance"]
    assert h.events("held_joined") == [{"event": "held_joined", "correlationKey": "voice-input:lists", "chat": THROWAWAY,
                                        "text": "Yeah, let's do the lists.", "held": ["voice-input:yeah"]}]
    assert [f["text"] for f in h.events("text") if f.get("complete")] == ["Yeah, let's do the lists."]
    assert [(f["outcome"], f["text"]) for f in h.events("utterance")] == [("sent", "Yeah, let's do the lists.")]
    assert h.pipeline.held_words.waiting(THROWAWAY) == []
    # The message after it carries nothing more.
    async def again():
        async with Harness() as h2:
            h2.pipeline.held_words = h.pipeline.held_words
            await _say(h2, "voice-input:next", "And the docs.")
            return h2.chat.sent
    assert run(again()) == [(THROWAWAY, "And the docs.")]


def test_several_held_words_all_go_in_order():
    async def scenario():
        async with Harness() as h:
            await _say(h, "voice-input:a", "Yeah.")
            await _say(h, "voice-input:b", "Okay.")
            h.frames.clear()
            await _say(h, "voice-input:c", "Let's go.")
            return h

    h = run(scenario())
    assert h.chat.sent == [(THROWAWAY, "Yeah, okay, let's go.")]
    assert h.events("held_joined")[0]["held"] == ["voice-input:a", "voice-input:b"]


def test_only_the_same_chat_takes_them():
    async def scenario():
        async with Harness() as h:
            await _say(h, "voice-input:yeah", "Yeah.")
            store = h.pipeline.held_words
            store.hold(OTHER, "voice-input:elsewhere", "Sure.")  # held in another chat's pane
            h.frames.clear()
            await _say(h, "voice-input:lists", "Let's do the lists.")
            return h, store

    h, store = run(scenario())
    assert h.chat.sent == [(THROWAWAY, "Yeah, let's do the lists.")]
    assert store.waiting(OTHER) == [("voice-input:elsewhere", "Sure.")]


def test_typed_sends_and_dictation_leave_the_held_word_waiting():
    async def scenario():
        async with Harness() as h:
            await _say(h, "voice-input:yeah", "Yeah.")
            await h.pipeline._handle_text_input("a typed message")
            await h.pipeline.handle_message({"event": "dispatch", "mode": "manual"})
            await _say(h, "voice-input:dictated", "words for the composer")
            await h.pipeline.handle_message({"event": "dispatch", "mode": "auto"})
            typed = list(h.chat.sent)
            h.frames.clear()
            await _say(h, "voice-input:lists", "Let's do the lists.")
            return h, typed

    h, typed = run(scenario())
    assert typed == [(THROWAWAY, "a typed message")]  # exact: nothing in front
    assert h.chat.sent[-1] == (THROWAWAY, "Yeah, let's do the lists.")  # the next spoken message takes it


def test_a_push_to_talk_message_takes_them_too():
    async def scenario():
        async with Harness() as h:
            await _say(h, "voice-input:yeah", "Yeah.")
            await h.pipeline.handle_message({"event": "dispatch", "mode": "release"})
            await _say(h, "voice-input:ptt", "Let's do the lists.")
            return h

    assert run(scenario()).chat.sent == [(THROWAWAY, "Yeah, let's do the lists.")]


@pytest.mark.parametrize("utterance,approval", [("Stop Jarvis.", False), ("maybe later?", True)])
def test_words_that_are_not_a_message_leave_it_waiting(utterance, approval):
    # An exit phrase turns the voice off; words while an approval waits stay Not sent (Approval open). Neither is a
    # message, so neither takes the held word: their own words wait behind it.
    async def scenario():
        async with Harness() as h:
            await _say(h, "voice-input:yeah", "Yeah.")
            if approval:
                h.chat.pages[0] = _approval_page()
                await _reselect(h)
            h.frames.clear()
            await _say(h, "voice-input:other", utterance)
            return h

    h = run(scenario())
    assert h.chat.sent == [] and h.events("held_joined") == []
    assert h.pipeline.held_words.waiting(THROWAWAY) == [("voice-input:yeah", "Yeah."), ("voice-input:other", utterance)]
    # Their own Not sent, as before: their words, why, no held mark.
    assert [(f["outcome"], f["text"], f["reason"]) for f in h.events("utterance")] == [
        ("unsent", utterance, "Approval open" if approval else "Voice off")]
    assert all("held" not in f for f in h.events("utterance"))


def test_a_refused_message_keeps_the_joined_words_in_its_own_not_sent_row():
    async def scenario():
        async with Harness() as h:
            await _say(h, "voice-input:yeah", "Yeah.")
            h.chat.send_error = "Orca is not reachable"
            h.frames.clear()
            await _say(h, "voice-input:lists", "Let's do the lists.")
            return h

    h = run(scenario())
    # The held row left with the held_joined frame; the words are in this row, Not sent with Orca's reason, as any
    # refused send. This row's words (the joined ones) wait, once.
    assert [f["event"] for f in h.frames if f.get("event") in {"held_joined", "utterance"}] == ["held_joined", "utterance"]
    assert [(f["outcome"], f["text"], f.get("reason")) for f in h.events("utterance")] == [
        ("unsent", "Yeah, let's do the lists.", "Orca is not reachable")]
    assert "held" not in h.events("utterance")[0]
    assert h.pipeline.held_words.waiting(THROWAWAY) == [("voice-input:lists", "Yeah, let's do the lists.")]


def test_words_into_the_running_turn_take_them_in_front():
    # Orca's follow-up setting off: speech while the agent works goes into the running turn.
    async def scenario():
        async with Harness() as h:
            await _say(h, "voice-input:yeah", "Yeah.")
            h.chat.pages[0] = {"items": [], "working": True, "fence": 2}
            h.chat.queue_setting = False
            await _reselect(h)
            h.frames.clear()
            await _say(h, "voice-input:steer", "also check the tests")
            return h

    h = run(scenario())
    assert h.chat.sent == [(THROWAWAY, "Yeah, also check the tests")]
    assert h.notices()[-1]["text"] == "Sent to the running turn: Yeah, also check the tests"
    assert [f["event"] for f in h.frames if f.get("event") in {"held_joined", "utterance"}] == ["held_joined", "utterance"]
    assert h.events("utterance")[0]["outcome"] == "sent"


# ── Send, through the door ────────────────────────────────────────────────────


def test_send_sends_the_word_alone_and_it_no_longer_waits(served):  # noqa: F811
    client, chat, _, app = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    store = app.state.voice.held
    store.hold(THROWAWAY, "voice-input:yeah", "Yeah.")
    sent = client.post("/api/turn", json={"text": "Yeah.", "sessionId": THROWAWAY, "resend": True,
                                          "held": "voice-input:yeah"}, headers=ORIGIN)
    assert sent.status_code == 200 and sent.json() == {"ok": True, "userItemId": sent.json()["userItemId"]}
    assert chat.sent == [(THROWAWAY, "Yeah.")]
    assert store.waiting(THROWAWAY) == []


def test_send_on_a_word_that_already_went_in_front_sends_nothing_twice(served):  # noqa: F811
    client, chat, _, app = served
    store = app.state.voice.held
    store.hold(OTHER, "voice-input:yeah", "Yeah.")
    store.take(OTHER)  # a spoken message took it as the Send was pressed
    sent = client.post("/api/turn", json={"text": "Yeah.", "sessionId": OTHER, "resend": True,
                                          "held": "voice-input:yeah"}, headers=ORIGIN)
    assert sent.status_code == 200 and sent.json() == {"ok": True, "joined": True}
    assert chat.sent == []


def test_the_chat_s_next_socket_shares_the_store_and_draws_what_waits(served):  # noqa: F811
    client, chat, _, app = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    app.state.voice.held.hold(THROWAWAY, "voice-input:yeah", "Yeah.", "One word")
    app.state.voice.held.hold(OTHER, "voice-input:other", "Sure.")
    with client.websocket_connect(_ws_url(THROWAWAY), headers=WS) as ws:
        assert ws.receive_json()["event"] == "state"
        drawn = ws.receive_json()
        assert app.state.voice.pipeline.held_words is app.state.voice.held
    # For a page that never drew it (a reload, the phone): drawn only where that page has no row for it.
    assert drawn == {"event": "utterance", "correlationKey": "voice-input:yeah", "chat": THROWAWAY, "outcome": "unsent",
                     "text": "Yeah.", "reason": "One word", "held": True, "again": True}
