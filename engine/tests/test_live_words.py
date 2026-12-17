"""Live words while the user speaks (voice_pipeline.py ``_live_tick``, stacks/newest_asr.py ``transcribe_live``).

While a segment is spoken its audio so far is heard again and drawn as the line's tentative tail (the partial's
``tentative``); only the settled pass's words are ever sent. A live pass is display only: it never waits, never holds
up the turn's end, and one begun before a cut, a turn end, a flush or a discard lands nowhere.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import numpy as np

from conftest import THROWAWAY, FakeStack, FakeStackSession, run
from fire_engine.resources import Resources
from fire_engine.stacks.newest_asr import PARAKEET_UNIFIED, UNIFIED, WHISPER, NewestAsrSession, NewestAsrStack
from fire_engine.voice_pipeline import LIVE_FIRST_S, LIVE_GIVE_UP_S
from voice.config import CHUNK_SIZE, SAMPLE_RATE
from voice.pipeline import PipelineEvent, SpeechState
from test_pipeline import Harness


class Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


class LiveEars(FakeStackSession):
    """Ears that hear the segment so far: each live pass returns the next scripted text, taking ``took`` seconds."""

    def __init__(self, clock: Clock) -> None:
        super().__init__()
        self.clock = clock
        self.live_texts: list[str | None] = []
        self.live_seconds: list[float] = []  # the audio each live pass heard
        self.took = 0.1
        self.gate: asyncio.Event | None = None  # set: a live pass waits for it (still running at a cut, say)

    async def transcribe_live(self, audio, sample_rate):
        self.live_seconds.append(len(audio) / sample_rate)
        if self.gate is not None:
            await self.gate.wait()
        self.clock.now += self.took
        return self.live_texts.pop(0) if self.live_texts else ""


class Live(Harness):
    def __init__(self) -> None:
        super().__init__()
        self.clock = Clock()
        self.session = LiveEars(self.clock)
        self.stack = FakeStack(self.recipe, session=self.session)

    async def __aenter__(self):
        await super().__aenter__()
        self.pipeline._clock = self.clock
        return self

    async def begin(self) -> None:
        """Speech starts: the detector opens a segment and the pipeline an utterance."""
        p = self.pipeline
        p.detector.is_listening = True
        p.detector.state = SpeechState.SPEAKING
        p.detector.buffer.active_segment = []
        await p._handle_events([PipelineEvent.SPEECH_START])

    def speak(self, seconds: float) -> None:
        """``seconds`` more of the segment being spoken, as the frames arrive."""
        chunks = self.pipeline.detector.buffer.active_segment
        chunks.extend(np.zeros(CHUNK_SIZE, np.float32) for _ in range(int(seconds * SAMPLE_RATE / CHUNK_SIZE)))
        self.clock.now += seconds

    async def tick(self) -> bool:
        """One audio frame's check; True when it started a live pass (awaited here)."""
        p = self.pipeline
        before = p._live_task
        p._live_tick()
        if p._live_task is None or p._live_task is before:
            return False
        await p._live_task
        return True

    async def cut(self, settled: str) -> None:
        """A pause: the detector cuts the segment, and its settled pass hears ``settled``."""
        p = self.pipeline
        p.detector.state = SpeechState.STOPPING
        p.detector.current_segment = np.concatenate(p.detector.buffer.active_segment)
        p.detector.buffer.active_segment = []
        self.session.transcripts.append(settled)
        await p._handle_events([PipelineEvent.TRANSCRIBE])
        await p._transcription_queue.join()

    def resume(self) -> None:
        self.pipeline.detector.state = SpeechState.SPEAKING

    async def end(self) -> None:
        self.pipeline.detector.state = SpeechState.QUIET
        await self.pipeline._handle_events([PipelineEvent.SPEECH_END, PipelineEvent.RESPOND])

    def lines(self) -> list[tuple[str, str | None]]:
        """What the row showed: each partial's whole line and its tentative tail."""
        return [(f["text"], f.get("tentative")) for f in self.frames
                if f.get("event") == "text" and not f.get("complete")]

    def finals(self) -> list[str]:
        return [f["text"] for f in self.frames if f.get("event") == "text" and f.get("complete")]


