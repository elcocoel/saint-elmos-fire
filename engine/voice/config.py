# Lifted from: Saint Elmo Systems
# Mode: verbatim
# Modifications: none to the code
#   Saint Elmo Systems adapted it from jarvis-v3 (https://github.com/mp-web3/jarvis-v3, MIT).
"""Babel configuration — loaded from config.yaml with defaults.

Voice-intake parameters have a single source of truth: the ``intake:`` block in
config.yaml, resolved through ``resolve_intake()``. The module-level
constants further down are thin reads of ``resolve_intake("base")`` so every
existing ``from voice.config import VAD_ALPHA`` keeps working unchanged.

Per-surface tweaks belong in ``intake.profiles.<name>`` and are applied by
``resolve_intake(profile)`` — overrides layered on the base, never a parallel
config. The browser-capture knobs reach the page through /intake-config.
"""

from copy import deepcopy
from pathlib import Path
import os
import yaml

_CONFIG_PATH = Path(__file__).parent.parent / "config.yaml"
_config: dict | None = None

# Project root (= the runtime root once bundled). Used to locate the per-host
# user-settings overlay relative to the install, mirroring capabilities.py.
_PROJECT_ROOT = Path(__file__).parent.parent


def get_config() -> dict:
    global _config
    if _config is None:
        if _CONFIG_PATH.exists():
            with open(_CONFIG_PATH) as f:
                _config = yaml.safe_load(f) or {}
        else:
            _config = {}
    return _config


# ── Canonical intake defaults ───────────────────────────────────────────────
# These reproduce the historical hardcoded constants EXACTLY. config.yaml's
# ``intake.base`` overrides any leaf here; ``intake.profiles.<name>`` overrides
# per surface.
_INTAKE_DEFAULTS: dict = {
    "capture": {
        "sample_rate": 16000,
        "channels": 1,
        # Browser DSP + echo gate — no server-side consumer; the
        # /intake-config endpoint hands these to the clients.
        "echo_cancellation": True,
        "noise_suppression": True,
        "auto_gain": True,
        "echo_gate": {"corr_min": 0.30, "ref_rms_min": 0.01, "mic_rms_max": 0.05},
    },
    "vad": {
        "alpha": 0.1,
        "start": 0.3,
        "speaking": 0.5,
        "stop": 0.3,
        "quiet": 0.05,
    },
    "segment": {
        "chunk_size": 512,
        "pre_roll_chunks": 4,
        "min_segment_s": 0.3,
    },
    "eou": {
        "model": "models/smart_turn_v3.onnx",
        "confidence": 0.9,
        "min_s": 4,
        "optimal_s": 8,
        "fallback_quiet_s": None,
        "semantic_max_wait_chunks": 30,
    },
    "stt": {
        "model": "mlx-community/parakeet-tdt-0.6b-v3",
    },
    # Carried here so the canonical schema is whole.
    "polish": {
        "enabled": True,
    },
}

# Surfaces that may carry an override profile. "base" is the shared root.
VALID_INTAKE_PROFILES = ("base", "one_to_one", "boardroom")


def _deep_merge(base: dict, override: dict | None) -> dict:
    """Recursively merge ``override`` onto a deep copy of ``base`` (dict leaves
    merge; scalar/list leaves replace)."""
    out = deepcopy(base)
    for key, val in (override or {}).items():
        if isinstance(val, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], val)
        else:
            out[key] = deepcopy(val)
    return out


def resolve_intake(profile: str = "base") -> dict:
    """Resolve the canonical intake config for a surface profile.

    Layering, lowest precedence first:
        built-in defaults  →  config.yaml ``intake.base``  →
        config.yaml ``intake.profiles.<profile>``

    Returns a fully-populated dict; callers never see a missing key. An unknown
    profile resolves to the base config (no override applied).
    """
    cfg = get_config().get("intake", {}) or {}
    resolved = _deep_merge(_INTAKE_DEFAULTS, cfg.get("base", {}))
    if profile != "base":
        prof = (cfg.get("profiles", {}) or {}).get(profile, {})
        resolved = _deep_merge(resolved, prof)
    return resolved


# Resolve the base profile once for the module-level constants below.
_BASE = resolve_intake("base")


# Audio
SAMPLE_RATE = _BASE["capture"]["sample_rate"]
CHANNELS = _BASE["capture"]["channels"]
CHUNK_SIZE = _BASE["segment"]["chunk_size"]  # 32ms at 16kHz (matches offline-voice-ai)

# VAD — Silero (generic, always-on)
SILERO_VAD_MODEL = "models/silero_vad.onnx"
VAD_ALPHA = _BASE["vad"]["alpha"]
VAD_START_THRESHOLD = _BASE["vad"]["start"]
VAD_SPEAKING_THRESHOLD = _BASE["vad"]["speaking"]
VAD_STOP_THRESHOLD = _BASE["vad"]["stop"]
VAD_QUIET_THRESHOLD = _BASE["vad"]["quiet"]
VAD_STATE_SHAPE = (2, 1, 128)  # Silero model architecture — not a tunable lever
VAD_CONTEXT_SIZE = 64          # Silero model architecture — not a tunable lever

