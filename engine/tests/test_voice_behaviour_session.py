"""A voice session, socket frames in and socket frames out (VOICE-BEHAVIOUR.md, sections 13 to 17).

The page's frames go through ``MiniVoicePipeline.handle_message`` with the stand-in models of
``voice_behaviour_support``; the ears and the mouth are scripts. No microphone, no speaker, no Orca.
"""

from __future__ import annotations

import asyncio
import base64
import time

import numpy as np
import pytest

from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack, FakeStackSession
from fire_engine.lane import AssistantItemDone, AssistantText, ChatLane, TurnEnded, TurnStarted
from fire_engine.voice_id_controller import VoiceIdController
from fire_engine.voice_pipeline import MiniVoicePipeline
from voice_behaviour_support import SILENCE, SPEECH, chunk, span, tags, voice, write_models


class Ears(FakeStackSession):
    """Hears what the script says and keeps which chunks it was given; an exception in the script is raised."""

    def __init__(self, *script) -> None:
        super().__init__()
        self.script = list(script)
        self.heard: list[list[int]] = []
        self.rates: list[int] = []
        self.open = asyncio.Event()
        self.open.set()

    async def transcribe(self, audio, sample_rate):
        self.heard.append(tags(audio))
        self.rates.append(sample_rate)
        await self.open.wait()
        said = self.script.pop(0) if self.script else ""
        if isinstance(said, Exception):
            raise said
        return said


class Session:
    """One voice socket. ``play`` sends numbered chunks; ``log`` is ``(chunk number, frame)`` of all but ``state``."""

    def __init__(self, *script, enrolment_only: bool = False, dictation_only: bool = False) -> None:
        self.ears = Ears(*script)
        self.chat = FakeOrcaChat()
        self.lane = ChatLane(self.chat, allowed=None)
        self.frames: list[dict] = []
        self.log: list[tuple[int, dict]] = []
        self.n = 0
        self.options = {"enrolment_only": enrolment_only, "dictation_only": dictation_only}
        self.barges = 0

    async def __aenter__(self):
        await self.lane.select(THROWAWAY)
        await self.lane.close()
        subscribe = self.lane.subscribe

        def keep():
            self.lane_events = subscribe()
            return self.lane_events

        async def barge():
            self.barges += 1

        self.lane.subscribe, self.lane.barge = keep, barge

        async def send(frame):
            self.frames.append(frame)
            if frame["event"] != "state":
                self.log.append((self.n, frame))

        stack = {"speech_pipeline_id": "nemotron_pvad_candidate"} if self.options["enrolment_only"] else {
            "stack": FakeStack("nemotron_pvad_candidate", session=self.ears), "stack_session": self.ears}
        self.pipeline = MiniVoicePipeline(
            send, lane=self.lane, resources=FakeResources(), voice_id=VoiceIdController(send_json=send),
            conversation_id=THROWAWAY, **stack, **self.options)
        await self.pipeline.start()
        self.clear()
        return self

    async def __aexit__(self, *exc):
        """Closing hears what was still being said (section 17): what the test kept is the session before that."""
        kept = list(self.frames), list(self.log), list(self.ears.heard)
        self.ears.open.set()
        await self.pipeline.shutdown()
        self.frames, self.log, self.ears.heard = kept

    def clear(self) -> None:
        self.frames.clear()
        self.log.clear()

    async def send(self, event: str, **fields) -> None:
        await self.pipeline.handle_message({"event": event, **fields})
        await settle()

    async def play(self, probability: float, count: int = 1, *, speaker: float | None = None) -> None:
        for _ in range(count):
            self.n += 1
            await self.send("media", audio=coded(chunk(probability, self.n, speaker=speaker)))

    async def utterance(self) -> None:
        """40 loud chunks, then 130 quiet ones: long enough for the turn to end."""
        await self.play(SPEECH, 40)
        await self.play(SILENCE, 130)

    async def reply(self, *items: tuple[str, str], turn: str = "turn-1", end: bool = True) -> None:
        self.lane_events.put_nowait(TurnStarted(THROWAWAY, turn))
        for item, text in items:
            self.lane_events.put_nowait(AssistantText(THROWAWAY, turn, item, text, text))
            self.lane_events.put_nowait(AssistantItemDone(THROWAWAY, turn, item, text))
        if end:
            self.lane_events.put_nowait(TurnEnded(THROWAWAY, turn, "completed", "success"))
        await settle(60)

    def named(self, *names: str) -> list[dict]:
        return [f for f in self.frames if f["event"] in names]

    def told(self) -> list[tuple]:
        """The log, short: what the page was told at which chunk."""
        out = []
        for n, f in self.log:
            kind = f["event"]
            if kind == "text":
                out.append((n, "final" if f.get("complete") else "partial", f["text"]))
            elif kind == "utterance":
                out.append((n, f["outcome"], f["text"], *([f["reason"]] if "reason" in f else [])))
            elif kind == "metrics":
                out.append((n, "metrics"))
            else:
                out.append((n, kind))
        return out

    @property
    def sent(self) -> list[str]:
        return [text for _, text in self.chat.sent]


