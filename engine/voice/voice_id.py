# Lifted from: Saint Elmo Systems
# Mode: verbatim-partial
# Modifications: 1. deletions only: the docstring's line on an earlier product's identity provider.
#   2. the encoder's folder honours FIRE_MODELS (import os added).
#   3. where torchaudio isn't installed, an empty module stands in for it while the encoder loads (_without_torchaudio).
"""Voice ID — speaker enrollment for personalized VAD (the only-my-voice gate).

A one-shot enrollment computes a 192-dim ECAPA-TDNN speaker embedding
(SpeechBrain `spkrec-ecapa-voxceleb`, the encoder FireRedChat's pVAD was
trained against — see jarvis-v3 `.claude/docs/pvad.md`) from ~15s of the
operator's speech and stores it once under the tenant's state root.
`voice.vad.PersonalizedVAD` then verifies every 10ms frame against it, and
the SpeechDetector gates speech ONSET on that verification: other voices in
the room stop opening turns.

Honesty note: this is a ROBUSTNESS gate (other people, the TV, a call on
speaker), not authentication — a recording of the enrolled voice passes it.

Privacy posture: the embedding is voice-derived biometric material. It lives
ONLY in the tenant-local state root (never the cloud ledger), is tenant-scoped, and
is deletable (`clear_embedding` / the `enroll_clear` socket verb).

The encoder (speechbrain + CPU torch) is the optional `voice-id` extra and is
imported lazily: it runs once per enrollment, never per-frame. Without it,
enrollment reports "encoder not installed" and voice behavior is unchanged.
"""

from __future__ import annotations

import contextlib
import importlib.machinery
import importlib.util
import os

import logging
import re
import sys
import threading
from pathlib import Path
from typing import Optional

import numpy as np

from voice.config import SAMPLE_RATE

logger = logging.getLogger(__name__)

EMBEDDING_SHAPE = (1, 192)
MIN_ENROLL_SECONDS = 8.0
MAX_ENROLL_SECONDS = 30.0
VOICE_ID_THRESHOLD_MIN = 0.37
VOICE_ID_THRESHOLD_MAX = 0.40
VOICE_ID_THRESHOLD_DEFAULT = 0.40

# Where the encoder weights cache on first use (mirrors jarvis-v3's layout).
_ENCODER_SAVEDIR = Path(os.getenv("FIRE_MODELS", Path(__file__).parent.parent / "models")) / "pvad" / "spkrec-ecapa-voxceleb"
_ENCODER_SOURCE = "speechbrain/spkrec-ecapa-voxceleb"

_encoder_lock = threading.Lock()
_encoder = None


def normalize_embedding(embedding: np.ndarray) -> np.ndarray:
    """Return the finite unit-length ECAPA vector required by FireRed pVAD."""
    emb = np.asarray(embedding, dtype=np.float32)
    if emb.shape == (EMBEDDING_SHAPE[1],):
        emb = emb.reshape(EMBEDDING_SHAPE)
    if emb.shape != EMBEDDING_SHAPE:
        raise ValueError(f"embedding shape {emb.shape}, want {EMBEDDING_SHAPE}")
    if not np.isfinite(emb).all():
        raise ValueError("embedding contains non-finite values")
    norm = float(np.linalg.norm(emb))
    if not np.isfinite(norm) or norm <= np.finfo(np.float32).eps:
        raise ValueError("embedding has zero or invalid norm")
    return np.asarray(emb / norm, dtype=np.float32)


def encoder_available() -> bool:
    """True iff the optional voice-id extra (speechbrain + torch) is installed."""
    import importlib.util as u

    return bool(u.find_spec("speechbrain")) and bool(u.find_spec("torch"))


def _default_state_root() -> Path:
    from voice.capabilities import DEFAULT_STATE_ROOT

    return Path(DEFAULT_STATE_ROOT)


