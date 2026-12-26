"""Every voice engine the app speaks with, in one table: every option is in
the app, with a way to choose.

* **Kokoro** (in the engine, ``voice.speaker``) and **Chatterbox** (``fire_engine.chatterbox``): entries around their own
  code, which doesn't change.
* **VoxCPM2** (4-bit, mlx-audio 0.6.5 on ``.venv-asr-latest``): clones the recordings in its voices folder, else Chatterbox's.
* **KittenTTS 2 mini** (ONNX on the CPU, ``.venv-kitten``, torch-free): Fire's own voices, 4 to 8 a language
  (``fire_engine/boxes/kitten_voices.json``), ``kitten:<lang>.<key>``. Each is authored from a tuned English
  recipe: a blend of Kitten's presets (their style packs mixed row by row, pulled 30% toward the language's average
  voice), a speed that gives every language the pace that English has, and a gain to -23 LUFS; each passed an automatic
  screen (words heard back, pace, loudness, no clipping or garble). Kitten's raw presets aren't offered. Japanese and
  Korean are left out (Japanese needs 254 MB more of G2P packages; neither has voice packs in the box).
* **Fish Audio Drama 3** (4-bit, mlx-audio 0.6.5): clones the recordings in its voices folder, each a WAV and its words.

A voice id names its engine by its prefix (none for Kokoro). Each engine keeps its per-chat choice in its own store
(``<state>/chat_voices_<engine>.json``) and its "All chats" default beside it (``chat_voices_<engine>_default.json``),
never in ``engine/models``. The three new engines speak through one worker (``tools/tts_worker.py``), one warm process
per engine, started when something asks it to speak. Chatterbox, VoxCPM2 and Fish take 5-28 GB while loaded, so
starting one closes the others' workers (``make_room``); Kokoro and Kitten are small and stay.
"""

from __future__ import annotations

from fire_engine.worker_process import group_options

import asyncio
import json
import logging
import os
import re
import tempfile
import time
import uuid
from functools import lru_cache, partial
from pathlib import Path

import numpy as np

from fire_engine import chatterbox
from fire_engine.chat_voices import ChatVoices, UnknownVoice

logger = logging.getLogger(__name__)

SERVER = Path(__file__).resolve().parents[1]  # engine/
TTS_WORKER = SERVER / "tools" / "tts_worker.py"

ENGINE_IDS = ("kokoro", "chatterbox", "voxcpm2", "kitten", "fish")
#: The engines this table adds beside Kokoro and Chatterbox.
NEW = ("voxcpm2", "kitten", "fish")
#: 5-28 GB while loaded: one at a time.
HEAVY = frozenset({"chatterbox", "voxcpm2", "fish"})

#: A voice id's group -> a chat's language. Portuguese is one language:
#: VoxCPM2 lists the Portugal group's and Brazil's voices together, each saying which Portuguese it is.
GROUP_LANGUAGE = {"EN": "en", "PT": "pt", "BR": "pt", "ES": "es", "SV": "sv", "DA": "da", "FR": "fr", "DE": "de",
                  "IT": "it", "NL": "nl", "FI": "fi", "PL": "pl", "NO": "no", "HI": "hi", "JA": "ja", "ZH": "zh"}
GROUP_NOTE = {"PT": chatterbox.EUROPEAN, "BR": chatterbox.BRAZILIAN}
#: Kitten's languages here (its 16 less Japanese and Korean, whose G2P downloads a dictionary at first use).
KITTEN_SPEAKS = frozenset({"en", "de", "es", "it", "pt", "ru", "hi", "da", "fi", "fr", "nl", "sv", "sw", "tr"})
#: Fish's own voices, by seed: none until a seed is shown to hold one voice across phrases. Tried (seeds 7, 42 and
#: 1234, three phrases each, no reference, ECAPA similarity): the same seed scored 0.21-0.48 across phrases (Fire's
#: same-speaker line is 0.40), different seeds 0.34 on average; a seed is not a voice.
FISH_SEEDS: tuple[int, ...] = ()
PREVIEW_TEXT = chatterbox.PREVIEW_TEXT


def _all_languages() -> frozenset[str]:
    """The 23 a chat can be in (``chat_speech.LANGUAGES``): VoxCPM2's 30 and Fish's 83 cover every one."""
    return frozenset(chatterbox.LANGUAGES)


def _stamp(path: Path) -> tuple | None:
    try:
        stat = path.stat()
    except OSError:
        return None
    return stat.st_mtime_ns, stat.st_size


def _layout():
    from fire_engine.boxes.layout import Layout

    return Layout.for_engine()