# ── the tail: drawn, replaced, sent equals shown ─────────────────────────────


def test_the_tail_grows_while_speaking_and_the_settled_pass_replaces_it():
    async def scenario():
        async with Live() as h:
            h.session.live_texts = ["what is", "what is a mew", "and the", "and the lock"]
            await h.begin()
            h.speak(0.3)
            assert not await h.tick()  # 0.5 s into the segment, not before
            h.speak(0.3)
            assert await h.tick()
            h.speak(0.6)
            assert await h.tick()
            await h.cut("what is a mutex")  # the pause
            h.resume()
            h.speak(0.6)
            assert await h.tick()
            h.speak(0.6)
            assert await h.tick()
            await h.cut("and a lock.")
            await h.end()
            return h

    h = run(scenario())
    assert h.lines() == [
        ("what is", "what is"),
        ("what is a mew", "what is a mew"),
        ("what is a mutex", None),             # the pause: the settled words, no tail
        ("what is a mutex and the", "and the"),  # the segments' own join
        ("what is a mutex and the lock", "and the lock"),
        ("what is a mutex and a lock.", None),
    ]
    # Sent equals shown: the last line before the final has no tail and is the message sent.
    assert h.finals() == ["what is a mutex and a lock."]
    assert h.chat.sent == [(THROWAWAY, "what is a mutex and a lock.")]
    assert h.lines()[-1] == (h.finals()[0], None)


def test_a_pass_waits_half_a_second_and_twice_the_last_pass_and_hears_the_segment_so_far():
    async def scenario():
        async with Live() as h:
            h.session.took = 0.4
            h.session.live_texts = ["a", "a b", "a b c"]
            await h.begin()
            h.speak(LIVE_FIRST_S)
            assert await h.tick()               # took 0.4 s: the next waits 0.8 s after it ended
            h.speak(0.6)
            assert not await h.tick()
            h.speak(0.3)
            assert await h.tick()
            h.session.took = 0.1                # this one took 0.4 s too; the next waits 0.8 s after it
            h.speak(0.6)
            assert not await h.tick()
            h.speak(0.3)
            assert await h.tick()               # took 0.1 s: now only the half second since its start holds
            h.speak(0.3)
            assert not await h.tick()
            h.speak(0.3)
            assert await h.tick()
            return h.session.live_seconds

    heard = run(scenario())
    # Each pass hears the whole segment so far (to the chunk), not a window of it.
    assert [round(s, 1) for s in heard] == [0.5, 1.3, 2.2, 2.8]  # 32 ms chunks


def test_a_pass_still_running_at_the_cut_is_dropped():
    async def scenario():
        async with Live() as h:
            h.session.live_texts = ["what is a", "never drawn"]
            await h.begin()
            h.speak(0.6)
            assert await h.tick()
            h.session.gate = asyncio.Event()
            h.speak(0.6)
            h.pipeline._live_tick()
            running = h.pipeline._live_task
            await asyncio.sleep(0)
            await h.cut("what is a mutex")      # the pause comes while that pass is still being heard
            h.session.gate.set()
            await running
            h.session.gate = None
            await h.end()
            return h

    h = run(scenario())
    assert h.lines() == [("what is a", "what is a"), ("what is a mutex", None)]
    assert "never drawn" not in str(h.frames)
    assert h.finals() == ["what is a mutex"]


def test_nothing_is_drawn_after_the_turn_ends():
    async def scenario():
        async with Live() as h:
            h.session.live_texts = ["hello"]
            h.session.gate = asyncio.Event()
            await h.begin()
            h.speak(0.6)
            h.pipeline._live_tick()
            running = h.pipeline._live_task
            await asyncio.sleep(0)
            await h.cut("hello there")
            await h.end()                       # RESPOND: the final is sent
            sent_at = len(h.frames)
            h.session.gate.set()
            await running
            h.speak(0.6)                        # frames after the turn ended start nothing
            assert not await h.tick()
            return h, sent_at

    h, sent_at = run(scenario())
    assert h.finals() == ["hello there"]
    assert [f for f in h.frames[sent_at:] if f.get("event") == "text"] == []