def principal_slug(principal: "tuple[str | None, str | None] | None") -> str:
    """A filesystem-safe identity key for the embedding file.

    Keyed on the verified account when present (the person enrolls, not the
    org), falling back to org, then to the host posture (no principal = the
    operator's own runtime — same fallback shape as transcripts/state).
    """
    org, account = principal or (None, None)
    raw = (account or org or "host").strip() or "host"
    return re.sub(r"[^A-Za-z0-9_-]", "_", raw)


def embedding_path(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None" = None,
) -> Path:
    """Return the one canonical Voice ID path for a tenant state root.

    ``state_root`` is already resolved through ``TenantScope`` before a Fire
    voice box is constructed. Keying the filename by account or organization
    again split one tenant enrollment into several records, depending on which
    voice box opened the socket. ``principal`` remains accepted so older call
    sites do not need a flag-day migration, but it no longer changes the
    canonical path.
    """
    root = Path(state_root) if state_root else _default_state_root()
    return root / "voice_id" / "speaker_embedding_ecapa.npy"


def _disabled_path(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None" = None,
) -> Path:
    root = Path(state_root) if state_root else _default_state_root()
    return root / "voice_id" / "disabled"


def _threshold_path(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None" = None,
) -> Path:
    root = Path(state_root) if state_root else _default_state_root()
    return root / "voice_id" / "threshold"


def get_threshold(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None" = None,
) -> float:
    """Return the tenant's selected ECAPA admission threshold.

    The setting belongs to Voice ID's durable posture rather than to a door, so
    every faithful-ECAPA session for this tenant sees the same threshold.
    """
    path = _threshold_path(state_root, principal)
    if not path.exists():
        return VOICE_ID_THRESHOLD_DEFAULT
    try:
        value = float(path.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        logger.warning("Voice ID threshold unreadable: %s; using default", path)
        return VOICE_ID_THRESHOLD_DEFAULT
    if not VOICE_ID_THRESHOLD_MIN <= value <= VOICE_ID_THRESHOLD_MAX:
        logger.warning("Voice ID threshold out of range: %s; using default", path)
        return VOICE_ID_THRESHOLD_DEFAULT
    return value


def set_threshold(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None",
    threshold: float,
) -> None:
    """Persist a user-selected ECAPA threshold within the safe Voice ID range."""
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)):
        raise ValueError("threshold must be a number")
    value = float(threshold)
    if not VOICE_ID_THRESHOLD_MIN <= value <= VOICE_ID_THRESHOLD_MAX:
        raise ValueError(
            f"threshold must be between {VOICE_ID_THRESHOLD_MIN:.2f} and "
            f"{VOICE_ID_THRESHOLD_MAX:.2f}"
        )
    path = _threshold_path(state_root, principal)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(f"{value:.2f}\n", encoding="utf-8")
    tmp.replace(path)


def is_enabled(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None" = None,
) -> bool:
    """Return the tenant's durable Voice ID posture.

    Existing enrollments stay enabled by default. The marker records only the
    operator's explicit opt-out; it never changes or removes biometric data.
    """
    return not _disabled_path(state_root, principal).exists()


def set_enabled(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None",
    enabled: bool,
) -> None:
    path = _disabled_path(state_root, principal)
    if enabled:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch(exist_ok=True)


def status(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None",
    *,
    encoder: bool | None = None,
) -> dict:
    enrolled = load_embedding(state_root, principal) is not None
    enabled = is_enabled(state_root, principal)
    return {
        "enrolled": enrolled,
        "enabled": enabled,
        "active": enrolled and enabled,
        "threshold": get_threshold(state_root, principal),
        "encoder": encoder_available() if encoder is None else encoder,
        "enrolling": False,
    }


def _legacy_embedding_path(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None",
) -> Path:
    root = Path(state_root) if state_root else _default_state_root()
    return root / "voice_id" / f"speaker_embedding_ecapa_{principal_slug(principal)}.npy"


