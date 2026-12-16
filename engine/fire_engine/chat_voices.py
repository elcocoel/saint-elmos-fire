"""Voice per chat: which Kokoro voice speaks each Orca chat.

Stored locally in ``<state>/chat_voices.json`` as ``{sessionId: voiceId}``; no entry means the
default voice (what Fire speaks today, ``af_heart``). The speech path reads the store on every
phrase, so a change applies from the next phrase without a restart. Only the voice argument of
``speak`` changes; the pipeline, phrase splitting and playback are Fire's, untouched.

The catalog is the voices this install ships (``fire_engine.kokoro_roster.SHIPPED``: ``voice.speaker.VOICE_POOL``,
the enabled Kokoro languages, less the five it leaves out), each with its language and gender. Kokoro names the gender in the
voice id (second letter: ``f`` or ``m``).
"""

from __future__ import annotations

import json
import logging
import os
import threading
from pathlib import Path

from fire_engine.kokoro_roster import SHIPPED
from voice.speaker import DEFAULT_VOICE_ID, VOICE_SPECS

logger = logging.getLogger(__name__)

STATE_FILE = "chat_voices.json"
#: Kokoro's own default, set by the voice picker's "All chats": ``{"default": "<voice id>"}``. With no
#: file, or a voice no longer in the pool, the default is Fire's (``af_heart``), as before.
DEFAULT_FILE = "chat_voices_default.json"

#: One short line per language for the preview, so each voice is judged in its own language.
PREVIEW_TEXT = {
    "en-US": "Hello, I'm your voice assistant. The build passed and the pull request is ready for review.",
    "en-GB": "Hello, I'm your voice assistant. The build passed and the pull request is ready for review.",
    "es-ES": "Hola, soy tu asistente de voz. La compilación ha pasado y la solicitud está lista para revisión.",
    "fr-FR": "Bonjour, je suis votre assistant vocal. La compilation a réussi et la demande est prête à être relue.",
    "hi-IN": "नमस्ते, मैं आपका वॉइस असिस्टेंट हूँ। बिल्ड सफल रहा।",
    "it-IT": "Ciao, sono il tuo assistente vocale. La compilazione è riuscita e la richiesta è pronta per la revisione.",
    "pt-BR": "Olá, sou o seu assistente de voz. A compilação passou e o pedido está pronto para revisão.",
}


def gender_of(voice_id: str) -> str:
    return "female" if voice_id[1:2] == "f" else "male"


def _split_label(label: str) -> tuple[str, str]:
    """'Heart (warm)' -> ('Heart', 'warm'); 'Eric' -> ('Eric', '')."""
    if " (" in label and label.endswith(")"):
        name, _, rest = label.partition(" (")
        return name, rest[:-1]
    return label, ""


def voice_catalog() -> list[dict]:
    """Every voice this install ships, in the picker's order (language, then catalog order)."""
    out = []
    for voice_id in SHIPPED:
        spec = VOICE_SPECS[voice_id]
        name, description = _split_label(spec.label)
        if spec.locale == "pt-BR" and not description:  # which Portuguese, exactly
            description = "Brazilian Portuguese"
        out.append(
            {
                "id": voice_id,
                "name": name,
                "description": description,
                "language": spec.language,
                "locale": spec.locale,
                "langCode": spec.lang_code,
                "gender": gender_of(voice_id),
                "default": voice_id == DEFAULT_VOICE_ID,
            }
        )
    return out


def preview_text_for(voice_id: str) -> str:
    spec = VOICE_SPECS[voice_id]
    return PREVIEW_TEXT.get(spec.locale) or PREVIEW_TEXT.get(spec.locale.split("-")[0]) or PREVIEW_TEXT["en-US"]


class UnknownVoice(ValueError):
    """The voice id is not one this install can render."""


