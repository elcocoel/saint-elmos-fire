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

An enrolment has two steps, and its status frames name them in ``setup``: ``record`` (only speech counts,
``voice_id_recording.py``), then ``prove`` (one more sentence through the gate that will guard the microphone,
``voice_id_proof.py``). Then ``done``, saved and on; or ``refused``, with nothing saved. Until ``done`` the disk isn't
touched: leaving halfway leaves Voice ID as it was, with the recording it had.

While the gate guards a conversation, ``voice_id_notice.py`` watches what it refuses; when that is worth a line, the
status frame says ``unrecognised``, and another without it when the line goes.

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
import time
from functools import partial
from pathlib import Path

import numpy as np

from fire_engine import voice_id_notice
from fire_engine.voice_id_notice import Notice
from fire_engine.voice_id_proof import Proof
from fire_engine.voice_id_recording import ASKED_SECONDS, TOO_SHORT, Recording, unusable
from voice import voice_id as _vid
from voice.pipeline import SpeechState

logger = logging.getLogger(__name__)

LOCAL_PRINCIPAL = ("local", "operator")
#: What the page shows, in two or three words; what happened exactly goes to the log.
NOT_HERE, DOWNLOADING = "Not available here", "Still downloading"
NOT_DOWNLOADED, FAILED = "Download failed", "Didn’t work"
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