def test_no_live_words_after_speech_end_even_when_the_pause_cut_no_segment():
    """The page's stall clock for a row still listening starts at ``speech_end``: a live pass that lands
    while that frame goes out must not draw the row again (a pause too short to cut leaves the pass in flight)."""
    async def scenario():
        async with Live() as h:
            h.session.live_texts = ["hello"]
            h.session.gate = asyncio.Event()
            await h.begin()
            h.speak(0.6)
            h.pipeline._live_tick()
            running = h.pipeline._live_task
            await asyncio.sleep(0)
            h.pipeline.detector.state = SpeechState.STOPPING   # a pause with no segment cut: no TRANSCRIBE
            send = h.pipeline._send_json

            async def send_then_land(frame):
                await send(frame)
                if frame.get("event") == PipelineEvent.SPEECH_END:
                    h.session.gate.set()              # the pass lands while speech_end goes out
                    await running

            h.pipeline._send_json = send_then_land
            await h.end()
            return h

    h = run(scenario())
    events = [f.get("event") for f in h.frames]
    end = events.index(PipelineEvent.SPEECH_END)
    assert not [f for f in h.frames[end:] if f.get("event") == "text" and not f.get("complete")]


def test_flush_and_discard_stop_the_loop():
    async def scenario():
        out = []
        for stop in ("flush", "discard"):
            async with Live() as h:
                h.session.live_texts = ["held words"]
                h.session.gate = asyncio.Event()
                await h.pipeline.handle_message({"event": "dispatch", "mode": "release"})
                await h.begin()
                h.speak(0.6)
                h.pipeline._live_tick()
                running = h.pipeline._live_task
                await asyncio.sleep(0)
                h.session.transcripts.append("held words, settled")
                await h.pipeline.handle_message({"event": stop})
                after = len(h.frames)
                h.session.gate.set()
                await running
                h.speak(0.6)
                assert not await h.tick()
                out.append([f for f in h.frames[after:] if f.get("event") == "text"])
        return out

    assert run(scenario()) == [[], []]


# ── never in the way of the settled pass or speech ───────────────────────────


def test_no_pass_while_a_settled_pass_is_queued_or_running_or_the_mlx_lock_is_held():
    async def scenario():
        async with Live() as h:
            p = h.pipeline
            await h.begin()
            h.speak(0.6)
            p._transcription_queue.put_nowait((1, np.zeros(SAMPLE_RATE, np.float32), "voice-input:other"))
            queued = await h.tick()
            await p._transcription_queue.join()
            p._settling = 1
            running = await h.tick()
            p._settling = 0
            async with p.resources.mlx_lock:  # a phrase being spoken, say
                locked = await h.tick()
            free = await h.tick()
            return queued, running, locked, free

    assert run(scenario()) == (False, False, False, True)


def test_a_slow_pass_ends_live_passes_for_its_segment_only():
    async def scenario():
        async with Live() as h:
            h.session.took = LIVE_GIVE_UP_S + 0.1
            h.session.live_texts = ["slow words", "next segment"]
            await h.begin()
            h.speak(0.6)
            assert await h.tick()               # shown, but the last of this segment
            h.speak(10)
            assert not await h.tick()
            await h.cut("slow words settled")
            h.resume()
            h.session.took = 0.1
            h.speak(0.6)
            assert await h.tick()               # a new segment tries again
            return h

    h = run(scenario())
    assert h.lines() == [("slow words", "slow words"), ("slow words settled", None),
                         ("slow words settled next segment", "next segment")]


def test_dictation_shows_its_words_live_under_the_same_conditions_and_sends_nothing():
    async def scenario(mode):
        async with Live() as h:
            await h.pipeline.handle_message({"event": "dispatch", "mode": mode})
            h.session.live_texts = ["into the", "into the compose", "and on"]
            await h.begin()
            ticks = []
            for seconds in (0.3, 0.3, 0.2, 0.4):
                h.speak(seconds)
                ticks.append(await h.tick())
            await h.cut("into the composer")
            h.resume()
            h.speak(0.6)
            ticks.append(await h.tick())
            await h.cut("and onwards.")
            await h.end()
            return ticks, h.lines(), h.finals(), h.session.live_seconds, h.chat.sent

    ticks, lines, finals, heard, sent = run(scenario("manual"))
    assert lines == [("into the", "into the"), ("into the compose", "into the compose"), ("into the composer", None),
                     ("into the composer and on", "and on"), ("into the composer and onwards.", None)]
    assert finals == ["into the composer and onwards."]
    assert sent == []
    assert (ticks, lines, finals, heard) == run(scenario("auto"))[:4]  # the conversation's own passes and lines


