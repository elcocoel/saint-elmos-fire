"""MiniVoicePipeline: Fire's committed-utterance order with a fake stack."""

from __future__ import annotations

import sys
import types

import numpy as np
import pytest

from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack, FakeStackSession, run
from fire_engine.lane import AssistantItemDone, AssistantText, ChatLane, TurnEnded, TurnStarted
from fire_engine.voice_id_controller import VoiceIdController
from fire_engine.voice_pipeline import MiniVoicePipeline

APPROVAL_ID = "legacy:opencode:x:request%3Ag%3A1"


OPENCODE_OPTIONS = [{"id": "once", "label": "Allow once"}, {"id": "always", "label": "Always allow"},
                    {"id": "reject", "label": "Reject"}]


def _approval_page(*, working: bool = True, options: list | None = None) -> dict:
    return {
        "items": [{
            "itemId": APPROVAL_ID, "revision": 1, "sequence": 5,
            "body": {"kind": "approval", "title": "date", "detail": "Run date",
                     "options": options or OPENCODE_OPTIONS},
            "turnScope": {"kind": "turn", "turnItemId": "turn-1"},
        }],
        "working": working, "actionablePromptIds": [APPROVAL_ID], "fence": 3,
    }


class Harness:
    def __init__(self, *, page: dict | None = None, recipe: str = "nemotron_pvad_candidate",
                 phrase_streaming: bool = True, enrolment_only: bool = False) -> None:
        self.chat = FakeOrcaChat([page or {"items": [], "working": False, "fence": 1}])
        self.lane = ChatLane(self.chat, allowed=None)
        self.frames: list[dict] = []
        self.session = FakeStackSession(phrase_streaming=phrase_streaming)
        self.stack = FakeStack(recipe, session=self.session)
        self.recipe = recipe
        self.enrolment_only = enrolment_only
        self.pipeline: MiniVoicePipeline | None = None

    async def __aenter__(self):
        await self.lane.select(THROWAWAY)
        await self.lane.close()

        async def send(payload):
            self.frames.append(payload)

        if self.enrolment_only:
            self.pipeline = MiniVoicePipeline(
                send, lane=self.lane, resources=FakeResources(), voice_id=VoiceIdController(send_json=send),
                conversation_id="new:voice-id-setup:abc", enrolment_only=True, speech_pipeline_id=self.recipe,
            )
        else:
            self.pipeline = MiniVoicePipeline(
                send, lane=self.lane, resources=FakeResources(), voice_id=VoiceIdController(send_json=send),
                conversation_id=THROWAWAY, stack=self.stack, stack_session=self.session,
            )
        await self.pipeline.start()
        self.frames.clear()
        return self

    async def __aexit__(self, *exc):
        await self.pipeline.shutdown()

    async def say(self, text: str) -> None:
        """A committed utterance: what the VAD/STT path leaves for _finalize_and_send."""
        p = self.pipeline
        p._voice_input_key = "voice-input:test"
        p._is_accumulating = True
        p._accumulated_text = text
        p.detector.segment_count += 1
        await p._finalize_and_send()

    def events(self, name: str) -> list[dict]:
        return [f for f in self.frames if f.get("event") == name]

    def notices(self) -> list[dict]:
        return [f["data"] for f in self.events("hermes") if f["data"].get("type") == "notice"]


def test_spoken_turn_is_one_send_with_text_complete():
    async def scenario():
        async with Harness() as h:
            await h.say("what is a mutex")
            return h.frames, h.chat.sent

    frames, sent = run(scenario())
    assert sent == [(THROWAWAY, "what is a mutex")]
    complete = [f for f in frames if f.get("event") == "text" and f.get("complete")]
    assert complete == [{"event": "text", "role": "user", "text": "what is a mutex", "complete": True,
                         "correlationKey": "voice-input:test"}]


def test_no_voice_command_step_stop_words_go_to_the_agent():
    # Fire had no spoken commands: "stop the work" is just words for the agent.
    async def scenario():
        async with Harness() as h:
            await h.say("stop the work")
            h.pipeline._last_voice_time -= 10  # outside the dedupe window
            await h.say("stop talking now")
            return h.chat.sent, h.chat.cancels

    sent, cancels = run(scenario())
    assert [t for _, t in sent] == ["stop the work", "stop talking now"]
    assert cancels == []


