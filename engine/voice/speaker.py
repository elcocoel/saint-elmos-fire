# Lifted from: Saint Elmo Systems
# Mode: verbatim
# Modifications: none to the code
#   Saint Elmo Systems adapted it from jarvis-v3 (https://github.com/mp-web3/jarvis-v3, MIT).
"""TTS using mlx-audio Kokoro — pure MLX, no PyTorch GPU contention.

Singleton model with explicit preload.

TWO RATES, AND ONLY ONE OF THEM IS DURABLE. ``render_speech`` answers at the
MODEL's own rate and consults no hardware. ``render`` is the LOCAL PLAYBACK
projection of that, resampled to whatever output device this Mac happens to
have attached. Speech that is transmitted or committed takes the first.

A device is a projection, never an authority: pairing ``render()``
(device-resampled, "48kHz for AirPods") with ``get_sample_rate()`` (the
device's) would commit speech at the operator's *speaker* rate, a fact scoped
to whatever is plugged into this Mac.
"""

import io
import sys
import logging
import random
import re
from dataclasses import dataclass

import numpy as np

logger = logging.getLogger(__name__)

_model = None
_sample_rate = 24000

#: THE container every transmitted or committed speech byte is encoded in. One
#: encoder serves the wire and the durable pool, so a segment recovered by
#: cursor is byte-identical to the one that was heard live.
SPEECH_MIME = "audio/ogg; codecs=opus"

#: Opus accepts these and no others; libsndfile RAISES on anything else. Not a
#: detail: ``get_sample_rate()`` answers an output *device's* rate, and 44100 —
#: the commonest consumer rate there is — is not on this list.
_OPUS_SAMPLE_RATES = (8000, 12000, 16000, 24000, 48000)


@dataclass(frozen=True, slots=True)
class VoiceSpec:
    """The language metadata that must travel with a Kokoro speaker embedding."""

    label: str
    language: str
    locale: str
    lang_code: str


def _voice_group(
    *,
    language: str,
    locale: str,
    lang_code: str,
    voices: tuple[tuple[str, str], ...],
) -> dict[str, VoiceSpec]:
    return {
        voice_id: VoiceSpec(
            label=label,
            language=language,
            locale=locale,
            lang_code=lang_code,
        )
        for voice_id, label in voices
    }


# Kokoro's complete 54-voice catalog. A voice and its phonemizer language are a
# single choice: feeding (for example) a Spanish embedding through English G2P
# is precisely the accented-output failure this metadata prevents.
VOICE_SPECS: dict[str, VoiceSpec] = {
    **_voice_group(
        language="English",
        locale="en-US",
        lang_code="a",
        voices=(
            ("af_alloy", "Alloy (balanced)"),
            ("af_aoede", "Aoede (lyrical)"),
            ("af_heart", "Heart (warm)"),
            ("af_bella", "Bella (clear)"),
            ("af_jessica", "Jessica (smooth)"),
            ("af_kore", "Kore (focused)"),
            ("af_nicole", "Nicole (bright)"),
            ("af_nova", "Nova (clean)"),
            ("af_river", "River (easy)"),
            ("af_sarah", "Sarah (natural)"),
            ("af_sky", "Sky (light)"),
            ("am_adam", "Adam (calm)"),
            ("am_echo", "Echo (direct)"),
            ("am_eric", "Eric"),
            ("am_fenrir", "Fenrir"),
            ("am_liam", "Liam"),
            ("am_michael", "Michael (steady)"),
            ("am_onyx", "Onyx (dark)"),
            ("am_puck", "Puck"),
            ("am_santa", "Santa (round)"),
        ),
    ),
    **_voice_group(
        language="English",
        locale="en-GB",
        lang_code="b",
        voices=(
            ("bf_alice", "Alice (gentle)"),
            ("bf_emma", "Emma (crisp)"),
            ("bf_isabella", "Isabella (rich)"),
            ("bf_lily", "Lily (soft)"),
            ("bm_daniel", "Daniel"),
            ("bm_fable", "Fable"),
            ("bm_george", "George (warm)"),
            ("bm_lewis", "Lewis (precise)"),
        ),
    ),
    **_voice_group(
        language="Spanish",
        locale="es-ES",
        lang_code="e",
        voices=(("ef_dora", "Dora"), ("em_alex", "Alex"), ("em_santa", "Santa")),
    ),
    **_voice_group(
        language="French",
        locale="fr-FR",
        lang_code="f",
        voices=(("ff_siwis", "Siwis"),),
    ),
    **_voice_group(
        language="Hindi",
        locale="hi-IN",
        lang_code="h",
        voices=(
            ("hf_alpha", "Alpha"),
            ("hf_beta", "Beta"),
            ("hm_omega", "Omega"),
            ("hm_psi", "Psi"),
        ),
    ),
    **_voice_group(
        language="Italian",
        locale="it-IT",
        lang_code="i",
        voices=(("if_sara", "Sara"), ("im_nicola", "Nicola")),
    ),
    **_voice_group(
        language="Japanese",
        locale="ja-JP",
        lang_code="j",
        voices=(
            ("jf_alpha", "Alpha"),
            ("jf_gongitsune", "Gongitsune"),
            ("jf_nezumi", "Nezumi"),
            ("jf_tebukuro", "Tebukuro"),
            ("jm_kumo", "Kumo"),
        ),
    ),
    **_voice_group(
        language="Brazilian Portuguese",
        locale="pt-BR",
        lang_code="p",
        voices=(("pf_dora", "Dora"), ("pm_alex", "Alex"), ("pm_santa", "Santa")),
    ),
    **_voice_group(
        language="Mandarin Chinese",
        locale="zh-CN",
        lang_code="z",
        voices=(
            ("zf_xiaobei", "Xiaobei"),
            ("zf_xiaoni", "Xiaoni"),
            ("zf_xiaoxiao", "Xiaoxiao"),
            ("zf_xiaoyi", "Xiaoyi"),
            ("zm_yunjian", "Yunjian"),
            ("zm_yunxi", "Yunxi"),
            ("zm_yunxia", "Yunxia"),
            ("zm_yunyang", "Yunyang"),
        ),
    ),
}

