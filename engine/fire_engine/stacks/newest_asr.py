"""The speech boxes' ears: each box is Fire's recipe (``fire_recipe = "nemotron_pvad_candidate"`` in voice/speech_pipelines.py:
the same capture, Silero VAD, Smart Turn, ordered segments, faithful pVAD voice ID, no text cleanup, Kokoro voice, phrase
streaming) with only the transcription model swapped:

* ``parakeet_unified_pvad``: NVIDIA Parakeet Unified EN 0.6B, converted to MLX.

It runs in its own warm sibling process (``NemotronSiblingTranscriber``, a JSON-lines worker protocol) on
``.venv-asr-latest`` (repo root) (mlx-audio 0.6.5). A worker starts when a voice socket first opens on its pipeline and
stays warm until the server stops, so switching back and forth is instant after the first load. Nothing is loaded for a
pipeline nobody picks.

v1's ears: two more on the same recipe and venv, each a voice box with a receipt:

* ``unified_pvad``: NVIDIA Nemotron Unified ASR 0.6B, mlx-community's 8-bit port, the default, told the
  chat's language on every turn (English included);
* ``whisper_pvad``: Whisper large-v3-turbo, 8-bit, the ears for Swedish, Danish, Norwegian, Malay and every language
  Unified doesn't hear (``fire_engine.chat_speech`` picks between the two by the chat's language, on the same socket).

**Whisper's no-speech guard.** Whisper invents words on silence and noise ("Thank you.", and in Swedish subtitle credits:
"Textning.nu", "Tack till elever och personal vid Värmland."). Its own scores can't tell: turbo's no-speech score is
about 0 on everything, and its word probabilities overlap with real speech (Swedish noise 0.67-0.78, real Danish and
Norwegian segments down to 0.60). Nemotron Unified can: on the recogniser matrix's clips it was silent on
all 7 noise clips in English, Swedish, Danish, Norwegian and Malay, and gave words for every one of the 89 speech clips
in all 13 languages, its weak ones included. So when Whisper hears words in one of those languages and Unified is on
this Mac, Unified hears the same audio too (its one worker, shared with the Unified box), and when it hears nothing the
words are dropped. About 0.07 s per turn. In a language Unified was never measured on (Japanese, say) Whisper's words
stand, unguarded, as they do on a Mac without Unified.

**Live words.** While the user speaks, the voice pipeline hears the segment so far again (``transcribe_live``) and
draws it as the line's tentative tail; only the settled pass's words are ever sent. A live pass never waits: it is
skipped while the MLX lock is held, and it runs without the no-speech guard. Whisper gives none (``live=False``): its
invented words would flash as tentative ones, and its guard would double each pass. No ears stream (``streams``) yet.
"""

from __future__ import annotations


import asyncio
import importlib.util
import json
import logging
import os
import threading
from dataclasses import dataclass
from functools import partial
from pathlib import Path

from fire_engine import speech_rules
from fire_engine.desktop_platform import mlx_runtimes
from fire_engine.stacks.pvad import FIRE_RECIPE, PvadSession
from voice.nemotron_sibling import NemotronSiblingTranscriber
from voice.speech_pipelines import resolve_speech_pipeline

logger = logging.getLogger(__name__)

SERVER = Path(__file__).resolve().parents[2]  # engine/
ROOT = SERVER.parent  # the repo root: venvs live here
TOOLS = SERVER / "tools"


def asr_latest_python() -> Path:
    """The interpreter with mlx-audio 0.6.5 (``FIRE_ASR_LATEST_PYTHON`` overrides)."""
    configured = os.environ.get("FIRE_ASR_LATEST_PYTHON", "").strip()
    return Path(configured).expanduser() if configured else ROOT / ".venv-asr-latest" / "bin" / "python"


def hf_cached(repo_id: str, filename: str = "config.json") -> bool:
    """Is ``repo_id`` complete in the local Hugging Face cache (the server runs with
    HF_HUB_OFFLINE=1)? Its config, and, for a sharded checkpoint, every weight file its
    ``model.safetensors.index.json`` names (a file only appears once fully downloaded)."""
    try:
        from huggingface_hub import try_to_load_from_cache
    except ImportError:
        return False

    def cached(name: str) -> Path | None:
        found = try_to_load_from_cache(repo_id, name)
        return Path(found) if isinstance(found, str) and Path(found).is_file() else None

    if cached(filename) is None:
        return False
    index = cached("model.safetensors.index.json")
    if index is None:
        return cached("model.safetensors") is not None
    try:
        shards = set(json.loads(index.read_text())["weight_map"].values())
    except (OSError, ValueError, KeyError):
        return False
    return all(cached(shard) is not None for shard in shards)