def run(scenario):
    """One scenario to its end; a session that hangs is a failure, not a wait."""
    return asyncio.run(asyncio.wait_for(scenario, 60))


async def settle(steps: int = 12) -> None:
    """Let what is ready run: nothing here waits on a clock, so a few turns of the loop are enough."""
    for _ in range(steps):
        await asyncio.sleep(0)


def coded(samples: np.ndarray) -> str:
    return base64.b64encode(np.asarray(samples, dtype="<f4").tobytes()).decode("ascii")


@pytest.fixture(autouse=True)
def models(tmp_path, monkeypatch):
    monkeypatch.setenv("FIRE_MODELS", str(write_models(tmp_path / "models")))
    return tmp_path


@pytest.fixture
def unsure(tmp_path, monkeypatch):
    """SmartTurn never thinks a turn is over: the whole conversation is one utterance."""
    monkeypatch.setenv("FIRE_MODELS", str(write_models(tmp_path / "unsure", smart_turn=0.1)))


@pytest.fixture
def clock(monkeypatch):
    """``clock.ahead`` seconds are added to the machine's clock."""
    class Clock:
        ahead = 0.0
    real = time.monotonic
    monkeypatch.setattr(time, "monotonic", lambda: real() + Clock.ahead)
    return Clock


WORDS = "I want to see the tests"


# ── 13. An utterance over the socket ────────────────────────────────────────────────────────────────────────────────


def test_start_and_stop_answer_with_the_state():
    async def scenario():
        async with Session() as s:
            await s.send("start")
            await s.send("stop")
            return s.frames

    started, voice_id, stopped = run(scenario())
    assert (started["event"], started["state"], started["listening"]) == ("state", "quiet", True)
    assert voice_id["event"] == "voice_id"
    assert (stopped["event"], stopped["listening"]) == ("state", False)
    assert started["incarnation"] == stopped["incarnation"]


def test_one_utterance_is_one_message():
    async def scenario():
        async with Session(WORDS) as s:
            await s.send("start")
            s.clear()
            await s.play(SILENCE, 20)
            await s.play(SPEECH, 40)
            await s.play(SILENCE, 80)
            return s

    s = run(scenario())
    assert s.told() == [(24, "speech_start"), (72, "metrics"), (72, "partial", WORDS), (125, "speech_end"),
                        (125, "final", WORDS), (125, "sent", WORDS)]
    assert s.ears.heard == [span(13, 72)] and s.ears.rates == [16_000]
    assert s.sent == [WORDS]
    assert len(s.named("state")) == 140  # one for each audio frame
    keys = {f["correlationKey"] for f in s.named("text", "utterance")}
    assert len(keys) == 1 and keys.pop().startswith("voice-input:")