@pytest.mark.parametrize("utterance,option,text", [
    ("yes please", "once", "Approved."),
    ("No.", "reject", "Denied."),
])
def test_consent_interception_is_text_only(utterance, option, text):
    async def scenario():
        async with Harness(page=_approval_page()) as h:
            await h.say(utterance)
            await h.pipeline.turn_speaker.idle()
            return h

    h = run(scenario())
    assert [a[1:] for a in h.chat.approvals] == [(APPROVAL_ID, 1, option)]
    assert h.chat.sent == []  # consumed: never a turn
    assert h.notices() == [{"type": "notice", "level": "info", "code": "consent", "delivered": True, "text": text}]
    user = [f for f in h.frames if f.get("event") == "text"]
    assert user and user[0]["complete"] is True
    # The row resolves as the answer it was, with the notice's words.
    assert h.events("utterance") == [{"event": "utterance", "correlationKey": "voice-input:test", "chat": THROWAWAY,
                                      "outcome": "answered", "text": utterance, "reason": text}]
    assert h.session.spoken == [] and not h.events("media")  # never spoken


# Each agent names its options its own way (stablyai/orca @ ccd4592). Voice took OpenCode's ids, so
# a spoken yes on a Codex or Claude chat came back "Orca refused the call". Voice picks the request's own one-time
# allow or deny, never a session-wide one (Fire: voice can never choose always).
CLAUDE_OPTIONS = [{"id": "allow", "label": "Allow"}, {"id": "allowForSession", "label": "Allow for this session"},
                  {"id": "deny", "label": "Deny"}]
CODEX_OPTIONS = [{"id": "accept", "label": "Allow"}, {"id": "acceptForSession", "label": "Allow for this session"},
                 {"id": "decline", "label": "Decline"}, {"id": "cancel", "label": "Stop"}]
CODEX_SHORT = [{"id": "accept", "label": "Allow"}, {"id": "cancel", "label": "Stop"}]


@pytest.mark.parametrize("options,utterance,option", [
    (CLAUDE_OPTIONS, "yes please", "allow"),
    (CLAUDE_OPTIONS, "No.", "deny"),
    (CODEX_OPTIONS, "go ahead", "accept"),
    (CODEX_OPTIONS, "No.", "decline"),
    (CODEX_SHORT, "No.", "cancel"),   # this Codex request offers no decline: its Stop is the no
])
def test_consent_by_voice_uses_the_request_s_own_options(options, utterance, option):
    async def scenario():
        async with Harness(page=_approval_page(options=options)) as h:
            await h.say(utterance)
            return h

    h = run(scenario())
    assert [a[1:] for a in h.chat.approvals] == [(APPROVAL_ID, 1, option)]
    assert h.chat.sent == []


def test_consent_unclear_answer_stays_parked():
    async def scenario():
        async with Harness(page=_approval_page()) as h:
            await h.say("maybe later?")
            return h

    h = run(scenario())
    assert h.chat.approvals == [] and h.chat.sent == []
    assert h.notices() == [{"type": "notice", "level": "info", "code": "consent", "delivered": False,
                            "reason": "Approval open", "text": "Please answer yes or no."}]
    assert h.lane.pending_approval() is not None
    # A: the words are not swallowed: their row stays, whole, Not sent with why (Send here / Copy on the page).
    assert [f["text"] for f in h.events("text") if f.get("complete")] == ["maybe later?"]
    assert h.events("utterance") == [{"event": "utterance", "correlationKey": "voice-input:test", "chat": THROWAWAY,
                                      "outcome": "unsent", "text": "maybe later?", "reason": "Approval open"}]


def test_speech_while_working_is_delivered_into_the_running_turn():
    # Fire's steer, now only with Orca's follow-up setting off; with it on the words queue (test_queue.py).
    async def scenario():
        async with Harness(page={"items": [], "working": True, "fence": 2}) as h:
            h.chat.queue_setting = False
            await h.say("also check the tests")
            ok = list(h.frames)
            h.frames.clear()
            h.chat.send_error = "fence moved"
            await h.say("and the docs please")
            return ok, h.frames, h.chat.sent

    ok, failed, sent = run(scenario())
    assert [t for _, t in sent] == ["also check the tests", "and the docs please"]  # one send each, no retry
    assert [f["event"] for f in ok] == ["text", "hermes", "utterance"]
    assert ok[1]["data"] == {"type": "notice", "level": "info", "code": "steer", "delivered": True,
                             "text": "Sent to the running turn: also check the tests"}
    assert ok[2]["outcome"] == "sent"  # Orca records the words as the user's message
    assert failed[1]["data"] == {"type": "notice", "level": "warn", "code": "steer", "delivered": False,
                                 "text": "Not delivered — fence moved: and the docs please"}
    assert failed[2] == {"event": "utterance", "correlationKey": "voice-input:test", "chat": THROWAWAY,
                         "outcome": "unsent", "text": "and the docs please",
                         "reason": "Not delivered — fence moved: and the docs please"}