# Japanese and Mandarin need Misaki tokenizer extras that are deliberately not
# part of the current voice installation. Keep their metadata authoritative,
# but do not advertise voices that this host cannot yet render.
_ENABLED_LANG_CODES = frozenset({"a", "b", "e", "f", "h", "i", "p"})

# Compatibility surface used by agent settings validation and /voices. It is
# derived from VOICE_SPECS so catalog labels and render routing cannot drift.
VOICE_POOL: dict[str, str] = {
    voice_id: f"{spec.label} — {spec.locale}"
    for voice_id, spec in VOICE_SPECS.items()
    if spec.lang_code in _ENABLED_LANG_CODES
}


#: THE speaking voice a conversation gets when nothing chose one.
#:
#: It was a bare ``"af_heart"`` literal repeated at every fallback site, which is
#: fine until a surface has to TELL someone what they will hear: a picker showing
#: "— pick a voice —" over a runtime that speaks `af_heart` is a surface lying
#: about its own output. Named here, beside the pool it belongs
#: to, so the value a door reports and the value TTS renders are one fact rather
#: than two literals that agree today.
DEFAULT_VOICE_ID = "af_heart"


def get_voices() -> list[dict]:
    """Return the voice catalog as a list of {id, label} dicts. Read from runtime pool — no filesystem read."""
    return [{"id": vid, "label": label} for vid, label in VOICE_POOL.items()]


# ── provider-aware voice resolution ────────────────────────────────────────────
#
# `voice_id` used to silently mean "a Kokoro voice" everywhere it was read: seven
# near-identical call sites substituted `af_heart` on any miss against VOICE_POOL,
# whether the agent's provider was Kokoro or not. Hoisted here once so a provider
# check is never re-authored (and never forgotten) at a call site again.
#
# kokoro's own behaviour is UNCHANGED by design — completing `voice_provider`
# with the value absence already resolved to makes this
# behaviour-preserving by construction. Any other provider falls outside the
# Kokoro pool's authority entirely: it must neither substitute af_heart nor be
# rejected against a catalog that was never meant to judge it. Witnessing a
# non-kokoro voice against the caller's own credentials is not done here.


def resolve_voice_id(voice_id: str | None, voice_provider: str | None = "kokoro") -> str:
    """Resolve a voice_id for RENDER, provider-aware.

    kokoro (the default): unknown/absent voice_id falls back to the first
    VOICE_POOL entry — today's behaviour, verbatim. Any other provider: the
    value passes through unchanged; substituting af_heart would silently
    render a person's chosen realtime voice as a Kokoro one.
    """
    if (voice_provider or "kokoro") != "kokoro":
        return voice_id or ""
    if voice_id in VOICE_POOL:
        return voice_id
    return next(iter(VOICE_POOL), "af_heart")


