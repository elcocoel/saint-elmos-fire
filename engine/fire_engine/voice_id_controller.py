"""Voice ID on one voice socket: Fire's gate install, enrolment verbs and status frame.

Re-implemented from Fire's original voice pipeline, keeping Fire's method names, order, error text and fail-open rules:

* state at construction + ``_install_voice_id_gate`` once per pipeline;
* the enrolment capture diversion in ``_handle_audio``;
* ``_install_voice_id_gate``, ``_install_ecapa_verifier``, ``_send_voice_id_status``,
  ``_enroll_start``, ``_enroll_finish``, ``_enroll_cancel``, ``_enroll_clear``, against the lifted ``voice/voice_id.py`` and
  ``voice/voice_id_verifier.py``.

Dropped (Fire infrastructure): tenant scope (one local state root,
``voice.capabilities.DEFAULT_STATE_ROOT`` = ``$FIRE_STATE`` or ``state/`` (repo root);
the principal is a fixed ``("local", "operator")``, passed through as Fire does, and does
not change the path) and the voice-experiment telemetry.

The gate is installed when the pipeline is built, and again on this socket after an enrolment
(as in Fire) and when Voice ID is turned on or off (``PUT /api/voice-id {enabled}``, ``apply_setting``): the
door's open conversation goes on, its reply, microphone and socket untouched. The threshold and an enrolment on
another socket change the disk only; a live socket has them from its next voice session.

Voice ID's encoder (SpeechBrain on CPU torch, about 150 MB) is not part of the splash:
it downloads when someone records their voice. So the
encoder counts as there whenever it can come (``encoder_offered``); the recording starts its
download (``fire_engine/boxes/libraries.py``, the ``voice-id`` layer) and the reading's
embedding waits for it.
"""

from __future__ import annotations

import asyncio
import logging
import threading
from pathlib import Path

import numpy as np

from voice import voice_id as _vid
from voice.config import SAMPLE_RATE

logger = logging.getLogger(__name__)

LOCAL_PRINCIPAL = ("local", "operator")
#: How long a finished reading waits for Voice ID's libraries to arrive.
ENCODER_WAIT_S = 1800


def _layout():
    from fire_engine.boxes.layout import Layout

    return Layout.for_engine()


def encoder_offered() -> bool:
    """The encoder is here, or it can come (its libraries' lock ships for this machine, and the app's uv is here)."""
    if _vid.encoder_available():
        return True
    from fire_engine.boxes import libraries, steps

    return libraries.offered(_layout(), "voice-id", steps.find_uv())


def fetch_encoder() -> threading.Event:
    """Start bringing the encoder's libraries, once; the event is set when that ends."""
    from fire_engine.boxes import libraries, steps

    return libraries.ensure_in_background(_layout(), "voice-id", steps.find_uv())


def bring_back() -> bool:
    """As the engine starts: someone's Voice ID is on, and its libraries aren't in the window's venv (an update brought a
    new version of them): they come now, not when the mic is first pressed."""
    root = voice_id_state_root()
    if (not _vid.is_enabled(root, LOCAL_PRINCIPAL) or _vid.load_embedding(root, LOCAL_PRINCIPAL) is None
            or _vid.encoder_available() or not encoder_offered()):
        return False
    fetch_encoder()
    return True


def encoder_error() -> str | None:
    from fire_engine.boxes import libraries

    return libraries.background_error("voice-id")


def voice_id_state_root() -> Path:
    """The companion's one state root (Fire resolved it per tenant)."""
    return _vid._default_state_root()


