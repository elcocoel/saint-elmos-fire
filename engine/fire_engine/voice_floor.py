"""The user's floor: Fire never speaks over the person.

The chat in view can start a turn the user didn't trigger (a coordinator answering a worker), and the turn speaker
used to speak it at once, over the user's voice. Those replies **are** spoken (the user follows the conversation by
ear), but **never while the user is speaking**. A reply that becomes ready while the user talks waits, and plays once the
user's utterance has ended.

Fire has no rule for this. Its speech only ever answered the person's own turn, so a reply could not become ready
while they spoke. Here any turn of the chat in view is spoken (``turn_speaker.py``: "posture, not transport"), so
an unrequested reply can. Once its audio played, the page held the floor and sent its mic frames to barge
analysis instead of the engine's VAD. The engine had already said ``speech_start`` for that utterance, so the
barge candidate never confirmed, and the reply played (ducked) over the person.

The rule, at the one place speech crosses to the page (``MiniVoicePipeline._send_tts``, before each phrase's
media): a phrase is rendered as soon as it is ready, as before, and **its audio is not sent while the user has
the floor**. Then it goes, and the phrases behind it follow in order (the turn speaker's one speech task).

A replayed or resumed phrase is sounded by the page alone, so the page asks first
(``GET /api/sessions/{id}/speech-floor``, ``speech_replay.py``) and gets this same wait.

The user has the floor while any of these holds:
* the utterance's last words are being transcribed (``_finalize_and_send``'s wait), whatever the frames do;
* the mic is open and streaming (a frame within :data:`FRAMES_STALE_S`), and either the detector is not quiet
  (an onset, speech, or the end-of-turn wait: SmartTurn and the semantic wait) or a Push-to-Talk hold is open
  (frames arrive only while the person holds; released by its ``flush`` or ``discard``).

A mic that stops sending (muted, detached, another door's lease) can't hold a reply: the detector's word is stale
once frames stop. What is unchanged: text frames still go at once (text and voice ASAP), and speech already
playing is barged exactly as before. A stop (Stop, barge, interrupt, a chat switch) cancels the generation; a held
phrase then leaves the wait and is withheld like any stopped phrase (``_send_tts``).
"""

from __future__ import annotations

import asyncio
import logging
import time

from fire_engine.playback_generation import _transport_detached, _tts_cancelled
from voice.pipeline import SpeechState

logger = logging.getLogger(__name__)

#: Mic frames arrive every 32 ms while the mic streams (512 samples at 16 kHz). This long without one, the
#: detector's state is a reading of the past, not the person.
FRAMES_STALE_S = 1.0
#: How often a held phrase asks again.
POLL_S = 0.02


def user_has_the_floor(pipeline, now: float | None = None) -> bool:
    """Is the person speaking (or still being heard) on this voice socket right now?"""
    if pipeline.enrolment_only:
        return False
    if getattr(pipeline, "_finalizing", 0):
        return True  # the utterance has ended; its words are still being transcribed
    detector = pipeline.detector
    if not detector.is_listening:
        return False
    heard_at = getattr(pipeline, "_heard_at", None)
    now = time.monotonic() if now is None else now
    if heard_at is None or now - heard_at > FRAMES_STALE_S:
        return False
    if detector.state is not SpeechState.QUIET:
        return True
    # Push to Talk: the page routes the mic only while the person holds, so fresh frames ARE a hold, words or not
    # (a reply started over a held message). Its flush or discard ends it (``_heard_at`` cleared).
    return bool(pipeline._dispatch_on_flush)


async def wait_for_the_floor(pipeline, generation: int) -> float:
    """Hold until the user's utterance has ended or this generation is stopped; the seconds held."""
    if not user_has_the_floor(pipeline):
        return 0.0
    started = time.monotonic()
    logger.info("voice speech held generation=%d: the user is speaking", generation)
    while (user_has_the_floor(pipeline) and not _tts_cancelled(pipeline, generation)
           and not _transport_detached(pipeline)):
        await asyncio.sleep(POLL_S)
    held = time.monotonic() - started
    logger.info("voice speech released generation=%d after %.2fs held", generation, held)
    return held
