# Lifted from: Saint Elmo Systems
# Mode: verbatim
# Modifications: none to the code
#   Saint Elmo Systems adapted it from jarvis-v3 (https://github.com/mp-web3/jarvis-v3, MIT)
#   and offline-voice-ai (https://github.com/shubhdotai/offline-voice-ai, MIT).
"""Voice Activity Detection — dual mode.

Silero VAD (generic, ONNX, CPU) for always-on detection.
pVAD (FireRedChat, ONNX, CPU) for speaker-verified detection when enrollment exists.

Adapted from:
- offline-voice-ai: Silero VAD + 4-state machine + EOU detection
- jarvis-v2: pVAD with speaker embedding
"""

import os
import logging
from collections import deque
from enum import Enum
from pathlib import Path
from typing import Optional

import numpy as np
import onnxruntime as ort

from voice.config import (
    EOU_CONFIDENCE_THRESHOLD,
    EOU_MIN_SAMPLES,
    EOU_MODEL,
    EOU_OPTIMAL_SAMPLES,
    PVAD_ACTIVATION_THRESHOLD,
    PVAD_EVIDENCE_WINDOW_FRAMES,
    PVAD_MIN_SILENCE_FRAMES,
    PVAD_MODEL_DIR,
    PVAD_REQUIRED_EVIDENCE_RATIO,
    SAMPLE_RATE,
    SILERO_VAD_MODEL,
    VAD_ALPHA,
    VAD_CONTEXT_SIZE,
    VAD_STATE_SHAPE,
)

logger = logging.getLogger(__name__)

PVAD_FRAME_SAMPLES = 160  # 10ms at 16kHz


# Cache ONNX sessions by model path and load each model ONCE. An
# InferenceSession is immutable and thread-safe for inference — the per-call
# state is passed into run(), and only the caller's numpy state arrays are
# per-instance. Re-loading the model on EVERY voice session (the pipeline news
# up a fresh SileroVAD per session) repeatedly failed under the voice host's
# reconnect/signal churn with "system error number 4" (EINTR during the model
# mmap). That aborted pipeline init, so every Dictation / Conversation /
# Push-to-talk session went deaf and its socket timed out on the opening
# handshake. Load once; share the read-only session.
_ONNX_SESSION_CACHE: dict[str, ort.InferenceSession] = {}


def load_cached_onnx_session(path: str, sess_options=None) -> ort.InferenceSession:
    cached = _ONNX_SESSION_CACHE.get(path)
    if cached is None:
        if sess_options is not None:
            cached = ort.InferenceSession(
                path, providers=["CPUExecutionProvider"], sess_options=sess_options
            )
        else:
            cached = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
        _ONNX_SESSION_CACHE[path] = cached
    return cached


class SpeechState(str, Enum):
    QUIET = "quiet"
    STARTING = "starting"
    SPEAKING = "speaking"
    STOPPING = "stopping"


class SileroVAD:
    """Generic VAD using Silero ONNX model."""

    def __init__(self, model_path: str = SILERO_VAD_MODEL, *, alpha: float = VAD_ALPHA):
        resolved = Path(model_path)
        if not resolved.is_absolute():
            resolved = (Path(os.environ["FIRE_MODELS"]) / resolved.relative_to("models")
                        if os.getenv("FIRE_MODELS") and resolved.parts[:1] == ("models",)
                        else Path(__file__).parent.parent / model_path)
        if not resolved.exists():
            raise FileNotFoundError(f"Silero VAD model not found: {resolved}")

        self.session = load_cached_onnx_session(str(resolved))
        self.alpha = alpha  # EMA smoothing; from the resolved intake profile
        self.state = np.zeros(VAD_STATE_SHAPE, dtype=np.float32)
        self.context = np.zeros((1, VAD_CONTEXT_SIZE), dtype=np.float32)
        self.smoothed_prob = 0.0
        logger.info("Silero VAD loaded from %s (alpha=%.3f)", resolved, alpha)

    def process_chunk(self, chunk: np.ndarray) -> float:
        audio_input = np.concatenate([self.context, chunk.reshape(1, -1)], axis=1)
        output, self.state = self.session.run(
            None,
            {
                "input": audio_input,
                "state": self.state,
                "sr": np.array([SAMPLE_RATE], dtype=np.int64),
            },
        )
        self.context = audio_input[:, -VAD_CONTEXT_SIZE:]
        raw_prob = float(output[0][0])
        self.smoothed_prob = self.alpha * raw_prob + (1.0 - self.alpha) * self.smoothed_prob
        return self.smoothed_prob

    def reset(self):
        self.state = np.zeros(VAD_STATE_SHAPE, dtype=np.float32)
        self.context = np.zeros((1, VAD_CONTEXT_SIZE), dtype=np.float32)
        self.smoothed_prob = 0.0