def test_exit_phrase_stops_listening():
    async def scenario():
        async with Harness() as h:
            h.pipeline.detector.start_listening()
            await h.say("Stop Jarvis.")
            return h

    h = run(scenario())
    assert h.events("stop") == [{"event": "stop", "target": "listening"}]
    assert h.pipeline.detector.is_listening is False
    assert h.chat.sent == []


def test_single_word_filter_drops_one_word_not_in_dictation():
    async def scenario():
        async with Harness() as h:
            await h.say("hello")
            dropped = list(h.chat.sent), list(h.frames)
            await h.pipeline.handle_message({"event": "dispatch", "mode": "manual"})
            h.frames.clear()
            await h.say("goodbye")
            return dropped, h.frames, h.chat.sent

    (sent_before, frames_before), dictation_frames, sent = run(scenario())
    # C: nothing is sent, and the word is not lost either: its row keeps the word, Not sent ("One word"), one press
    # from going.
    assert sent_before == [] and [f for f in frames_before if f.get("event") == "text"] == [_final("hello")]
    assert [f for f in frames_before if f.get("event") == "utterance"] == [_unsent("hello", "One word", held=True)]
    # Dictation keeps the word: text complete for the composer, never a send, no outcome (the composer's words).
    assert [f for f in dictation_frames if f.get("event") == "text"][0]["text"] == "goodbye"
    assert not [f for f in dictation_frames if f.get("event") == "utterance"]
    assert sent == []


def _final(text: str) -> dict:
    return {"event": "text", "role": "user", "text": text, "complete": True, "correlationKey": "voice-input:test"}


def _unsent(text: str, reason: str, *, held: bool = False) -> dict:
    frame = {"event": "utterance", "correlationKey": "voice-input:test", "chat": THROWAWAY, "outcome": "unsent",
             "text": text, "reason": reason}
    return {**frame, "held": True} if held else frame


@pytest.mark.parametrize("first,second,reason", [
    (None, "Yeah.", "One word"),                                       # one word: mostly background noise
    (None, "Stop Jarvis.", "Voice off"),                               # an exit phrase
    ("tell me about the moon", "tell me about the moon", "Repeat"),    # a repeat inside the window
])
def test_a_held_back_utterance_resolves_its_row_as_not_sent_with_its_words(first, second, reason):
    # An empty final would make the words flash and vanish. The row keeps them,
    # resolved in place: Not sent, and why.
    async def scenario():
        async with Harness() as h:
            if first:
                await h.say(first)
            h.frames.clear()
            await h.say(second)
            return h.frames, h.chat.sent

    frames, sent = run(scenario())
    assert [f for f in frames if f.get("event") == "text"] == [_final(second)]
    # A one word waits for the next spoken message (``held``: its row offers Send alone; test_voice_held.py).
    assert [f for f in frames if f.get("event") == "utterance"] == [_unsent(second, reason, held=reason == "One word")]
    assert [t for _, t in sent] == ([first] if first else [])


def test_push_to_talk_and_dictation_drop_without_an_empty_final():
    # Push-to-Talk sends no partials (nothing was drawn), and a held message is never dropped: one word and the same
    # words again, held and released, are both sent. Dictation's words belong to the composer: a repeat there drops
    # without an empty final.
    async def scenario():
        async with Harness() as h:
            await h.pipeline.handle_message({"event": "dispatch", "mode": "release"})
            h.frames.clear()
            await h.say("Yeah.")
            await h.say("Yeah.")
            ptt = [f for f in h.frames if f.get("event") == "text"]
            await h.pipeline.handle_message({"event": "dispatch", "mode": "manual"})
            await h.say("tell me about the moon")
            h.frames.clear()
            await h.say("tell me about the moon")
            return ptt, [f for f in h.frames if f.get("event") == "text"], h.chat.sent

    ptt, dictation, sent = run(scenario())
    assert [f["text"] for f in ptt] == ["Yeah.", "Yeah."] and all(f["complete"] for f in ptt)
    assert sent == [(THROWAWAY, "Yeah."), (THROWAWAY, "Yeah.")]
    assert dictation == []