class Ears(NemotronSiblingTranscriber):
    """The listener's worker, restarted when its answers can no longer be told apart. A question that timed out leaves
    its late answer in the pipe, where the next question would read it, fail, and leave its own for the one after: Fire
    stayed deaf until the worker ended. So a worker that didn't answer in time, answered another question or broke is
    ended, and the next question starts a new one. An error it answered the right question with leaves it running.

    The first question after every start loads the model on Windows and Linux: it gets the start's own time limit. The one on
    the graphics card heard something before it said ready: its first question takes no longer than the next.

    Where the machine has a listener of its own kind (boxes/own_chip.py), or one on the graphics card (boxes/graphics.py),
    that one starts. What it fails at, the other one hears at once, the same sentence, and every one after it."""

    #: Its voice box, whose check gives way when these ears load (``boxes/one_copy.py``).
    box: str | None = None

    def __init__(self, **options) -> None:
        super().__init__(**options)
        self._answered = None  # the worker that has answered a question since it started
        self._other = self.python_path, self.worker_path  # what hears on every machine
        #: Whose listener was started: boxes/own_chip.py's, boxes/graphics.py's, or None, the other one.
        self._own = None
        #: This thread's question: .worker, .line the worker it went to and its answer; .own whose listener it went to; .closed
        #: Fire closed that one meanwhile.
        self._asked = threading.local()

    def _ensure_started(self) -> None:
        """Under ``_lock``."""
        from fire_engine.boxes import graphics, one_copy, own_chip

        self._asked.own = self._own
        if self._process is not None and self._process.poll() is None:
            return
        with one_copy.loading(self.box, self):
            self._own, (self.python_path, self.worker_path) = None, self._other
            if python := own_chip.python(self.box):
                self._own, self.python_path = own_chip, python
            elif worker := graphics.worker(self.box):
                self._own, self.worker_path = graphics, worker
            self._asked.own = self._own
            try:
                super()._ensure_started()
            except Exception as exc:
                if self._own and not self._asked.closed:  # before the lock goes: a question that waits for this start gets the other one
                    self._own.off(self.box, exc)
                raise

    def rest(self) -> None:
        """Close between two questions."""
        with self._lock:
            self.close()

    def _readline(self, timeout_s: float) -> str:
        worker = self._asked.worker = self._process
        self._asked.line = ""
        if worker is not self._answered and self.worker_path == self._other[1]:
            timeout_s = max(timeout_s, self.startup_timeout_s)
        try:
            line = super()._readline(timeout_s)
            answer = json.loads(line)
        except Exception:
            self._asked.closed = self._process is not worker
            self.close()  # the question's lock is still held: no other question can read what comes late
            raise
        if answer.get("event") != "ready":
            self._answered = worker
            self._asked.line = line
        return line

    def transcribe(self, audio, sample_rate: int = 16_000, *, language: str | None = None) -> str:
        self._asked.worker, self._asked.line, self._asked.own, self._asked.closed = None, "", None, False
        try:
            return super().transcribe(audio, sample_rate, language=language)
        except Exception as exc:
            own = None if self._asked.closed else self._asked.own
            error = json.loads(self._asked.line or "{}").get("error")
            if own or not (error and str(exc) == str(error)):  # not the worker's own word on this question
                with self._lock:
                    if self._process is self._asked.worker or own and self._own is own:
                        self.close()
            if not own:
                raise
            own.off(self.box, exc)
        try:
            return self.transcribe(audio, sample_rate, language=language)
        except Exception:
            own.on(self.box)
            raise


@dataclass(frozen=True)
class NewestAsr:
    id: str
    label: str
    description: str
    #: The transcription component's id in the catalog row ("parakeet", "nemotron_unified", "whisper").
    transcriber: str
    #: What the worker loads: a Hugging Face repo id (from the local cache) or a local folder.
    model: str
    worker: Path
    #: Its voice box (fire_engine/boxes/recipes), or None for a recogniser that is no box.
    box: str | None = None
    #: True: told the chat's language on every turn, English included (v1's ears: the Unified card advises it; the
    #: recogniser matrix ran Whisper so too). False: named only when it isn't English, as Fire sends it.
    told_language: bool = False
    #: What installs the model, for the line a socket is refused with while it isn't here.
    install_hint: str = "run engine/tools/setup_asr_latest.sh"
    #: Ears that check this one's words were speech (Whisper's no-speech guard), or None.
    guard: "NewestAsr | None" = None
    #: Live words while the user speaks (``NewestAsrSession.transcribe_live``). False: the line grows at each pause.
    live: bool = True
    #: True: the ears offer ``open_stream() -> feed(pcm) -> text`` for the live tail instead of hearing the segment so
    #: far again. None does yet; the pipeline uses ``transcribe_live``.
    streams: bool = False

    def model_present(self) -> bool:
        if self.model.startswith("/"):
            return (Path(self.model) / "config.json").is_file()
        return hf_cached(self.model)