# pVAD — FireRedChat (personalized, speaker-verified). LIVE on the web voice lane:
# when the principal has enrolled, the voice pipeline wires PersonalizedVAD as the speech-
# onset speaker gate (the only-my-voice gate). It is a ROBUSTNESS gate, fail-open
# (a broken model falls back to generic Silero), never authentication.
#
# ACTIVATION_THRESHOLD is the EMA-smoothed per-frame P(enrolled-speaker speech).
# Onset uses a rolling evidence ratio rather than a short consecutive streak:
# at least 70% of the latest 300ms must clear 0.90. That prevents a transient
# non-owner spike from opening an entire turn while the segmenter's pre-roll
# preserves the audio collected during the decision window.
PVAD_MODEL_DIR = "models/pvad"
try:
    PVAD_ACTIVATION_THRESHOLD = float(os.environ.get("PVAD_ACTIVATION_THRESHOLD", "0.90"))
except ValueError:
    PVAD_ACTIVATION_THRESHOLD = 0.90
PVAD_EVIDENCE_WINDOW_FRAMES = 30
PVAD_REQUIRED_EVIDENCE_RATIO = 0.70
PVAD_MIN_SILENCE_FRAMES = 20

# Voice ID verifier — ECAPA cosine onset gate, used ONLY by the isolated
# `faithful_pvad` speech pipeline (voice/voice_id_verifier.py). The incumbent
# `voice_id` strategy keeps the PVAD_* values above untouched.
#
# These are DERIVED, not tuned by feel: swept on 12 LibriSpeech dev-clean
# speakers and validated on 7 speakers that took no part in choosing them.
# At window=1.5s / threshold=0.40, 20s of external-only speech was admitted
# 0/12 and 0/7 times, the operator's own turn was missed 2/24 and 0/14 times,
# and the median time to admit was 1.0s. See voice/voice_id_verifier.py.
VOICE_ID_VERIFIER_THRESHOLD = 0.40
VOICE_ID_VERIFIER_WINDOW_S = 1.5
VOICE_ID_VERIFIER_FIRST_CHECK_S = 1.0
VOICE_ID_VERIFIER_STRIDE_S = 0.5
VOICE_ID_VERIFIER_RELEASE_S = 0.6
VOICE_ID_VERIFIER_MIN_RMS = 0.005

# End-of-utterance detection (SmartTurn)
EOU_MODEL = _BASE["eou"]["model"]
EOU_MIN_SAMPLES = _BASE["eou"]["min_s"] * SAMPLE_RATE
EOU_OPTIMAL_SAMPLES = _BASE["eou"]["optimal_s"] * SAMPLE_RATE
EOU_CONFIDENCE_THRESHOLD = _BASE["eou"]["confidence"]
SEMANTIC_MAX_WAIT_CHUNKS = _BASE["eou"]["semantic_max_wait_chunks"]

# Speech segmentation
SAFETY_CHUNKS_BEFORE = _BASE["segment"]["pre_roll_chunks"]
MIN_SEGMENT_DURATION = _BASE["segment"]["min_segment_s"]

# STT
STT_MODEL = _BASE["stt"]["model"]

# TTS
TTS_MODEL = "mlx-community/Kokoro-82M-bf16"
TTS_VOICE = "af_heart"
TTS_SPEED = float(get_config().get("tts", {}).get("speed", 1.2))
TTS_SAMPLE_RATE = 24000

# Polish (transcript cleanup LLM)
POLISH_MODEL = "mlx-community/Qwen2.5-1.5B-Instruct-4bit"

# LLM sentence streaming
LLM_SENTENCE_DELIMITERS = ".!?"
LLM_MIN_TOKENS_FOR_TTS = 3

# Processing
MAX_TRANSCRIPTION_QUEUE_SIZE = 256


# ─────────────────────────────────────────────────────────────────────────────
# Host-adaptive resolution: POLICY in config → real VALUE from this host.
#
# The shipped config.yaml carries POLICY only (e.g. ``input_device:
# system_default``) and never a host-specific device name or operator home.
# A user's NAMED device preferences (and an explicit brain workspace) are
# per-host USER SETTINGS, layered on top of policy and resolved by ONE rule on
# every host — there is no operator/user branch. Layering, lowest precedence
# first:
#
#     built-in policy default
#       → config.yaml (shipped POLICY)
#       → per-host user-settings overlay (state/user_settings.yaml — gitignored,
#         never shipped; a user records their named devices / workspace here)
#       → env vars (BABEL_INPUT_DEVICE / BABEL_OUTPUT_DEVICE /
#         BABEL_LOOPBACK_DEVICE / BABEL_BRAIN_CWD — ergonomic per-host override)
#
# The merged value is an *intent* (token / name / list); the device fields are
# resolved against the live host device list by voice.audio_devices, and the
# brain cwd by resolve_brain_cwd() below. Reuses _deep_merge — no parallel
# mechanism.
# ─────────────────────────────────────────────────────────────────────────────