def test_dictation_says_at_the_pause_that_its_live_words_were_none():
    async def scenario(mode, settled):
        async with Live() as h:
            await h.pipeline.handle_message({"event": "dispatch", "mode": mode})
            h.session.live_texts = ["thank you", "now look"]
            await h.begin()
            h.speak(0.6)
            await h.tick()
            await h.cut(settled)
            h.resume()
            h.speak(0.6)
            await h.tick()
            return h.lines()

    assert run(scenario("manual", "")) == [("thank you", "thank you"), ("", None), ("now look", "now look")]
    assert run(scenario("auto", "")) == [("thank you", "thank you"), ("now look", "now look")]


def test_dictation_takes_back_the_live_words_of_a_segment_that_failed():
    async def scenario():
        async with Live() as h:
            await h.pipeline.handle_message({"event": "dispatch", "mode": "manual"})
            h.session.live_texts = ["first", "lost words", "then these"]
            await h.begin()
            h.speak(0.6)
            await h.tick()
            await h.cut("first part")
            h.resume()
            h.speak(0.6)
            await h.tick()
            heard = h.session.transcribe

            async def broken(*_args, **_kwargs):
                raise RuntimeError("no ears")

            h.session.transcribe = broken
            await h.cut("never heard")
            h.session.transcribe = heard
            h.session.transcripts.clear()
            h.resume()
            h.speak(0.6)
            await h.tick()
            return h.lines()

    assert run(scenario())[-3:] == [("first part lost words", "lost words"), ("first part", None),
                                    ("first part then these", "then these")]


def test_a_dictation_finished_mid_phrase_ends_with_its_settled_words():
    async def scenario(settled):
        async with Live() as h:
            await h.pipeline.handle_message({"event": "dispatch", "mode": "manual"})
            h.session.live_texts = ["there for"]
            await h.begin()
            h.speak(0.6)
            await h.tick()
            h.session.transcripts.append(settled)
            await h.pipeline.handle_message({"event": "flush"})
            return h.lines(), h.finals()

    assert run(scenario("therefore we go")) == ([("there for", "there for"), ("therefore we go", None)], ["therefore we go"])
    assert run(scenario(""))[1] == [""]  # the live words were none: the box takes them out


def test_ears_without_live_words_draw_at_the_pause_as_before():
    async def scenario():
        async with Harness() as h:  # FakeStackSession: no transcribe_live
            p = h.pipeline
            p.detector.is_listening = True
            p.detector.state = SpeechState.SPEAKING
            await p._handle_events([PipelineEvent.SPEECH_START])
            p._live_segment_started -= 5
            p.detector.buffer.active_segment = [np.zeros(CHUNK_SIZE, np.float32)] * 40
            p._live_tick()
            return p._live_task

    assert run(scenario()) is None


def test_a_tail_whose_segment_is_too_short_to_hear_goes():
    async def scenario():
        async with Live() as h:
            h.session.live_texts = ["first", "uh"]
            await h.begin()
            h.speak(0.6)
            await h.tick()
            await h.cut("first words")
            h.resume()
            h.pipeline._live_segment_started -= 1
            h.speak(0.1)
            assert await h.tick()
            p = h.pipeline
            p.detector.state = SpeechState.STOPPING
            p.detector.current_segment = np.zeros(int(0.1 * SAMPLE_RATE), np.float32)  # under the shortest segment
            await p._handle_events([PipelineEvent.TRANSCRIBE])
            await h.end()
            return h

    h = run(scenario())
    assert h.lines()[-2:] == [("first words uh", "uh"), ("first words", None)]
    assert h.finals() == ["first words"]