def test_a_pause_is_one_message_whose_line_grows(unsure):
    async def scenario():
        async with Session("I want to see", "the tests") as s:
            await s.send("start")
            s.clear()
            await s.play(SPEECH, 40)
            await s.play(SILENCE, 39)
            await s.play(SPEECH, 30)
            await s.play(SILENCE, 220)
            return s

    s = run(scenario())
    assert [t for t in s.told() if t[1] == "partial"] == [(52, "partial", "I want to see"), (121, "partial", WORDS)]
    assert s.ears.heard == [span(1, 52), span(53, 121)]
    assert s.sent == [WORDS]


def test_each_utterance_has_its_own_key():
    async def scenario():
        async with Session(WORDS, "now the other ones") as s:
            await s.send("start")
            await s.utterance()
            await s.utterance()
            return s

    s = run(scenario())
    assert s.sent == [WORDS, "now the other ones"]
    assert len({f["correlationKey"] for f in s.named("utterance")}) == 2


def test_the_detection_forgets_a_turn_when_it_ends_and_not_in_a_pause():
    """What it remembers of long speech kept it from a short first word after some quiet. The stand-in Silero counts the
    chunks it remembers. Cleared with the chunk that ends the turn, never at a pause; the lead-in is kept."""

    async def scenario():
        async with Session("I want to see the", "tests") as s:
            await s.send("start")
            s.clear()
            detector, remembered, lead_in = s.pipeline.detector, [], []

            async def play(probability, count):
                for _ in range(count):
                    await s.play(probability)
                    remembered.append(round(float(detector.vad.state.max()) * 100))
                    lead_in.append(len(detector.buffer.pre_buffer))

            await play(SPEECH, 40)
            await play(SILENCE, 14)  # a pause: the segment is cut, the turn goes on
            await play(SPEECH, 40)
            assert not s.named("speech_end")
            await play(SILENCE, 130)
            return remembered, [n for n, f in s.log if f["event"] == "speech_end"], lead_in

    remembered, ended, lead_in = run(scenario())
    assert len(ended) == 1
    end = ended[0]
    assert remembered == [*range(1, end), *range(0, 224 - end + 1)]
    assert lead_in[end - 1] == lead_in[end - 2] > 0


def test_a_frame_may_hold_several_chunks_and_a_rest_is_dropped():
    """8 chunks and 100 samples a frame: the same chunks heard, the 100 samples gone, one state a frame."""

    async def scenario():
        async with Session(WORDS) as s:
            await s.send("start")
            s.clear()
            said = [SILENCE] * 20 + [SPEECH] * 40 + [SILENCE] * 84
            for first in range(0, 144, 8):
                parts = [chunk(p, first + i + 1) for i, p in enumerate(said[first:first + 8])]
                s.n = first + 8
                await s.send("media", audio=coded(np.concatenate([*parts, np.full(100, 0.9)])))
            return s

    s = run(scenario())
    assert s.ears.heard == [span(13, 72)]
    assert [(t[0], t[1]) for t in s.told()] == [(24, "speech_start"), (72, "metrics"), (72, "partial"),
                                                (128, "speech_end"), (128, "final"), (128, "sent")]
    assert len(s.named("state")) == 18


def test_words_that_sound_unfinished_hold_the_message():
    """The words so far come from the transcripts: "I want to" waits 15 chunks more than a finished sentence."""

    async def scenario(words):
        async with Session(words) as s:
            await s.send("start")
            s.clear()
            await s.play(SILENCE, 20)
            await s.play(SPEECH, 40)
            await s.play(SILENCE, 100)
            return [n for n, f in s.log if f["event"] == "speech_end"]

    assert run(scenario("I want to see the tests")) == [125]
    assert run(scenario("I really want to")) == [140]