def _signature(part: str, speech: np.ndarray) -> np.ndarray:
    """A voice's signature from this speech, worked out with what the rules give ``part`` of Voice ID."""
    if not _vid.encoder_available():
        return _vid.compute_embedding(speech)  # it says itself what is missing
    from fire_engine import speech_engines
    from fire_engine.speech_rules import given
    speech_engines.torch(given(part))
    try:
        return _vid.compute_embedding(speech)
    finally:
        speech_engines.torch(given("sums"))  # what a thread that begins later is given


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
        self._recording: Recording | None = None
        self._proof: Proof | None = None
        self._candidate: np.ndarray | None = None
        self._told = 0  # seconds of speech
        self._voice_id_gate_error: str | None = None
        self._embedding: np.ndarray | None = None
        self._notice: Notice | None = None  # only with the ECAPA gate in place
        self._notice_told = self._works_kept = False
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
        """While enrolling, the microphone is the recording's or the proof's: it never reaches the VAD/turn pipeline."""
        listener = self._recording or self._proof
        if listener is None:
            return False
        listener.add(audio)
        return True

    async def enrolment_heard(self) -> None:
        """After each frame ``consumes_audio`` took: tell the page what changed, and settle the proof once it is in."""
        if self._recording is not None:
            now = int(self._recording.seconds)
            if now != self._told:
                self._told = now
                await self._send_recording()
        elif self._proof is not None and self._proof.passed is not None:
            await self._proven(self._proof.passed)

    def watch(self, *, held: bool) -> None:
        """After each chunk the detector took: read what the gate made of it. ``held``: a Push-to-Talk hold."""
        if self._notice is not None:
            self._notice.hear(self.detector.vad.smoothed_prob, self.detector.speaker_gate.similarity,
                              self.detector.state is not SpeechState.QUIET, time.monotonic(), held=held)

    async def tell(self) -> None:
        """The page is told when the line comes or goes; a recording that has shown it works is remembered."""
        notice = self._notice
        if notice is None:
            return
        if notice.works and not self._works_kept:
            self._works_kept = True
            await asyncio.to_thread(voice_id_notice.mark_works, self._state_root, self._embedding)
        if notice.shown != self._notice_told:
            self._notice_told = notice.shown
            if notice.shown:
                self._expire_later(notice)
            await self._send_voice_id_status()

    def _expire_later(self, notice: Notice) -> None:
        """No audio may come to end the line by (Push to Talk, a muted microphone)."""
        asyncio.get_running_loop().call_later(voice_id_notice.SHOWN_S, self._expire, notice)

    def _expire(self, notice: Notice) -> None:
        if notice is not self._notice or not notice.shown:
            return
        notice.expire(time.monotonic())
        if notice.shown:  # shown again meanwhile
            self._expire_later(notice)
        else:
            self._telling = asyncio.ensure_future(self.tell())

    async def hold_ended(self, *, sent: bool) -> None:
        """A Push-to-Talk hold was released (``sent``), or the capture was dropped."""
        if self._notice is not None:
            if sent:
                self._notice.released(time.monotonic())
            else:
                self._notice.dropped()
            await self.tell()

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

    def status(self, *, error: str | None = None, enrolling: bool = False, **setup) -> dict:
        """The ``voice_id`` frame's fields, without ``event``."""
        payload: dict = {
            "enrolled": _vid.load_embedding(self._state_root, self._principal) is not None,
            "enabled": _vid.is_enabled(self._state_root, self._principal),
            "active": self.detector.speaker_gate is not None,
            "strategy": self.detector.voice_id_strategy,
            "encoder": encoder_offered(),
            "enrolling": enrolling,
            **setup,
        }
        if self._notice is not None and self._notice.shown:
            payload["unrecognised"] = True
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
        self._notice, self._notice_told = None, False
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
            from fire_engine.resources import load_listening
            from voice.config import PVAD_MODEL_DIR
            from voice.vad import PersonalizedVAD

            load_listening("voice-id-live", f"{PVAD_MODEL_DIR}/pvad.onnx")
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
                self._voice_id_gate_error = DOWNLOADING
                why = "its speaker encoder is downloading"
            else:
                self._voice_id_gate_error = NOT_HERE
                why = "it needs the speaker encoder (uv sync --extra voice --extra web --extra voice-id)"
            self.detector.set_speaker_gate(None)
            logger.error("Voice ID candidate inactive: %s", why)
            return False
        try:
            self.detector.set_speaker_gate(self._verifier(embedding))
            self._embedding = embedding
            self._works_kept = voice_id_notice.works(self._state_root, embedding)
            self._notice = Notice(works=self._works_kept)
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
        except Exception:
            self._voice_id_gate_error = FAILED
            self.detector.set_speaker_gate(None)
            logger.exception("Voice ID verifier could not be installed")
            return False

    def _verifier(self, embedding):
        from voice.voice_id_verifier import EcapaOnsetVerifier

        return EcapaOnsetVerifier(embedding, encoder=partial(_signature, "voice-id-check"), threshold=_vid.get_threshold(self._state_root, self._principal))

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

    async def _send_voice_id_status(self, *, error: str | None = None, enrolling: bool = False, **setup):
        await self._send_json({"event": "voice_id", **self.status(error=error, enrolling=enrolling, **setup)})

    async def _send_recording(self) -> None:
        await self._send_voice_id_status(enrolling=True, setup="record", asked=ASKED_SECONDS, heard=self._told)

    async def _enroll_start(self):
        """Begin Voice ID enrollment: buffer raw mic audio instead of running
        the VAD/turn pipeline, so the enrollment reading never becomes a turn."""
        if not encoder_offered():
            logger.error("Voice ID encoder not installed (uv sync --extra voice-id)")
            await self._send_voice_id_status(error=NOT_HERE)
            return
        if not _vid.encoder_available():
            fetch_encoder()  # while the person reads: it is there by the time the reading ends, or soon after
        self._proof = self._candidate = None
        self._recording, self._told = Recording(), 0
        self.detector.stop_listening()
        await self._send_recording()

    async def _enroll_finish(self):
        recording, self._recording = self._recording, None
        self.detector.start_listening()
        if recording is None:
            return
        seconds = recording.seconds
        if seconds < _vid.MIN_ENROLL_SECONDS:
            logger.info("[voice] Voice ID not recorded: heard only %.1fs of speech, it needs %ds", seconds,
                        _vid.MIN_ENROLL_SECONDS)
            await self._send_voice_id_status(error=TOO_SHORT)
            return
        if not _vid.encoder_available():
            arrived = await asyncio.get_running_loop().run_in_executor(
                None, fetch_encoder().wait, ENCODER_WAIT_S,
            )
            if not arrived or not _vid.encoder_available():
                logger.error("Voice ID's speaker encoder didn't download: %s", encoder_error() or "it took too long")
                await self._send_voice_id_status(error=NOT_DOWNLOADED)
                return
        try:
            # CPU torch, one-shot — deliberately NOT under mlx_lock.
            why, candidate, proof = await asyncio.get_running_loop().run_in_executor(
                None, self._judge, recording.speech(),
            )
        except Exception:
            logger.exception("Voice ID enrollment failed")
            await self._send_voice_id_status(error=FAILED)
            return
        if why:
            logger.info("[voice] Voice ID not recorded: %s, in %.1fs of speech", why, seconds)
            await self._send_voice_id_status(error=why)
            return
        logger.info("[voice] Voice ID recorded from %.1fs of speech; one sentence to prove it", seconds)
        self._candidate, self._proof = candidate, proof
        self.detector.stop_listening()
        await self._send_voice_id_status(enrolling=True, setup="prove")

    def _judge(self, speech: np.ndarray) -> "tuple[str | None, np.ndarray | None, Proof | None]":
        """Off the event loop: why this speech can't be used, or its signature and the gate it has to open."""
        learn = partial(_signature, "voice-id-learning")
        why = unusable(speech, learn)
        if why:
            return why, None, None
        candidate = learn(speech)
        return None, candidate, Proof(self._verifier(candidate))

    async def _proven(self, passed: bool) -> None:
        candidate, self._candidate, self._proof = self._candidate, None, None
        self.detector.start_listening()
        if not passed:
            logger.info("[voice] Voice ID not saved: its own gate refused the sentence after the recording")
            await self._send_voice_id_status(setup="refused")
            return
        _vid.save_embedding(self._state_root, self._principal, candidate)
        voice_id_notice.mark_works(self._state_root, _vid.load_embedding(self._state_root, self._principal))
        _vid.set_enabled(self._state_root, self._principal, True)
        self._install_voice_id_gate()
        logger.info("[voice] Voice ID on: its gate let the person in")
        await self._send_voice_id_status(setup="done")

    async def _enroll_cancel(self):
        if self._recording is not None or self._proof is not None:
            self._recording = self._proof = self._candidate = None
            self.detector.start_listening()
        await self._send_voice_id_status()

    async def _enroll_clear(self):
        _vid.clear_embedding(self._state_root, self._principal)
        voice_id_notice.forget(self._state_root)
        self._notice, self._notice_told = None, False
        self.detector.set_speaker_gate(None)
        await self._send_voice_id_status()