def test_near_duplicate_inside_window_is_suppressed():
    async def scenario():
        async with Harness() as h:
            await h.say("tell me about the moon")
            await h.say("tell me about the moon")
            return h.chat.sent

    assert len(run(scenario())) == 1


def _install_fake_polisher(monkeypatch) -> list:
    calls: list = []
    module = types.ModuleType("voice.polisher")

    def apply_processors(text, processors):
        calls.append((text, tuple(processors)))
        return text.upper()

    module.apply_processors = apply_processors
    monkeypatch.setitem(sys.modules, "voice.polisher", module)
    return calls


def test_processors_run_only_when_the_recipe_lists_them(monkeypatch):
    calls = _install_fake_polisher(monkeypatch)

    async def scenario(recipe):
        async with Harness(recipe=recipe) as h:
            await h.say("um what   what is a mutex")
            return h.chat.sent

    nemotron = run(scenario("nemotron_pvad_candidate"))
    assert calls == []  # cleanup off in Fire's recipe
    assert nemotron == [(THROWAWAY, "um what is a mutex")]  # _clean_transcript only
    realtime = run(scenario("gpt_realtime_mini"))
    assert calls == [("um what   what is a mutex", ("regex", "qwen"))]  # raw text, Fire's order
    assert realtime == [(THROWAWAY, "UM WHAT   WHAT IS A MUTEX")]


def test_detector_uses_the_recipe_strategy():
    async def scenario(recipe):
        async with Harness(recipe=recipe) as h:
            return h.pipeline.detector.voice_id_strategy

    assert run(scenario("nemotron_pvad_candidate")) == "faithful_pvad"
    assert run(scenario("gpt_realtime_mini")) == "voice_id"


def test_gate_installed_once_dispatch_only_acks():
    installs = []

    class CountingVoiceId(VoiceIdController):
        def install_gate(self, detector):
            installs.append(detector)
            super().install_gate(detector)

    async def scenario():
        chat = FakeOrcaChat()
        lane = ChatLane(chat, allowed=None)
        await lane.select(THROWAWAY)
        await lane.close()
        frames = []

        async def send(p):
            frames.append(p)

        stack = FakeStack()
        pipeline = MiniVoicePipeline(send, lane=lane, resources=FakeResources(), voice_id=CountingVoiceId(send_json=send),
                                     conversation_id=THROWAWAY, stack=stack, stack_session=stack.session)
        await pipeline.start()
        for mode in ("release", "manual", "auto"):
            await pipeline.handle_message({"event": "dispatch", "mode": mode})
        await pipeline.shutdown()
        return frames

    frames = run(scenario())
    assert len(installs) == 1
    assert [f["mode"] for f in frames if f.get("event") == "dispatch_state"] == ["release", "manual", "auto"]


def test_typed_text_input_is_exact_and_not_echoed():
    async def scenario():
        async with Harness() as h:
            await h.pipeline.handle_message({"event": "text_input", "text": "ok"})  # one word: still sent
            return h.frames, h.chat.sent

    frames, sent = run(scenario())
    assert sent == [(THROWAWAY, "ok")]
    assert not [f for f in frames if f.get("event") == "text"]


def test_typed_text_answers_a_parked_approval():
    async def scenario():
        async with Harness(page=_approval_page()) as h:
            await h.pipeline.handle_message({"event": "text_input", "text": "go ahead"})
            return h

    h = run(scenario())
    assert [a[3] for a in h.chat.approvals] == ["once"]
    assert h.notices()[0]["text"] == "Approved."