def _recipe(box_id: str):
    from fire_engine.boxes import recipes as rc

    return rc.load(box_id)


def snapshot(box_id: str, layout=None) -> Path:
    """The pinned snapshot folder a box's model files land in (the Hugging Face cache, at the recipe's revision)."""
    from fire_engine.boxes import recipes as rc

    layout = layout or _layout()
    first = next(f for f in _recipe(box_id).files if f["source"] == "hf" and not f.get("dest"))
    return rc.repo_dir(layout, first["repo"]) / "snapshots" / first["rev"]


# ── the stores ──────────────────────────────────────────────────────────────


class EngineVoices(ChatVoices):
    """Which voice of one of the new engines speaks each chat (``<state>/chat_voices_<engine>.json``), and its "All
    chats" default (``chat_voices_<engine>_default.json``). A chat keeps one choice per engine."""

    def __init__(self, engine: "WorkerEngine", state_root: Path | str | None = None) -> None:
        self.engine = engine
        self.state_file = f"chat_voices_{engine.id}.json"
        self.default_file = f"chat_voices_{engine.id}_default.json"
        super().__init__(state_root)
        _registered[engine.id] = self

    def pool(self):
        return set(self.engine.voice_ids())

    def shipped_default(self) -> str:
        return self.engine.first_voice()

    def catalog(self) -> list[dict]:
        default = self.default_voice()
        return [{**row, "default": row["id"] == default} for row in self.engine.catalog()]

    def resolve(self, voice_id: str | None) -> str:
        """A voice of this engine on this disk as it is; a Kokoro voice as it is (a phrase first spoken in Kokoro is
        spoken in Kokoro again); anything else (None, an unknown id) this engine's default."""
        return self.engine.resolve(voice_id, default=self.default_voice())


#: The store each new engine was last given (one state folder per engine process), for a phrase that names no voice.
_registered: dict[str, EngineVoices] = {}


# ── the engines ─────────────────────────────────────────────────────────────


class Engine:
    id = ""
    label = ""
    prefix = ""
    clones = False
    #: One plain line, for the stack's description.
    description = ""

    @property
    def heavy(self) -> bool:
        return self.id in HEAVY

    @property
    def languages(self) -> frozenset[str]:
        return frozenset()

    def owns(self, voice_id: str | None) -> bool:
        return bool(voice_id) and bool(self.prefix) and str(voice_id).startswith(self.prefix)

    def availability(self) -> tuple[bool, str | None]:
        return True, None

    def installed(self) -> bool:
        return self.availability()[0]

    def voice_language(self, voice_id: str | None) -> str | None:
        return None

    def ref_stamp(self, voice_id: str | None) -> str:
        return ""

    def warm(self, resources) -> None:
        return None


def look_for_damage(engine_id: str, status: str) -> None:
    """A voice that couldn't load: a damaged file of it is fetched again (``boxes/damage.py``)."""
    if status.startswith("error"):
        from fire_engine.boxes.damage import suspect

        suspect(engine_id)


class KokoroEngine(Engine):
    id, label = "kokoro", "Kokoro"
    description = "Kokoro 82M voice"

    @property
    def languages(self) -> frozenset[str]:
        from fire_engine.chat_speech import KOKORO_SPEAKS

        return frozenset(KOKORO_SPEAKS)

    def owns(self, voice_id: str | None) -> bool:
        return bool(voice_id) and not any(e.owns(voice_id) for e in ENGINES.values() if e is not self)

    def availability(self) -> tuple[bool, str | None]:
        from fire_engine.boxes.receipts import boxes_ready

        return boxes_ready(["kokoro"])

    def voice_language(self, voice_id: str | None) -> str | None:
        from fire_engine.chat_speech import kokoro_language

        return kokoro_language(voice_id) if voice_id else None

    async def render_bytes(self, resources, text: str, voice_id: str, language: str | None = None) -> bytes | None:
        return await chatterbox.render_bytes(resources, text, voice_id, language=language)


class ChatterboxEngine(Engine):
    id, label, prefix, clones = "chatterbox", "Chatterbox", chatterbox.PREFIX, True
    description = "Chatterbox Multilingual V3 voice"

    @property
    def languages(self) -> frozenset[str]:
        return chatterbox.speaks()

    def availability(self) -> tuple[bool, str | None]:
        return chatterbox.availability()

    def voice_language(self, voice_id: str | None) -> str | None:
        return chatterbox.voice_language(voice_id)

    def ref_stamp(self, voice_id: str | None) -> str:
        return chatterbox.ref_stamp(voice_id)

    async def render_bytes(self, resources, text: str, voice_id: str, language: str | None = None) -> bytes | None:
        make_room(resources, self.id)
        return await chatterbox.render_bytes(resources, text, voice_id, language=language)


