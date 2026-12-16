# Lifted from: Saint Elmo Systems
# Mode: verbatim
# Modifications: none to the code
#   Saint Elmo Systems adapted it from jarvis-v3 (https://github.com/mp-web3/jarvis-v3, MIT)
#   and offline-voice-ai (https://github.com/shubhdotai/offline-voice-ai, MIT).
"""Voice pipeline orchestrator — the core of Babel's audio runtime.

Combines:
- offline-voice-ai: 4-state VAD machine, asyncio.Lock for MLX, Event-based cancellation,
  transcription queue, sentence-streaming TTS
- jarvis-v2: Parakeet TDT (no hallucinations), pVAD speaker verification,
  tmux integration, bilingual TTS, barge-in

This module handles the web (WebSocket) pipeline. The tmux CLI listener
reuses the same SpeechDetector and pipeline resources.
"""

import asyncio
from copy import deepcopy
import logging
import time
from typing import Optional

import numpy as np

from voice.audio_buffer import AudioBuffer, split_audio_into_chunks
from voice.config import (
    MAX_TRANSCRIPTION_QUEUE_SIZE,
    MIN_SEGMENT_DURATION,
    SAMPLE_RATE,
    CHUNK_SIZE,
    resolve_intake,
)
from voice.vad import EndOfUtteranceDetector, SileroVAD, SpeechState

logger = logging.getLogger(__name__)

_MAX_EOU_FALLBACK_QUIET_S = 60.0


VAD_FACTORIES = {
    "silero": lambda settings: SileroVAD(alpha=settings["alpha"]),
}
TURN_DETECTOR_FACTORIES = {
    "smart_turn_v3": lambda settings: EndOfUtteranceDetector(
        model_path=settings["model"],
        confidence=settings["confidence"],
        min_samples=settings["min_s"] * SAMPLE_RATE,
        optimal_samples=settings["optimal_s"] * SAMPLE_RATE,
    ),
}
SEGMENTER_FACTORIES = {
    "ordered_segments": lambda settings: AudioBuffer(
        pre_roll_chunks=settings["pre_roll_chunks"]
    ),
}


class PipelineEvent:
    SPEECH_START = "speech_start"
    SPEECH_END = "speech_end"
    TRANSCRIBE = "transcribe"
    RESPOND = "respond"


class PipelineResources:
    """Global resources initialized once. Singleton per process."""

    def __init__(self):
        from voice.voice_support import VOICE_AVAILABLE

        # MLX lock — prevents concurrent Parakeet STT + Kokoro TTS on Metal.
        # Always created so callers can `async with` it unconditionally.
        self.mlx_lock = asyncio.Lock()
        self.voice_available = VOICE_AVAILABLE

        if not VOICE_AVAILABLE:
            # Voice-less core (Linux container / VPS, or a Mac without the [voice]
            # extra): the MLX models can't load. Skip preloading and run text-only.
            logger.warning(
                "Voice stack unavailable ([voice] extra not installed) — "
                "pipeline running voice-less (no STT/TTS preload)."
            )
            return

        from voice.transcriber import preload as preload_stt
        from voice.speaker import preload as preload_tts, preload_acknowledgments
        from voice.polisher import preload as preload_polish

        logger.info("Initializing pipeline resources...")

        # Pre-load models on main thread (Metal GPU safety)
        preload_stt()
        preload_tts()
        preload_acknowledgments()
        preload_polish()

        logger.info("Pipeline resources ready")