PARAKEET_UNIFIED = NewestAsr(
    id="parakeet_unified_pvad",
    label="Parakeet (newest) + pVAD",
    description="Parakeet Unified EN 0.6B with continuous enrolled-speaker pVAD",
    transcriber="parakeet",
    model=str(Path(os.environ.get("FIRE_MODELS") or SERVER / "models").expanduser().resolve()
              / "parakeet-unified-en-0.6b-mlx"),
    worker=TOOLS / "asr_worker_parakeet_unified.py",
    box="parakeet",
)

# v1's ears: Nemotron Unified by default, Whisper for
# Swedish, Danish, Norwegian and Malay (fire_engine/chat_speech.py picks between them by the chat's language). Both run in
# .venv-asr-latest (mlx-audio 0.6.5) from the Hugging Face cache, as their boxes' self-checks did.

UNIFIED = NewestAsr(
    id="unified_pvad",
    label="Nemotron Unified + pVAD",
    description="Nemotron Unified ASR 0.6B (8-bit), told the chat's language, with continuous enrolled-speaker pVAD",
    transcriber="nemotron_unified",
    model="mlx-community/nemotron-labs-unified-asr-0.6b-8bit",
    worker=TOOLS / "asr_worker_unified.py",
    box="unified",
    told_language=True,
    install_hint="download it in Voice settings",
)

WHISPER = NewestAsr(
    id="whisper_pvad",
    label="Whisper + pVAD",
    description="Whisper large-v3-turbo (8-bit), told the chat's language, its invented words dropped, with continuous "
                "enrolled-speaker pVAD",
    transcriber="whisper",
    model="mlx-community/whisper-large-v3-turbo-asr-8bit",
    worker=TOOLS / "asr_worker_whisper.py",
    box="whisper",
    told_language=True,
    install_hint="download it in Voice settings",
    guard=UNIFIED,
    live=False,
)

#: The languages Nemotron Unified was measured to give words for on real speech (all 89 of the matrix's clips) and none
#: on noise (en, sv, da, no, ms): the guard checks Whisper only in these.
GUARD_LANGUAGES = frozenset({"en", "pt", "es", "sv", "fr", "de", "it", "nl", "pl", "fi", "da", "no", "ms"})


class NewestAsrSession(PvadSession):
    """The default's session (Kokoro speech, phrase streaming) hearing through another model."""

    def __init__(self, *, send_json, resources, transcriber: NemotronSiblingTranscriber, label: str,
                 told: bool = False, guard: NemotronSiblingTranscriber | None = None) -> None:
        super().__init__(send_json=send_json, resources=resources)
        self._transcriber = transcriber
        self._label = label
        #: Name the chat's language on every turn, English included (``NewestAsr.told_language``).
        self._told = told
        #: The ears that check these ones heard speech (``NewestAsr.guard``), when they are on this Mac.
        self._guard = guard

    async def transcribe(self, audio, sample_rate: int, language: str | None = None) -> str:
        """``language`` (a chat's other language) rides to the worker, which uses it if it can. Ears that are always told
        hear an English chat (the pipeline names no language for it) as ``en``."""
        if self._told and not language:
            from fire_engine.chat_speech import DEFAULT_LANGUAGE

            language = DEFAULT_LANGUAGE
        transcriber = self._transcriber
        async with self._resources.mlx_lock:
            if not transcriber.available:
                raise RuntimeError(
                    f"{self._label}: no interpreter at {transcriber.python_path}. "
                    "Run engine/tools/setup_asr_latest.sh."
                )
            loop = asyncio.get_running_loop()
            if language:
                text = await loop.run_in_executor(
                    None, partial(transcriber.transcribe, audio, sample_rate, language=language)
                )
            else:
                text = await loop.run_in_executor(None, transcriber.transcribe, audio, sample_rate)
            guard = self._guard
            if text and text.strip() and guard is not None and guard.available and language in GUARD_LANGUAGES:
                try:
                    checked = await loop.run_in_executor(
                        None, partial(guard.transcribe, audio, sample_rate, language=language)
                    )
                except Exception:  # the guard failing never costs the turn: Whisper's words stand
                    logger.exception("voice: %s's no-speech guard failed; its words stand", self._label)
                    checked = text
                if not (checked or "").strip():
                    # Whisper's words on what Unified heard as no speech: invented ("Thank you.", subtitle credits).
                    logger.info("voice: %s heard %d characters where its guard heard no speech; dropped",
                                self._label, len(text))
                    return ""
            return text

    async def transcribe_live(self, audio, sample_rate: int, language: str | None = None) -> str | None:
        """The segment so far, heard again while the user speaks: display only, never sent. Never waits: None when the
        MLX lock is held (a settled pass, or a phrase being spoken) or these ears give no live words. No guard."""
        transcriber = self._transcriber
        if not getattr(transcriber, "live_words", False) or not transcriber.available:
            return None
        lock = self._resources.mlx_lock
        if lock.locked():
            return None
        if self._told and not language:
            from fire_engine.chat_speech import DEFAULT_LANGUAGE

            language = DEFAULT_LANGUAGE
        async with lock:  # free a moment ago, and nothing awaited since: taken at once
            loop = asyncio.get_running_loop()
            if language:
                return await loop.run_in_executor(
                    None, partial(transcriber.transcribe, audio, sample_rate, language=language)
                )
            return await loop.run_in_executor(None, transcriber.transcribe, audio, sample_rate)