class WorkerEngine(Engine):
    """An engine that speaks through ``tools/tts_worker.py`` (``family``) on its box's venv."""

    family = ""
    #: Seconds to wait for the worker's "ready" (a cold load of Fish's 24 GB reads for a while).
    startup_timeout_s = 600.0
    response_timeout_s = 120.0

    def model_text(self, text: str) -> str:
        """The phrase as this model is given it: the user's text and the agent's stay as written."""
        return text

    def phrase_stream(self):
        """How a reply is cut into the pieces this engine speaks: Fire's phrases, unless the engine needs others."""
        from fire_engine.speech_text import SpeechPhraseStream

        return SpeechPhraseStream()

    @property
    def sibling_key(self) -> str:
        return f"{self.id}_tts"

    # what each engine says about its voices
    def voices(self) -> list[dict]:
        """Every voice here: ``{"id", "name", "description", "lang", "gender"}`` plus what a request needs."""
        raise NotImplementedError

    def voice_ids(self) -> list[str]:
        return [v["id"] for v in self.voices()]

    def voice(self, voice_id: str | None) -> dict | None:
        return next((v for v in self.voices() if v["id"] == voice_id), None) if voice_id else None

    def first_voice(self) -> str:
        """The default before "All chats" sets one: the first English voice, else the first voice ("" for none)."""
        voices = self.voices()
        english = next((v["id"] for v in voices if v["lang"] == "en"), None)
        return english or (voices[0]["id"] if voices else "")

    def default_voice(self) -> str:
        store = _registered.get(self.id)
        return store.default_voice() if store is not None else self.first_voice()

    def resolve(self, voice_id: str | None, *, default: str | None = None) -> str:
        if self.owns(voice_id) and self.voice(voice_id) is not None:
            return str(voice_id)
        if voice_id:
            from fire_engine.kokoro_roster import SHIPPED

            if voice_id in SHIPPED:
                return voice_id
        return default if default is not None else self.default_voice()

    def voice_language(self, voice_id: str | None) -> str | None:
        found = self.voice(voice_id)
        return found["lang"] if found is not None else None

    def catalog(self) -> list[dict]:
        """The picker's rows, in the shape of Kokoro's (``chat_voices.voice_catalog``)."""
        rows = []
        for v in self.voices():
            rows.append({"id": v["id"], "name": v["name"], "description": v.get("description", ""),
                         "language": chatterbox.LANGUAGES.get(v["lang"], v["lang"]), "locale": v["lang"],
                         "langCode": v["lang"], "gender": v.get("gender", ""), "default": False})
        return rows

    def request(self, voice_id: str, lang: str) -> dict:
        """What the worker needs to speak in ``voice_id``, beyond the text."""
        raise NotImplementedError

    def warm_request(self) -> dict | None:
        voice = self.default_voice()
        return self.request(voice, self.voice_language(voice) or "en") if voice else None

    # the box
    def python(self) -> Path:
        return _layout().python(_recipe(self.id).venv)

    def model(self) -> Path:
        return snapshot(self.id)

    def installed(self) -> bool:
        from fire_engine.boxes.receipts import boxes_ready

        return boxes_ready([self.id])[0]

    def availability(self) -> tuple[bool, str | None]:
        """Can it speak here? (False, reason) names the one thing missing."""
        from fire_engine.boxes.receipts import boxes_ready

        if not TTS_WORKER.is_file():
            return False, f"{self.label}: worker {TTS_WORKER.name} is missing."
        ok, reason = boxes_ready([self.id])
        if not ok:
            return ok, reason
        if not self.voice_ids():
            return False, self.no_voice_line()
        return True, None

    def no_voice_line(self) -> str:
        return f"{self.label} has no voice on this machine yet."

    # speaking
    def make_tts(self, resources=None) -> "WorkerTTS":
        on_start = (lambda: make_room(resources, self.id)) if resources is not None and self.heavy else None
        return WorkerTTS(self, python_path=self.python(), model=self.model(), on_start=on_start)

    def tts_for(self, resources) -> "WorkerTTS":
        sibling = getattr(resources, "sibling", None)
        if sibling is not None:
            return sibling(self.sibling_key, lambda: self.make_tts(resources))
        found = getattr(resources, f"_{self.sibling_key}", None)
        if found is None:
            found = self.make_tts(resources)
            setattr(resources, f"_{self.sibling_key}", found)
        return found

    def warm(self, resources) -> None:
        tts = self.tts_for(resources)
        warm_status = getattr(resources, "warm_status", None)

        def note(status: str) -> None:
            if warm_status is not None:
                warm_status[self.sibling_key] = status
            look_for_damage(self.id, status)

        tts.warm_in_background(on_status=note)

    async def render_bytes(self, resources, text: str, voice_id: str, language: str | None = None) -> bytes | None:
        lang = language if language in self.languages else (self.voice_language(voice_id) or "en")
        tts = self.tts_for(resources)
        return await asyncio.get_running_loop().run_in_executor(None, partial(tts.render_bytes, text, voice_id, lang))


