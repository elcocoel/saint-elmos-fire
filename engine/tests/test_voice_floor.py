"""Fire never speaks over the person (``fire_engine/voice_floor.py``).

A fake mic drives the real detector (Fire's state machine, with a scripted VAD and no SmartTurn model), and an
unrequested turn arrives mid-utterance on the socket's chat. No phrase's media may leave the engine until the
utterance has ended; then the reply plays, in order.
"""

from __future__ import annotations

import asyncio
import base64

import numpy as np

from conftest import THROWAWAY, run
from fire_engine import voice_floor
from voice.config import CHUNK_SIZE
from test_pipeline import Harness, _turn_events

CHUNK = base64.b64encode(np.zeros(CHUNK_SIZE, dtype=np.float32).tobytes()).decode("ascii")
SPEECH, SILENCE = 0.9, 0.0
REPLY = "The worker has finished. All the tests are green."
WORDS = "The onions are on the stove."


class ScriptedVad:
    """Silero's place in the detector: answers whatever the fake mic is doing now."""

    def __init__(self) -> None:
        self.prob = SILENCE
        self.smoothed_prob = SILENCE

    def process_chunk(self, chunk) -> float:
        self.smoothed_prob = self.prob
        return self.prob

    def reset(self) -> None: ...


class NoTurnModel:
    """No SmartTurn: the detector's own quiet and semantic rules end the utterance."""

    available = False


def fake_mic(h: Harness) -> ScriptedVad:
    vad = ScriptedVad()
    h.pipeline.detector.vad = vad
    h.pipeline.detector.eou = NoTurnModel()
    return vad


async def hear(h: Harness, vad: ScriptedVad, prob: float, chunks: int, *, pause: float = 0.0) -> None:
    vad.prob = prob
    for _ in range(chunks):
        await h.pipeline.handle_message({"event": "media", "audio": CHUNK})
        await asyncio.sleep(pause)


async def speak_on(h: Harness, vad: ScriptedVad, seconds: float) -> None:
    """The person keeps talking: a frame every ~10 ms of test time."""
    loop = asyncio.get_running_loop()
    until = loop.time() + seconds
    while loop.time() < until:
        await hear(h, vad, SPEECH, 1, pause=0.01)


def unrequested_turn(h: Harness, text: str = REPLY) -> None:
    for event in _turn_events([("a1", text)]):
        h.pipeline._lane_queue.put_nowait(event)


def index_of(frames: list[dict], name: str) -> int:
    return next(i for i, f in enumerate(frames) if f.get("event") == name)


def media_at(frames: list[dict]) -> list[int]:
    return [i for i, f in enumerate(frames) if f.get("event") in ("media", "media_start")]


def deltas(frames: list[dict]) -> str:
    return "".join(f["data"]["delta"] for f in frames
                   if f.get("event") == "hermes" and f["data"].get("type") == "text")


def test_an_unrequested_reply_waits_for_the_utterance_then_plays_in_order():
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            h.session.transcripts = [WORDS]
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)            # mid-utterance
            unrequested_turn(h)                        # the coordinator answers a worker
            await speak_on(h, vad, 0.5)                # the reply is ready; the person is still talking
            during = list(h.frames)
            await hear(h, vad, SILENCE, 40, pause=0.005)  # the utterance ends
            await h.pipeline.turn_speaker.idle()
            return during, h

    during, h = run(scenario())
    assert media_at(during) == [], "a speech frame started while the user was speaking"
    assert deltas(during) == REPLY  # the text still shows at once
    frames = h.frames
    ended = index_of(frames, "speech_end")
    assert media_at(frames) and min(media_at(frames)) > ended  # then the reply plays
    assert [t for t, _ in h.session.spoken] == ["The worker has finished.", "All the tests are green."]  # in order
    assert index_of(frames, "output_end") > max(media_at(frames))  # the turn's end waits with its speech
    assert h.chat.sent == [(THROWAWAY, WORDS)]  # the person's words went as usual


