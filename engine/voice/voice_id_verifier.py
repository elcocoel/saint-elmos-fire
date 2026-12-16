# Lifted from: Saint Elmo Systems
# Mode: verbatim-partial
# Modifications: 1. deletions only: the docstring's last paragraph, on an earlier product's identity provider.
"""ECAPA speaker verification as a speech-onset gate — the `faithful_pvad` candidate.

WHY THIS EXISTS
---------------
The candidate previously used FireRed pVAD's `sigmoid_out` as its identity
signal. Measured against real held-out multi-speaker audio through the exact
production path (genuine upstream `pvad.onnx`, genuine upstream ECAPA
checkpoint, upstream's own unit-norm embedding and [-1,1] float contract), that
score carries almost no speaker information:

    12-way speaker identification via pVAD score .... 33% (chance 8%)
    12-way speaker identification via ECAPA cosine .. 100%
    pVAD, target embedding ......................... 0.664 mean
    pVAD, a RANDOM unit vector ..................... 0.665 mean
    pVAD, zero embedding (no conditioning) ......... 0.677 mean

A random 192-dim unit vector scores the same as the talker's own enrolment.
The model responds to the *presence* of an embedding, not to *whose* it is, so
no threshold, smoothing window or evidence ratio can recover identity from it.

The ECAPA encoder Fire already runs at enrolment does separate these speakers,
so this gate asks the identity question directly: cosine similarity between the
stored enrolment vector and an embedding of the speech now being heard.

DERIVED OPERATING POINT (not tuned by feel)
-------------------------------------------
Swept on 12 LibriSpeech dev-clean speakers and validated on 7 speakers that
took no part in choosing the values (`window=1.5s, threshold=0.40`):

    20s of external-only speech admitted ... 0/12 derivation, 0/7 held-out
    operator turn never admitted ........... 2/24 derivation, 0/14 held-out
    median time-to-admit ................... 1.00s
    operator over external speech .......... 92% (+12dB) 92% (+6dB) 92% (0dB)

Encoder cost is ~11ms per 1.5s window, run at most every 0.5s of voiced audio.

SEMANTICS
---------
Identity and endpointing stay separate (they are different questions). This
object answers only "is the enrolled operator the one talking", and it does so
on the same duck-typed gate interface `SpeechDetector` already uses for the
incumbent, so the candidate inherits the incumbent's turn-state machine
unchanged: the verdict holds the QUIET→STARTING transition and the speculative
buffer promotion, and Silero + SmartTurn continue to own continuation and
release. A verdict is decided per speech episode and re-armed by silence — it
is never updated from a transcript, because a transcript proves what was said,
never who said it.
"""

from __future__ import annotations

import logging
import time
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Callable, Optional

import numpy as np

from voice.config import (
    SAMPLE_RATE,
    VOICE_ID_VERIFIER_FIRST_CHECK_S,
    VOICE_ID_VERIFIER_MIN_RMS,
    VOICE_ID_VERIFIER_RELEASE_S,
    VOICE_ID_VERIFIER_STRIDE_S,
    VOICE_ID_VERIFIER_THRESHOLD,
    VOICE_ID_VERIFIER_WINDOW_S,
)

logger = logging.getLogger(__name__)

# One shared worker for every voice session on this process. `process_chunk`
# runs on the asyncio event loop that also serves audio, transcripts and TTS;
# the encoder is a ~33ms blocking CPU-torch call under live load, so running it
# inline stalls every other socket for that long. It is submitted here instead
# and the verdict is applied when it lands (~one encoder latency later, which
# is negligible against the 1.0s of speech the first check needs anyway).
#
# A single worker is deliberate: the SpeechBrain encoder is a process-global
# singleton, so extra threads would contend rather than parallelise, and
# single-flight keeps verdicts strictly ordered.
_VERIFY_POOL = ThreadPoolExecutor(max_workers=1, thread_name_prefix="voice-id-verify")