def test_nothing_is_heard_before_start_or_after_stop():
    async def scenario():
        async with Session(WORDS) as s:
            await s.utterance()
            before = (s.told(), len(s.named("state")))
            await s.send("start")
            await s.play(SPEECH, 10)
            await s.send("stop")
            s.clear()
            await s.utterance()
            return s, before

    s, before = run(scenario())
    assert before == ([], 170)
    assert s.told() == [] and s.ears.heard == [] and s.sent == []


def test_when_the_ears_hear_no_words_nothing_is_sent():
    """No words yet count as unfinished words, so the end comes 15 chunks later."""

    async def scenario():
        async with Session("  ") as s:
            await s.send("start")
            s.clear()
            await s.play(SILENCE, 20)
            await s.play(SPEECH, 40)
            await s.play(SILENCE, 90)
            return s

    s = run(scenario())
    assert s.told() == [(24, "speech_start"), (72, "metrics"), (140, "speech_end")] and s.sent == []


def test_another_voice_gives_nothing_and_the_user_s_voice_gives_a_message(models):
    async def scenario(said):
        async with Session(WORDS) as s:
            gate = voice("vad").PersonalizedVAD(speaker_embedding=np.ones((1, 192), dtype=np.float32),
                                                model_dir=str(models / "models" / "pvad"))
            s.pipeline.detector.set_speaker_gate(gate)
            await s.send("start")
            s.clear()
            await s.play(SPEECH, 40, speaker=said)
            await s.play(SILENCE, 130, speaker=0.0)
            return s

    assert run(scenario(0.0)).told() == []
    assert run(scenario(1.0)).sent == [WORDS]


def test_the_setup_socket_says_only_start_and_end():
    async def scenario():
        async with Session(enrolment_only=True) as s:
            await s.send("start")
            s.clear()
            await s.play(SILENCE, 20)
            await s.play(SPEECH, 40)
            await s.play(SILENCE, 90)
            return s

    s = run(scenario())
    assert s.told() == [(24, "speech_start"), (140, "speech_end")] and s.sent == []


# ── 14. What becomes of the words ───────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("heard, sent", [
    ("the the tests", "the tests"),
    ("The the THE tests pass", "The tests pass"),
    ("run  the   tests", "run the tests"),
    ("  run the tests  ", "run the tests"),
    ("run the tests , please !", "run the tests, please!"),
    ("um well you know", "um well you know"),
    ("it was 5 5 times", "it was 5 times"),
    ("that that is is it", "that is it"),
    ("no no. no", "no. no"),
])
def test_how_the_words_are_cleaned(heard, sent):
    async def scenario():
        async with Session(heard) as s:
            await s.send("start")
            await s.utterance()
            return s.sent

    assert run(scenario()) == [sent]


@pytest.mark.parametrize("phrase", ["stop jarvis", "Jarvis, stop", "Jarvis stop.", "Esci Jarvis!"])
def test_an_exit_phrase_turns_listening_off(phrase):
    async def scenario():
        async with Session(phrase, WORDS) as s:
            await s.send("start")
            await s.utterance()
            listening = s.pipeline.detector.is_listening
            return s, listening

    s, listening = run(scenario())
    if phrase == "Jarvis, stop":  # the comma inside is not taken out: these are words like any others
        assert s.sent == [phrase] and listening
        return
    assert s.sent == [] and not listening
    assert [f["target"] for f in s.named("stop")] == ["listening"]
    assert [(f["outcome"], f["reason"]) for f in s.named("utterance")] == [("unsent", "Voice off")]


def test_one_word_waits_and_goes_in_front_of_the_next_message():
    async def scenario():
        async with Session("Yeah.", "Let's do the lists.") as s:
            await s.send("start")
            await s.utterance()
            first = (list(s.sent), [(f["outcome"], f["reason"], f["held"]) for f in s.named("utterance")])
            await s.utterance()
            return s, first

    s, first = run(scenario())
    assert first == ([], [("unsent", "One word", True)])
    assert s.sent == ["Yeah, let's do the lists."]