class ChatVoices:
    """Kokoro's store. Another voice engine's store (``fire_engine.chatterbox.ChatterboxVoices``) is a
    subclass with its own file, its own voices and its own default; a chat keeps one choice per engine."""

    state_file = STATE_FILE
    default_file = DEFAULT_FILE

    def __init__(self, state_root: Path | str | None = None) -> None:
        if state_root is None:
            from voice.capabilities import DEFAULT_STATE_ROOT

            state_root = DEFAULT_STATE_ROOT
        self.state_root = Path(state_root)
        self._path = self.state_root / self.state_file
        self._lock = threading.Lock()
        self._voices: dict[str, str] = self._load()

    # ── persistence ────────────────────────────────────────────────────────

    def _load(self) -> dict[str, str]:
        try:
            raw = json.loads(self._path.read_text())
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):
            logger.warning("chat voices: %s is unreadable; using the default voice everywhere", self._path)
            return {}
        if not isinstance(raw, dict):
            return {}
        return {str(k): v for k, v in raw.items() if isinstance(v, str)}

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_name(self._path.name + ".tmp")
        tmp.write_text(json.dumps(self._voices, indent=1, sort_keys=True))
        os.replace(tmp, self._path)

    # ── the engine's voices ────────────────────────────────────────────────

    def pool(self):
        """The voice ids this store accepts (and speaks: a stored id outside it reads as the default)."""
        return SHIPPED

    def shipped_default(self) -> str:
        """The default before "All chats" sets one."""
        return DEFAULT_VOICE_ID

    def default_voice(self) -> str:
        """The shipped default, unless "All chats" set another (``chat_voices_default.json``)."""
        try:
            raw = json.loads((self.state_root / self.default_file).read_text())
        except (OSError, ValueError):
            return self.shipped_default()
        chosen = raw.get("default") if isinstance(raw, dict) else None
        return chosen if isinstance(chosen, str) and chosen in self.pool() else self.shipped_default()

    def set_default(self, voice_id: str) -> str:
        """The voice every chat that chose none speaks in, on this engine ("All chats")."""
        if voice_id not in self.pool():
            raise UnknownVoice(f"{voice_id!r} is not a voice this install can speak")
        self._save_default(voice_id)
        return voice_id

    def _save_default(self, voice_id: str) -> None:
        path = self.state_root / self.default_file
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps({"default": voice_id}))
        os.replace(tmp, path)

    def catalog(self) -> list[dict]:
        return voice_catalog()

    def resolve(self, voice_id: str | None) -> str:
        """The voice a phrase asked to speak in ``voice_id`` (None = the chat's default) is spoken in: one the roster
        doesn't ship (one of the five taken out) is the chat's default; an unknown id keeps Fire's rule."""
        from fire_engine.kokoro_roster import EXCLUDED
        from voice.speaker import resolve_voice_id

        voice_id = None if voice_id in EXCLUDED else voice_id
        return resolve_voice_id(voice_id or self.default_voice())

    # ── use ────────────────────────────────────────────────────────────────

    def get(self, session_id: str) -> str | None:
        """The chat's chosen voice, or None when it uses the default (or its choice is no longer valid)."""
        voice = self._voices.get(session_id)
        return voice if voice in self.pool() else None

    def effective(self, session_id: str) -> str:
        return self.get(session_id) or self.default_voice()

    def set(self, session_id: str, voice_id: str | None) -> str | None:
        """Choose a voice for a chat; None (or the empty string) returns it to the default."""
        if voice_id in (None, ""):
            with self._lock:
                if self._voices.pop(session_id, None) is not None:
                    self._save()
            return None
        if voice_id not in self.pool():
            raise UnknownVoice(f"{voice_id!r} is not a voice this install can speak")
        with self._lock:
            self._voices[session_id] = voice_id
            self._save()
        return voice_id

    def view(self, session_id: str) -> dict:
        voice = self.get(session_id)
        default = self.default_voice()
        return {"sessionId": session_id, "voice": voice, "effective": voice or default, "default": default}
