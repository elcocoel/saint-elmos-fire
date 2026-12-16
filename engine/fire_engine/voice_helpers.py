# Lifted from: Saint Elmo Systems
# Mode: verbatim-partial
# Modifications: 1. only these parts are kept, byte-identical: EXIT_PHRASES,
#   _consent_voice_choice and its comment, the media size limits,
#   _clean_transcript, VOICE_DEDUP_WINDOW_S, _normalize_for_dedup,
#   _is_near_duplicate_utterance, _dispatch_suppressed, _encode_audio,
#   _json_text, _json_payload_size, _decode_float32_audio;
#   2. new module docstring and the imports those lines need.
"""Small pure voice helpers lifted verbatim from Fire's voice server."""

from __future__ import annotations

import base64
import difflib
import json
import re

import numpy as np

EXIT_PHRASES = {"stop jarvis", "jarvis stop", "esci jarvis"}

# Parked consent is authority, so intent is an exact allowlist rather than a
# keyword search inside arbitrary prose. Questions, uncertainty, and mixed
# polarity remain parked and ask for an explicit answer.
def _consent_voice_choice(text: str) -> str | None:
    from voice.approval_language import consent_voice_choice

    return consent_voice_choice(text)


VOICE_MEDIA_INLINE_LIMIT_BYTES = 512 * 1024
VOICE_MEDIA_CHUNK_BYTES = 256 * 1024


def _clean_transcript(text: str) -> str:
    """Collapse consecutive repeated words; normalize whitespace; reattach
    punctuation. NEVER strips a token outright — disfluencies stay verbatim."""
    text = re.sub(r"\b(\w+)(\s+\1)+\b", r"\1", text, flags=re.IGNORECASE)
    text = re.sub(r"\s{2,}", " ", text).strip()
    text = re.sub(r"\s+([.,!?])", r"\1", text)
    return text


# Voice double-dispatch guard. A single spoken utterance can reach the finalize
# chokepoint twice (VAD splitting it into two RESPOND segments, or the mic
# re-transcribing Velma's own TTS through imperfect AEC). The two transcripts
# differ by a word, so a plain equality check misses them — compare normalized.
VOICE_DEDUP_WINDOW_S = 2.5


def _normalize_for_dedup(text: str) -> str:
    return re.sub(r"[^a-z0-9 ]", "", text.lower()).strip()


def _is_near_duplicate_utterance(a: str, b: str) -> bool:
    """True when two finalized transcripts are the same utterance dispatched
    twice. Near-duplicate, not exact: STT yields 'the permission' vs
    'permission' for one breath. Empty/one-word inputs never match (the
    single-word filter already drops those)."""
    na, nb = _normalize_for_dedup(a), _normalize_for_dedup(b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    return difflib.SequenceMatcher(None, na, nb).ratio() >= 0.85


def _dispatch_suppressed(
    *,
    text: str,
    segment_id: int | None,
    last_text: str | None,
    last_segment_id: int | None,
    last_time: float,
    now: float,
    window_s: float,
) -> bool:
    """Pure decision: is this finalized utterance a re-dispatch of the last one?

    Two signals, primary + fallback (V2.1):

    - **Structural (primary):** the SAME VAD segment id dispatched twice is always
      a duplicate — a single utterance re-emitted — regardless of how far apart in
      wall-clock. This is the identity-keyed suppression the wall-clock window
      cannot express (a boundary split arriving after the window used to dispatch
      twice).
    - **Behavioural (fallback):** near-duplicate text inside a short window — the
      AEC self-echo defense (re-transcribing our own TTS). Retained so a NEW
      segment id carrying near-identical text within the echo window is still
      suppressed; it is the sole guard when no segment id is available.

    A genuine repeat — a new segment id, and the same text only AFTER the window —
    dispatches. People repeat themselves; that must stay legal.

    NOTE: `segment_count` increments per transcribed fragment, so today two real
    consecutive dispatches rarely share an id — the behavioural guard remains
    load-bearing. The structural guard is the correct primary once a
    stable-across-split utterance id exists (a detector-level follow-up).
    """
    if last_text is None:
        return False
    if segment_id is not None and last_segment_id is not None and segment_id == last_segment_id:
        return True
    return now - last_time < window_s and _is_near_duplicate_utterance(text, last_text)


def _encode_audio(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _json_text(payload: dict) -> str:
    return json.dumps(payload, separators=(",", ":"))


def _json_payload_size(payload: dict) -> int:
    return len(_json_text(payload).encode("utf-8"))


def _decode_float32_audio(data: str) -> np.ndarray | None:
    try:
        audio_bytes = base64.b64decode(data.encode("ascii"))
        if len(audio_bytes) % 4 != 0:
            return None
        return np.frombuffer(audio_bytes, dtype=np.float32)
    except Exception:
        return None