class VoiceIdController:
    def __init__(self, *, send_json, state_root: Path | None = None, principal=LOCAL_PRINCIPAL) -> None:
        self._send_json = send_json
        self._state_root = Path(state_root) if state_root is not None else voice_id_state_root()
        self._principal = principal
        self.detector = None
        # VOICE ID (only-my-voice).
        self._enroll_buffer: "list[np.ndarray] | None" = None
        self._enroll_samples = 0
        self._enroll_cap = 0
        self._voice_id_gate_error: str | None = None
        self._following: asyncio.Task | None = None

    # ── the seam MiniVoicePipeline calls ───────────────────────────────────

    def install_gate(self, detector) -> bool:
        """Once, at pipeline construction."""
        self.detector = detector
        return self._install_voice_id_gate()

    async def apply_setting(self) -> None:
        """Voice ID was turned on or off: this socket's gate follows at once, and the page is told what is in force.

        The gate only decides who may begin a message, so one already open goes on. Speech the old gate was still
        listening to (not let in yet) is kept for the new one: turning Voice ID off mid-sentence loses no word."""
        detector = self.detector
        waiting = detector._voice_id_candidate, detector._voice_id_candidate_prefix
        self._install_voice_id_gate()  # set_speaker_gate empties both
        detector._voice_id_candidate, detector._voice_id_candidate_prefix = waiting
        await self._send_voice_id_status()

    def consumes_audio(self, audio: np.ndarray) -> bool:
        """During enrolment raw frames are buffered, not heard."""
        if self._enroll_buffer is not None:
            # Voice ID enrollment capture: raw frames accumulate for the
            # one-shot embedding compute, bypassing the VAD/turn pipeline.
            if self._enroll_samples < self._enroll_cap:
                self._enroll_buffer.append(audio)
                self._enroll_samples += len(audio)
            return True
        return False

    async def handle(self, event: str) -> None:
        """One enrolment verb from the page."""
        if event == "enroll_start":
            await self._enroll_start()
        elif event == "enroll_finish":
            await self._enroll_finish()
        elif event == "enroll_cancel":
            await self._enroll_cancel()
        elif event == "enroll_clear":
            await self._enroll_clear()

    def status(self, *, error: str | None = None, enrolling: bool = False) -> dict:
        """The ``voice_id`` frame's fields, without ``event``."""
        payload: dict = {
            "enrolled": _vid.load_embedding(self._state_root, self._principal) is not None,
            "enabled": _vid.is_enabled(self._state_root, self._principal),
            "active": self.detector.speaker_gate is not None,
            "strategy": self.detector.voice_id_strategy,
            "encoder": encoder_offered(),
            "enrolling": enrolling,
        }
        gate_error = error or self._voice_id_gate_error
        if gate_error:
            payload["error"] = gate_error
        return payload

    # ── Fire's gate and enrolment verbs ────────────────────────────────────

    def _install_voice_id_gate(self) -> bool:
        """Load this principal's Voice ID enrollment (if any) into the detector.

        A missing/broken pVAD model must never take voice down: any failure
        falls back to generic Silero VAD, logged loudly (fail-open — the gate
        is a robustness feature, not a lock).

        The isolated `faithful_pvad` candidate is the one exception to
        fail-open: it installs an ECAPA cosine verifier instead of pVAD, and if
        that verifier cannot be built it reports a truthful gate error rather
        than pretending the selected candidate is protecting the operator.
        """
        self._voice_id_gate_error = None
        if not _vid.is_enabled(self._state_root, self._principal):
            self.detector.set_speaker_gate(None)
            return False
        emb = _vid.load_embedding(self._state_root, self._principal)
        if emb is None:
            self.detector.set_speaker_gate(None)
            return False
        if self.detector.voice_id_strategy == "faithful_pvad":
            return self._install_ecapa_verifier(emb)
        try:
            from fire_engine.resources import listen_on_one_thread
            from voice.config import PVAD_MODEL_DIR
            from voice.vad import PersonalizedVAD

            listen_on_one_thread(f"{PVAD_MODEL_DIR}/pvad.onnx")
            self.detector.set_speaker_gate(PersonalizedVAD(speaker_embedding=emb))
            logger.info("Voice ID gate active for %s", _vid.principal_slug(self._principal))
            return True
        except Exception:
            logger.exception("Voice ID gate unavailable — falling back to generic VAD")
            self.detector.set_speaker_gate(None)
            return False

    def _install_ecapa_verifier(self, embedding) -> bool:
        """Candidate-only gate: verify the talker against the stored enrollment.

        FireRed pVAD's own score was measured against real held-out speakers and
        carries no usable speaker identity (a random 192-dim unit vector scores
        the same as the operator's enrollment), so the candidate asks the
        identity question with the ECAPA encoder that enrolled instead.
        """
        if not _vid.encoder_available():
            if encoder_offered():
                self._follow(fetch_encoder())
                self._voice_id_gate_error = (
                    "Voice ID's speaker encoder is downloading; the verifier starts with the next voice session."
                )
            else:
                self._voice_id_gate_error = (
                    "Voice ID verifier needs the speaker encoder — run "
                    "`uv sync --extra voice --extra web --extra voice-id`."
                )
            self.detector.set_speaker_gate(None)
            logger.error("Voice ID candidate inactive: %s", self._voice_id_gate_error)
            return False
        try:
            from voice.voice_id_verifier import EcapaOnsetVerifier

            self.detector.set_speaker_gate(
                EcapaOnsetVerifier(
                    embedding,
                    threshold=_vid.get_threshold(self._state_root, self._principal),
                )
            )
            # The verifier runs the encoder inline on the audio path (~12ms per
            # check). Loading it lazily would put its ~0.8s cold start on the
            # operator's FIRST utterance, inside the event loop — warm it on a
            # daemon thread now so the first turn pays the warm cost only.
            threading.Thread(
                target=_vid._get_encoder, name="voice-id-encoder-warm", daemon=True
            ).start()
            logger.info(
                "Voice ID verifier active for %s (candidate: ECAPA cosine onset gate)",
                _vid.principal_slug(self._principal),
            )
            return True
        except Exception as exc:
            self._voice_id_gate_error = f"Voice ID verifier unavailable: {exc}"
            self.detector.set_speaker_gate(None)
            logger.exception("Voice ID verifier could not be installed")
            return False

    def _follow(self, arrived: threading.Event) -> None:
        """The encoder's libraries are on their way: when they are here, this session's gate starts, and the page hears
        it. Outside an event loop (a pipeline made by a test) the next session's does."""
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._following is not None and not self._following.done():
            return

        async def follow() -> None:
            while not arrived.is_set():
                await asyncio.sleep(0.5)
            if _vid.encoder_available():
                try:
                    await self.apply_setting()
                except Exception:  # noqa: BLE001 - the page may be gone by now
                    logger.info("Voice ID: the session ended before its libraries came", exc_info=True)

        self._following = loop.create_task(follow())

    async def _send_voice_id_status(self, *, error: str | None = None, enrolling: bool = False):
        await self._send_json({"event": "voice_id", **self.status(error=error, enrolling=enrolling)})

    async def _enroll_start(self):
        """Begin Voice ID enrollment: buffer raw mic audio instead of running
        the VAD/turn pipeline, so the enrollment reading never becomes a turn."""
        if not encoder_offered():
            await self._send_voice_id_status(
                error="Voice ID encoder not installed on the voice host "
                "(uv sync --extra voice-id).",
            )
            return
        if not _vid.encoder_available():
            fetch_encoder()  # while the person reads: it is there by the time the reading ends, or soon after
        self._enroll_buffer = []
        self._enroll_samples = 0
        self._enroll_cap = int(SAMPLE_RATE * _vid.MAX_ENROLL_SECONDS)
        self.detector.stop_listening()
        await self._send_voice_id_status(enrolling=True)

    async def _enroll_finish(self):
        buf = self._enroll_buffer
        self._enroll_buffer = None
        self.detector.start_listening()
        if buf is None:
            return
        audio = np.concatenate(buf) if buf else np.zeros(0, dtype=np.float32)
        seconds = len(audio) / SAMPLE_RATE
        if seconds < _vid.MIN_ENROLL_SECONDS:
            await self._send_voice_id_status(
                error=f"Heard only {seconds:.1f}s — Voice ID needs at least "
                f"{int(_vid.MIN_ENROLL_SECONDS)}s of you speaking.",
            )
            return
        if not _vid.encoder_available():
            arrived = await asyncio.get_running_loop().run_in_executor(
                None, fetch_encoder().wait, ENCODER_WAIT_S,
            )
            if not arrived or not _vid.encoder_available():
                reason = encoder_error() or "it took too long"
                await self._send_voice_id_status(
                    error=f"Voice ID's speaker encoder didn't download: {reason}",
                )
                return
        try:
            # CPU torch, one-shot — deliberately NOT under mlx_lock.
            emb = await asyncio.get_running_loop().run_in_executor(
                None, _vid.compute_embedding, audio,
            )
            _vid.save_embedding(self._state_root, self._principal, emb)
            self._install_voice_id_gate()
        except Exception as exc:
            logger.exception("Voice ID enrollment failed")
            await self._send_voice_id_status(error=f"Enrollment failed: {exc}")
            return
        logger.info("[voice] Voice ID enrolled from %.1fs of speech", seconds)
        await self._send_voice_id_status()

    async def _enroll_cancel(self):
        if self._enroll_buffer is not None:
            self._enroll_buffer = None
            self.detector.start_listening()
        await self._send_voice_id_status()

    async def _enroll_clear(self):
        _vid.clear_embedding(self._state_root, self._principal)
        self.detector.set_speaker_gate(None)
        await self._send_voice_id_status()