class VoxcpmEngine(WorkerEngine):
    id, label, prefix, clones, family = "voxcpm2", "VoxCPM2", "voxcpm:", True, "voxcpm2"
    description = "VoxCPM2 4-bit voice"
    #: Chosen by ear on Fire's 4-bit model: guidance, diffusion steps and a
    #: style instruction, on pieces of at least PIECE_CHARS. Every piece is made fresh, seed 42 (the worker's).
    CFG = 1.7
    STEPS = 20
    STYLE = "Even and steady"
    #: VoxCPM2 is weak on short inputs (it was trained on clips of a second or more) and each piece starts its tone
    #: afresh: Fire's phrases are joined until a piece holds at least this many characters.
    PIECE_CHARS = 200

    def phrase_stream(self):
        from fire_engine.speech_text import JoinedPhraseStream

        return JoinedPhraseStream(self.PIECE_CHARS)

    def model_text(self, text: str) -> str:
        """VoxCPM2 reads text in brackets as a speaking instruction (its voice design), not as words: mid-sentence, it
        ends the phrase early (215 characters spoken as 1.6 s). Brackets become commas, for the model only.
        A joined piece's lines (a heading, list items) go on one line: a line that ends without punctuation (Fire's
        text cleanup drops a list item's closing comma) is followed by a comma, so the list keeps its pauses."""
        text = re.sub(r"(?<=[^\s.,;:!?])[ \t]*\n\s*", ", ", text)
        text = re.sub(r"\s*\n\s*", " ", text)
        text = re.sub(r"\s*[()\[\]]+\s*", ", ", text)
        text = re.sub(r",(?:\s*,)+", ",", text)
        text = re.sub(r",\s*([.;:!?])", r"\1", text)
        return re.sub(r"^\s*,\s*", "", text).rstrip(", ")

    @property
    def languages(self) -> frozenset[str]:
        return _all_languages()

    def voices(self) -> list[dict]:
        library = voice_library()
        found = library_voices(str(library / "registry.json"), _stamp(library / "registry.json"))
        if found:
            return list(found)
        folder = chatterbox.voices_dir()
        own = chatterbox.own_folder()
        return list(_folder_voices(str(folder), (_stamp(folder), _stamp(own) if own is not None else None)))

    def ref_path(self, voice_id: str | None) -> Path | None:
        found = self.voice(voice_id)
        return Path(found["ref"]) if found is not None else None

    def ref_stamp(self, voice_id: str | None) -> str:
        path = self.ref_path(voice_id)
        stamp = _stamp(path) if path is not None else None
        return f"@{stamp[0]}-{stamp[1]}" if stamp else ""

    def request(self, voice_id: str, lang: str) -> dict:
        ref = self.ref_path(voice_id)
        if ref is None:
            raise ValueError(f"{voice_id!r} is not a VoxCPM2 voice on this computer")
        return {"ref": str(ref), "cfg": self.CFG, "steps": self.STEPS, "style": self.STYLE}


#: Fire's own Kitten voices (see the module docstring), by language, best first.
KITTEN_VOICES = Path(__file__).resolve().parent / "boxes" / "kitten_voices.json"


class KittenEngine(WorkerEngine):
    id, label, prefix, family = "kitten", "KittenTTS 2 mini", "kitten:", "kitten"
    description = "KittenTTS 2 mini voice"
    startup_timeout_s = 180.0

    @property
    def languages(self) -> frozenset[str]:
        return KITTEN_SPEAKS

    def voices(self) -> list[dict]:
        config = self.model() / "config.json"
        return list(kitten_voices(str(config), _stamp(config), str(KITTEN_VOICES), _stamp(KITTEN_VOICES)))

    def request(self, voice_id: str, lang: str) -> dict:
        found = self.voice(voice_id)
        if found is None:
            raise ValueError(f"{voice_id!r} is not a KittenTTS voice on this computer")
        # Each voice is made in one language; a chat in another language Kitten speaks is read in that language's
        # phonemes with the voice's style (its accent, tools/tts_worker.py). The worker mixes the blend, once.
        return {"voice": found["key"], "voice_lang": found["lang"], "lang": lang if lang in KITTEN_SPEAKS else found["lang"],
                "blend": found["blend"], "speed": found["speed"], "gain_db": found["gain_db"]}

    def warm_request(self) -> dict | None:
        """The default voice, and every language Kitten speaks here: none waits for its G2P at its first phrase."""
        found = super().warm_request()
        return {**found, "warm_languages": sorted(KITTEN_SPEAKS)} if found else None


