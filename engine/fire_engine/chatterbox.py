"""Chatterbox: a second voice engine beside Kokoro ("trying Chatterbox as the
text-to-speech part of the cascade ... set up in parallel").

Chatterbox Multilingual V3 (Resemble AI, MIT; MLX port ``mlx-community/chatterbox-multilingual-v3``)
has no fixed voices: it clones a voice from about ten seconds of reference speech. Fire ships a clip of every Kitten
voice in the languages of ``SPEAKS`` (``boxes/kitten_voices.json``: the name, the sex and the language are that voice's).
The clips come with the download (its voice pack, ``boxes/voice_packs.py``) into ``engine/models/chatterbox-voices/``
(``FIRE_CHATTERBOX_VOICES`` overrides) as ``<language>-<key>.wav``. **Any other recording in that folder is the user's own
voice**: listed, spoken and never touched, named by the folder's ``roster.json`` when it has one (``own_meta``). The user's
own voices have a folder of their own too, ``<Fire folder>/voices`` (``own_folder``; Voice settings adds to it,
``own_voices.py``): every recording in it is theirs, and it is used where both folders have the name. A voice id
is ``chatterbox:<the recording's name>``, so a voice id alone says which engine renders it.

* ``ChatterboxVoices``: the per-chat voice store for this engine (``<state>/chat_voices_chatterbox.json``),
  beside Kokoro's ``chat_voices.json``, which it never touches. A chat keeps one choice per engine.
* ``ChatterboxTTS``: one warm sibling process (``tools/chatterbox_worker.py`` on ``.venv-asr-latest``,
  mlx-audio 0.6.5), started only when something asks Chatterbox to speak (a socket on the Chatterbox
  pipeline, a sample, a replay), then kept until the server stops, as the newest-ASR workers are.
  It holds about 5-6 GB while loaded. Nothing is loaded for a pipeline nobody picks.
* ``render_bytes``: any voice id to Ogg Opus, by its engine (Kokoro under ``mlx_lock``, as today;
  Chatterbox in its own process, without the lock, so a long render never holds up hearing).

Setup: the Chatterbox voice box (``fire_engine/boxes``): the model, its S3 tokenizer and the voices.
"""

from __future__ import annotations


from fire_engine import speech_rules
from fire_engine.desktop_platform import mlx_runtimes
from fire_engine.worker_process import group_options, readline

import asyncio
import json
import logging
import os
import re
import subprocess
import tempfile
import threading
import time
import uuid
from collections.abc import Callable
from functools import lru_cache, partial
from pathlib import Path

import numpy as np

from fire_engine.chat_voices import ChatVoices

logger = logging.getLogger(__name__)

SERVER = Path(__file__).resolve().parents[1]  # engine/
WORKER = SERVER / "tools" / "chatterbox_worker.py"

REPO = "mlx-community/chatterbox-multilingual-v3"
S3_TOKENIZER = "mlx-community/S3TokenizerV2"
#: The voice Better speaks with until the user picks one (``<language>-<key>``, a voice of ``our_voices``). Change it here.
DEFAULT_VOICE = "en-ada"
#: The languages Chatterbox has a voice of ours in (``speaks``: and those of the user's own recordings). Kitten speaks Danish, Finnish and Swahili for it (``chat_speech.STANDS_IN``).
SPEAKS = frozenset({"en", "es", "pt", "de", "fr", "it", "nl", "sv", "ru", "tr", "hi"})
#: Fire's own voices, by language (Kitten's file: each clip is that voice).
OUR_VOICES = Path(__file__).resolve().parent / "boxes" / "kitten_voices.json"