def test_the_same_words_again_within_two_and_a_half_seconds_are_a_repeat(clock):
    async def scenario(later):
        async with Session(WORDS, WORDS) as s:
            await s.send("start")
            await s.utterance()
            clock.ahead += later
            await s.utterance()
            return s.sent, [f.get("reason") for f in s.named("utterance")]

    assert run(scenario(0.0)) == ([WORDS], [None, "Repeat"])
    assert run(scenario(2.5)) == ([WORDS, WORDS], [None, None])


# ── 15. Push to Talk, dictation, flush, discard ─────────────────────────────────────────────────────────────────────


def test_a_hold_is_one_message_at_its_release(clock):
    """SmartTurn ends a turn inside the hold: nothing goes until the release, then everything does."""

    async def scenario():
        async with Session("I want to see", "the tests", "and the numbers") as s:
            await s.send("dispatch", mode="release")
            await s.send("start")
            s.clear()
            await s.utterance()                       # chunks 1 to 170, a turn end inside
            await s.utterance()                       # 171 to 340, another
            await s.play(SPEECH, 30)                  # 341 to 370, still speaking at the release
            before = list(s.sent)
            await s.send("flush", id="hold-1")
            return s, before

    s, before = run(scenario())
    assert before == [] and s.sent == ["I want to see the tests and the numbers"]
    assert s.ears.heard[2] == span(333, 370)  # up to the release, mid-word
    assert s.frames[-1] == {"event": "flush_complete", "id": "hold-1"}
    assert s.frames[-2]["state"] == "quiet" and s.frames[-2]["listening"]


def test_one_held_word_is_a_message_and_so_are_the_same_words_twice():
    async def scenario():
        async with Session("yes", "yes") as s:
            await s.send("dispatch", mode="release")
            await s.send("start")
            for _ in range(2):
                await s.play(SPEECH, 40)
                await s.send("flush")
            return s

    s = run(scenario())
    assert s.sent == ["yes", "yes"]
    assert s.named("flush_complete") == [{"event": "flush_complete"}] * 2


def test_a_flush_with_nothing_said_only_answers():
    async def scenario():
        async with Session() as s:
            await s.send("start")
            s.clear()
            await s.play(SILENCE, 5)
            s.clear()
            await s.send("flush", id="a")
            return s

    s = run(scenario())
    assert [f["event"] for f in s.frames] == ["state", "flush_complete"] and s.ears.heard == []


@pytest.mark.parametrize("loud, heard", [(9, []), (10, [span(1, 10)])])
def test_under_three_tenths_of_a_second_is_not_transcribed(loud, heard):
    """9 chunks are 4,608 samples, 10 are 5,120; the line is at 4,800."""

    async def scenario():
        async with Session("hello there you") as s:
            await s.send("start")
            await s.play(SPEECH, loud)
            await s.send("flush")
            return s

    s = run(scenario())
    assert s.ears.heard == heard
    assert s.sent == (["hello there you"] if heard else [])


def test_a_discard_forgets_the_words():
    async def scenario():
        async with Session("these are the old words", WORDS) as s:
            await s.send("start")
            await s.play(SPEECH, 40)
            await s.play(SILENCE, 40)     # cut and transcribed, the turn still open
            await s.send("discard")
            state = s.frames[-1]
            none = list(s.sent)
            await s.play(SILENCE, 30)
            await s.utterance()
            return s, state, none

    s, state, none = run(scenario())
    assert (state["event"], state["state"], state["listening"]) == ("state", "quiet", True)
    assert none == [] and s.sent == [WORDS]
    assert s.ears.heard == [span(1, 52), span(103, 162)], "none of the discarded audio is in the next words"


def test_a_discarded_hold_leaves_nothing_for_the_next():
    """Push to Talk keeps its words from turn to turn inside a hold, so this is where a discard must empty them."""

    async def scenario():
        async with Session("these are the old words", WORDS) as s:
            await s.send("dispatch", mode="release")
            await s.send("start")
            await s.play(SPEECH, 40)
            await s.play(SILENCE, 40)
            await s.send("discard")
            await s.play(SILENCE, 30)
            await s.play(SPEECH, 40)
            await s.send("flush")
            return s

    assert run(scenario()).sent == [WORDS]