class FishEngine(WorkerEngine):
    id, label, prefix, clones, family = "fish", "Fish Audio Drama 3", "fish:", True, "fish"
    description = "Fish Audio Drama 3 4-bit voice"
    startup_timeout_s = 900.0

    @property
    def languages(self) -> frozenset[str]:
        return _all_languages()

    def voices(self) -> list[dict]:
        folder = fish_voices_dir()
        own = list(_fish_folder_voices(str(folder), _stamp(folder), _stamp(folder / "voices.json")))
        seeded = [{"id": f"fish:seed-{seed}", "name": f"Fish voice {i}", "description": "Fish's own", "lang": "en",
                   "gender": "", "seed": seed} for i, seed in enumerate(FISH_SEEDS, start=1)]
        return own + seeded

    def ref_stamp(self, voice_id: str | None) -> str:
        found = self.voice(voice_id)
        stamp = _stamp(Path(found["ref"])) if found is not None and found.get("ref") else None
        return f"@{stamp[0]}-{stamp[1]}" if stamp else ""

    def request(self, voice_id: str, lang: str) -> dict:
        found = self.voice(voice_id)
        if found is None:
            raise ValueError(f"{voice_id!r} is not a Fish voice on this computer")
        if found.get("ref"):
            return {"ref": found["ref"], "ref_text": found["ref_text"]}
        return {"seed": int(found["seed"])}

    def no_voice_line(self) -> str:
        return (f"{self.label} has no voice yet: add a recording of your own voice (about ten seconds, a WAV) with its "
                f"words in a .txt of the same name to {fish_voices_dir()}.")


ENGINES: dict[str, Engine] = {e.id: e for e in (KokoroEngine(), ChatterboxEngine(), VoxcpmEngine(), KittenEngine(),
                                               FishEngine())}


# ── the voices on disk (read per use, cached until the file changes) ────────


def voice_library() -> Path:
    configured = os.environ.get("FIRE_VOICE_LIBRARY", "").strip()
    return Path(configured).expanduser() if configured else Path(os.getenv("FIRE_MODELS", SERVER / "models")) / "voice-library"


def fish_voices_dir() -> Path:
    configured = os.environ.get("FIRE_FISH_VOICES", "").strip()
    return Path(configured).expanduser() if configured else Path(os.getenv("FIRE_MODELS", SERVER / "models")) / "fish-voices"


def _gender(code_or_text: str) -> str:
    text = (code_or_text or "").strip().lower()
    if text in ("f", "female") or "female" in text:
        return "female"
    if text in ("m", "male") or re.search(r"\bmale\b", text):
        return "male"
    return ""


@lru_cache(maxsize=8)
def library_voices(registry: str, stamp) -> tuple[dict, ...]:
    """The voices ``registry.json`` lists (``CB-*``) whose recording is here, as VoxCPM2 voices."""
    if stamp is None:
        return ()
    try:
        raw = json.loads(Path(registry).read_text())
    except (OSError, ValueError):
        logger.warning("voice engines: %s is unreadable; VoxCPM2 speaks the voices folder's recordings", registry)
        return ()
    references = Path(registry).parent / "references"
    out = []
    for entry in raw.get("voices", []) if isinstance(raw, dict) else []:
        voice_id = str(entry.get("voice_id") or "")
        if not voice_id.startswith("CB-"):
            continue
        group = str(entry.get("voice_group") or voice_id.split("-")[1])
        ref = references / f"{voice_id}.wav"
        if group not in GROUP_LANGUAGE or not ref.is_file():
            continue
        out.append({"id": "voxcpm:VX-" + voice_id[3:], "name": str(entry.get("display_name") or voice_id),
                    "description": GROUP_NOTE.get(group, ""), "lang": GROUP_LANGUAGE[group],
                    "gender": _gender(str(entry.get("gender_code") or "")), "ref": str(ref), "registry_id": voice_id})
    return tuple(out)