def test_an_utterance_goes_to_its_socket_s_own_chat_after_another_is_selected():
    # 1 (engine backstop): another pane was clicked while the user was still talking, so the lane now has another
    # chat. The utterance belongs to the pane it began in: it is sent there, once, whole; never refused (Fire said
    # "That chat is not the selected Orca chat." and the words were gone).
    async def scenario():
        async with Harness() as h:
            h.pipeline._conversation_id = "opencode_other"
            await h.say("send this to the pane I started in")
            return h

    h = run(scenario())
    assert h.chat.sent == [("opencode_other", "send this to the pane I started in")]
    assert not [f for f in h.events("hermes") if f["data"].get("type") == "error"]
    assert h.events("utterance") == [{"event": "utterance", "correlationKey": "voice-input:test",
                                      "chat": "opencode_other", "outcome": "sent",
                                      "text": "send this to the pane I started in"}]


def test_a_refused_spoken_send_resolves_not_sent_with_orca_s_reason():
    # B: the refusal used to be a hermes error the page never showed; the row looked sent.
    async def scenario():
        async with Harness() as h:
            h.chat.send_error = "Orca is not reachable"
            await h.say("please run the tests")
            return h

    h = run(scenario())
    assert h.events("utterance") == [_unsent("please run the tests", "Orca is not reachable")]


def test_partials_carry_the_whole_utterance_so_far():
    # 2: each pause's partial used to carry that segment alone, and the page's line was replaced by it.
    async def scenario():
        async with Harness() as h:
            p = h.pipeline
            p._voice_input_key = "voice-input:grow"
            p._is_accumulating = True
            for words in ("first part", "second part"):
                h.session.transcripts.append(words)
                p._transcription_queue.put_nowait((1, np.zeros(16000, dtype=np.float32), "voice-input:grow"))
                await p._transcription_queue.join()
            return [f["text"] for f in h.events("text") if f.get("partial")]

    assert run(scenario()) == ["first part", "first part second part"]


def test_a_socket_closing_mid_utterance_keeps_the_words_unsent():
    # E: Fire flushed on close, so a dropped connection sent the first half of a sentence early. Now the words are
    # transcribed and kept; the door hands them to the chat's next socket as a Not sent row (test_app.py).
    async def scenario():
        async with Harness() as h:
            p = h.pipeline
            p._voice_input_key = "voice-input:cut"
            p._is_accumulating = True
            p._accumulated_text = "the first half of"
            await p.shutdown()
            return h, p.unsent_at_close

    h, held = run(scenario())
    assert h.chat.sent == []
    assert held == ("voice-input:cut", "the first half of", False)


def test_typed_words_while_an_approval_waits_are_given_back():
    # A, typed: they used to vanish behind "Please answer yes or no." Now the page is told, with its key, and gives
    # them back to the composer.
    async def scenario():
        async with Harness(page=_approval_page()) as h:
            result = await h.pipeline._handle_text_input("also add a test", correlation_key="typed-1")
            return h, result

    h, result = run(scenario())
    assert h.chat.sent == [] and h.chat.approvals == []
    assert result["ok"] is False and result["error"] == "Please answer yes or no."
    assert [f["data"] for f in h.events("hermes")] == [
        {"type": "error", "message": "Please answer yes or no.", "correlationKey": "typed-1"}]


def _turn_events(texts: list[tuple[str, str]], *, end=("completed", "success")):
    events = [TurnStarted(THROWAWAY, "turn-1")]
    for item_id, text in texts:
        for i in range(0, len(text), 7):
            events.append(AssistantText(THROWAWAY, "turn-1", item_id, text[i:i + 7], text[:i + 7]))
        events.append(AssistantItemDone(THROWAWAY, "turn-1", item_id, text))
    events.append(TurnEnded(THROWAWAY, "turn-1", *end))
    return events


async def _speak_turn(h: Harness, events) -> None:
    for event in events:
        h.pipeline._lane_queue.put_nowait(event)
    await h.pipeline.turn_speaker.idle()


def test_kokoro_one_phrase_stream_per_turn_items_joined():
    async def scenario():
        async with Harness() as h:
            await _speak_turn(h, _turn_events([("a1", "First item has no stop"), ("a2", "Second item is here. It ends right here.")]))
            return h

    h = run(scenario())
    deltas = "".join(f["data"]["delta"] for f in h.events("hermes") if f["data"]["type"] == "text")
    assert deltas == "First item has no stop\n\nSecond item is here. It ends right here."
    phrases = [t for t, _ in h.session.spoken]
    # One stream for the turn, finished at each message's end (per-message Replay): the
    # unpunctuated first item is its own phrase, not run into the second's first sentence. The turn settled before
    # it was spoken, so it is commentary and only the answer is said.
    assert phrases == ["Second item is here.", "It ends right here."]
    assert any(f["event"] == "turn_settled" and f["messageId"] == "a2" for f in h.frames)
    gens = {g for _, g in h.session.spoken}
    assert len(gens) == 1 and all(f["generation"] in gens for f in h.events("media"))
    assert [f["event"] for f in h.frames][-1] == "output_end"
    assert h.events("hermes")[-1]["data"]["type"] == "done"