def voice_id_is_known(voice_id: str, voice_provider: str | None = "kokoro") -> bool:
    """Whether voice_id is a value its provider will accept, provider-aware.

    kokoro voice_ids are checked against VOICE_POOL, the only catalog this
    engine owns. Any other provider's voice_id is accepted as-is here —
    rejecting it against the Kokoro pool would recreate the exact bug this
    program exists to close (offering/refusing a value the credential, not
    Kokoro, is the authority on).
    """
    if (voice_provider or "kokoro") != "kokoro":
        return True
    return voice_id in VOICE_POOL

# Pre-rendered acknowledgment audio cache (populated by preload_acknowledgments)
_ack_cache: list[np.ndarray] = []

# Phrases to sanitize from TTS input
_TTS_SANITIZE = [
    (re.compile(r"```[\s\S]*?```"), ""),                      # code blocks → remove
    (re.compile(r"\*\*(.+?)\*\*"), r"\1"),                    # **bold** → bold
    (re.compile(r"\*(.+?)\*"), r"\1"),                        # *italic* → italic
    (re.compile(r"`([^`]+)`"), r"\1"),                        # `code` → code
    (re.compile(r"^#{1,6}\s+", re.MULTILINE), ""),            # ## headers → remove marker
    (re.compile(r"^[-*]\s+", re.MULTILINE), ""),              # - bullets → remove marker
    (re.compile(r"^\d+\.\s+", re.MULTILINE), ""),             # 1. numbered → remove marker
    (re.compile(r"^\|?[-:|]+\|[-:|]+\|?\s*$", re.MULTILINE), ""),  # table separator rows
    (re.compile(r"\|"), ", "),                                 # | pipe (tables) → comma
    (re.compile(r",\s*,"), ","),                               # collapse double commas
    (re.compile(r"[→←]"), ""),                                 # arrows → remove
    (re.compile(r"—"), ", "),                                   # em dash → comma pause
    (re.compile(r"--+"), ", "),                                 # double dash → comma pause
    (re.compile(r"https?://\S+"), ""),                         # URLs → remove
    (re.compile(r"^\s*,\s*", re.MULTILINE), ""),               # lines starting with comma
    (re.compile(r",\s*$", re.MULTILINE), ""),                  # trailing commas on lines
    (re.compile(r"\s{2,}"), " "),                              # collapse whitespace
    (re.compile(r"\n{3,}"), "\n\n"),                           # collapse blank lines
]

_ACK_PHRASES = [
    "Okay.",
    "Right.",
    "Got it.",
    "Let me check.",
    "One moment.",
    "Let me think.",
    "Sure.",
    "On it.",
]


_SPEECH_SENTENCE_BOUNDARY = re.compile(r"[.!?](?:[\"'’”\)\]]*)\s+")
_SPEECH_ABBREVIATIONS = frozenset(
    {"mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.", "vs.", "etc."}
)


class SpeechPhraseStream:
    """Turn arbitrary text deltas into bounded, natural TTS phrases.

    Provider delta boundaries carry no linguistic meaning. This buffer releases
    completed sentences as soon as they exist, keeps partial prose until the next
    delta, and bounds punctuation-free prose at a word boundary. A fenced code
    block is held until it closes so a provider cannot make source code audible
    merely by splitting the fence across deltas.
    """

    def __init__(self, *, max_chars: int = 360) -> None:
        if max_chars < 16:
            raise ValueError("speech phrase max_chars must be at least 16")
        self._max_chars = max_chars
        self._pending = ""

    @staticmethod
    def _outside_code_fence(value: str) -> bool:
        return value.count("```") % 2 == 0

    @staticmethod
    def _ends_an_abbreviation(value: str, boundary: re.Match[str]) -> bool:
        candidate = value[: boundary.end()].rstrip()
        token = candidate.rsplit(maxsplit=1)[-1].rstrip("\"'’”)]").lower()
        return token in _SPEECH_ABBREVIATIONS or re.fullmatch(
            r"(?:[a-z]\.){2,}", token
        ) is not None

    def feed(self, delta: str) -> list[str]:
        if delta:
            self._pending += delta
        released: list[str] = []

        while self._pending:
            boundary = next(
                (
                    match
                    for match in _SPEECH_SENTENCE_BOUNDARY.finditer(self._pending)
                    if self._outside_code_fence(self._pending[: match.end()])
                    and not self._ends_an_abbreviation(self._pending, match)
                ),
                None,
            )
            if boundary is not None:
                phrase = self._pending[: boundary.end()].strip()
                self._pending = self._pending[boundary.end() :]
                if phrase:
                    released.append(phrase)
                continue

            if (
                len(self._pending) > self._max_chars
                and self._outside_code_fence(self._pending[: self._max_chars])
            ):
                split_at = self._pending.rfind(" ", 0, self._max_chars + 1)
                if split_at <= 0:
                    split_at = self._max_chars
                phrase = self._pending[:split_at].strip()
                self._pending = self._pending[split_at:].lstrip()
                if phrase:
                    released.append(phrase)
                continue
            break

        return released

    def finish(self) -> list[str]:
        tail = self._pending
        self._pending = ""
        if not self._outside_code_fence(tail):
            tail = tail[: tail.rfind("```")]
        tail = tail.strip()
        return [tail] if tail else []