PREFIX = "chatterbox:"
STATE_FILE = "chat_voices_chatterbox.json"
DEFAULT_FILE = "chat_voices_chatterbox_default.json"
#: A recording's name that says its language's group and its sex, as earlier versions named them.
CODED_NAME = re.compile(r"CB-([A-Z]{2})-([FM])-\d+")
#: The user's recordings' own list, beside them, when there is one: ``{"default": "<name>", "voices": {"<name>": {"label",
#: "gender", "language"}}}``. ``default`` is the "All chats" voice as it was kept before ``DEFAULT_FILE``. Only the one in
#: ``own_folder`` is ever written, when the user adds a voice (``own_voices.add``).
ROSTER_FILE = "roster.json"
#: The resources key of the one Chatterbox worker (``Resources.sibling``).
SIBLING_KEY = "chatterbox_tts"
SAMPLE_RATE = 24_000
#: Each phrase's last 10 ms fade to silence before it is encoded. mlx-audio's S3Gen fades a phrase in (its
#: ``trim_fade``) but never out, so a phrase stopped wherever the vocoder did: 4 of 22 phrases measured
#: ended mid-sound (15-30 dB under their peak; Kokoro's end 96 dB under), a click at each end. Too short to hear.
FADE_OUT_S = 0.010
PREVIEW_TEXT = "Hello, I'm your voice assistant. The build passed and the pull request is ready for review."


def voices_dir() -> Path:
    configured = os.environ.get("FIRE_CHATTERBOX_VOICES", "").strip()
    return Path(configured).expanduser() if configured else Path(os.getenv("FIRE_MODELS", SERVER / "models")) / "chatterbox-voices"


def own_folder() -> Path | None:
    """The user's own voices: the Fire folder's ``voices/``, beside ``themes/`` and ``layouts/``, else the state folder's
    (an engine with no Fire folder). None before either is known."""
    from fire_engine.homes.supervisor import fire_dir

    root = fire_dir() or (_store.state_root if _store is not None else None)
    return root / "voices" if root is not None else None


@lru_cache(maxsize=1)
def our_voices() -> dict[str, dict]:
    """Every voice of ours Chatterbox speaks with, in the picker's order: ``<language>-<key>`` -> its shown ``label``, its
    ``gender`` and its ``language``."""
    languages = json.loads(OUR_VOICES.read_text())["languages"]
    return {f"{lang}-{v['key']}": {"label": v["name"], "gender": v["sex"], "language": lang}
            for lang, voices in languages.items() if lang in SPEAKS for v in voices}


def _changed(path: Path) -> tuple[int, int] | None:
    """What tells a file or folder that changed from one read before (None: it isn't here)."""
    try:
        stat = path.stat()
    except OSError:
        return None
    return stat.st_mtime_ns, stat.st_size


@lru_cache(maxsize=4)
def _recordings_in(folder: Path, changed) -> dict[str, Path]:
    try:
        return {p.stem: p for p in sorted(folder.iterdir())
                if p.suffix.lower() == ".wav" and not p.name.startswith(".") and p.is_file()}
    except OSError:
        return {}


def _in(folder: Path | None) -> dict[str, Path]:
    """The recordings in a folder, by name (the folder is read again when it changes)."""
    return _recordings_in(folder, _changed(folder)) if folder is not None else {}


def _recordings() -> dict[str, Path]:
    """Every recording, by name: the downloaded folder's, and the user's own folder's, which is used where both have it."""
    return {**_in(voices_dir()), **_in(own_folder())}


def voice_names() -> list[str]:
    """The voices on this disk: the user's recordings in the downloaded folder, ours in their order, then the user's own
    folder's. A chat that chose no voice takes the first in its language, so it keeps the one it had when ours arrive,
    and when the user adds one."""
    old, new, ours = _in(voices_dir()), _in(own_folder()), our_voices()
    return ([name for name in old if name not in ours] + [name for name in ours if name in old or name in new]
            + [name for name in new if name not in old and name not in ours])


def _shipped(name: str) -> dict | None:
    """The voice of ours with this name, unless the user's own folder has a recording in its place."""
    return None if name in _in(own_folder()) else our_voices().get(name)


def is_own(voice_id: str | None) -> bool:
    """A recording of the user's own, not a voice Fire ships."""
    return is_chatterbox(voice_id) and _shipped(voice_id[len(PREFIX):]) is None