def load_embedding(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None",
) -> Optional[np.ndarray]:
    path = embedding_path(state_root, principal)
    if not path.exists():
        legacy = _legacy_embedding_path(state_root, principal)
        if legacy.exists():
            # A tenant reads its historical per-principal enrollment once and
            # atomically promotes it to the shared canonical slot. The legacy
            # file is removed only after the replacement succeeds.
            path.parent.mkdir(parents=True, exist_ok=True)
            legacy.replace(path)
            logger.info("Voice ID migrated to tenant store: %s → %s", legacy, path)
    if not path.exists():
        return None
    try:
        emb = np.load(path)
    except Exception:
        logger.exception("Voice ID embedding unreadable: %s", path)
        return None
    try:
        normalized = normalize_embedding(emb)
    except ValueError as exc:
        logger.error(
            "Voice ID embedding at %s violates the pVAD contract (%s) — ignoring",
            path, exc,
        )
        return None
    if not np.array_equal(np.asarray(emb, dtype=np.float32), normalized):
        # Older Fire enrollments stored SpeechBrain's raw vector. FireRed pVAD
        # requires a unit vector; repair it atomically on first read.
        save_embedding(state_root, principal, normalized)
        logger.info("Voice ID embedding normalized in tenant store: %s", path)
    return normalized


def save_embedding(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None",
    embedding: np.ndarray,
) -> Path:
    emb = normalize_embedding(embedding)
    path = embedding_path(state_root, principal)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".npy.tmp")
    with tmp.open("wb") as fh:  # np.save(path) would append a second .npy
        np.save(fh, emb)
    tmp.replace(path)
    logger.info("Voice ID enrolled → %s", path)
    return path


def clear_embedding(
    state_root: Path | None,
    principal: "tuple[str | None, str | None] | None",
) -> bool:
    path = embedding_path(state_root, principal)
    removed = False
    if path.exists():
        path.unlink()
        logger.info("Voice ID cleared: %s", path)
        removed = True
    legacy = _legacy_embedding_path(state_root, principal)
    if legacy != path and legacy.exists():
        legacy.unlink()
        logger.info("Legacy Voice ID cleared: %s", legacy)
        removed = True
    return removed


@contextlib.contextmanager
def _without_torchaudio():
    """SpeechBrain loads torchaudio at its start, and nothing Fire asks of the encoder uses it (the same embedding with and
    without). Windows on ARM has no torchaudio: an empty module stands in there, only while the encoder loads."""
    if importlib.util.find_spec("torchaudio") is not None:
        yield
        return
    sys.modules["torchaudio"] = importlib.util.module_from_spec(importlib.machinery.ModuleSpec("torchaudio", None))
    try:
        yield
    finally:
        sys.modules.pop("torchaudio", None)


def _get_encoder():
    global _encoder
    with _encoder_lock:
        if _encoder is None:
            with _without_torchaudio():
                from speechbrain.inference.speaker import EncoderClassifier

                _encoder = EncoderClassifier.from_hparams(
                    source=_ENCODER_SOURCE,
                    savedir=str(_ENCODER_SAVEDIR),
                    run_opts={"device": "cpu"},
                )
        return _encoder


def compute_embedding(
    audio: np.ndarray,
    sample_rate: int = SAMPLE_RATE,
    *,
    encoder=None,
) -> np.ndarray:
    """Compute the ECAPA speaker embedding for an enrollment sample.

    `audio` is mono float32 at the pipeline SAMPLE_RATE (16 kHz — the rate
    ECAPA-voxceleb was trained at, so no resampling is needed on the voice
    lane). `encoder` is injectable for tests; the real one is CPU torch and
    loads lazily on first enrollment.
    """
    if sample_rate != SAMPLE_RATE:
        raise ValueError(f"enrollment audio must be {SAMPLE_RATE}Hz, got {sample_rate}")
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    if encoder is None:
        if not encoder_available():
            raise RuntimeError(
                "Voice ID encoder not installed on this host — "
                "run `uv sync --extra voice --extra web --extra voice-id`."
            )
        encoder = _get_encoder()
        import torch

        with torch.no_grad():
            wav = torch.from_numpy(audio).float().unsqueeze(0)
            emb = encoder.encode_batch(wav).squeeze().cpu().numpy()
    else:
        emb = np.asarray(encoder(audio), dtype=np.float32).reshape(-1)
    return normalize_embedding(emb)
