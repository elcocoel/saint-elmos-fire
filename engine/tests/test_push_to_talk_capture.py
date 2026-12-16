"""Push to Talk: everything captured between press and release reaches the ears and is sent.

A press over a reply, a long hold, a new reply ready meanwhile, the release: nothing may be lost. A release flushes,
and a flush that queued only a segment the detector had already cut at a pause would leave the words after the last
pause, or a whole hold spoken without one, in the detector's buffer for ``reset_to_quiet`` to drop. The page
half (frames withheld while a reply was audible) is covered by ``packages/composer-voice/test/
push-to-talk-capture.test.mts``.

A fake mic drives the real detector (Fire's state machine, a scripted VAD, no SmartTurn model); the ears record how
much audio they were given.
"""

from __future__ import annotations

import asyncio
import base64

import numpy as np
import pytest

from conftest import THROWAWAY, run
from voice.config import CHUNK_SIZE, SAMPLE_RATE
from test_pipeline import Harness, _turn_events

CHUNK = base64.b64encode(np.zeros(CHUNK_SIZE, dtype=np.float32).tobytes()).decode("ascii")
CHUNK_S = CHUNK_SIZE / SAMPLE_RATE
SPEECH, SILENCE = 0.9, 0.0
REPLY = "The worker has finished. All the tests are green."


class ScriptedVad:
    def __init__(self) -> None:
        self.prob = SILENCE
        self.smoothed_prob = SILENCE

    def process_chunk(self, chunk) -> float:
        self.smoothed_prob = self.prob
        return self.prob

    def reset(self) -> None:
        self.smoothed_prob = SILENCE


class NoTurnModel:
    available = False


class UndecidedTurnModel:
    available = True
    audio_buffer = ()

    def add_audio(self, chunk) -> None: ...
    def reset(self) -> None: ...
    def has_enough_audio(self) -> bool:
        return False


class Ears:
    """The stack's STT: says which part of the hold it heard, and records how much audio it got."""

    def __init__(self, h: Harness) -> None:
        self.seconds: list[float] = []
        self.levels: list[set[float]] = []
        h.session.transcribe = self.transcribe

    async def transcribe(self, audio, sample_rate, **_):
        self.seconds.append(len(audio) / sample_rate)
        self.levels.append({round(float(level), 1) for level in np.unique(audio)})
        return f"part {len(self.seconds)} of what I said"


def push_to_talk(h: Harness) -> tuple[ScriptedVad, Ears]:
    vad = ScriptedVad()
    h.pipeline.detector.vad = vad
    h.pipeline.detector.eou = NoTurnModel()
    return vad, Ears(h)


async def hear(h: Harness, vad: ScriptedVad, prob: float, chunks: int, *, pause: float = 0.0) -> None:
    vad.prob = prob
    for _ in range(chunks):
        await h.pipeline.handle_message({"event": "media", "audio": CHUNK})
        if pause:
            await asyncio.sleep(pause)


async def press(h: Harness) -> None:
    await h.pipeline.handle_message({"event": "dispatch", "mode": "release"})
    await h.pipeline.handle_message({"event": "start"})


def unrequested_turn(h: Harness, item: str = "a1", text: str = REPLY) -> None:
    for event in _turn_events([(item, text)]):
        h.pipeline._lane_queue.put_nowait(event)


def media_at(frames: list[dict]) -> list[int]:
    return [i for i, f in enumerate(frames) if f.get("event") in ("media", "media_start")]


def seconds(chunks: int) -> float:
    return round(chunks * CHUNK_S, 3)


