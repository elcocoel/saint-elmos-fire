"""A Voice ID recording: only speech counts, and only a usable one becomes a voice signature.

``Recording`` takes the setup's microphone frames. Silero, the listener's own voice activity model, says which of them
are speech; those are kept and counted, so silence never fills a recording and the page's countdown waits with the
person. ``unusable`` then says why a finished recording can't work, before anything is computed from it.

The numbers were measured on 40 readers (LibriSpeech dev-clean) against the gate that uses the signature
(``voice/voice_id_verifier.py``, threshold 0.40):

* under 8 s of speech the reader is refused more and more often: 5 % of the time at 8 s, 28 % at 2 s, 62 % at 1 s;
* speech with half of its frames under the gate's own loudness floor is speech the gate mostly can't hear either;
* 7 % of the samples cut off costs nothing, 17 % has the reader refused four times as often;
* the pieces of one reader scored 0.39 and up with each other in a quiet room (99 of 100); with another reader for a
  third of the time or more, 0.17 and down (95 of 100). A room of talking people 10 dB under the voice or louder can
  pull one reader's under 0.20 as well: those are more voices.
"""

from __future__ import annotations

from typing import Callable

import numpy as np

from voice import voice_id as _vid
from voice.config import CHUNK_SIZE, SAMPLE_RATE, VOICE_ID_VERIFIER_MIN_RMS
from voice.vad import SileroVAD

#: What the countdown asks for, and what is enough (``voice_id.MIN_ENROLL_SECONDS``) when the person stops before it.
ASKED_SECONDS = 15
SPEECH_AT = 0.5  # Silero, unsmoothed
STILL_SPEECH_AT = 0.35
STARTS_AFTER = 3  # chunks of 32 ms: a click or a key is not speech
LEAD_IN = 4
ENDS_AFTER = 8  # the short pauses between words belong to the speech

CLIPPED_AT = 0.99
CLIPPED_MOST = 0.10
HEARD_LEAST = 0.5
PIECE_SECONDS = 3
SAME_VOICE_LEAST = 0.20

TOO_SHORT = "Too short"
TOO_QUIET = "Too quiet"
TOO_LOUD = "Too loud"
MORE_VOICES = "Two voices"


class Recording:
    """The speech of one recording, chunk by chunk."""

    def __init__(self, cap_seconds: float = _vid.MAX_ENROLL_SECONDS, *, vad=None) -> None:
        self._vad = vad or SileroVAD(alpha=1.0)
        self._cap = int(cap_seconds * SAMPLE_RATE)
        self._rest = np.zeros(0, dtype=np.float32)
        self._kept: list[np.ndarray] = []
        self._waiting: list[np.ndarray] = []  # the lead-in, and what may turn out to be speech
        self._loud = 0
        self._quiet = 0
        self.speaking = False

    @property
    def seconds(self) -> float:
        return len(self._kept) * CHUNK_SIZE / SAMPLE_RATE

    def add(self, audio: np.ndarray) -> None:
        audio = np.concatenate([self._rest, np.asarray(audio, dtype=np.float32).reshape(-1)])
        whole = len(audio) // CHUNK_SIZE * CHUNK_SIZE
        self._rest = audio[whole:]
        for start in range(0, whole, CHUNK_SIZE):
            self._chunk(audio[start:start + CHUNK_SIZE])

    def _chunk(self, chunk: np.ndarray) -> None:
        if len(self._kept) * CHUNK_SIZE >= self._cap:
            return
        speech = self._vad.process_chunk(chunk)
        if self.speaking:
            self._kept.append(chunk)
            self._quiet = 0 if speech >= STILL_SPEECH_AT else self._quiet + 1
            if self._quiet >= ENDS_AFTER:
                self.speaking, self._loud = False, 0
            return
        self._waiting = [*self._waiting, chunk][-(LEAD_IN + STARTS_AFTER):]
        self._loud = self._loud + 1 if speech >= SPEECH_AT else 0
        if self._loud >= STARTS_AFTER:
            self._kept += self._waiting
            self._waiting = []
            self.speaking, self._quiet = True, 0

    def speech(self) -> np.ndarray:
        return np.concatenate(self._kept) if self._kept else np.zeros(0, dtype=np.float32)


def unusable(speech: np.ndarray, embed: Callable[[np.ndarray], np.ndarray] | None = None) -> str | None:
    """Why this speech can't become a signature, in the person's words; None when it can."""
    chunks = speech[:len(speech) // CHUNK_SIZE * CHUNK_SIZE].reshape(-1, CHUNK_SIZE)
    loudness = np.sqrt(np.mean(np.square(chunks, dtype=np.float64), axis=1))
    if np.mean(loudness >= VOICE_ID_VERIFIER_MIN_RMS) < HEARD_LEAST:
        return TOO_QUIET
    if np.mean(np.abs(speech) >= CLIPPED_AT) > CLIPPED_MOST:
        return TOO_LOUD
    size = PIECE_SECONDS * SAMPLE_RATE
    embed = embed or _vid.compute_embedding
    pieces = np.stack([embed(speech[at:at + size]).reshape(-1) for at in range(0, len(speech) - size + 1, size)])
    if (pieces @ pieces.T).min() < SAME_VOICE_LEAST:
        return MORE_VOICES
    return None
