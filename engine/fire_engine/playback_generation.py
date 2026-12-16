# Lifted from: Saint Elmo Systems
# Mode: verbatim-partial
# Modifications: 1. only the _VOICE_TTS_GENERATION contextvar with its comment and the
#   playback-generation block through _sequence_fault are kept, byte-identical;
#   2. new module docstring and the imports/logger those lines need.
"""Playback generation watermark: stop speech for one turn, leave the work running.

Free functions lifted verbatim from Fire's voice server. A generation is opened per
spoken turn; ``_cancel_tts`` moves the high-water mark; ``_tts_cancelled`` answers
whether a generation is at or below it. Nothing ever clears the mark.
"""

from __future__ import annotations

import contextvars
import logging

logger = logging.getLogger(__name__)

# THE playback generation this voice turn speaks under. Per-turn for exactly the
# reason the acceptance above is: cancellation belongs to ONE turn. It used to
# live in a connection-global ``asyncio.Event`` that every turn cleared on the
# way in, so a newer turn's start REVIVED an older cancelled turn (whose render
# may still have been parked on ``resources.mlx_lock``) and that older turn then
# spoke straight through the operator's Stop. Read by ``_think_and_speak``,
# ``_send_tts`` and ``_send_media_bytes`` so all three gates ask about the SAME
# turn instead of about whatever the flag happened to say.
_VOICE_TTS_GENERATION: contextvars.ContextVar["int | None"] = contextvars.ContextVar(
    "voice_tts_generation",
    default=None,
)


# ── playback generations ─────────────────────────────────────────────────────
# Free functions rather than methods, for the same reason ``_sequence_fault`` is
# one: the cancellation rule is a small pure fact about two integers, and every
# voice-pipeline stand-in in the suite gets it without inheriting anything. The
# ``getattr`` defaults let a partially-constructed pipeline answer honestly
# instead of raising.
def _begin_tts_generation(pipeline) -> int:
    """Open a new playback generation and return it.

    Called once where a turn's rendering begins. It deliberately CLEARS NOTHING:
    a generation that was stopped stays stopped forever, which is what keeps a
    late render from a cancelled turn from speaking over the turn that replaced
    it.
    """
    generation = getattr(pipeline, "_tts_generation", 0) + 1
    pipeline._tts_generation = generation
    return generation


#: The issuing lanes a playback stop can name. ``operator`` is a person pressing
#: Stop; ``barge`` is the client's own detector hearing speech over playback;
#: ``interrupt`` is the engine-side rail. ``unspecified`` is what a caller that
#: predates the ``source`` field gets — deliberately NOT ``barge``, because
#: guessing would re-create the very ambiguity this field exists to end.
#:
#: ``detach`` remains ACCEPTED so an older client's frame is still classified
#: honestly, but nothing in this engine issues it any more: a socket closing is
#: not a playback command (see :func:`_detach_transport`). A ``detach`` count
#: above zero now means a client is still calling a teardown a stop.
VOICE_STOP_SOURCE_UNSPECIFIED = "unspecified"
VOICE_STOP_SOURCES = frozenset(
    {"operator", "barge", "interrupt", "detach", VOICE_STOP_SOURCE_UNSPECIFIED}
)


def _voice_stop_source(raw: object) -> str:
    """Classify a stop frame's declared source, without inventing one.

    An absent or unrecognised value is ``unspecified``. A count of
    ``unspecified`` is therefore an honest count of callers that have not been
    taught the field yet, never a silent vote for one lane over the other.
    """
    if isinstance(raw, str):
        candidate = raw.strip().lower()
        if candidate in VOICE_STOP_SOURCES:
            return candidate
    return VOICE_STOP_SOURCE_UNSPECIFIED