@lru_cache(maxsize=8)
def _folder_voices(folder: str, stamp) -> tuple[dict, ...]:
    """The recordings Chatterbox speaks with, as VoxCPM2 voices (when its own folder has none)."""
    out = []
    for name in chatterbox.voice_names():
        meta = chatterbox.voice_meta(name)
        out.append({"id": "voxcpm:" + name, "name": meta["label"], "lang": meta["language"], "gender": meta["gender"],
                    "description": chatterbox.voice_note(name),
                    "ref": str(chatterbox.ref_path(chatterbox.PREFIX + name))})
    return tuple(out)


@lru_cache(maxsize=8)
def kitten_voices(config: str, stamp, authored: str = str(KITTEN_VOICES), authored_stamp=None) -> tuple[dict, ...]:
    """Fire's own Kitten voices (``kitten_voices.json``), in its order, for the languages Kitten speaks here: each only
    where the installed model has every preset it blends (none before the box is installed)."""
    if stamp is None:
        return ()
    try:
        presets = json.loads(Path(config).read_text()).get("voices") or {}
        spec = json.loads(Path(authored).read_text())
    except (OSError, ValueError):
        return ()
    out = []
    for lang, voices in (spec.get("languages") or {}).items():
        have = {str(v.get("key")) for v in presets.get(lang) or []}
        if lang not in KITTEN_SPEAKS:
            continue
        for v in voices:
            if not set(v["bases"]) <= have:
                continue
            out.append({"id": f"kitten:{lang}.{v['key']}", "name": v["name"],
                        "description": chatterbox.BRAZILIAN if lang == "pt" else "", "lang": lang,
                        "gender": _gender(v.get("sex", "")), "key": v["key"],
                        "blend": {"bases": list(v["bases"]), "weights": list(v["weights"]), "pull": v["pull"]},
                        "speed": v["speed"], "gain_db": v["gain_db"]})
    return tuple(out)


@lru_cache(maxsize=8)
def _fish_folder_voices(folder: str, stamp, meta_stamp) -> tuple[dict, ...]:
    """The recordings in Fish's voices folder: each ``<name>.wav`` with its words in ``<name>.txt``; ``voices.json`` may
    name each one's ``label``, ``language`` and ``gender``, as Chatterbox's roster does."""
    path = Path(folder)
    try:
        meta = json.loads((path / "voices.json").read_text())
    except (OSError, ValueError):
        meta = {}
    meta = meta if isinstance(meta, dict) else {}
    try:
        wavs = sorted(p for p in path.iterdir() if p.suffix.lower() == ".wav" and p.is_file())
    except OSError:
        return ()
    out = []
    for wav in wavs:
        words = wav.with_suffix(".txt")
        try:
            text = words.read_text().strip()
        except OSError:
            continue  # Fish needs the words of its reference
        if not text:
            continue
        own = meta.get(wav.stem) if isinstance(meta.get(wav.stem), dict) else {}
        lang = own.get("language") if own.get("language") in chatterbox.LANGUAGES else "en"
        out.append({"id": "fish:" + wav.stem, "name": str(own.get("label") or wav.stem), "description": "Your voice",
                    "lang": lang, "gender": _gender(str(own.get("gender") or "")), "ref": str(wav), "ref_text": text})
    return tuple(out)


# ── lookups ─────────────────────────────────────────────────────────────────


def engine_of(voice_id: str | None) -> str:
    """The engine a voice id belongs to, by its prefix; Kokoro's has none."""
    for engine in ENGINES.values():
        if engine.prefix and engine.owns(voice_id):
            return engine.id
    return "kokoro"


def clones(engine_id: str) -> bool:
    engine = ENGINES.get(engine_id)
    return bool(engine is not None and engine.clones)


def can_speak(engine_id: str, language: str) -> bool:
    engine = ENGINES.get(engine_id)
    return engine is not None and language in engine.languages


def voice_language(voice_id: str | None) -> str | None:
    return ENGINES[engine_of(voice_id)].voice_language(voice_id) if voice_id else None


def ref_stamp(voice_id: str | None) -> str:
    return ENGINES[engine_of(voice_id)].ref_stamp(voice_id) if voice_id else ""


def installed(voice_id: str | None) -> bool:
    """Can this voice speak here now: its engine available and the voice on this Mac."""
    engine = ENGINES[engine_of(voice_id)]
    if engine.id == "kokoro":
        from fire_engine.kokoro_roster import SHIPPED

        return voice_id in SHIPPED
    if engine.id == "chatterbox":
        return chatterbox.ref_path(voice_id) is not None and chatterbox.availability()[0]
    return isinstance(engine, WorkerEngine) and engine.voice(voice_id) is not None and engine.availability()[0]


