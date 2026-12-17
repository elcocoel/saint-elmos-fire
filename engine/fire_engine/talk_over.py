"""One log line for a possible talk-over the engine never confirmed: the reply played on, and nothing said why.

The page ducks a reply on a sustained sound and stops it when the detector says ``speech_start``. When that word never
comes, the page says so here (``talk_over`` frames), and the line holds what decides it: how the reply started, what the
detector was doing when the reply took the floor and when the sound came, and how loud and long the sound was. No words.

Three frames, each sent once per event and never per audio frame: ``floor`` (a reply took the floor), ``sound`` (a
possible talk-over began) and ``unconfirmed`` (it ended without the detector's word). They come in order with the mic's
frames on the one socket, so the detector's state read at each is its state then. A log line only: nothing here waits,
answers or touches the voice, and a frame that can't be read is dropped.
"""

from __future__ import annotations

import logging
import math

logger = logging.getLogger(__name__)

STARTED = ("live", "play", "resume")
ENDED = ("no-answer", "mic-off", "reply-over")


def _number(value) -> float | None:
    ok = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    return float(value) if ok else None


def _said(value, unit: str, digits: int) -> str:
    number = _number(value)
    return "unknown" if number is None else f"{number:.{digits}f}{unit}"


def _one_of(value, known: tuple[str, ...]) -> str:
    return value if isinstance(value, str) and value in known else "unknown"


def speaking_mode(pipeline) -> str:
    if pipeline._dispatch_on_flush:
        return "push-to-talk"
    return "dictation" if pipeline._dispatch_manual else "open"


def note(pipeline, payload: dict) -> None:
    try:
        at = payload.get("at")
        if at == "floor":
            pipeline._detector_at_floor = pipeline.detector.state.value
        elif at == "sound":
            pipeline._detector_at_sound = pipeline.detector.state.value
        elif at == "unconfirmed":
            logger.info(
                "voice talk-over not confirmed: chat=%s started=%s mode=%s reply=%s detector_at_floor=%s "
                "detector_at_sound=%s level=%s length=%s ended=%s",
                pipeline.conversation_id, _one_of(payload.get("started"), STARTED), speaking_mode(pipeline),
                _said(payload.get("reply_s"), "s", 1), getattr(pipeline, "_detector_at_floor", "unknown"),
                getattr(pipeline, "_detector_at_sound", "unknown"), _said(payload.get("level_db"), "dBFS", 1),
                _said(payload.get("length_s"), "s", 2), _one_of(payload.get("ended"), ENDED),
            )
    except Exception:  # noqa: BLE001 - a log line may never reach the voice
        logger.debug("voice talk-over note dropped", exc_info=True)