class PersonalizedVAD:
    """Speaker-verified VAD using FireRedChat pVAD ONNX model.

    Falls back to generic mode (zeros embedding) without enrollment.
    """

    def __init__(
        self,
        speaker_embedding: Optional[np.ndarray] = None,
        model_dir: str = PVAD_MODEL_DIR,
        threshold: float = PVAD_ACTIVATION_THRESHOLD,
    ):
        resolved = Path(model_dir)
        if not resolved.is_absolute():
            resolved = (Path(os.environ["FIRE_MODELS"]) / resolved.relative_to("models")
                        if os.getenv("FIRE_MODELS") and resolved.parts[:1] == ("models",)
                        else Path(__file__).parent.parent / model_dir)
        model_path = resolved / "pvad.onnx"

        if not model_path.exists():
            raise FileNotFoundError(
                f"pVAD model not found at {model_path}. "
                "Download from HuggingFace scmkrd/FireRedTTS-1DGPT"
            )

        opts = ort.SessionOptions()
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        opts.inter_op_num_threads = 1
        opts.intra_op_num_threads = 2

        self._session = load_cached_onnx_session(str(model_path), sess_options=opts)
        self._spkemb = (
            speaker_embedding
            if speaker_embedding is not None
            else np.zeros((1, 192), dtype=np.float32)
        )
        self._threshold = threshold

        self._mel_buffer = np.zeros((1, 80, 15), dtype=np.float32)
        self._gru_buffer = np.zeros((2, 1, 256), dtype=np.float32)
        self._speech_count = 0
        self._silence_count = 0
        self._speaking = False
        self._raw_prob = 0.0
        self._ema_prob = 0.0
        self._ema_alpha = 0.8
        self._evidence_window = deque(
            maxlen=PVAD_EVIDENCE_WINDOW_FRAMES
        )
        self._required_evidence_ratio = PVAD_REQUIRED_EVIDENCE_RATIO
        self._evidence_ratio = 0.0
        self._min_silence = PVAD_MIN_SILENCE_FRAMES
        self._above_threshold = False
        self._peak_speech_count = 0
        self._last_threshold_transition = "initialized"
        self._last_transition = "initialized"

        has_enrollment = speaker_embedding is not None
        logger.info(
            "pVAD loaded (enrollment=%s, threshold=%.2f)", has_enrollment, threshold
        )

    def process_chunk(self, chunk: np.ndarray) -> bool:
        # FireRed pVAD's ONNX contract takes normalized float audio. The web
        # pipeline already supplies mono float32 in [-1, 1]; converting it back
        # to int16 scale saturates the model and destroys speaker separation.
        audio_f32 = np.asarray(chunk, dtype=np.float32)
        for i in range(0, len(audio_f32) - PVAD_FRAME_SAMPLES + 1, PVAD_FRAME_SAMPLES):
            frame = audio_f32[i : i + PVAD_FRAME_SAMPLES].reshape(1, PVAD_FRAME_SAMPLES)
            outputs = self._session.run(
                None,
                {
                    "input_audio": frame,
                    "spkemb": self._spkemb,
                    "mel_buffer": self._mel_buffer,
                    "gru_buffer": self._gru_buffer,
                },
            )
            raw_prob = float(outputs[1][0].tolist()[0])
            self._raw_prob = raw_prob
            self._mel_buffer = outputs[2]
            self._gru_buffer = outputs[3]

            self._ema_prob = self._ema_alpha * raw_prob + (1 - self._ema_alpha) * self._ema_prob
            was_speaking = self._speaking
            was_above_threshold = self._above_threshold
            previous_speech_count = self._speech_count
            self._above_threshold = self._ema_prob >= self._threshold
            self._evidence_window.append(self._above_threshold)
            self._evidence_ratio = (
                sum(self._evidence_window) / len(self._evidence_window)
            )
            evidence_ready = (
                len(self._evidence_window) == self._evidence_window.maxlen
                and self._evidence_ratio >= self._required_evidence_ratio
            )
            if self._above_threshold != was_above_threshold:
                self._last_threshold_transition = (
                    "entered" if self._above_threshold else "exited"
                )
                logger.info(
                    "pVAD threshold=%s raw=%.4f smoothed=%.4f cutoff=%.4f "
                    "sustained_frames=%d evidence_ratio=%.3f required_ratio=%.3f",
                    self._last_threshold_transition,
                    self._raw_prob,
                    self._ema_prob,
                    self._threshold,
                    previous_speech_count,
                    self._evidence_ratio,
                    self._required_evidence_ratio,
                )
            if self._above_threshold:
                self._speech_count += 1
                self._peak_speech_count = max(
                    self._peak_speech_count, self._speech_count
                )
                self._silence_count = 0
                if not self._speaking and evidence_ready:
                    self._speaking = True
                    self._last_transition = "accepted"
            else:
                self._silence_count += 1
                self._speech_count = 0
                if (
                    was_above_threshold
                    and not self._speaking
                    and previous_speech_count > 0
                ):
                    self._last_transition = "rejected"
                    logger.info(
                        "pVAD transition=rejected raw=%.4f smoothed=%.4f "
                        "threshold=%.4f sustained_frames=%d evidence_ratio=%.3f "
                        "required_ratio=%.3f",
                        self._raw_prob,
                        self._ema_prob,
                        self._threshold,
                        previous_speech_count,
                        self._evidence_ratio,
                        self._required_evidence_ratio,
                    )
                if self._speaking and self._silence_count >= self._min_silence:
                    self._speaking = False
                    self._last_transition = "released"
            if self._speaking != was_speaking:
                snapshot = self.telemetry()
                logger.info(
                    "pVAD transition=%s raw=%.4f smoothed=%.4f "
                    "threshold=%.4f speech_frames=%d silence_frames=%d",
                    self._last_transition,
                    snapshot["raw_probability"],
                    snapshot["smoothed_probability"],
                    snapshot["threshold"],
                    snapshot["speech_frames"],
                    snapshot["silence_frames"],
                )

        return self._speaking

    @property
    def probability(self) -> float:
        return self._ema_prob

    def telemetry(self) -> dict:
        """Return privacy-preserving calibration inputs for this gate decision."""
        return {
            "active": True,
            "raw_probability": float(self._raw_prob),
            "smoothed_probability": float(self._ema_prob),
            "threshold": float(self._threshold),
            "above_threshold": bool(self._above_threshold),
            "threshold_transition": self._last_threshold_transition,
            "speech_frames": int(self._speech_count),
            "required_speech_frames": int(
                np.ceil(
                    self._evidence_window.maxlen
                    * self._required_evidence_ratio
                )
            ),
            "peak_speech_frames": int(self._peak_speech_count),
            "evidence_window_frames": int(self._evidence_window.maxlen),
            "evidence_frames_observed": int(len(self._evidence_window)),
            "evidence_ratio": float(self._evidence_ratio),
            "required_evidence_ratio": float(self._required_evidence_ratio),
            "silence_frames": int(self._silence_count),
            "accepted": bool(self._speaking),
            "last_transition": self._last_transition,
        }

    def reset(self):
        self._mel_buffer = np.zeros((1, 80, 15), dtype=np.float32)
        self._gru_buffer = np.zeros((2, 1, 256), dtype=np.float32)
        self._speech_count = 0
        self._silence_count = 0
        self._speaking = False
        self._raw_prob = 0.0
        self._ema_prob = 0.0
        self._evidence_window.clear()
        self._evidence_ratio = 0.0
        self._above_threshold = False
        self._peak_speech_count = 0
        self._last_threshold_transition = "reset"
        self._last_transition = "reset"