def pair_id(engine_id: str, ears: str) -> str:
    """The served box of a new engine on a set of ears: ``voxcpm2_unified_pvad``, ``kitten_whisper_pvad``, …"""
    return f"{engine_id}_{ears}_pvad"


def stores(state_root, *, kokoro: ChatVoices | None = None, chatterbox_voices: ChatVoices | None = None) -> dict:
    """Every engine's per-chat store in one state folder (the ones handed in are kept)."""
    if kokoro is None:
        kokoro = ChatVoices(state_root)
    root = kokoro.state_root
    if chatterbox_voices is None:
        chatterbox_voices = chatterbox.ChatterboxVoices(root)
    out: dict[str, ChatVoices] = {"kokoro": kokoro, "chatterbox": chatterbox_voices}
    for engine_id in NEW:
        out[engine_id] = EngineVoices(ENGINES[engine_id], root)  # type: ignore[arg-type]
    return out


async def render_bytes(resources, text: str, voice_id: str, language: str | None = None) -> bytes | None:
    """``text`` (already sanitized) in ``voice_id``, by the voice's own engine, as Ogg Opus. ``language``: the chat's,
    when it is not the voice's own: the voice speaks it with its accent, where its engine can."""
    return await ENGINES[engine_of(voice_id)].render_bytes(resources, text, voice_id, language=language)


def close_engine(resources, engine_id: str) -> bool:
    """Close one engine's worker, if it runs (its box was just removed from this machine: a worker left running would keep
    the removed model in memory and speak from files that are gone). True when one was closed."""
    if engine_id != "chatterbox" and engine_id not in NEW:
        return False
    siblings = getattr(resources, "siblings", None)
    if not isinstance(siblings, dict):
        return False
    key = chatterbox.SIBLING_KEY if engine_id == "chatterbox" else ENGINES[engine_id].sibling_key  # type: ignore[attr-defined]
    tts = siblings.get(key)
    process = getattr(tts, "_process", None)
    if tts is None or process is None or process.poll() is not None:
        return False
    tts.close()
    warm_status = getattr(resources, "warm_status", None)
    if isinstance(warm_status, dict):
        warm_status[key] = "idle"
    logger.info("voice engines: %s closed, its box was removed", engine_id)
    return True


def close_box_workers(resources, box_id: str) -> list[str]:
    """Close every running worker of a box just removed from this machine: a voice box's engine worker (``close_engine``)
    or an ears box's speech-to-text workers (``Resources.siblings``, keyed by the pipeline they hear for:
    ``unified_pvad``, ``whisper_pvad``, ``parakeet_unified_pvad``, …). Left running, they keep the removed model in
    memory and work from files that are gone. The worker keys closed."""
    if close_engine(resources, box_id):
        return [chatterbox.SIBLING_KEY if box_id == "chatterbox" else ENGINES[box_id].sibling_key]  # type: ignore[attr-defined]
    from fire_engine.chat_speech import EARS_OF

    siblings = getattr(resources, "siblings", None)
    if not isinstance(siblings, dict):
        return []
    closed = []
    for key, worker in list(siblings.items()):
        if key.endswith("_tts"):
            continue
        ears = EARS_OF.get(key) or next((e for sid, e in EARS_OF.items() if key.endswith(sid)), None)
        process = getattr(worker, "_process", None)
        if ears != box_id or process is None or process.poll() is not None:
            continue
        worker.close()
        closed.append(key)
        warm_status = getattr(resources, "warm_status", None)
        if isinstance(warm_status, dict):
            warm_status[key] = "idle"
    if closed:
        logger.info("voice boxes: %s's ears closed (%s), its box was removed", box_id, ", ".join(closed))
    return closed


def make_room(resources, keep: str) -> list[str]:
    """Close every heavy engine's worker but ``keep``'s (5-28 GB each). What was closed, for the log."""
    siblings = getattr(resources, "siblings", None)
    if not isinstance(siblings, dict):
        return []
    closed = []
    for engine_id in HEAVY - {keep}:
        key = chatterbox.SIBLING_KEY if engine_id == "chatterbox" else ENGINES[engine_id].sibling_key  # type: ignore[attr-defined]
        tts = siblings.get(key)
        process = getattr(tts, "_process", None)
        if tts is not None and process is not None and process.poll() is None:
            tts.close()
            closed.append(engine_id)
            warm_status = getattr(resources, "warm_status", None)
            if isinstance(warm_status, dict):
                warm_status[key] = "idle"
    if closed:
        logger.info("voice engines: %s closed to make room for %s", ", ".join(sorted(closed)), keep)
    return closed


# ── the worker ──────────────────────────────────────────────────────────────


