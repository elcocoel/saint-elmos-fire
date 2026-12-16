"""Live speech identity: each phrase is logged before render and its frames carry Fire's identity."""

from __future__ import annotations

import logging

from conftest import THROWAWAY, run
from fire_engine.lane import AssistantItemDone, AssistantText, TurnEnded, TurnStarted
from fire_engine.speech_log import (
    Cut,
    SpeechLog,
    artifacts_after,
    canonical_phrases,
    history_turns,
    phrase_hash,
    speech_sequence,
    turn_phrases,
)
from test_pipeline import Harness

TURN = "legacy:claude:x:turn-lifecycle%3Aabc"
TURN_SEQ = 40


def _turn_item(done: bool = False) -> dict:
    body = {"kind": "turn", "state": "completed" if done else "running"}
    return {"itemId": TURN, "revision": 1, "sequence": TURN_SEQ, "body": body, "turnScope": {"kind": "thread"}}


def _page() -> dict:
    return {"items": [_turn_item()], "working": True, "fence": 1}


def _assistant(item_id: str, seq: int, text: str) -> dict:
    return {"itemId": item_id, "revision": 1, "sequence": seq,
            "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": text}]},
            "turnScope": {"kind": "turn", "turnItemId": TURN}}


class Voices:
    def __init__(self, voice):
        self.voice = voice

    def get(self, session_id):
        return self.voice


def _media(frames: list[dict]) -> list[dict]:
    return [f for f in frames if f["event"] in ("media", "media_start", "media_end")]


def _identity(frame: dict) -> tuple:
    return frame.get("speechId"), frame.get("speechSequence"), frame.get("turnId")


async def _speak_turn(h: Harness, items: list[tuple[str, list[str]]], turn: str = TURN) -> None:
    """Feed one turn to the turn speaker: (assistant itemId, its deltas) in order."""
    q = h.pipeline._lane_queue
    q.put_nowait(TurnStarted(THROWAWAY, turn))
    for item_id, deltas in items:
        text = ""
        for delta in deltas:
            text += delta
            q.put_nowait(AssistantText(THROWAWAY, turn, item_id, delta, text))
        q.put_nowait(AssistantItemDone(THROWAWAY, turn, item_id, text))
    q.put_nowait(TurnEnded(THROWAWAY, turn, "completed", "success"))
    await h.pipeline.turn_speaker.idle()


def test_live_phrases_carry_fires_identity_and_are_logged_before_render(tmp_path):
    log = SpeechLog(tmp_path)
    logged_at_speak: list[int] = []

    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = log
            h.session.on_speak = lambda text, voice: logged_at_speak.append(len(log.turn_cuts(THROWAWAY, TURN)))
            await _speak_turn(h, [("a1", ["The rock is mostly granite. ", "It formed very slowly."])])
            return h.frames, h.session.spoken

    frames, spoken = run(scenario())
    assert [text for text, _ in spoken] == ["The rock is mostly granite.", "It formed very slowly."]
    assert [_identity(f) for f in _media(frames)] == [
        (f"{TURN}#0", speech_sequence(TURN_SEQ, 0), TURN),
        (f"{TURN}#1", speech_sequence(TURN_SEQ, 1), TURN),
    ]
    assert logged_at_speak == [1, 2]  # each phrase was in the log before it was rendered
    assert log.turn_cuts(THROWAWAY, TURN) == [
        Cut(TURN, 0, 27, phrase_hash("The rock is mostly granite."), "af_heart"),
        Cut(TURN, 1, 50, phrase_hash("It formed very slowly."), "af_heart"),
    ]


def test_the_list_names_the_same_phrases_the_wire_did(tmp_path):
    # Two assistant messages (a tool call between them) and a sentence long enough for the
    # splitter's word split, streamed in small deltas: what replay derives is what was spoken.
    first = "Let me check:"
    second = " ".join(["the build"] * 60) + " is green. All tests pass. "
    log = SpeechLog(tmp_path)

    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = log
            await _speak_turn(h, [("a1", [first]), ("a2", [second[i:i + 11] for i in range(0, len(second), 11)])])
            return h.frames, h.session.spoken

    frames, spoken = run(scenario())
    history = [_turn_item(done=True), _assistant("a1", 41, first), _assistant("a2", 43, second)]
    turns = history_turns(history)
    listed = artifacts_after(turns, log.cuts(THROWAWAY))
    # The turn settled before the commentary ("Let me check:", phrase 0) was spoken: the wire carries the answer only,
    # the list names every phrase.
    assert [(a.speech_id, a.sequence, a.turn_id) for a in listed][1:] == [_identity(f) for f in _media(frames)]
    assert [p.text for p in turn_phrases(turns[0].text, log.turn_cuts(THROWAWAY, TURN))][1:] == [t for t, _ in spoken]
    assert len(spoken) >= 3
    assert canonical_phrases(turns[0].text)[1:] == [t for t, _ in spoken]  # the text alone gives the same cuts