def test_only_live_words_and_no_settled_words_the_row_goes():
    async def scenario():
        async with Live() as h:
            h.session.live_texts = ["thank you"]
            await h.begin()
            h.speak(0.6)
            await h.tick()
            await h.cut("")                     # the settled pass hears nothing
            await h.end()
            return h

    h = run(scenario())
    assert h.lines() == [("thank you", "thank you")]
    assert h.finals() == [""]                   # an empty final: the page drops a row with no words
    assert h.chat.sent == []


# ── Push to Talk ─────────────────────────────────────────────────────────────


def test_push_to_talk_shows_its_words_live_and_sends_what_it_showed():
    async def scenario():
        async with Live() as h:
            await h.pipeline.handle_message({"event": "dispatch", "mode": "release"})
            h.session.live_texts = ["hold to", "and a"]
            await h.begin()
            h.speak(0.6)
            assert await h.tick()
            await h.cut("hold to talk")
            h.resume()
            h.speak(0.6)
            assert await h.tick()
            h.session.transcripts.append("and a pause.")
            await h.pipeline.handle_message({"event": "flush"})  # the release
            return h

    h = run(scenario())
    assert h.lines() == [("hold to", "hold to"), ("hold to talk", None), ("hold to talk and a", "and a"),
                         ("hold to talk and a pause.", None)]
    assert h.finals() == ["hold to talk and a pause."]
    assert h.chat.sent == [(THROWAWAY, "hold to talk and a pause.")]


def test_a_push_to_talk_message_held_back_resolves_the_row_it_drew():
    async def scenario():
        async with Live() as h:
            await h.pipeline.handle_message({"event": "dispatch", "mode": "release"})
            h.session.live_texts = ["stop"]
            await h.begin()
            h.speak(0.6)
            await h.tick()
            h.session.transcripts.append("Stop Jarvis.")  # an exit phrase: not sent
            await h.pipeline.handle_message({"event": "flush"})
            return h

    h = run(scenario())
    outcomes = [(f["outcome"], f.get("reason")) for f in h.frames if f.get("event") == "utterance"]
    assert outcomes == [("unsent", "Voice off")]  # the row its live words drew never hangs as heard
    assert h.chat.sent == []


# ── the ears ─────────────────────────────────────────────────────────────────


class _Transcriber:
    def __init__(self, live_words: bool = True) -> None:
        self.available = True
        self.python_path = Path("/nowhere/python")
        self.live_words = live_words
        self.languages: list[str | None] = []

    def transcribe(self, audio, sample_rate=16_000, *, language=None):
        self.languages.append(language)
        return "heard so far"


def test_live_passes_never_wait_for_the_mlx_lock_and_run_without_the_guard():
    async def scenario():
        resources = Resources()
        transcriber, guard = _Transcriber(), _Transcriber()
        session = NewestAsrSession(send_json=None, resources=resources, transcriber=transcriber, label="X", told=True,
                                   guard=guard)
        audio = np.zeros(SAMPLE_RATE, np.float32)
        heard = await session.transcribe_live(audio, SAMPLE_RATE)
        async with resources.mlx_lock:
            skipped = await session.transcribe_live(audio, SAMPLE_RATE)
        resources.close()
        return heard, skipped, transcriber.languages, guard.languages

    heard, skipped, languages, guarded = run(scenario())
    assert heard == "heard so far" and skipped is None
    assert languages == ["en"]   # told the chat's language, as its settled pass is
    assert guarded == []         # no no-speech guard on a live pass


def test_whisper_gives_no_live_words_and_no_ears_stream_yet():
    assert PARAKEET_UNIFIED.live and UNIFIED.live and not WHISPER.live
    assert not any(asr.streams for asr in (PARAKEET_UNIFIED, UNIFIED, WHISPER))
    # The recogniser carries it, so every box on it (Kokoro, Chatterbox) reads the same answer.
    assert NewestAsrStack(WHISPER).make_transcriber().live_words is False
    assert NewestAsrStack(UNIFIED).make_transcriber().live_words is True

    async def scenario():
        resources = Resources()
        session = NewestAsrSession(send_json=None, resources=resources, transcriber=_Transcriber(live_words=False),
                                   label="Whisper")
        heard = await session.transcribe_live(np.zeros(SAMPLE_RATE, np.float32), SAMPLE_RATE)
        resources.close()
        return heard, session.streams

    assert run(scenario()) == (None, False)