def _cancel_tts(pipeline, source: str) -> int:
    """Stop the generation that is speaking now, and only that one.

    ``source`` is the issuing lane (see :data:`VOICE_STOP_SOURCES`). The engine
    used to receive a person's Stop and the client's automatic barge-in as the
    SAME frame, so this log line is the only place the two can be told apart.

    ``repeat=true`` marks a stop for a generation that was ALREADY stopped. That
    is the measurable signature of a duplicate: a burst of five stops one second
    apart is four repeats if it is one gesture amplified, and five distinct
    generations if it is genuinely five events.
    """
    generation = getattr(pipeline, "_tts_generation", 0)
    if generation <= TTS_GENERATION_NONE:
        # Nothing has ever spoken on this connection, so there is nothing to
        # stop. Recording a watermark here is what bricked a connection: the
        # cancelled mark equalled the live generation forever and every later
        # reply was suppressed before it could be rendered.
        logger.info(
            "voice tts cancel generation=0 source=%s nothing_to_cancel=true", source
        )
        return TTS_GENERATION_NONE
    repeat = generation <= getattr(pipeline, "_tts_cancelled_generation", -1)
    if not repeat:
        pipeline._tts_cancelled_generation = generation
    logger.info(
        "voice tts cancel generation=%d source=%s repeat=%s",
        generation,
        source,
        "true" if repeat else "false",
    )
    return generation


#: Generations are 1-based. ``0`` means no turn has ever opened one on this
#: pipeline, so there is nothing for a stop to be about.
TTS_GENERATION_NONE = 0


def _resolve_tts_generation(pipeline, generation: int | None = None) -> int:
    """Which generation is a caller asking about?

    Explicit argument first; then the per-turn contextvar; then the generation
    the pipeline last opened. That last hop matters: ``_publish`` forwards
    reasoner-produced audio from the canonical executor's task, where the
    contextvar is unset, and guessing "whatever is current" there is what let a
    single stop mute a connection permanently.
    """
    if generation is not None:
        return generation
    from_turn = _VOICE_TTS_GENERATION.get()
    if from_turn is not None:
        return from_turn
    return getattr(pipeline, "_active_tts_generation", TTS_GENERATION_NONE)


def _tts_cancelled(pipeline, generation: int | None = None) -> bool:
    """Has ``generation`` been stopped?

    An unopened or unresolvable generation is NEVER cancelled. Silence is the
    failure being repaired here, so the honest default is audible: a stop may
    end the turn it named and nothing else.
    """
    current = _resolve_tts_generation(pipeline, generation)
    if current <= TTS_GENERATION_NONE:
        return False
    return current <= getattr(pipeline, "_tts_cancelled_generation", -1)


def _detach_transport(pipeline) -> int:
    """The socket carrying this pipeline is gone. That is NOT a stop.

    ``shutdown`` used to call ``_cancel_tts(pipeline, "detach")`` here, which
    wrote the playback watermark permanently. A turn still reasoning at that
    moment then finished into durable text and was refused its own audio, so the
    door re-rendered the TEXT from the durable log on the next socket while the
    speech was silenced forever.

    Transport ownership and generation ownership are now separate facts. A dead
    socket cannot receive — ``_send_json`` already answers False for one — so
    nothing has to be cancelled to stop the bytes. The generation stays live, its
    speech is still synthesized and still COMMITTED to the durable authority, and
    the next socket recovers it by cursor. Detach loses its power because the
    speech survives it, not because a call was deleted.
    """
    pipeline._transport_detached = True
    generation = getattr(pipeline, "_tts_generation", TTS_GENERATION_NONE)
    logger.info(
        "voice transport detached generation=%d cancelled=false", generation
    )
    return generation


def _transport_detached(pipeline) -> bool:
    """Is this pipeline's socket gone?

    Read where speech would be TRANSMITTED, never where it is rendered or
    committed. That asymmetry is the whole repair.
    """
    return bool(getattr(pipeline, "_transport_detached", False))


def _sequence_fault(
    seq: object, last: int | None, armed: bool,
) -> tuple[bool, int | None, bool]:
    """Pure frame-sequence continuity check (V2.2).

    Audio frames carry a monotonic ``sequence`` (native MicBus). This detects a
    gap (a dropped frame) or a regression/duplicate (reorder) — OBSERVATION only,
    never a drop. Returns ``(emit_fault, new_last, new_armed)``:

    - a contiguous frame (``seq == last + 1``) advances and RE-ARMS, so the next
      burst of loss faults again;
    - a discontinuity faults at most ONCE per burst (``armed`` gates it), then
      disarms until continuity is restored;
    - a non-int / absent sequence is ignored (older clients don't number frames).
    """
    if not isinstance(seq, int) or isinstance(seq, bool):
        return (False, last, armed)
    if last is None:
        return (False, seq, armed)
    if seq == last + 1:
        return (False, seq, True)
    # gap (seq > last+1) or regression/duplicate (seq <= last)
    return (armed, max(last, seq), False)