def test_without_a_speech_log_frames_carry_only_the_generation(tmp_path):
    async def scenario():
        async with Harness(page=_page()) as h:
            await _speak_turn(h, [("a1", ["The rock is mostly granite. ", "It formed very slowly."])])
            return h.frames

    media = _media(run(scenario()))
    assert len(media) == 2
    assert all(set(f) == {"event", "mime", "audio", "index", "generation"} for f in media)


def test_a_turn_the_lane_has_no_item_for_is_spoken_without_identity(tmp_path):
    log = SpeechLog(tmp_path)

    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = log
            await _speak_turn(h, [("a1", ["The rock is mostly granite. ", "It formed very slowly."])], turn="synthetic:1")
            return h.frames

    media = _media(run(scenario()))
    assert len(media) == 2 and all(_identity(f) == (None, None, None) for f in media)
    assert log.cuts(THROWAWAY) == {}
    assert not (tmp_path / "speech").exists()


def test_a_stopped_phrase_is_logged_and_withheld_as_recoverable(tmp_path, caplog):
    log = SpeechLog(tmp_path)

    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = log
            q = h.pipeline._lane_queue
            q.put_nowait(TurnStarted(THROWAWAY, TURN))
            await h.pipeline.turn_speaker.idle()
            await h.pipeline.stop_speech("operator")  # Stop ends the sound, never the speech
            q.put_nowait(AssistantText(THROWAWAY, TURN, "a1", "The build file exists. The whole build passed.", "The build file exists. The whole build passed."))
            q.put_nowait(TurnEnded(THROWAWAY, TURN, "completed", "success"))
            await h.pipeline.turn_speaker.idle()
            return h.frames, h.session.spoken

    with caplog.at_level(logging.INFO, logger="fire_engine.voice_pipeline"):
        frames, spoken = run(scenario())
    assert spoken == [] and _media(frames) == []
    assert [c.index for c in log.turn_cuts(THROWAWAY, TURN)] == [0, 1]
    withheld = [r.getMessage() for r in caplog.records if "voice speech withheld" in r.getMessage()]
    assert len(withheld) == 2
    assert all("reason=cancelled recoverable=true" in line for line in withheld)
    assert f"speech={TURN}#0" in withheld[0]


def test_the_voice_a_phrase_was_spoken_in_is_logged(tmp_path):
    log = SpeechLog(tmp_path)

    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = log
            h.pipeline.chat_voices = Voices("am_eric")
            await _speak_turn(h, [("a1", ["The rock is mostly granite. ", "It formed very slowly."])])
            return h.session.voices

    assert run(scenario()) == ["am_eric", "am_eric"]
    assert {c.voice for c in log.turn_cuts(THROWAWAY, TURN)} == {"am_eric"}


def test_chunked_media_carries_the_identity_on_start_and_end(tmp_path):
    async def scenario():
        async with Harness(page=_page()) as h:
            await h.pipeline._send_media_bytes(mime="audio/ogg; codecs=opus", audio_bytes=b"x" * 700_000,
                                               generation=1, speech_id=f"{TURN}#3", speech_sequence=4000003,
                                               turn_id=TURN)
            return h.frames

    frames = run(scenario())
    start = next(f for f in frames if f["event"] == "media_start")
    end = next(f for f in frames if f["event"] == "media_end")
    assert _identity(start) == _identity(end) == (f"{TURN}#3", 4000003, TURN)
    assert all("speechId" not in f for f in frames if f["event"] == "media_chunk")


def test_a_turn_another_door_logged_differently_loses_its_names(tmp_path):
    log = SpeechLog(tmp_path)
    log.record(THROWAWAY, Cut(TURN, 0, 37, phrase_hash("The rock is mostly granite. It formed"), "af_heart"))

    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = log
            await _speak_turn(h, [("a1", ["The rock is mostly granite. ", "It formed very slowly. ", "Yes, that is all of it."])])
            return h.frames

    media = _media(run(scenario()))
    assert len(media) == 3 and all(_identity(f) == (None, None, None) for f in media)
    assert [c.index for c in log.turn_cuts(THROWAWAY, TURN)] == [0]  # the other door's line stands