class NewestAsrStack:
    fire_recipe = FIRE_RECIPE

    def __init__(self, asr: NewestAsr) -> None:
        resolve_speech_pipeline(FIRE_RECIPE)  # the recipe must exist (raises otherwise)
        self.asr = asr
        self.id = asr.id
        self.label = asr.label
        self.description = asr.description

    def guard_for(self, resources) -> NemotronSiblingTranscriber | None:
        """The guard's worker (the one its own box uses, warmed now), or None when it has none or it isn't on this Mac."""
        if self.asr.guard is None:
            return None
        guard = NewestAsrStack(self.asr.guard)
        if not guard.availability(voice=False)[0]:
            return None
        transcriber = resources.sibling(guard.id, guard.make_transcriber)
        resources.warm_sibling(guard.id)
        return transcriber

    def make_transcriber(self) -> NemotronSiblingTranscriber:
        start, answer = speech_rules.limits(self.asr.box)
        transcriber = Ears(
            python_path=asr_latest_python(),
            worker_path=self.asr.worker,
            startup_timeout_s=start,
            response_timeout_s=answer,
        )
        # What the recogniser offers while the user speaks, whichever box opens a session on it (Kokoro, Chatterbox).
        transcriber.live_words = self.asr.live
        transcriber.box = self.asr.box
        return transcriber

    def availability(self, *, voice: bool = True) -> tuple[bool, str | None]:
        """``voice=False``: only whether these ears are installed (the voice picker asks it apart from the voice)."""
        if not mlx_runtimes():
            from fire_engine.boxes.receipts import stack_ready
            from fire_engine.voice_boxes import library_hold
            if not self.asr.box:
                return False, "This recognizer requires Apple silicon."
            ready = stack_ready(self.asr.box, getattr(self, "voice_engine", "kokoro") if voice else None)
            # A ready receipt says the box loaded once; today's loader may refuse its library (Linux, after a
            # distribution or runtime change). Never waits: not ready while it is refused or still being checked.
            refused = library_hold(self.asr.box) if ready[0] else None
            return (False, refused) if refused else ready
        python = asr_latest_python()
        if not python.is_file():
            return False, f"{self.label} needs .venv-asr-latest (mlx-audio 0.6.5) at the repo root; run engine/tools/setup_asr_latest.sh."
        if not self.asr.worker.is_file():
            return False, f"{self.label}: worker {self.asr.worker.name} is missing."
        if not self.asr.model_present():
            return False, f"{self.label}: model {self.asr.model} is not on this disk; {self.asr.install_hint}."
        if voice and getattr(self, "voice_engine", "kokoro") == "kokoro" and importlib.util.find_spec("mlx_audio") is None:
            # Kokoro speaks in this venv; the ears never need it (its stack comes with its box: boxes/libraries.py)
            return False, "Kokoro (mlx-audio) is not installed in the server venv; run setup.sh (repo root)."
        # The voice boxes (fire_engine/boxes): every model file on this Mac at its size, a receipt or an install to adopt.
        from fire_engine.boxes.receipts import stack_ready

        return stack_ready(self.asr.box, getattr(self, "voice_engine", "kokoro") if voice else None)

    def catalog_row(self, fire_row: dict) -> dict:
        """Fire's catalog row for the recipe, renamed, with only the transcription component swapped."""
        return {
            **fire_row,
            "id": self.id,
            "label": self.label,
            "description": self.description,
            "components": [
                {**item, "id": self.asr.transcriber} if item.get("service") == "transcription" else dict(item)
                for item in fire_row.get("components", [])
            ],
        }

    async def open_session(self, *, send_json, resources) -> NewestAsrSession:
        transcriber = resources.sibling(self.id, self.make_transcriber)
        resources.warm_sibling(self.id)  # load now, in the background, so the first words are not kept waiting
        return NewestAsrSession(send_json=send_json, resources=resources, transcriber=transcriber, label=self.label,
                                told=self.asr.told_language, guard=self.guard_for(resources))