class WorkerTTS(chatterbox.ChatterboxTTS):
    """One warm ``tools/tts_worker.py`` process for one engine; requests go through it one at a time (JSON lines + a
    .npy file, Chatterbox's protocol). Started when something asks the engine to speak, then kept until the server
    stops, or until another heavy engine needs the room."""

    def __init__(self, engine: WorkerEngine, *, python_path: Path, model: Path, on_start=None,
                 worker_path: Path | None = None) -> None:
        super().__init__(python_path=python_path, worker_path=worker_path or TTS_WORKER,
                         startup_timeout_s=engine.startup_timeout_s, response_timeout_s=engine.response_timeout_s)
        self.engine = engine
        self.model = model
        self.on_start = on_start

    def _ensure_started(self) -> None:
        """Under ``_lock``."""
        if self._process is not None and self._process.poll() is None:
            return
        self._close_locked()
        if not self.available:
            raise RuntimeError(f"{self.engine.label} is not installed (no interpreter at {self.python_path})")
        if self.on_start is not None:
            try:
                self.on_start()
            except Exception:
                logger.exception("voice engines: making room for %s failed", self.engine.id)
        import subprocess

        started = time.monotonic()
        self.status = "loading"
        try:
            warm = self.engine.warm_request()
        except Exception:
            warm = None
        env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
               "FIRE_TTS_FAMILY": self.engine.family, "FIRE_TTS_MODEL": str(self.model),
               "FIRE_TTS_WARM": json.dumps(warm) if warm else ""}
        self._process = subprocess.Popen(
            [str(self.python_path), str(self.worker_path)],
            cwd=str(SERVER), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env,
            **group_options(), bufsize=1,  # own group, so transport.reap_sync ends the whole tree
        )
        try:
            ready = json.loads(self._readline(self.startup_timeout_s))
        except Exception as exc:
            self.status = f"error: {exc}"
            self._close_locked()
            raise
        if ready.get("event") != "ready":
            self.status = "error: no ready line"
            self._close_locked()
            raise RuntimeError(f"{self.engine.label} worker did not report ready")
        self.status = "ready"
        logger.info("voice engines: %s worker ready in %.2fs (load %.2fs)", self.engine.id, time.monotonic() - started,
                    ready.get("load_s", -1))

    def render(self, text: str, voice_id: str, lang: str = "en") -> tuple[np.ndarray, int]:
        """One phrase in one voice of this engine: float32 PCM and its rate. Raises on failure."""
        from fire_engine.speech_text import decoder_seconds

        request = self.engine.request(voice_id, lang)
        request["max_seconds"] = decoder_seconds(text, self.engine.id)
        text = self.engine.model_text(text)
        with tempfile.NamedTemporaryFile(suffix=".npy", delete=False) as handle:
            out = Path(handle.name)
        try:
            with self._lock:
                self._ensure_started()
                process = self._process
                if process is None or process.stdin is None:
                    raise RuntimeError(f"{self.engine.label} worker has no request pipe")
                request_id = uuid.uuid4().hex
                process.stdin.write(json.dumps({"id": request_id, "text": text, "out": str(out), **request},
                                               separators=(",", ":")) + "\n")
                process.stdin.flush()
                response = json.loads(self._readline(self.response_timeout_s))
            if response.get("id") != request_id:
                raise RuntimeError(f"{self.engine.label} worker response id did not match request")
            if response.get("error"):
                raise RuntimeError(str(response["error"]))
            samples = np.load(out).astype(np.float32, copy=False)
            return samples, int(response.get("sample_rate") or 24_000)
        finally:
            out.unlink(missing_ok=True)

    def render_bytes(self, text: str, voice_id: str, lang: str = "en") -> bytes | None:
        """One phrase as Ogg Opus (Fire's one encoder), its last 10 ms faded out as Chatterbox's are; None on failure."""
        from fire_engine.speech_text import bound_audio
        from voice.speaker import encode_speech

        try:
            samples, rate = self.render(text, voice_id, lang)
        except Exception:
            logger.exception("voice engines: %s render failed", self.engine.id)
            return None
        if samples.size == 0:
            return None
        return encode_speech(chatterbox.fade_out(bound_audio(samples, rate, text, self.engine.id), rate), rate)


def describe(engine_id: str) -> str:
    engine = ENGINES.get(engine_id)
    return engine.description if engine is not None else ""


__all__ = ["ENGINES", "ENGINE_IDS", "NEW", "HEAVY", "EngineVoices", "UnknownVoice", "engine_of", "clones", "can_speak",
           "voice_language", "ref_stamp", "installed", "pair_id", "stores", "render_bytes", "make_room", "WorkerTTS"]