def test_non_streaming_speaks_once_at_turn_end():
    async def scenario():
        async with Harness(recipe="gpt_realtime_mini", phrase_streaming=False) as h:
            await _speak_turn(h, _turn_events([("a1", "Part one."), ("a2", "```py\ncode()\n```")]))
            return h

    h = run(scenario())
    assert h.session.spoken[0][0] == "```py\ncode()\n```"  # only the answer, the last message; no fence stripping
    assert len(h.session.spoken) == 1


def test_stop_playback_mutes_this_generation_only():
    async def scenario():
        async with Harness() as h:
            p = h.pipeline
            p._lane_queue.put_nowait(TurnStarted(THROWAWAY, "turn-1"))
            await p.turn_speaker.idle()
            await p.handle_message({"event": "stop", "target": "playback", "source": "barge"})
            await _speak_turn(h, _turn_events([("a1", "Muted sentence. Also muted.")])[1:])
            muted = list(h.session.spoken)
            p._lane_queue.put_nowait(TurnStarted(THROWAWAY, "turn-2"))
            for e in _turn_events([("b1", "Audible again.")])[1:]:
                p._lane_queue.put_nowait(type(e)(*[("turn-2" if v == "turn-1" else v) for v in e.__dict__.values()]))
            await p.turn_speaker.idle()
            return muted, h

    muted, h = run(scenario())
    assert muted == []
    assert [t for t, _ in h.session.spoken] == ["Audible again."]
    assert h.session.cancel_speech_calls == 1
    assert h.chat.cancels == []  # stop speech never stops the work
    assert len([f for f in h.frames if f.get("event") == "output_end"]) == 2  # Stop retires on both turns


def test_interrupt_is_stop_speech_only():
    async def scenario():
        async with Harness(page={"items": [], "working": True, "fence": 2}) as h:
            p = h.pipeline
            p._lane_queue.put_nowait(TurnStarted(THROWAWAY, "turn-1"))
            await p.turn_speaker.idle()
            await p.handle_message({"event": "interrupt"})
            return h

    h = run(scenario())
    assert h.pipeline._tts_cancelled_generation == h.pipeline._tts_generation == 1
    assert h.session.cancel_speech_calls == 1
    assert h.chat.cancels == []
    assert h.events("state")


def test_enrolment_socket_has_no_lane_no_speaker_no_stack():
    async def scenario():
        async with Harness(enrolment_only=True, recipe="parakeet_kokoro") as h:
            p = h.pipeline
            await p.handle_message({"event": "dispatch", "mode": "auto"})
            await p.handle_message({"event": "start"})
            await p.handle_message({"event": "text_input", "text": "this must not be sent"})
            await p.handle_message({"event": "flush", "id": "f1"})
            await p.handle_message({"event": "enroll_start"})
            return h, len(h.lane._subscribers)

    h, subscribers = run(scenario())
    p = h.pipeline
    assert p.turn_speaker is None and p._stack_session is None and subscribers == 0
    assert p._speech_pipeline.id == "parakeet_kokoro" and p.detector.voice_id_strategy == "voice_id"
    assert h.chat.sent == []
    names = [f["event"] for f in h.frames]
    assert "dispatch_state" in names and "voice_id" in names and "flush_complete" in names


def test_start_warms_neither_kokoro_nor_nemotron_35():
    """The start-up warm loads only what a chat hears with; Kokoro and Nemotron 3.5 wait for a chat."""
    import asyncio

    from fire_engine.resources import Resources

    class Ears:
        available = True
        python_path = "x"
        calls = 0

        def transcribe(self, *_):
            Ears.calls += 1

        def close(self):
            pass

    resources = Resources()
    asyncio.run(resources.warm())
    assert Ears.calls == 0 and resources.warm_status["kokoro"] == "idle"