def test_the_last_words_still_being_transcribed_hold_the_reply():
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            heard = asyncio.Event()
            release = asyncio.Event()

            async def slow_transcribe(audio, sample_rate):
                heard.set()
                await release.wait()
                return WORDS

            h.session.transcribe = slow_transcribe
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)
            unrequested_turn(h)
            # Quiet: the detector ends the utterance (fallback after the semantic wait), and the finalise waits
            # on the transcription, holding the socket's receive loop as in production.
            ending = asyncio.create_task(hear(h, vad, SILENCE, 60))
            await heard.wait()
            await asyncio.sleep(1.5)  # longer than FRAMES_STALE_S: no frame is read while the words transcribe
            during = list(h.frames)
            release.set()
            await ending
            await h.pipeline.turn_speaker.idle()
            return during, h

    during, h = run(scenario())
    assert media_at(during) == [], "a speech frame started before the utterance's words were final"
    assert media_at(h.frames) and [t for t, _ in h.session.spoken] == ["The worker has finished.", "All the tests are green."]


def test_push_to_talk_holds_the_reply_until_the_release():
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            h.session.transcripts = [WORDS]
            await h.pipeline.handle_message({"event": "dispatch", "mode": "release"})
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)
            unrequested_turn(h)
            await hear(h, vad, SILENCE, 60, pause=0.01)  # a pause inside the hold: the key is still down
            during = list(h.frames)
            await h.pipeline.handle_message({"event": "flush", "id": "ptt-1"})  # released
            await h.pipeline.turn_speaker.idle()
            return during, h

    during, h = run(scenario())
    assert media_at(during) == [], "a speech frame started during a Push-to-Talk hold"
    assert media_at(h.frames) and [t for t, _ in h.session.spoken] == ["The worker has finished.", "All the tests are green."]
    assert h.chat.sent == [(THROWAWAY, WORDS)]


def test_a_mic_that_stops_sending_cannot_hold_a_reply(monkeypatch):
    monkeypatch.setattr(voice_floor, "FRAMES_STALE_S", 0.2)

    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)  # mid-utterance, then the mic is muted: no frame, no flush
            unrequested_turn(h)
            await asyncio.wait_for(h.pipeline.turn_speaker.idle(), timeout=3)
            return h

    h = run(scenario())
    assert h.pipeline.detector.state.value == "speaking"  # the detector never heard the end
    assert len(media_at(h.frames)) == 2  # spoken anyway, once its word was stale


def test_voice_off_holds_nothing():
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)
            await h.pipeline.handle_message({"event": "stop", "target": "listening"})
            unrequested_turn(h)
            await asyncio.wait_for(h.pipeline.turn_speaker.idle(), timeout=3)
            return h

    h = run(scenario())
    assert len(media_at(h.frames)) == 2


def test_a_reply_stopped_while_held_is_never_spoken():
    # Barge, Stop and interrupt are unchanged: a stopped generation leaves the hold and is withheld.
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            h.session.transcripts = [WORDS]
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)
            unrequested_turn(h)
            await speak_on(h, vad, 0.3)
            await h.pipeline.handle_message({"event": "stop", "target": "playback", "source": "operator"})
            await speak_on(h, vad, 0.2)
            await hear(h, vad, SILENCE, 40, pause=0.005)
            await h.pipeline.turn_speaker.idle()
            return h

    h = run(scenario())
    assert media_at(h.frames) == []
    assert [f for f in h.frames if f.get("event") == "output_end"]  # the turn still ends on the page


def test_nobody_speaking_nothing_held():
    async def scenario():
        async with Harness() as h:
            fake_mic(h)
            await h.pipeline.handle_message({"event": "start"})
            unrequested_turn(h)
            await asyncio.wait_for(h.pipeline.turn_speaker.idle(), timeout=3)
            return h

    h = run(scenario())
    assert len(media_at(h.frames)) == 2


def test_an_answer_that_waits_for_its_voice_to_load_says_so_until_it_can_be_heard():
    async def scenario():
        async with Harness() as h:
            answers = iter([True])  # the first phrase finds the voice loading, the next one finds it up
            h.pipeline.resources.voice_loading = lambda: next(answers, False)
            unrequested_turn(h)
            async with asyncio.timeout(5):
                while not h.events("output_end"):
                    await asyncio.sleep(0.01)
            return h
    h = run(scenario())
    assert [f["on"] for f in h.events("voice_loading")] == [True, False]
    ons = [i for i, f in enumerate(h.frames) if f.get("event") == "voice_loading"]
    assert ons[0] < ons[1] < min(media_at(h.frames)), "over as its sound goes out"