class EcapaOnsetVerifier:
    """Speaker-verified onset gate backed by ECAPA cosine similarity.

    Implements the speaker-gate interface `SpeechDetector` expects:
    ``process_chunk(chunk) -> bool``, ``reset()`` and ``telemetry() -> dict``.
    """

    def __init__(
        self,
        speaker_embedding: np.ndarray,
        *,
        encoder: Optional[Callable[[np.ndarray], np.ndarray]] = None,
        threshold: float = VOICE_ID_VERIFIER_THRESHOLD,
        window_s: float = VOICE_ID_VERIFIER_WINDOW_S,
        first_check_s: float = VOICE_ID_VERIFIER_FIRST_CHECK_S,
        stride_s: float = VOICE_ID_VERIFIER_STRIDE_S,
        release_s: float = VOICE_ID_VERIFIER_RELEASE_S,
        min_rms: float = VOICE_ID_VERIFIER_MIN_RMS,
    ) -> None:
        from voice import voice_id

        self._reference = voice_id.normalize_embedding(speaker_embedding).reshape(-1)
        # Injectable so tests exercise the real decision logic without loading
        # CPU torch; the live path uses the same encoder that enrolled.
        self._encoder = encoder
        self._threshold = float(threshold)
        self._window = int(window_s * SAMPLE_RATE)
        self._first_check = int(first_check_s * SAMPLE_RATE)
        self._stride = int(stride_s * SAMPLE_RATE)
        self._release = int(release_s * SAMPLE_RATE)
        self._min_rms = float(min_rms)

        self._buffer = np.zeros(0, dtype=np.float32)
        self._voiced_samples = 0
        self._quiet_samples = 0
        self._samples_since_check = 0
        self._checks = 0
        self._accepted = False
        # None means "no reading in this speech episode" — a distinct state
        # from a reading of 0.0, and doors must render it differently.
        self._similarity: float | None = None
        self._peak_similarity: float | None = None
        self._last_transition = "initialized"
        self._last_check_ms = 0.0
        self._encoder_error: str | None = None
        # An in-flight check belongs to a generation; a reset or a re-arm bumps
        # the generation so a verdict computed for speech that is already over
        # can never be applied to the next speaker.
        self._pending: Future | None = None
        self._generation = 0

        logger.info(
            "Voice ID verifier ready (ECAPA cosine, threshold=%.2f, window=%.1fs, "
            "first check=%.1fs, stride=%.1fs)",
            self._threshold, window_s, first_check_s, stride_s,
        )

    # ------------------------------------------------------------------ api
    def process_chunk(self, chunk: np.ndarray) -> bool:
        """Fold one capture chunk in and return the current identity verdict."""
        self._collect_pending()
        audio = np.asarray(chunk, dtype=np.float32).reshape(-1)
        if not len(audio):
            return self._accepted

        if _rms(audio) >= self._min_rms:
            # Only voiced audio enters the decision window. Letting the room's
            # silence fill it is not neutral: measured on held-out speakers, a
            # 1.5s window holding 1.0s of silence dropped the enrolled speaker
            # below threshold 70% of the time while doing nothing to keep
            # impostors out (false accepts stayed at 0% either way). Padding
            # the identity question with silence only refuses the operator.
            self._buffer = np.concatenate([self._buffer, audio])[-self._window :]
            self._voiced_samples += len(audio)
            self._quiet_samples = 0
            self._samples_since_check += len(audio)
        else:
            self._quiet_samples += len(audio)
            # Sustained silence closes the episode: the next speaker must earn
            # admission again, so one admitted turn never franchises the room.
            if self._quiet_samples >= self._release:
                self._rearm()
                return self._accepted

        if self._voiced_samples < self._first_check:
            return self._accepted
        if self._checks and self._samples_since_check < self._stride:
            return self._accepted

        self._submit_check()
        return self._accepted

    def wait_for_pending(self, timeout: float = 10.0) -> bool:
        """Block until any in-flight check has been applied.

        Only for callers that need a settled verdict for the audio they just
        pushed — offline replay and tests. The live audio path never waits.
        """
        pending = self._pending
        if pending is None:
            return False
        try:
            pending.result(timeout=timeout)
        except Exception:
            pass
        self._collect_pending()
        return True

    def reset(self) -> None:
        self._buffer = np.zeros(0, dtype=np.float32)
        self._voiced_samples = 0
        self._quiet_samples = 0
        self._samples_since_check = 0
        self._checks = 0
        self._accepted = False
        self._similarity = None
        self._peak_similarity = None
        self._last_transition = "reset"
        self._generation += 1
        self._pending = None

    def identity_reading(self) -> dict:
        """The gate fields a door renders (StateFrame).

        `voice_id_similarity` is None when no check has completed in the
        current speech episode — a door must show "no reading", never a zeroed
        meter, which would read as failing.
        """
        return {
            "voice_id_similarity": self._similarity,
            "voice_id_threshold": float(self._threshold),
            "voice_id_accepted": bool(self._accepted),
        }

    def telemetry(self) -> dict:
        """Privacy-preserving inputs behind this gate decision (no audio, no vector)."""
        return {
            "active": True,
            "verifier": "ecapa_cosine",
            "similarity": self._similarity,
            "peak_similarity": self._peak_similarity,
            "similarity_threshold": float(self._threshold),
            "verifier_checks": int(self._checks),
            "voiced_ms": int(self._voiced_samples / SAMPLE_RATE * 1000),
            "quiet_ms": int(self._quiet_samples / SAMPLE_RATE * 1000),
            "encode_ms": float(self._last_check_ms),
            "encoder_error": self._encoder_error,
            "accepted": bool(self._accepted),
            "last_transition": self._last_transition,
        }

    @property
    def accepted(self) -> bool:
        return self._accepted

    @property
    def similarity(self) -> float | None:
        return self._similarity

    # ------------------------------------------------------------- internals
    def _rearm(self) -> None:
        if self._accepted:
            self._last_transition = "released"
            logger.info(
                "Voice ID verifier released after %dms of silence (last similarity %s)",
                int(self._quiet_samples / SAMPLE_RATE * 1000),
                "none" if self._similarity is None else f"{self._similarity:.3f}",
            )
        self._accepted = False
        self._buffer = np.zeros(0, dtype=np.float32)
        self._voiced_samples = 0
        self._samples_since_check = 0
        self._checks = 0
        self._similarity = None
        # The episode is over; a verdict still being computed for it must not
        # land on whoever speaks next.
        self._generation += 1
        self._pending = None

    def _submit_check(self) -> None:
        """Hand the current window to the worker; never block the audio path."""
        self._samples_since_check = 0
        if self._pending is not None:
            return  # single-flight: one verdict at a time, strictly ordered
        window = self._buffer
        if len(window) < self._first_check:
            return
        generation = self._generation
        # Snapshot: the audio path keeps mutating self._buffer underneath.
        window = np.array(window, copy=True)
        started = time.perf_counter()

        def _work():
            embedding = self._embed(window)
            return (
                float(np.dot(self._reference, embedding.reshape(-1))),
                (time.perf_counter() - started) * 1000.0,
                generation,
            )

        self._pending = _VERIFY_POOL.submit(_work)

    def _collect_pending(self) -> None:
        pending = self._pending
        if pending is None or not pending.done():
            return
        self._pending = None
        try:
            similarity, elapsed_ms, generation = pending.result()
        except Exception as exc:  # encoder missing or broken
            # Never fabricate an admission from a failed identity check, and
            # never silently pass: the candidate must fail visibly.
            self._encoder_error = f"{type(exc).__name__}: {exc}"
            self._accepted = False
            self._last_transition = "encoder_error"
            logger.error(
                "Voice ID verifier could not embed the current window: %s",
                self._encoder_error,
            )
            return
        if generation != self._generation:
            return  # computed for a speech episode that has already closed
        self._apply(similarity, elapsed_ms)

    def _apply(self, similarity: float, elapsed_ms: float) -> None:
        self._last_check_ms = elapsed_ms
        self._encoder_error = None
        self._checks += 1
        self._similarity = similarity
        self._peak_similarity = (
            similarity if self._peak_similarity is None
            else max(self._peak_similarity, similarity)
        )
        was_accepted = self._accepted
        self._accepted = similarity >= self._threshold
        changed = self._accepted != was_accepted
        # Every completed check states its own verdict, so a trace can never
        # show a stream of silent refusals as "initialized".
        self._last_transition = "accepted" if self._accepted else "rejected"

        if changed:
            logger.info(
                "Voice ID verifier %s: similarity=%.3f threshold=%.3f "
                "voiced=%.2fs check=%d encode=%.1fms",
                self._last_transition, similarity, self._threshold,
                self._voiced_samples / SAMPLE_RATE, self._checks,
                self._last_check_ms,
            )
        else:
            logger.debug(
                "Voice ID verifier holding %s: similarity=%.3f threshold=%.3f",
                self._last_transition, similarity, self._threshold,
            )

    def _embed(self, window: np.ndarray) -> np.ndarray:
        from voice import voice_id

        if self._encoder is not None:
            return voice_id.normalize_embedding(self._encoder(window))
        return voice_id.compute_embedding(window, SAMPLE_RATE)


def _rms(audio: np.ndarray) -> float:
    if not len(audio):
        return 0.0
    return float(np.sqrt(np.mean(np.square(audio, dtype=np.float64))))