class SpeechDetector:
    """4-state VAD machine with audio segmentation and EOU detection.

    State machine: QUIET -> STARTING -> SPEAKING -> STOPPING -> QUIET

    3-layer turn detection:
    1. Silero VAD — detects speech start/stop (~30ms)
    2. SmartTurn v3 — audio-level end-of-utterance (~12ms)
    3. STT semantic — checks transcribed text for completeness (zero cost)
    """

    # Words that signal the speaker hasn't finished
    _INCOMPLETE_ENDINGS = frozenset({
        "and", "but", "or", "so", "because", "that", "which", "who",
        "where", "when", "if", "while", "the", "a", "an", "to", "of",
        "in", "with", "for", "on", "at", "by", "from", "is", "are",
        "was", "were", "not", "then", "also", "just", "about",
    })

    def __init__(
        self,
        text_provider=None,
        *,
        profile: str = "base",
        speaker_gate=None,
        voice_id_strategy: str = "voice_id",
        intake: dict | None = None,
        components: tuple | None = None,
    ):
        # Resolve the canonical intake config for this surface. Empty override
        # profiles resolve to base, so default behavior is unchanged; a non-empty
        # intake.profiles.<name> in config.yaml flows through here automatically.
        intake = deepcopy(intake) if intake is not None else resolve_intake(profile)
        vad_cfg, eou_cfg, seg_cfg = intake["vad"], intake["eou"], intake["segment"]
        self.profile = profile

        by_service = {item.service: item for item in (components or ())}
        vad_id = getattr(by_service.get("vad"), "id", "silero")
        turn_id = getattr(by_service.get("turn_detection"), "id", "smart_turn_v3")
        segment_id = getattr(by_service.get("segmentation"), "id", "ordered_segments")
        try:
            self.vad = VAD_FACTORIES[vad_id](vad_cfg)
            self.eou = TURN_DETECTOR_FACTORIES[turn_id](eou_cfg)
            self.buffer = SEGMENTER_FACTORIES[segment_id](seg_cfg)
        except KeyError as exc:
            raise ValueError(f"unknown voice component {exc.args[0]!r}") from exc

        # VAD state-machine thresholds + EOU gate, resolved per profile.
        self._vad_start = vad_cfg["start"]
        self._vad_speaking = vad_cfg["speaking"]
        self._vad_stop = vad_cfg["stop"]
        self._vad_quiet = vad_cfg["quiet"]
        self._eou_confidence = eou_cfg["confidence"]
        raw_fallback_quiet_s = eou_cfg.get("fallback_quiet_s")
        try:
            fallback_quiet_s = (
                0.0
                if isinstance(raw_fallback_quiet_s, bool)
                else float(raw_fallback_quiet_s or 0.0)
            )
        except (TypeError, ValueError):
            fallback_quiet_s = 0.0
        if (
            not np.isfinite(fallback_quiet_s)
            or fallback_quiet_s <= 0
            or fallback_quiet_s > _MAX_EOU_FALLBACK_QUIET_S
        ):
            self._eou_fallback_quiet_chunks = 0
        else:
            self._eou_fallback_quiet_chunks = max(
                1,
                int(np.ceil(fallback_quiet_s * SAMPLE_RATE / CHUNK_SIZE)),
            )
        self._eou_fallback_quiet_count = 0
        # Log-only bookkeeping for the turn-end line: SmartTurn asks in the current
        # utterance, the highest confidence seen, the quiet seconds when that peak
        # was reached, and the last confidence asked.
        self._eou_asks = 0
        self._eou_max_conf: float | None = None
        self._eou_quiet_at_max_s = 0.0
        self._eou_last_conf: float | None = None

        self.state = SpeechState.QUIET
        self.is_listening = False
        self.is_responding = False
        self.user_speaking = False

        self.segment_count = 0
        self.current_segment: Optional[np.ndarray] = None

        # Layer 3: STT semantic turn detection
        self._text_provider = text_provider  # Callable[[], str] | None
        self._semantic_wait_chunks = 0
        self._semantic_max_wait = eou_cfg["semantic_max_wait_chunks"]  # ~1s at 30ms/chunk

        # Voice ID (only-my-voice): an optional speaker-verified VAD
        # (voice.vad.PersonalizedVAD) that gates speech ONSET — see
        # set_speaker_gate for the exact semantics.
        self.speaker_gate = speaker_gate
        self.voice_id_strategy = voice_id_strategy
        self._voice_id_candidate: list[np.ndarray] = []
        self._voice_id_candidate_prefix: list[np.ndarray] = []

    def set_speaker_gate(self, gate) -> None:
        """Install or remove the Voice ID speaker gate.

        The gate holds only the QUIET→STARTING transition: a new utterance
        opens only when the verified (enrolled) speaker is talking. Once an
        utterance is open, Silero alone governs continuity, so a momentary
        pVAD flicker can't chop the operator mid-word.
        """
        self.speaker_gate = gate
        if gate is not None:
            gate.reset()
        self._voice_id_candidate = []
        self._voice_id_candidate_prefix = []

    def start_listening(self):
        self.is_listening = True
        self.user_speaking = False
        self._eou_fallback_quiet_count = 0
        if self.eou.available:
            self.eou.reset()
        logger.info("Detector started")

    def stop_listening(self):
        self.is_listening = False
        self.user_speaking = False
        self._eou_fallback_quiet_count = 0
        if self.eou.available:
            self.eou.reset()
        logger.info("Detector stopped (segments: %d)", self.segment_count)

    def reset_to_quiet(self):
        """Return the VAD to its quiet baseline WITHOUT ending the session.

        Called after an explicit flush (the mic route was detached — Push to Talk
        release, focus loss, agent switch). No more frames will arrive to
        advance the state machine back down from SPEAKING/STOPPING, so the
        live-state readout would otherwise freeze on a stale "speaking". This
        drops the in-progress utterance state (already flushed) and re-arms the
        onset gate, leaving the session listening but quiet.
        """
        self.state = SpeechState.QUIET
        self.user_speaking = False
        self.current_segment = None
        self._eou_fallback_quiet_count = 0
        self._voice_id_candidate = []
        self._voice_id_candidate_prefix = []
        if self.eou.available:
            self.eou.reset()
        if self.speaker_gate is not None:
            self.speaker_gate.reset()

    def process_chunk(self, chunk: np.ndarray) -> list[str]:
        if not self.is_listening:
            return []

        vad_prob = self.vad.process_chunk(chunk)
        self.buffer.add_chunk(chunk, self.state)

        speaker_ok = True
        if self.speaker_gate is not None:
            try:
                speaker_ok = bool(self.speaker_gate.process_chunk(chunk))
            except Exception:
                # A broken gate must never mute the operator — fail OPEN to
                # generic VAD and say so loudly.
                logger.exception("Voice ID gate failed — passing open")
                speaker_ok = True

        if self.voice_id_strategy in {"voice_id", "faithful_pvad"} and self.state == SpeechState.QUIET:
            if vad_prob >= self._vad_start:
                if not self._voice_id_candidate:
                    # Retain the generic VAD lead-in too; add_chunk already put
                    # the current chunk in pre_buffer, so exclude it to avoid a
                    # duplicate when the candidate itself starts with it.
                    self._voice_id_candidate_prefix = self.buffer.pre_buffer[:-1].copy()
                self._voice_id_candidate.append(chunk.copy())
                # Bound speculative capture; it is never transcribed until admission.
                if len(self._voice_id_candidate) > 96:
                    self._voice_id_candidate.pop(0)
                if speaker_ok:
                    self.buffer.promote_candidate(
                        self._voice_id_candidate_prefix + self._voice_id_candidate
                    )
                    self._voice_id_candidate = []
                    self._voice_id_candidate_prefix = []
            elif vad_prob < self._vad_quiet:
                self._voice_id_candidate = []
                self._voice_id_candidate_prefix = []

        if self.eou.available:
            self.eou.add_audio(chunk)

        return self._update_state(vad_prob, speaker_ok=speaker_ok)

    def _update_state(self, vad_prob: float, speaker_ok: bool = True) -> list[str]:
        events = []
        prev_state = self.state

        # "Who is talking" and "is speech over" are different questions. The
        # candidate used to answer the second one with the first — its speaker
        # decision replaced vad_prob on both edges of the speech region — so an
        # identity dip caused by phonetics, distance or overlap became a false
        # endpoint and cut the operator off mid-sentence. Both strategies now
        # share this state machine unchanged: the gate holds ONSET (the QUIET
        # branch below already requires speaker_ok), while Silero and SmartTurn
        # own continuation and release.

        if self.state == SpeechState.QUIET:
            if vad_prob >= self._vad_start and speaker_ok:
                self.state = SpeechState.STARTING
                self.user_speaking = True
                events.append(PipelineEvent.SPEECH_START)

        elif self.state == SpeechState.STARTING:
            if vad_prob >= self._vad_speaking:
                self.state = SpeechState.SPEAKING
            elif vad_prob < self._vad_quiet:
                self.state = SpeechState.QUIET
                self.user_speaking = False

        elif self.state == SpeechState.SPEAKING:
            if vad_prob < self._vad_stop:
                self.state = SpeechState.STOPPING
                self._eou_fallback_quiet_count = 0
                self._eou_asks = 0
                self._eou_max_conf = None
                self._eou_quiet_at_max_s = 0.0
                self._eou_last_conf = None
                self.current_segment = self.buffer.get_segment()
                if self.current_segment is not None:
                    events.append(PipelineEvent.TRANSCRIBE)

        elif self.state == SpeechState.STOPPING:
            vad_quiet = vad_prob < self._vad_quiet

            if vad_quiet:
                self._eou_fallback_quiet_count += 1
            else:
                self._eou_fallback_quiet_count = 0

            eou_confirms = not self.eou.available
            if self.eou.available and vad_quiet and self.eou.has_enough_audio():
                result = self.eou.detect()
                eou_confirms = result["ended"] and result["confidence"] > self._eou_confidence
                quiet_s = self._eou_fallback_quiet_count * CHUNK_SIZE / SAMPLE_RATE
                self._eou_asks += 1
                self._eou_last_conf = result["confidence"]
                if self._eou_max_conf is None or result["confidence"] > self._eou_max_conf:
                    self._eou_max_conf = result["confidence"]
                    self._eou_quiet_at_max_s = quiet_s
                logger.debug(
                    "SmartTurn asked: conf=%.3f quiet=%.2fs buffer=%.2fs",
                    result["confidence"],
                    quiet_s,
                    len(self.eou.audio_buffer) / SAMPLE_RATE,
                )
                if eou_confirms:
                    logger.info("EOU detected (conf: %.2f)", result["confidence"])

            fallback_confirms = (
                vad_quiet
                and self._eou_fallback_quiet_chunks > 0
                and self._eou_fallback_quiet_count >= self._eou_fallback_quiet_chunks
            )

            if vad_quiet and (eou_confirms or fallback_confirms):
                # Layer 3: semantic check — is the transcribed text complete?
                should_wait = False
                if self._text_provider and not self._text_complete():
                    if self._semantic_wait_chunks < self._semantic_max_wait:
                        self._semantic_wait_chunks += 1
                        if self._semantic_wait_chunks == 1:
                            text = self._text_provider() or ""
                            logger.info(
                                "Semantic: text incomplete, extending wait: '...%s'",
                                text[-50:],
                            )
                        should_wait = True
                    else:
                        logger.info("Semantic: wait timeout, sending anyway")

                if not should_wait:
                    # Log only: one INFO line per turn end, read before the quiet count resets.
                    ended_by_smart_turn = self.eou.available and eou_confirms
                    quiet_s = self._eou_fallback_quiet_count * CHUNK_SIZE / SAMPLE_RATE
                    if self._eou_max_conf is None:
                        max_conf = "n/a"
                        quiet_at_max = "n/a"
                    else:
                        max_conf = f"{self._eou_max_conf:.3f}"
                        quiet_at_max = f"{self._eou_quiet_at_max_s:.2f}s"
                    if ended_by_smart_turn:
                        how = f"smart_turn conf={self._eou_last_conf:.3f}"
                    else:
                        how = "fallback"
                    logger.info(
                        "Turn ended: by=%s max_conf=%s quiet_at_max=%s asks=%d quiet=%.2fs",
                        how, max_conf, quiet_at_max, self._eou_asks, quiet_s,
                    )
                    self._semantic_wait_chunks = 0
                    self._eou_fallback_quiet_count = 0
                    self.state = SpeechState.QUIET
                    events.append(PipelineEvent.SPEECH_END)
                    if self.user_speaking:
                        events.append(PipelineEvent.RESPOND)
                        self.user_speaking = False
                    if self.eou.available:
                        self.eou.reset()
                    self.current_segment = None
            elif vad_prob > self._vad_speaking:
                # User resumed speaking (just a pause)
                self.state = SpeechState.SPEAKING
                self.current_segment = None
                self._semantic_wait_chunks = 0
                self._eou_fallback_quiet_count = 0

        if prev_state != self.state:
            logger.debug(
                "State: %s -> %s (vad: %.3f)", prev_state.value, self.state.value, vad_prob
            )

        return events

    def _text_complete(self) -> bool:
        """Layer 3: check if accumulated text looks like a complete utterance."""
        if not self._text_provider:
            return True

        text = (self._text_provider() or "").strip()
        if not text:
            return False  # No text yet — wait for transcription

        # Ends with sentence-ending punctuation → definitely complete
        if text[-1] in ".!?":
            return True

        words = text.split()

        # Very short fragment (<3 words) without punctuation — likely incomplete
        if len(words) < 3:
            return False

        # Ends with conjunction/preposition/article → likely mid-sentence
        last_word = words[-1].lower().rstrip(",;:")
        if last_word in self._INCOMPLETE_ENDINGS:
            return False

        # No clear signal either way — assume complete
        # (Parakeet sometimes omits final punctuation on complete sentences)
        return True

    def get_state(self) -> dict:
        state = {
            "state": self.state.value,
            "vad_prob": float(self.vad.smoothed_prob),
            "segments": self.segment_count,
            "listening": self.is_listening,
            "responding": self.is_responding,
            "voice_id_active": self.speaker_gate is not None,
            "voice_id_strategy": self.voice_id_strategy,
        }
        # A gate that can explain its identity decision publishes it here so a
        # door can show the operator whether the sound going in is clearing the
        # gate, instead of only that sound is arriving. Duck-typed:
        # a gate without a reading — the incumbent pVAD gate has no cosine to
        # report — adds no keys, so its state frame is unchanged.
        reading = getattr(self.speaker_gate, "identity_reading", None)
        if callable(reading):
            try:
                state.update(reading())
            except Exception:
                logger.exception("Voice ID gate could not report its reading")
        return state