def test_a_discard_while_the_user_speaks_leaves_nothing_to_hear():
    """Neither the discarded onset nor the detector's level outlives the discard: the silence after it opens nothing."""

    async def scenario():
        async with Session("these are the old words", "ghost words here") as s:
            await s.send("start")
            await s.play(SPEECH, 40)
            await s.play(SILENCE, 20)
            await s.play(SPEECH, 10)
            await s.send("discard")
            await s.play(SILENCE, 30)
            return s

    s = run(scenario())
    assert s.ears.heard == [span(1, 52)]


def test_dictation_gives_the_words_back_and_sends_nothing():
    async def scenario():
        async with Session("yes") as s:
            await s.send("dispatch", mode="manual")
            await s.send("start")
            s.clear()
            await s.utterance()
            return s

    s = run(scenario())
    assert [(f["text"], f.get("complete")) for f in s.named("text")] == [("yes", None), ("yes", True)]
    assert s.named("utterance") == [] and s.sent == []


def test_the_dispatch_mode_is_answered_and_an_unknown_one_is_not():
    async def scenario():
        async with Session() as s:
            for mode in ("auto", "manual", "release", "other", None):
                await s.send("dispatch", mode=mode)
            return s.frames

    assert run(scenario()) == [{"event": "dispatch_state", "mode": m} for m in ("auto", "manual", "release")]


# ── 16. Stopping a reply ────────────────────────────────────────────────────────────────────────────────────────────

FIRST, SECOND = "The worker has finished.", "All of the tests are green."


@pytest.mark.parametrize("first_message", [FIRST, FIRST + '\n::orca-visual{file="cards.html" title="Cards"}'])
def test_a_barge_stops_this_reply_and_not_the_next(first_message):
    async def scenario():
        async with Session() as s:
            await s.send("start")
            await s.reply(("a", first_message), end=False)
            await s.send("stop", target="playback", source="barge")
            s.lane_events.put_nowait(AssistantText(THROWAWAY, "turn-1", "b", SECOND, SECOND))
            s.lane_events.put_nowait(AssistantItemDone(THROWAWAY, "turn-1", "b", SECOND))
            s.lane_events.put_nowait(TurnEnded(THROWAWAY, "turn-1", "completed", "success"))
            await settle(60)
            stopped = list(s.ears.spoken)
            await s.reply(("c", "Here is another reply."), turn="turn-2")
            return s, stopped

    s, stopped = run(scenario())
    assert stopped == [(FIRST, 1)]
    assert s.ears.spoken == [(FIRST, 1), ("Here is another reply.", 2)]
    assert (s.ears.cancel_speech_calls, s.barges) == (1, 1)
    assert s.pipeline.detector.is_listening
    # The words still arrive on the page: only the voice stopped.
    assert "".join(f["data"]["delta"] for f in s.named("hermes") if f["data"]["type"] == "text").startswith(
        f"{first_message}\n\n{SECOND}")


@pytest.mark.parametrize("frame", [{"event": "stop", "target": "playback", "source": "operator"}, {"event": "interrupt"}])
def test_what_comes_later_in_a_stopped_reply_is_not_spoken(frame):
    async def scenario():
        async with Session() as s:
            await s.reply(("a", FIRST), end=False)
            await s.pipeline.handle_message(frame)
            s.lane_events.put_nowait(AssistantText(THROWAWAY, "turn-1", "b", SECOND, SECOND))
            s.lane_events.put_nowait(AssistantItemDone(THROWAWAY, "turn-1", "b", SECOND))
            await settle(60)
            return s.ears.spoken

    assert run(scenario()) == [(FIRST, 1)]