def is_added(voice_id: str | None) -> bool:
    """A recording only the user's own folder has: it speaks the chats it was picked for, and no other."""
    return is_chatterbox(voice_id) and voice_id[len(PREFIX):] in _in(own_folder()).keys() - _in(voices_dir()).keys()


def _as_it_is() -> tuple:
    """What every answer about all the recordings follows from: both folders and the list in each, as they are on disk
    now. An answer kept under it is worked out again once a recording or a list is added, replaced or removed."""
    return tuple((folder, _changed(folder), _changed(folder / ROSTER_FILE))
                 for folder in (voices_dir(), own_folder()) if folder is not None)


def speaks() -> frozenset[str]:
    """The languages Chatterbox speaks a chat in that chose no voice: ours, and those of the downloaded folder's
    recordings. One added to the user's own folder adds none (``is_added``). Asked for every language and phrase."""
    return _speaks(_as_it_is())


@lru_cache(maxsize=4)
def _speaks(as_it_is: tuple) -> frozenset[str]:
    return SPEAKS | {voice_meta(name)["language"] for name in _in(voices_dir())}


def own_languages(*, added: bool = True) -> frozenset[str]:
    """The languages of the user's own recordings; ``added`` False: without those only their own folder has
    (``is_added``). Asked for every language and phrase."""
    return _own_languages(_as_it_is(), added)


@lru_cache(maxsize=8)
def _own_languages(as_it_is: tuple, added: bool) -> frozenset[str]:
    return frozenset(voice_language(voice) for voice in voice_ids() if is_own(voice) and (added or not is_added(voice)))


def is_chatterbox(voice_id: str | None) -> bool:
    return bool(voice_id) and str(voice_id).startswith(PREFIX)


def ref_path(voice_id: str) -> Path | None:
    """The reference recording behind a Chatterbox voice id, or None when it is not on this disk."""
    if not is_chatterbox(voice_id):
        return None
    return _recordings().get(voice_id[len(PREFIX):])


def voice_ids() -> list[str]:
    return [PREFIX + name for name in voice_names()]


def ref_stamp(voice_id: str | None) -> str:
    """When and how big a Chatterbox voice's recording is on disk ("" for any other voice), so a voice
    re-made under the same name (a new take) is sampled and conditioned on again."""
    path = ref_path(voice_id) if is_chatterbox(voice_id) else None
    try:
        stat = path.stat() if path is not None else None
    except OSError:
        stat = None
    return f"@{stat.st_mtime_ns}-{stat.st_size}" if stat is not None else ""


#: The store the picker writes to (one per engine process): its "All chats" voice, for a phrase that names none.
_store: "ChatterboxVoices | None" = None


def shipped_default() -> str:
    """The default beside the user's own recordings (``ROSTER_FILE``, their own folder's first), or the voice that replaces
    it when that recording is gone; else ``DEFAULT_VOICE``; else the first voice here, "" when there is none."""
    ids = voice_ids()
    kept = [f"{PREFIX}{_roster(folder).get('default')}" for folder in (own_folder(), voices_dir())]
    wanted = [v for name in kept for v in (name, replacement(name))]
    return next((v for v in (*wanted, PREFIX + DEFAULT_VOICE) if v in ids), ids[0] if ids else "")


def default_voice() -> str:
    """The voice of a chat that chose none: the user's ("All chats"), else ``shipped_default``."""
    return _store.default_voice() if _store is not None else shipped_default()


#: The languages a chat can be in, by code, with their English names. Portuguese is one language: Chatterbox's is the
#: generic model's, with Brazilian voices.
LANGUAGES = {
    "ar": "Arabic", "da": "Danish", "de": "German", "el": "Greek", "en": "English", "es": "Spanish",
    "fi": "Finnish", "fr": "French", "he": "Hebrew", "hi": "Hindi", "it": "Italian", "ja": "Japanese",
    "ko": "Korean", "ms": "Malay", "nl": "Dutch", "no": "Norwegian", "pl": "Polish", "pt": "Portuguese",
    "ru": "Russian", "sv": "Swedish", "sw": "Swahili", "tr": "Turkish", "zh": "Chinese",
}
#: What a Brazilian Portuguese voice's quiet line says in the picker (exactly this, nothing else).
BRAZILIAN = "Brazilian Portuguese"
EUROPEAN = "European Portuguese"