class EndOfUtteranceDetector:
    """Detect end of utterance using SmartTurn ONNX model.

    Smarter than fixed silence timers — uses ML to determine
    if the user has finished their thought even during pauses.
    """

    def __init__(
        self,
        model_path: str = EOU_MODEL,
        *,
        confidence: float = EOU_CONFIDENCE_THRESHOLD,
        min_samples: int = EOU_MIN_SAMPLES,
        optimal_samples: int = EOU_OPTIMAL_SAMPLES,
    ):
        # Thresholds/window come from the resolved intake profile.
        self._confidence = confidence
        self._min_samples = min_samples
        self._optimal_samples = optimal_samples

        resolved = Path(model_path)
        if not resolved.is_absolute():
            resolved = (Path(os.environ["FIRE_MODELS"]) / resolved.relative_to("models")
                        if os.getenv("FIRE_MODELS") and resolved.parts[:1] == ("models",)
                        else Path(__file__).parent.parent / model_path)

        if not resolved.exists():
            logger.warning("EOU model not found at %s — disabled", resolved)
            self._session = None
            self._extractor = None
            self.audio_buffer = np.array([], dtype=np.float32)
            return

        from transformers import WhisperFeatureExtractor

        self._extractor = WhisperFeatureExtractor(chunk_length=8)

        opts = ort.SessionOptions()
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        self._session = load_cached_onnx_session(str(resolved), sess_options=opts)
        self.audio_buffer = np.array([], dtype=np.float32)
        logger.info("EOU detector loaded from %s", resolved)

    @property
    def available(self) -> bool:
        return self._session is not None

    def add_audio(self, chunk: np.ndarray):
        self.audio_buffer = np.concatenate([self.audio_buffer, chunk])
        if len(self.audio_buffer) > self._optimal_samples:
            self.audio_buffer = self.audio_buffer[-self._optimal_samples:]

    def has_enough_audio(self) -> bool:
        return len(self.audio_buffer) >= self._min_samples

    def detect(self) -> dict:
        if not self.available or not self.has_enough_audio():
            return {"ended": False, "confidence": 0.0}
        try:
            audio_length = min(len(self.audio_buffer), self._optimal_samples)
            audio = self.audio_buffer[-audio_length:]
            inputs = self._extractor(
                audio,
                sampling_rate=SAMPLE_RATE,
                return_tensors="np",
                padding="max_length",
                max_length=self._optimal_samples,
                truncation=True,
                do_normalize=True,
            )
            features = np.expand_dims(
                inputs.input_features.squeeze(0).astype(np.float32), axis=0
            )
            outputs = self._session.run(None, {"input_features": features})
            confidence = float(outputs[0][0].item())
            return {
                "ended": confidence > self._confidence,
                "confidence": confidence,
            }
        except Exception as e:
            logger.exception("EOU detection error")
            return {"ended": False, "confidence": 0.0}

    def reset(self):
        self.audio_buffer = np.array([], dtype=np.float32)