def test_only_a_barge_reaches_the_agent():
    async def scenario(**fields):
        async with Session() as s:
            await s.send("stop", target="playback", **fields)
            return s.barges, s.ears.cancel_speech_calls

    assert run(scenario(source="barge")) == (1, 1)
    assert run(scenario(source="operator")) == (0, 1)
    assert run(scenario()) == (0, 1)


@pytest.mark.parametrize("frame", [{"event": "stop", "target": "playback", "source": "barge"}, {"event": "interrupt"}])
def test_a_reply_stopped_while_it_is_rendered_is_never_played(frame):
    async def scenario():
        async with Session() as s:
            rendering, go = asyncio.Event(), asyncio.Event()

            async def speak(text, *, generation, send_media, cancelled, voice_id=None):
                rendering.set()
                await go.wait()
                return await send_media(b"audio", "audio/wav", generation)

            s.ears.speak = speak
            await s.reply(("a", FIRST))
            assert rendering.is_set()
            await s.pipeline.handle_message(frame)
            go.set()
            await settle(60)
            return s

    s = run(scenario())
    assert s.named("media", "media_start") == []


def test_a_reply_waits_while_the_user_speaks(clock):
    async def scenario():
        async with Session(WORDS) as s:
            await s.send("start")
            await s.play(SPEECH, 10)
            await s.reply(("a", FIRST))
            held = (list(s.ears.spoken), len(s.named("media")))
            await s.send("flush")
            await s.pipeline.turn_speaker.idle()
            return held, [f["event"] for f in s.frames if f["event"] in ("media", "utterance")]

    held, after = run(scenario())
    assert held == ([(FIRST, 1)], 0), "rendered at once, not played"
    assert after == ["utterance", "media"]


def test_a_reply_held_for_the_user_and_then_stopped_is_never_played():
    async def scenario():
        async with Session(WORDS) as s:
            await s.send("start")
            await s.play(SPEECH, 10)
            await s.reply(("a", FIRST))
            await s.send("stop", target="playback", source="barge")
            await s.send("flush")
            await s.pipeline.turn_speaker.idle()
            return s

    assert run(scenario()).named("media") == []


