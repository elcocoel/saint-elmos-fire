"""Server frames against Fire's voice wire contract.

The required-field table is the original ``VoiceServerFrame``'s, which the lifted page still decodes.
"""

from __future__ import annotations

from conftest import THROWAWAY, run
from fire_engine.lane import AssistantItemDone, AssistantText, TurnEnded, TurnStarted
from test_pipeline import Harness, _approval_page

REQUIRED = {
    "state": ["event", "state"],
    "speech_start": ["event"],
    "speech_end": ["event"],
    "pipeline_fault": ["event", "stage"],
    "voice_id": ["event", "enrolled", "active", "encoder", "enrolling"],
    "metrics": ["event", "metrics"],
    "text": ["event", "role", "text"],
    "transcript": ["event", "text"],
    "stop": ["event"],
    "hermes": ["event", "data"],
    "progress": ["event", "kind", "text"],
    "media": ["event", "mime", "audio"],
    "media_start": ["event", "id", "mime", "bytes", "chunks"],
    "media_chunk": ["event", "id", "index", "audio"],
    "media_end": ["event", "id", "mime", "bytes", "chunks"],
    "dispatch_state": ["event", "mode"],
}
#: Frames Fire's engine sends that the generated contract decodes as UnknownFrame.
#: `utterance` (voice-input fix): what became of an utterance the page drew; the page's wire adapter
#: (useSwitchBoardVM modification 20) takes it before the session decodes, as `attachments_consumed`.
FIRE_EXTRA_FRAMES = {"flush_complete", "output_end", "credential_rejected", "turn_settled", "utterance"}


def valid(frame) -> bool:
    if not isinstance(frame, dict) or not isinstance(frame.get("event"), str):
        return False
    required = REQUIRED.get(frame["event"])
    return required is None or all(key in frame for key in required)


def test_every_frame_of_a_session_is_a_fire_frame():
    async def scenario():
        frames = []
        async with Harness() as h:
            p = h.pipeline
            for payload in (
                {"event": "dispatch", "mode": "auto"},
                {"event": "start"},
                {"event": "credential", "token": "x"},
                {"event": "media", "audio": "AAAAAAAAAAA=", "sequence": 1},  # not float32-sized: decode fault
                {"event": "media", "audio": "AAAAAA==", "sequence": 3},       # sequence gap fault
                {"event": "flush", "id": "f1"},
                {"event": "stop"},
                {"event": "interrupt"},
            ):
                await p.handle_message(payload)
            await h.say("what is the moon made of")
            for event in (
                TurnStarted(THROWAWAY, "turn-1"),
                AssistantText(THROWAWAY, "turn-1", "a1", "Rock. ", "Rock. "),
                AssistantText(THROWAWAY, "turn-1", "a1", "Mostly.", "Rock. Mostly."),
                AssistantItemDone(THROWAWAY, "turn-1", "a1", "Rock. Mostly."),
                TurnEnded(THROWAWAY, "turn-1", "completed", "success"),
            ):
                p._lane_queue.put_nowait(event)
            await p.turn_speaker.idle()
            await p._send_media_bytes(mime="audio/ogg; codecs=opus", audio_bytes=b"x" * 700_000, generation=1)
            await p.stop_speech("operator")
            frames.extend(h.frames)
        async with Harness(page=_approval_page()) as h:
            await h.say("yes please")
            frames.extend(h.frames)
        async with Harness(page={"items": [], "working": True, "fence": 1}) as h:
            await h.say("and also the tests")
            frames.extend(h.frames)
        return frames

    frames = run(scenario())
    events = {f["event"] for f in frames}
    assert {"state", "voice_id", "dispatch_state", "pipeline_fault", "text", "hermes", "media",
            "media_start", "media_chunk", "media_end", "stop", "flush_complete", "output_end",
            "credential_rejected"} <= events
    unknown = events - set(REQUIRED) - FIRE_EXTRA_FRAMES
    assert not unknown, unknown
    bad = [f for f in frames if not valid(f)]
    assert not bad, bad[:3]
    media = [f for f in frames if f["event"] in ("media", "media_start", "media_end")]
    assert all(isinstance(f.get("generation"), int) and f["generation"] >= 1 for f in media)
