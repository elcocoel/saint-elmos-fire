"""Process-wide speech resources (re-implements voice/pipeline.py's PipelineResources).

One ``mlx_lock`` shared by Kokoro render and the ears' transcribe (as in Fire). Each box's ears
(stacks/newest_asr.py) keep one sibling here, made when a voice socket first opens on that pipeline and warmed then in the
background (without ``mlx_lock``: the load is mostly reading weights in another process, and holding the lock would
stall Kokoro for a large load). They stay warm until close().
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from pathlib import Path

from fire_engine.desktop_platform import mlx_runtimes

import numpy as np

from typing import Callable

from voice.nemotron_sibling import NemotronSiblingTranscriber

logger = logging.getLogger(__name__)

WARM_SILENCE_S = 0.5


async def run_locked(lock: asyncio.Lock, work: Callable[[], object]):
    """``work`` on a worker thread, holding ``lock`` until that thread has finished.

    A thread cannot be called back. Cancelling the asker (the page hung up a Replay render) used to leave
    ``async with lock`` at once while Kokoro went on rendering on the GPU; the next render started on a second thread,
    and two Metal command buffers at once abort the engine (``commit command buffer with uncommitted encoder``). The
    asker is still cancelled; the lock waits for the thread.
    """
    async with lock:
        running = asyncio.get_running_loop().run_in_executor(None, work)
        try:
            return await asyncio.shield(running)
        except asyncio.CancelledError:
            while not running.done():
                try:
                    await asyncio.shield(running)
                except asyncio.CancelledError:
                    continue
                except Exception:
                    break
            raise


def load_listening(part: str, model: str) -> None:
    """Load ``model`` (its path in voice/config.py), with what the rules give ``part``, before voice/vad.py loads it with
    numbers of its own: it keeps each model once. Every model that hears each chunk, or is asked in a pause, goes this way."""
    from fire_engine import speech_engines
    from fire_engine.speech_rules import given
    from voice import vad

    folder = os.getenv("FIRE_MODELS")
    path = (Path(folder) / Path(model).relative_to("models") if folder
            else Path(vad.__file__).parent.parent / model)
    if path.exists():  # missing: the detector itself says so
        vad.load_cached_onnx_session(str(path), sess_options=speech_engines.onnxruntime(given(part)))


def _turn_detection() -> None:
    import sys

    from fire_engine import speech_engines
    from fire_engine.speech_rules import given
    from voice.config import EOU_MODEL, SILERO_VAD_MODEL
    from voice.vad import EndOfUtteranceDetector, SileroVAD

    load_listening("voice-detection", SILERO_VAD_MODEL)
    load_listening("end-of-turn", EOU_MODEL)
    SileroVAD()
    EndOfUtteranceDetector()
    # Before each ask end of turn prepares its sound with numpy, or with PyTorch where Voice ID brought it.
    speech_engines.numpy(given("sums"))
    if "torch" in sys.modules:
        speech_engines.torch(given("sums"))


async def load_turn_detection() -> None:
    """Load what every voice socket listens with (the VAD and the turn detector), on a thread. The turn detector's
    library takes seconds to import, once per engine; loaded inside the first socket it held the whole engine, and
    what the user said meanwhile was lost. Loaded already, this costs nothing; still loading, it waits for that load."""
    try:
        await asyncio.to_thread(_turn_detection)
    except Exception:
        from fire_engine.boxes.damage import suspect

        suspect("core")  # a damaged file of it is fetched again
        raise


class Resources:
    def __init__(self) -> None:
        self.mlx_lock = asyncio.Lock()
        self.warm_status: dict[str, str] = {"kokoro": "pending"}
        self.siblings: dict[str, NemotronSiblingTranscriber] = {}
        self._sibling_warm: dict[str, asyncio.Task] = {}
        #: When each worker was last asked for (fire_engine/models_on_machine.py reads it for idle time).
        self.touched: dict[str, float] = {}
        #: The workers the current voice uses: its ears and its voice engine. Idle unload never closes these.
        self.chosen: set[str] = set()
        self._voice_open = False

    def sibling(self, key: str, make: Callable[[], NemotronSiblingTranscriber]) -> NemotronSiblingTranscriber:
        """The one shared sibling for ``key`` (a pipeline id), made on first use."""
        if key not in self.siblings:
            self.siblings[key] = make()
        self.touched[key] = time.monotonic()
        if self._voice_open:
            self._choose(key)
        return self.siblings[key]

    def _choose(self, key: str) -> None:
        """``key`` is now the voice's ears (or its voice engine, for a ``*_tts`` key): it replaces the one before."""
        voice = key.endswith("_tts")
        self.chosen = {k for k in self.chosen if k.endswith("_tts") != voice} | {key}

    def voice_opened(self, engine: str | None = None, ears: str | None = None) -> None:
        """A voice socket opened: its voice engine (``engine``; Kokoro lives in the engine itself) and its ears are now
        the chosen voice, and so is whatever it asks for while open (``ears``)."""
        self._voice_open = True
        now = time.monotonic()
        self.chosen = set()
        if engine and engine != "kokoro":
            self.chosen.add(f"{engine}_tts")
            self.touched[f"{engine}_tts"] = now
        if ears:
            self.touched[ears] = now
            self.chosen.add(ears)

    def voice_loading(self) -> bool:
        """The chosen voice's worker isn't up yet: what it is asked to say now waits for its model to load."""
        return any(getattr(self.siblings.get(key), "status", "ready") in ("idle", "loading")
                   for key in self.chosen if key.endswith("_tts"))

    def voice_closed(self) -> None:
        """The socket closed: the chosen voice stays chosen until another opens."""
        self._voice_open = False

    def warm_sibling(self, key: str) -> None:
        """Start ``key``'s worker with one silent transcribe, once, in the background."""
        transcriber = self.siblings.get(key)
        if transcriber is None or not transcriber.available:
            return
        running = self._sibling_warm.get(key)
        if running is not None and (not running.done() or self.warm_status.get(key) == "ready"):
            return

        async def warm() -> None:
            started = time.monotonic()
            self.warm_status[key] = "warming"
            try:
                silence = np.zeros(int(16_000 * WARM_SILENCE_S), dtype=np.float32)
                await asyncio.get_running_loop().run_in_executor(None, transcriber.transcribe, silence, 16_000)
                self.warm_status[key] = "ready"
                logger.info("warm: %s ready in %.2fs", key, time.monotonic() - started)
            except Exception as exc:
                self.warm_status[key] = f"error: {exc}"
                logger.exception("warm: %s failed", key)
                from fire_engine.boxes.damage import suspect
                from fire_engine.chat_speech import EARS_OF

                suspect(EARS_OF.get(key))  # a damaged file of it is fetched again

        self._sibling_warm[key] = asyncio.get_running_loop().create_task(warm(), name=f"fire-warm-{key}")

    async def warm(self) -> None:
        """Warm only what a chat will hear with at start: the VAD and the turn detector once they are installed, and on
        a non-Mac the Unified ears. Kokoro loads when a chat actually uses it; a Mac's chosen ears and voice warm when
        its socket opens."""
        loop = asyncio.get_running_loop()
        self.warm_status["kokoro"] = "idle"
        try:
            from fire_engine.boxes.receipts import box_status

            if mlx_runtimes():
                if (await asyncio.to_thread(box_status, "core")).available:
                    await load_turn_detection()
                return
            async with self.mlx_lock:
                if box_status("core").available:
                    await load_turn_detection()
                from fire_engine.voice_boxes import library_refusal

                # Linux asks its loader about Unified's library here, off the loop, before anything loads it.
                if box_status("unified").available and await loop.run_in_executor(None, library_refusal, "unified") is None:
                    from fire_engine.stacks.newest_asr import UNIFIED, NewestAsrStack

                    self.sibling("unified_pvad", NewestAsrStack(UNIFIED).make_transcriber)
                    self.warm_sibling("unified_pvad")
        except Exception:
            logger.exception("warm: start-up warm failed")

    def close(self) -> None:
        for transcriber in self.siblings.values():
            transcriber.close()