@lru_cache(maxsize=4)
def _roster_at(path: Path, changed) -> dict:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return raw if isinstance(raw, dict) else {}


def _roster(folder: Path | None) -> dict:
    """A folder's ``ROSTER_FILE`` as it is on disk now ({} when it is missing or unreadable)."""
    if folder is None:
        return {}
    path = folder / ROSTER_FILE
    return _roster_at(path, _changed(path))


def _coded(name: str) -> tuple[str, str]:
    """(language, sex) as a coded name says them (``CODED_NAME``); ("", "") for any other name."""
    code = CODED_NAME.fullmatch(name)
    if code is None:
        return "", ""
    language = {"br": "pt"}.get(code[1].lower(), code[1].lower())
    return language if language in LANGUAGES else "", "female" if code[2] == "F" else "male"


def own_meta(name: str) -> dict:
    """One of the user's own recordings: what the roster beside it says, else what its name says. The name is shown
    without a trailing "(…)" note; a recording whose language nothing tells is English."""
    folder = own_folder()
    voices = _roster(folder if name in _in(folder) else voices_dir()).get("voices")
    said = voices.get(name) if isinstance(voices, dict) else None
    said = said if isinstance(said, dict) else {}
    language, sex = _coded(name)
    label = said.get("label")
    return {"label": label.strip() if isinstance(label, str) and label.strip() else re.sub(r"(?<=.) \([^()]*\)$", "", name),
            "gender": said["gender"] if said.get("gender") in ("female", "male") else sex,
            "language": said["language"] if said.get("language") in LANGUAGES else language or "en"}


def voice_meta(name: str) -> dict:
    """A voice's shown ``label``, its ``gender`` (``female`` / ``male``, "" when nothing tells) and its ``language``."""
    return _shipped(name) or own_meta(name)


def voice_note(name: str) -> str:
    """A Portuguese voice's quiet line: which Portuguese, where it is known."""
    if voice_meta(name)["language"] != "pt":
        return ""
    code = CODED_NAME.fullmatch(name)
    return BRAZILIAN if _shipped(name) or (code and code[1] == "BR") else EUROPEAN if code else ""


def voice_language(voice_id: str | None) -> str:
    """The language a Chatterbox voice speaks, else English."""
    return voice_meta(voice_id[len(PREFIX):])["language"] if is_chatterbox(voice_id) else "en"


def voice_catalog() -> list[dict]:
    """The picker's rows, in the shape of Kokoro's (``chat_voices.voice_catalog``)."""
    default = default_voice()
    rows = []
    for name in voice_names():
        meta = voice_meta(name)
        language = meta["language"]
        rows.append({
            "id": PREFIX + name,
            "name": meta["label"],
            "description": voice_note(name),
            "language": LANGUAGES[language],
            "locale": language,
            "langCode": language,
            "gender": meta["gender"],
            "default": PREFIX + name == default,
        })
    return rows


def replacement(voice_id: str | None) -> str | None:
    """The voice that speaks for one whose recording is gone, as its name tells (``CODED_NAME``): ours of the same
    language, the same sex where there is one; Kitten's where only Kitten speaks the language. None where the name tells
    nothing or the language has no voice."""
    language, sex = _coded(voice_id[len(PREFIX):]) if is_chatterbox(voice_id) else ("", "")
    voices = json.loads(OUR_VOICES.read_text())["languages"].get(language) or []
    found = next((v for v in voices if v["sex"] == sex), voices[0] if voices else None)
    if found is None:
        return None
    return f"{PREFIX}{language}-{found['key']}" if language in SPEAKS else f"kitten:{language}.{found['key']}"