# Listener device POLICY defaults (shipped intent). "system_default" → the
# host's default device; "auto" loopback → probe for a virtual-audio device and
# disable gracefully if none is present. Never a host-specific literal.
_LISTENER_DEVICE_DEFAULTS: dict = {
    "input_device": "system_default",
    "output_device": "system_default",
    "loopback_device": "auto",
}

# Env overrides for device preferences — the lightest per-host user-settings
# surface (set in a launchd plist / shell), never shipped, never committed.
_DEVICE_ENV = {
    "input_device": "BABEL_INPUT_DEVICE",
    "output_device": "BABEL_OUTPUT_DEVICE",
    "loopback_device": "BABEL_LOOPBACK_DEVICE",
}
_BRAIN_CWD_ENV = "BABEL_BRAIN_CWD"
_USER_SETTINGS_ENV = "BABEL_USER_SETTINGS"

# Tokens that mean "no explicit workspace — use the portable per-install default".
_CWD_DEFAULT_TOKENS = frozenset({"", "default", "system_default", "home", "desktop", "workspace", "~"})

_user_settings: dict | None = None


def _state_root() -> Path:
    """Per-install state root, mirroring capabilities.DEFAULT_STATE_ROOT without
    importing it (keeps config.py dependency-free)."""
    env = os.environ.get("BABEL_STATE_ROOT", "").strip()
    return Path(env).expanduser() if env else _PROJECT_ROOT / "state"


def _user_settings_path() -> Path:
    env = os.environ.get(_USER_SETTINGS_ENV, "").strip()
    return Path(env).expanduser() if env else _state_root() / "user_settings.yaml"


def get_user_settings() -> dict:
    """Load the per-host user-settings overlay (cached). Absent file → ``{}`` so
    a fresh install falls straight through to shipped policy. This file is
    gitignored and excluded from the shipped bundle — a user's named device
    preferences live here, never in the shipped config."""
    global _user_settings
    if _user_settings is None:
        path = _user_settings_path()
        try:
            if path.exists():
                with open(path) as f:
                    _user_settings = yaml.safe_load(f) or {}
            else:
                _user_settings = {}
        except Exception:
            _user_settings = {}
    return _user_settings


def reset_caches() -> None:
    """Drop cached config + user settings (test hook; also lets a long-lived
    process pick up an edited overlay)."""
    global _config, _user_settings
    _config = None
    _user_settings = None


def resolve_listener_devices() -> dict:
    """Effective device PREFERENCES (input/output/loopback) for this host.

    Returns a dict of intents (token / name / list) after layering policy →
    config → user-settings overlay → env. The caller hands each value to
    voice.audio_devices to resolve against the live host device list. The same
    layering runs on every host; the operator's machine differs only in that its
    user-settings overlay names devices that happen to be present.
    """
    merged = _deep_merge(_LISTENER_DEVICE_DEFAULTS, get_config().get("listener", {}) or {})
    # Only the device leaves are host-adaptive; keep just those three.
    merged = {k: merged.get(k, v) for k, v in _LISTENER_DEVICE_DEFAULTS.items()}
    overlay = (get_user_settings().get("listener", {}) or {})
    for key in _LISTENER_DEVICE_DEFAULTS:
        if key in overlay:
            merged[key] = overlay[key]
        env_val = os.environ.get(_DEVICE_ENV[key], "").strip()
        if env_val:
            merged[key] = env_val
    return merged


def portable_default_cwd() -> Path:
    """A per-install workspace that exists on any host: ~/Desktop when present
    (the conventional home), else the user's home directory (always present)."""
    home = Path.home()
    desktop = home / "Desktop"
    return desktop if desktop.is_dir() else home


def resolve_brain_cwd(brain_cfg: dict | None = None) -> Path:
    """Resolve the brain subprocess working directory by the SAME present-or-
    default rule used for audio devices, applied to a directory.

    Precedence (highest first): BABEL_BRAIN_CWD env → user-settings
    ``brain.cwd`` → config.yaml ``brain.cwd``. An explicit path is honored only
    if it EXISTS on this host (so a fresh install that inherited someone's
    literal never spawns into a missing dir); a policy token or a missing path
    falls back to the portable per-install workspace.
    """
    if brain_cfg is None:
        brain_cfg = get_config().get("brain", {}) or {}

    raw = os.environ.get(_BRAIN_CWD_ENV, "").strip() or None
    if raw is None:
        raw = (get_user_settings().get("brain", {}) or {}).get("cwd")
    if raw is None:
        raw = (brain_cfg or {}).get("cwd")

    if raw is not None and str(raw).strip().lower() not in _CWD_DEFAULT_TOKENS:
        candidate = Path(str(raw)).expanduser()
        if candidate.is_dir():
            return candidate  # present named preference → honored
    return portable_default_cwd()
