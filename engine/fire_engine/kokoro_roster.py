"""The Kokoro voices Fire ships: ``voice.speaker``'s pool, less five English ones.

``voice.speaker`` is a verbatim lift of Fire and keeps every voice; every place that offers, accepts, assigns or renders
a Kokoro voice on our side reads ``SHIPPED`` instead of ``VOICE_POOL``.

A chat or default still set to one of the five speaks the default voice from its next phrase, with no error; its
setting's file is left as it is.
"""

from __future__ import annotations

from voice.speaker import DEFAULT_VOICE_ID, VOICE_POOL

#: Out of the roster: Aoede, Kore, Adam, Puck, George.
EXCLUDED = frozenset({"af_aoede", "af_kore", "am_adam", "am_puck", "bm_george"})

#: The voices this install offers and speaks, in the pool's order.
SHIPPED: dict[str, str] = {voice_id: label for voice_id, label in VOICE_POOL.items() if voice_id not in EXCLUDED}


def resolve(voice_id: str | None) -> str | None:
    """One of the five: Fire's default. Anything else as it is (an unknown id keeps Fire's own fallback rule)."""
    return DEFAULT_VOICE_ID if voice_id in EXCLUDED else voice_id