def sanitize_for_tts(text: str) -> str:
    """Strip markdown and special characters so TTS reads naturally."""
    # Text is normally split at the model-output source. Keep the same generic
    # parser here as a defensive last boundary for any legacy/future caller that
    # hands TTS an unsplit whole response.
    from voice.silent_blocks import strip_card_blocks

    text = strip_card_blocks(text)
    for pattern, replacement in _TTS_SANITIZE:
        text = pattern.sub(replacement, text)
    return text.strip()


def _get_model(model_name: str | None = None):
    global _model, _sample_rate
    if _model is None:
        from fire_engine.desktop_platform import mlx_runtimes
        if not mlx_runtimes():
            from tools.desktop_speech import Kokoro
            _model = Kokoro()
            _sample_rate = 24000
            return _model
        from mlx_audio.tts.utils import load_model
        from voice.config import TTS_MODEL, TTS_SAMPLE_RATE
        from tools.espeak_data import fit

        fit()  # espeak finds the wheel's data wherever the venv lives (a long path fell back to the CI's own folder)

        name = model_name or TTS_MODEL
        logger.info("Loading TTS model: %s", name)
        _model = load_model(name)
        _sample_rate = TTS_SAMPLE_RATE
        logger.info("TTS model ready")
    return _model


def preload(model_name: str | None = None):
    """Pre-load model and warm up pipeline (avoids first-call latency)."""
    from voice.config import TTS_VOICE

    model = _get_model(model_name)
    for _ in model.generate(".", voice=TTS_VOICE, speed=1.0, lang_code="a"):
        pass
    logger.info("TTS pipeline warmed up")


def preload_acknowledgments():
    """Pre-render acknowledgment phrases so they can be played instantly."""
    from voice.config import TTS_SPEED, TTS_VOICE

    global _ack_cache
    if _ack_cache:
        return  # already cached

    logger.info("Pre-rendering %d acknowledgment phrases...", len(_ACK_PHRASES))
    for phrase in _ACK_PHRASES:
        audio = render(phrase, voice=TTS_VOICE, speed=TTS_SPEED)
        if audio is not None:
            _ack_cache.append(audio)
    logger.info("Acknowledgments cached: %d clips", len(_ack_cache))


def get_random_ack() -> np.ndarray | None:
    """Return a random pre-rendered acknowledgment audio clip."""
    if not _ack_cache:
        return None
    return random.choice(_ack_cache)


def _device_sample_rate() -> int:
    """This machine's output-device rate. LOCAL PLAYBACK ONLY.

    Scoped to whatever is plugged in right now. It may never reach a durable
    artifact, a network encoder, or anything a second machine will read.
    """
    import sounddevice as sd

    out_dev = sd.default.device[1] if sd.default.device[1] is not None else sd.default.device
    return int(sd.query_devices(out_dev, "output")["default_samplerate"])


def get_sample_rate() -> int:
    """Return actual playback sample rate (resampled if device differs)."""
    return _device_sample_rate()


def speech_sample_rate() -> int:
    """The rate the RENDERER produces. The durable rate. No device is consulted."""
    return _sample_rate