def test_audio_up_to_512_kib_is_one_frame_and_more_goes_in_256_kib_chunks():
    """The line is on the whole JSON frame, so the audio that fits is under 384 KiB."""

    async def scenario(size):
        async with Session() as s:
            audio = bytes(range(256)) * (size // 256)

            async def speak(text, *, generation, send_media, cancelled, voice_id=None):
                return await send_media(audio, "audio/wav", generation)

            s.ears.speak = speak
            await s.reply(("a", FIRST))
            return s, audio

    s, audio = run(scenario(380 * 1024))
    assert [f["event"] for f in s.named("media", "media_start")] == ["media"]
    assert base64.b64decode(s.named("media")[0]["audio"]) == audio

    s, audio = run(scenario(600 * 1024))
    start, *chunks, end = s.named("media", "media_start", "media_chunk", "media_end")
    assert (start["event"], start["bytes"], start["chunks"], start["generation"]) == ("media_start", 600 * 1024, 3, 1)
    assert [(c["index"], len(base64.b64decode(c["audio"]))) for c in chunks] == [(0, 262144), (1, 262144), (2, 90112)]
    assert b"".join(base64.b64decode(c["audio"]) for c in chunks) == audio
    assert (end["event"], end["id"]) == ("media_end", start["id"])


def test_a_stop_between_two_chunks_ends_the_transfer():
    async def scenario():
        async with Session() as s:
            async def speak(text, *, generation, send_media, cancelled, voice_id=None):
                return await send_media(bytes(600 * 1024), "audio/wav", generation)

            s.ears.speak = speak
            forward = s.pipeline._send

            async def send(frame):
                await forward(frame)
                if frame["event"] == "media_chunk" and frame["index"] == 0:
                    await s.pipeline.handle_message({"event": "stop", "target": "playback", "source": "barge"})

            s.pipeline._send = send
            await s.reply(("a", FIRST))
            return s

    s = run(scenario())
    assert [f["event"] for f in s.named("media_start", "media_chunk", "media_end")] == ["media_start", "media_chunk"]


# ── 17. Faults, limits, closing ─────────────────────────────────────────────────────────────────────────────────────

DECODE = "Some sound was lost"


@pytest.mark.parametrize("audio", ["not base64!", base64.b64encode(b"12345").decode()])
def test_audio_that_cannot_be_read_is_a_fault_and_the_session_goes_on(audio):
    async def scenario():
        async with Session(WORDS) as s:
            await s.send("start")
            s.clear()
            await s.send("media", audio=audio)
            fault = list(s.frames)
            await s.utterance()
            return s, fault

    s, fault = run(scenario())
    assert fault == [{"event": "pipeline_fault", "stage": "decode", "detail": DECODE, "recoverable": True}]
    assert s.sent == [WORDS]


@pytest.mark.parametrize("audio", [None, ""])
def test_an_empty_audio_frame_is_nothing(audio):
    async def scenario():
        async with Session() as s:
            await s.send("start")
            s.clear()
            await s.send("media", audio=audio)
            return s.frames

    assert run(scenario()) == []


def test_a_failed_transcription_is_a_fault_and_the_rest_goes_to_the_message_box(unsure):
    async def scenario():
        async with Session(RuntimeError("the ears broke"), WORDS) as s:
            await s.send("start")
            s.clear()
            await s.play(SPEECH, 40)
            await s.play(SILENCE, 30)
            await s.play(SPEECH, 40)
            await s.play(SILENCE, 220)
            return s

    s = run(scenario())
    assert s.named("pipeline_fault") == [{
        "event": "pipeline_fault", "stage": "stt", "recoverable": True,
        "detail": "Didn’t catch that"}]
    assert s.sent == []
    assert [(f["outcome"], f["text"]) for f in s.named("utterance")] == [("draft", WORDS)]


def test_32_segments_wait_for_the_ears_and_the_next_is_dropped(unsure, caplog):
    """One with the ears and 32 waiting: the 34th is lost, with a warning."""

    async def scenario():
        async with Session(*[f"part {i}" for i in range(1, 41)]) as s:
            s.ears.open.clear()
            await s.send("start")
            for _ in range(34):
                await s.play(SPEECH, 40)
                await s.play(SILENCE, 25)
            full = [r.getMessage() for r in caplog.records if r.levelname == "WARNING" and "queue full" in r.getMessage()]
            s.ears.open.set()
            await settle(400)
            return s, full

    s, full = run(scenario())
    assert full == ["Transcription queue full"]
    assert len(s.ears.heard) == 33
    assert s.named("text")[-1]["text"].endswith("part 32 part 33")


def test_a_socket_that_closes_mid_utterance_keeps_the_words_and_sends_nothing():
    async def scenario():
        async with Session("I was in the middle of") as s:
            await s.send("start")
            await s.play(SPEECH, 40)
            await s.pipeline.shutdown()
            return s

    s = run(scenario())
    key, text, dictated = s.pipeline.unsent_at_close
    assert (text, dictated) == ("I was in the middle of", False) and key.startswith("voice-input:")
    assert s.ears.heard == [span(1, 40)] and s.sent == [] and s.ears.closed


def test_after_it_is_closed_a_session_says_nothing():
    async def scenario():
        async with Session(WORDS) as s:
            await s.send("start")
            await s.pipeline.shutdown()
            s.clear()
            await s.send("stop")
            return s.frames

    assert run(scenario()) == []


def test_an_unknown_frame_is_ignored():
    async def scenario():
        async with Session() as s:
            await s.send("start")
            s.clear()
            await s.send("something_else", value=1)
            await s.pipeline.handle_message({})
            return s.frames

    assert run(scenario()) == []