def test_a_long_hold_over_a_reply_reaches_the_ears_and_is_sent():
    """Press over a reply, speak 45 s without a pause, a new reply becomes ready mid-hold, release mid-word."""
    long_hold = int(45 / CHUNK_S)

    async def scenario():
        async with Harness() as h:
            vad, ears = push_to_talk(h)
            await press(h)
            unrequested_turn(h, "a1")                                   # a reply is playing
            await h.pipeline.turn_speaker.idle()
            first_reply_media = len(media_at(h.frames))
            await h.pipeline.handle_message({"event": "stop", "target": "playback", "source": "barge"})
            await hear(h, vad, SPEECH, long_hold // 2)                  # the user speaks over it, holding
            unrequested_turn(h, "a2")                                   # a new reply is ready during the hold
            await hear(h, vad, SPEECH, long_hold - long_hold // 2, pause=0.0005)
            held_media = media_at(h.frames)[first_reply_media:]
            await h.pipeline.handle_message({"event": "flush", "id": "ptt-1"})  # released mid-word
            await h.pipeline.turn_speaker.idle()
            return h, ears, held_media

    h, ears, held_media = run(scenario())
    assert held_media == [], "a reply spoke over a held Push to Talk"
    assert round(sum(ears.seconds), 3) >= seconds(int(45 / CHUNK_S)), f"the ears got {sum(ears.seconds):.1f}s of 45s"
    assert h.chat.sent == [(THROWAWAY, "part 1 of what I said")]
    finals = [f for f in h.frames if f.get("event") == "text" and f.get("complete")]
    assert [f["text"] for f in finals] == ["part 1 of what I said"]
    assert len(media_at(h.frames)) > 0  # and after the release the new reply plays


def test_the_words_after_the_last_pause_are_kept():
    async def scenario():
        async with Harness() as h:
            vad, ears = push_to_talk(h)
            await press(h)
            await hear(h, vad, SPEECH, 60)
            await hear(h, vad, SILENCE, 10)         # a pause inside the hold: the detector cuts part 1
            await hear(h, vad, SPEECH, 90)          # then more, and a release while still speaking
            await h.pipeline.handle_message({"event": "flush", "id": "ptt-1"})
            return h, ears

    h, ears = run(scenario())
    assert len(ears.seconds) == 2
    assert ears.seconds[1] >= seconds(90), "the words after the pause never reached the ears"
    assert h.chat.sent == [(THROWAWAY, "part 1 of what I said part 2 of what I said")]


def test_a_hold_holds_the_reply_even_before_any_words():
    """The user presses and thinks before speaking: frames arrive, the VAD hears nothing yet, a reply is ready."""

    async def scenario():
        async with Harness() as h:
            vad, _ = push_to_talk(h)
            await press(h)
            unrequested_turn(h)
            await hear(h, vad, SILENCE, 80, pause=0.005)
            during = media_at(h.frames)
            await hear(h, vad, SPEECH, 30)
            await h.pipeline.handle_message({"event": "flush", "id": "ptt-1"})
            await asyncio.wait_for(h.pipeline.turn_speaker.idle(), timeout=2)
            return h, during

    h, during = run(scenario())
    assert during == [], "a reply started while the key was down"
    assert media_at(h.frames), "the reply plays once the user lets go"
    assert h.chat.sent == [(THROWAWAY, "part 1 of what I said")]


def test_one_held_word_is_a_message():
    async def scenario():
        async with Harness() as h:
            vad, _ = push_to_talk(h)
            h.session.transcribe = lambda audio, sample_rate, **_: asyncio.sleep(0, "Yes.")
            await press(h)
            await hear(h, vad, SPEECH, 20)
            await h.pipeline.handle_message({"event": "flush", "id": "ptt-1"})
            return h

    assert run(scenario()).chat.sent == [(THROWAWAY, "Yes.")]


def test_an_aborted_hold_leaves_nothing_for_the_next():
    async def scenario():
        async with Harness() as h:
            vad, ears = push_to_talk(h)
            await press(h)
            await hear(h, vad, SPEECH, 70)                               # held, then cancelled mid-word
            await h.pipeline.handle_message({"event": "discard"})
            await hear(h, vad, SPEECH, 40)                               # the next hold
            await h.pipeline.handle_message({"event": "flush", "id": "ptt-2"})
            return h, ears

    h, ears = run(scenario())
    assert ears.seconds and ears.seconds[-1] < seconds(70), "the aborted hold's audio opened the next one"
    assert len(h.chat.sent) == 1


def test_a_send_that_fails_keeps_the_words_in_its_line():
    async def scenario():
        async with Harness() as h:
            vad, _ = push_to_talk(h)
            h.chat.send_error = "Orca is not reachable"
            await press(h)
            await hear(h, vad, SPEECH, 40)
            await h.pipeline.handle_message({"event": "flush", "id": "ptt-1"})
            return h

    h = run(scenario())
    # The words stay in their line, Not sent with Orca's reason (the page draws it, Send here and Copy); this used to be a
    # hermes error the page never showed.
    outcomes = [(f["outcome"], f["text"], f.get("reason")) for f in h.events("utterance")]
    assert outcomes == [("unsent", "part 1 of what I said", "Orca is not reachable")]


def test_a_flush_in_a_pause_hears_no_silence():
    """The words before the pause are already with the ears; the silence after them is no segment (ears make words up)."""
    async def scenario():
        async with Harness() as h:
            vad, ears = push_to_talk(h)
            h.pipeline.detector.eou = UndecidedTurnModel()              # the turn is still open, as in a thinking pause
            await press(h)
            await hear(h, vad, SPEECH, 40)
            await hear(h, vad, SILENCE, 30)                             # a pause, well over the shortest segment
            await h.pipeline.handle_message({"event": "flush", "id": "ptt-1"})
            return h, ears

    h, ears = run(scenario())
    assert len(ears.seconds) == 1, "the silence was given to the ears"
    assert [f["text"] for f in h.frames if f.get("event") == "text" and f.get("complete")][:1] == ["part 1 of what I said"]


@pytest.mark.parametrize("ending", [{"event": "flush", "id": "ptt-1"}, {"event": "discard"}])
def test_a_second_hold_straight_after_has_only_its_own_audio(ending):
    """The detector's lead-in kept the first hold's first words, sent or cancelled, and put them in front."""
    def chunk(level: float) -> str:
        return base64.b64encode(np.full(CHUNK_SIZE, level, dtype=np.float32).tobytes()).decode("ascii")

    async def scenario():
        async with Harness() as h:
            vad, ears = push_to_talk(h)
            await press(h)
            vad.prob = SPEECH
            for level in [0.1] * 40:
                await h.pipeline.handle_message({"event": "media", "audio": chunk(level)})
            await h.pipeline.handle_message(ending)
            for level in [0.2] * 40:
                await h.pipeline.handle_message({"event": "media", "audio": chunk(level)})
            await h.pipeline.handle_message({"event": "flush", "id": "ptt-2"})
            return ears

    assert run(scenario()).levels[-1] == {0.2}