def resolve(voice_id: str | None) -> str:
    """The voice a phrase is spoken in on the Chatterbox pipeline: a Chatterbox voice on this disk as it
    is; a Kokoro voice as it is (a phrase first spoken in Kokoro is spoken again in Kokoro); anything
    else (None, an unknown id) the Chatterbox default."""
    if is_chatterbox(voice_id) and ref_path(voice_id) is not None:
        return voice_id
    if voice_id:
        from fire_engine.kokoro_roster import SHIPPED

        if voice_id in SHIPPED:
            return voice_id
    return default_voice()


class ChatterboxVoices(ChatVoices):
    """Which Chatterbox voice speaks each chat (``<state>/chat_voices_chatterbox.json``). A chat whose recording is gone
    speaks with the one in its place (``replacement``); its choice stays as stored, so it counts again if the recording
    comes back."""

    state_file = STATE_FILE
    default_file = DEFAULT_FILE

    def __init__(self, state_root: Path | str | None = None) -> None:
        global _store
        super().__init__(state_root)
        _store = self

    def pool(self):
        return set(voice_ids())

    def get(self, session_id: str) -> str | None:
        voice, here = self._voices.get(session_id), self.pool()
        return next((v for v in (voice, replacement(voice)) if v in here), None)

    def shipped_default(self) -> str:
        return shipped_default()

    def catalog(self) -> list[dict]:
        return voice_catalog()

    def resolve(self, voice_id: str | None) -> str:
        return resolve(voice_id)


# ── availability ────────────────────────────────────────────────────────────


def availability() -> tuple[bool, str | None]:
    """Can Chatterbox speak here? (False, reason) names the one thing to run."""
    from fire_engine.boxes.receipts import boxes_ready  # its voice box: every model file here at its size
    from fire_engine.stacks.newest_asr import asr_latest_python, hf_cached

    if mlx_runtimes():
        if not asr_latest_python().is_file():
            return False, "Chatterbox isn't set up on this machine yet."
        if not WORKER.is_file():
            return False, f"Chatterbox: worker {WORKER.name} is missing."
        if not hf_cached(REPO) or not hf_cached(S3_TOKENIZER):
            return False, "Chatterbox isn't on this machine yet."
    ok, reason = boxes_ready(["chatterbox"])
    if not ok:
        return ok, reason
    if not _in(voices_dir()):
        return False, "Chatterbox's voices aren't on this machine yet."
    return True, None


# ── the worker ──────────────────────────────────────────────────────────────


def fade_out(samples: np.ndarray, rate: int, seconds: float = FADE_OUT_S) -> np.ndarray:
    """``samples`` with their last ``seconds`` brought down to silence along a half cosine (a copy)."""
    out = np.array(samples, dtype=np.float32, copy=True).reshape(-1)
    n = min(out.size, round(rate * seconds))
    if n > 1:
        out[-n:] *= ((np.cos(np.linspace(0.0, np.pi, n)) + 1.0) / 2.0).astype(np.float32)
    return out