def _resample(samples: np.ndarray, source_rate: int, target_rate: int) -> np.ndarray:
    if source_rate == target_rate:
        return samples
    from math import gcd

    from voice.resample import resample_poly

    if not np.issubdtype(samples.dtype, np.floating):
        # An integer PCM buffer resampled as-is comes back as float in ±32768
        # and every encoder downstream reads float as full-scale ±1.0 — total
        # clipping, not a rounding error. Normalise before the filter, once.
        samples = samples.astype(np.float32) / 32768.0
    divisor = gcd(source_rate, target_rate)
    return resample_poly(samples, target_rate // divisor, source_rate // divisor)


def encode_speech(samples: np.ndarray, sample_rate: int) -> bytes:
    """Encode speech ONCE, as Ogg Opus. THE encoder — wire and durable pool both.

    Rates Opus cannot take are resampled HERE, in the one place the constraint
    is known, rather than guarded at each call site. That is not defensive
    padding: ``_send_tts`` encoded at ``get_sample_rate()``, so on any Mac whose
    output device runs at 44100 this raised ``LibsndfileError`` *before*
    ``_commit_speech`` — every reply silent, nothing durable, and the only
    witness a generic ``TTS failed``.
    """
    import soundfile as sf

    if sample_rate not in _OPUS_SAMPLE_RATES:
        target = next(
            (rate for rate in _OPUS_SAMPLE_RATES if rate > sample_rate),
            _OPUS_SAMPLE_RATES[-1],
        )
        logger.info("resampling speech %d Hz -> %d Hz for Opus", sample_rate, target)
        samples = _resample(samples, sample_rate, target)
        sample_rate = target
    output = io.BytesIO()
    sf.write(output, samples, sample_rate, format="OGG", subtype="OPUS")
    return output.getvalue()


def render_speech_bytes(
    text: str,
    voice: str = "af_heart",
    voice_id: str | None = None,
    lang_code: str | None = None,
    speed: float | None = None,
    lang: str | None = None,
) -> bytes | None:
    """Render speech and encode it for transmission and durable commit.

    THE call every producer of network-bound or committed speech makes. Render
    and encode happen together, on one worker thread, so no caller can pair a
    rendered buffer with a rate it did not come from — which is exactly how the
    output device's rate reached the durable pool.
    """
    audio = render_speech(text, voice, voice_id, lang_code, speed, lang)
    if audio is None:
        return None
    return encode_speech(audio, speech_sample_rate())


def render(
    text: str,
    voice: str = "af_heart",
    voice_id: str | None = None,
    lang_code: str | None = None,
    speed: float | None = None,
    lang: str | None = None,
) -> np.ndarray | None:
    """Render speech resampled for THIS machine's output device.

    LOCAL PLAYBACK ONLY (``speak``). Anything transmitted or committed takes
    ``render_speech``/``render_speech_bytes`` instead — see the module docstring.
    """
    audio = render_speech(text, voice, voice_id, lang_code, speed, lang)
    if audio is None:
        return None
    # Resample to device native rate (48kHz for AirPods)
    return _resample(audio, _sample_rate, _device_sample_rate())


def render_speech(
    text: str,
    voice: str = "af_heart",
    voice_id: str | None = None,
    lang_code: str | None = None,
    speed: float | None = None,
    lang: str | None = None,
) -> np.ndarray | None:
    """Render text to PCM float32 at the MODEL's own rate. Returns None on failure.

    NO DEVICE IS CONSULTED. This is the buffer that may be encoded, transmitted,
    and committed; ``render`` is its local-playback projection.

    voice_id takes precedence over voice when provided; falls back to first pool entry if unknown.
    A known voice selects its matching Kokoro phonemizer unless lang_code is explicit.
    """
    from fire_engine.desktop_platform import mlx_runtimes
    on_mlx = mlx_runtimes()
    if on_mlx:
        import mlx.core as mx
    from voice.config import TTS_SPEED, get_config

    if voice_id is not None:
        if voice_id in VOICE_POOL:
            voice = voice_id
        else:
            fallback = next(iter(VOICE_POOL), "af_heart")
            logger.warning("Unknown voice_id %s, falling back to %s", voice_id, fallback)
            voice = fallback

    if speed is None:
        speed = TTS_SPEED

    model = _get_model()

    # Bilingual voice selection
    if lang is not None:
        config = get_config()
        voices_cfg = config.get("tts", {}).get("voices", {})
        if lang in voices_cfg:
            voice = voices_cfg[lang].get("voice", voice)
            lang_code = voices_cfg[lang].get("lang_code", lang_code)

    if lang_code is None:
        spec = VOICE_SPECS.get(voice)
        lang_code = spec.lang_code if spec is not None else "a"

    segments = []
    for result in model.generate(text, voice=voice, speed=speed, lang_code=lang_code):
        audio = result.audio
        if on_mlx and isinstance(audio, mx.array):
            audio = np.array(audio)
        segments.append(audio.flatten())

    if not segments:
        logger.warning("TTS produced no audio for: %s", text[:60])
        return None

    return np.concatenate(segments).astype(np.float32)


def speak(text: str, lang: str = "en"):
    """Render and play TTS audio (blocking)."""
    import sounddevice as sd

    audio = render(text, lang=lang)
    if audio is None:
        return
    sd.play(audio, samplerate=get_sample_rate())
    sd.wait()
