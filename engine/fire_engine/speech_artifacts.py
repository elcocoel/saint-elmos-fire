# Lifted from: Saint Elmo Systems
# Mode: verbatim-partial
# Modifications: 1. only SpeechArtifact and live_speech_id are kept, byte-identical;
#   2. new module docstring and the imports those lines need. Fire's durable-pool reader
#   (read_session_speech, read_speech_payload) is not lifted: fire stores no audio, and its
#   reader works each phrase out again from the chat's Orca history (fire_engine/speech_log.py).
"""The speech a turn spoke, as Fire names it: one artifact per phrase.

Fire's shape for one listed speech segment (``SpeechArtifact``) and the id it gives
speech that has no durable identity (``live_speech_id``), lifted verbatim. In
fire the identity comes from Orca's history instead of Fire's session-event
log; see ``fire_engine.speech_log``.
"""

from __future__ import annotations

import hashlib
from typing import NamedTuple


class SpeechArtifact(NamedTuple):
    """One committed speech segment, as the authority recorded it."""

    speech_id: str
    """The durable ``event_id``. THE dedupe identity, end to end."""

    turn_id: str
    sequence: int
    """The authority's own order. THE cursor."""

    mime: str
    byte_length: int


def live_speech_id(audio_bytes: bytes) -> str:
    """The id live playback uses when a turn could not be made durable.

    An ephemeral socket has no canonical session to commit against, so there is
    no ``event_id`` to name. Content addressing keeps dedupe exact anyway: a
    later durable commit of the same bytes is a different id, but there is no
    durable copy to recover in that case, so the two can never both be admitted.
    """
    return "live:sha256:" + hashlib.sha256(audio_bytes).hexdigest()