class ChatterboxTTS:
    """One warm Chatterbox process; requests go through it one at a time (JSON lines + a .npy file)."""

    #: Its voice box: the check of this one never holds a second copy of the model beside it (``boxes/one_copy.py``).
    box = "chatterbox"

    def __init__(self, *, python_path: Path | None = None, worker_path: Path | None = None,
                 startup_timeout_s: float | None = None, response_timeout_s: float | None = None) -> None:
        if python_path is None:
            from fire_engine.stacks.newest_asr import asr_latest_python

            if mlx_runtimes():
                python_path = asr_latest_python()
            else:
                from fire_engine.boxes.layout import Layout
                python_path = Layout.for_engine().python("chatterbox")
        self.python_path = python_path
        self.worker_path = worker_path or WORKER
        self._on_card = False  # whether the worker that runs speaks on the graphics (boxes/graphics.py)
        start, answer = speech_rules.limits(self.box)
        self.startup_timeout_s = startup_timeout_s or start
        self.response_timeout_s = response_timeout_s or answer
        self.status = "idle"
        self._process: subprocess.Popen[str] | None = None
        self._lock = threading.Lock()
        self._warming: threading.Thread | None = None
        self.last_render: dict = {}

    @property
    def available(self) -> bool:
        return self.python_path.is_file() and self.worker_path.is_file()

    def _readline(self, timeout_s: float) -> str:
        process = self._process
        if process is None or process.stdout is None:
            raise RuntimeError("Chatterbox worker is not running")
        return readline(process, timeout_s, "Chatterbox worker")

    def _ensure_started(self, card: bool = True) -> None:
        """Under ``_lock``. ``card`` False: on the processor."""
        from fire_engine.boxes import one_copy

        if self._process is not None and self._process.poll() is None:
            return
        self._close_locked()
        with one_copy.loading(self.box, self):
            self._on_card = card and speech_rules.given(self.box).runs_on == speech_rules.GRAPHICS
            self._start_worker()

    def _do(self, work: Callable):
        """Under ``_lock``: ``work`` with the worker started. What the graphics card fails at, the processor does again: nothing
        of it was heard, a phrase is given on whole."""
        from fire_engine.boxes import graphics

        try:
            self._ensure_started()
            return work()
        except Exception as exc:
            if not self._on_card or mlx_runtimes():  # a Mac's model has no other place
                raise
            self._close_locked()
            self._ensure_started(card=False)
            done = work()
            graphics.off(self.box, exc)
            return done

    def _start_worker(self) -> None:
        from fire_engine.boxes import graphics

        if not self.available:
            raise RuntimeError("Chatterbox is not installed")
        started = time.monotonic()
        self.status = "loading"
        warm_ref = ref_path(default_voice()) if default_voice() else None
        env = {**os.environ, "HF_HUB_OFFLINE": os.environ.get("HF_HUB_OFFLINE", "1"),
               "FIRE_CHATTERBOX_WARM_REF": str(warm_ref or ""),
               **({} if self._on_card else {"CUDA_VISIBLE_DEVICES": "-1"})}
        worker = graphics.worker(self.box) if self._on_card else None
        self._process = subprocess.Popen(
            [str(self.python_path), str(worker or self.worker_path)],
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
            raise RuntimeError("Chatterbox worker did not report ready")
        self.status = "ready"
        logger.info("chatterbox: worker ready in %.2fs (worker load %.2fs)", time.monotonic() - started, ready.get("load_s", -1))

    def start(self) -> None:
        with self._lock:
            self._do(lambda: None)

    def warm_in_background(self, on_status=None) -> None:
        """Start the worker on a thread, once, so the first phrase does not wait for the load.
        ``on_status(status)`` hears "loading", then "ready" or "error: ..." (for /api/health)."""
        if not self.available or self.status == "ready" or (self._warming is not None and self._warming.is_alive()):
            if on_status is not None:
                on_status(self.status)
            return

        def run() -> None:
            if on_status is not None:
                on_status("loading")
            try:
                self.start()
            except Exception:
                logger.exception("chatterbox: warm-up failed")
            if on_status is not None:
                on_status(self.status)

        self._warming = threading.Thread(target=run, name="fire-warm-chatterbox", daemon=True)
        self._warming.start()

    def render(self, text: str, voice_id: str, lang: str = "en", *, seed: int | None = None,
               ref: Path | None = None) -> tuple[np.ndarray, int]:
        """One phrase in one Chatterbox voice: float32 PCM and its rate. Raises on failure. ``seed`` and ``ref`` (another
        recording to clone) are for a gate's reproducible take; the app passes neither."""
        from fire_engine.speech_text import decoder_seconds

        ref = ref or ref_path(voice_id)
        if ref is None:
            raise ValueError(f"{voice_id!r} is not a Chatterbox voice on this disk")
        with tempfile.NamedTemporaryFile(suffix=".npy", delete=False) as handle:
            out = Path(handle.name)
        try:
            request = {"text": text, "ref": str(ref), "lang": lang, "max_seconds": decoder_seconds(text, "chatterbox"),
                       "out": str(out), **({"seed": seed} if seed is not None else {})}
            with self._lock:
                response = self._do(partial(self._ask, request))
            samples = np.load(out).astype(np.float32, copy=False)
            #: Which model and weight files rendered it (the worker says; a gate's receipt names them per clip).
            self.last_render = {k: response[k] for k in ("model", "weights", "lang_code") if k in response}
            return samples, int(response.get("sample_rate") or SAMPLE_RATE)
        finally:
            out.unlink(missing_ok=True)

    def _ask(self, request: dict) -> dict:
        """Under ``_lock``: one phrase's answer. Raises on failure."""
        process = self._process
        if process is None or process.stdin is None:
            raise RuntimeError("Chatterbox worker has no request pipe")
        request_id = uuid.uuid4().hex
        process.stdin.write(json.dumps({"id": request_id, **request}, separators=(",", ":")) + "\n")
        process.stdin.flush()
        try:
            response = json.loads(self._readline(self.response_timeout_s))
            if response.get("id") != request_id:
                raise RuntimeError("Chatterbox worker response id did not match request")
        except Exception:
            self._close_locked()  # its late answer would be read as the next phrase's, and so on: silent until Fire closes
            raise
        if response.get("error"):
            raise RuntimeError(str(response["error"]))
        return response

    def render_bytes(self, text: str, voice_id: str, lang: str = "en") -> bytes | None:
        """One phrase as Ogg Opus (Fire's one encoder, ``speaker.encode_speech``), or None on failure."""
        from fire_engine.speech_text import bound_audio
        from voice.speaker import encode_speech

        try:
            samples, rate = self.render(text, voice_id, lang)
        except Exception:
            logger.exception("chatterbox: render failed")
            return None
        if samples.size == 0:
            return None
        return encode_speech(fade_out(bound_audio(samples, rate, text, "chatterbox"), rate), rate)

    def _close_locked(self) -> None:
        process, self._process = self._process, None
        if process is None:
            return
        from voice import transport

        transport.reap_sync(process, label="chatterbox-sibling", grace=2)
        for pipe in (process.stdin, process.stdout):
            if pipe is not None:
                pipe.close()

    def close(self) -> None:
        with self._lock:
            self._close_locked()
            self.status = "idle"

    rest = close  # it waits for the phrase being made


def tts_for(resources) -> ChatterboxTTS:
    """The engine's one Chatterbox worker (kept in ``resources`` beside the ASR siblings)."""
    sibling = getattr(resources, "sibling", None)
    if sibling is not None:
        return sibling(SIBLING_KEY, ChatterboxTTS)
    found = getattr(resources, "_chatterbox_tts", None)
    if found is None:
        found = ChatterboxTTS()
        resources._chatterbox_tts = found
    return found


async def render_bytes(resources, text: str, voice_id: str, language: str | None = None) -> bytes | None:
    """``text`` (already sanitized) in ``voice_id``, by the voice's own engine, as Ogg Opus. ``language``: the chat's
    language when it is not the voice's own (the voice picker): the voice speaks it with its accent."""
    loop = asyncio.get_running_loop()
    if is_chatterbox(voice_id):
        lang = language if language in LANGUAGES else voice_language(voice_id)
        return await loop.run_in_executor(None, partial(tts_for(resources).render_bytes, text, voice_id, lang))
    from fire_engine.resources import run_locked
    from fire_engine.speech_text import render_kokoro_bytes

    extra = {}
    if language:
        from fire_engine.chat_speech import kokoro_lang_code

        code = kokoro_lang_code(language, voice_id)
        if code:
            extra["lang_code"] = code
    return await run_locked(resources.mlx_lock, partial(render_kokoro_bytes, text, voice_id=voice_id, **extra))
