"""VoiceIdController and GET/PUT /api/voice-id.

The enrol-verb tests are Fire's EnrollVerbTests re-run
against the controller; the gate-install tests are Fire's
plus the rules of _install_voice_id_gate / _install_ecapa_verifier that Fire left
untested. No models load here: real-encoder checks live in test_voice_id_live.py.
"""

from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
from pathlib import Path
from unittest.mock import ANY, patch

import numpy as np
import pytest
from fastapi.testclient import TestClient

from conftest import FakeOrcaChat, FakeResources
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine import voice_id_controller
from fire_engine.voice_id_controller import LOCAL_PRINCIPAL, VoiceIdController
from fire_engine.voice_id_controller import FAILED, NOT_DOWNLOADED, NOT_HERE
from fire_engine.voice_id_recording import MORE_VOICES, TOO_LOUD, TOO_QUIET, TOO_SHORT, Recording, unusable
from fire_engine.voice_pipeline import MiniVoicePipeline
from voice import capabilities, voice_id
from voice.config import CHUNK_SIZE, SAMPLE_RATE
from voice.pipeline import VAD_FACTORIES, SpeechDetector
from voice.speech_pipelines import resolve_speech_pipeline

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
VOICE_ID_SETTINGS = Path(__file__).resolve().parents[2] / "packages/composer-voice/lift/src/lib/voice/voice-id-settings.ts"
FRAME_KEYS = ["event", "enrolled", "enabled", "active", "strategy", "encoder", "enrolling"]


class _FakeDetector:
    """Fire's _FakeDetector."""

    def __init__(self, strategy: str = "faithful_pvad") -> None:
        self.listening_calls: list[str] = []
        self.speaker_gate = None
        self.voice_id_strategy = strategy

    def stop_listening(self) -> None:
        self.listening_calls.append("stop")

    def start_listening(self) -> None:
        self.listening_calls.append("start")

    def set_speaker_gate(self, gate) -> None:
        self.speaker_gate = gate


class _Recorder:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def __call__(self, payload: dict) -> bool:
        self.sent.append(payload)
        return True


class _CountingController(VoiceIdController):
    """Fire's _FakeEnrollPipeline counted gate installs the same way."""

    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self.gate_installs = 0

    def _install_voice_id_gate(self) -> bool:
        self.gate_installs += 1
        return True


def _controller(root: Path, cls=VoiceIdController, strategy="faithful_pvad"):
    sent = _Recorder()
    controller = cls(send_json=sent, state_root=root)
    controller.detector = _FakeDetector(strategy)
    return controller, sent


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setattr(capabilities, "DEFAULT_STATE_ROOT", tmp_path)
    return tmp_path


# ── the state root ──────────────────────────────────────────────────────────


def test_state_root_is_fire_engine_state_and_enrolment_lands_under_voice_id(root):
    controller = VoiceIdController(send_json=_Recorder())
    assert controller._state_root == root and controller._principal == LOCAL_PRINCIPAL == ("local", "operator")
    assert voice_id.embedding_path(controller._state_root, LOCAL_PRINCIPAL) == root / "voice_id" / "speaker_embedding_ecapa.npy"


def test_capabilities_shim_reads_fire_engine_state_else_companion_state(tmp_path):
    server = Path(__file__).resolve().parents[1]
    probe = "from voice.capabilities import DEFAULT_STATE_ROOT; print(DEFAULT_STATE_ROOT)"
    env = {"PATH": "/usr/bin:/bin", "FIRE_STATE": str(tmp_path)}
    out = subprocess.run([str(server.parent / ".venv/bin/python"), "-c", probe], cwd=server, env=env,
                         capture_output=True, text=True, check=True).stdout.strip()
    assert out == str(tmp_path)
    env = {"PATH": "/usr/bin:/bin", "FIRE_STATE": "  "}
    out = subprocess.run([str(server.parent / ".venv/bin/python"), "-c", probe], cwd=server, env=env,
                         capture_output=True, text=True, check=True).stdout.strip()
    assert out == str(server.parent / "state")


# ── the enrol verbs (Fire EnrollVerbTests, against the controller) ─────────


def test_socket_status_reports_the_strategy_the_detector_actually_runs(root):
    controller, sent = _controller(root)
    asyncio.run(controller._send_voice_id_status())
    assert sent.sent[-1]["strategy"] == "faithful_pvad"
    assert list(sent.sent[-1]) == FRAME_KEYS  # Fire's field order, no error


class _LoudIsSpeech:
    """Silero's place in these tests: a loud chunk is speech."""

    smoothed_prob = 0.0

    def process_chunk(self, chunk) -> float:
        self.smoothed_prob = float(np.sqrt(np.mean(chunk ** 2)) > 0.01)
        return self.smoothed_prob

    def reset(self) -> None:
        self.smoothed_prob = 0.0


def _tone(seconds: float, level: float = 0.1) -> np.ndarray:
    """A steady sound where a chunk is as loud as the next: "speech" for these tests."""
    return (level * np.sin(np.arange(int(seconds * SAMPLE_RATE)) * 0.3)).astype(np.float32)


def _silence(seconds: float) -> np.ndarray:
    return np.zeros(int(seconds * SAMPLE_RATE), dtype=np.float32)


ME = np.eye(1, 192, dtype=np.float32)
SOMEONE = np.eye(1, 192, k=1, dtype=np.float32)


@pytest.fixture
def ears(monkeypatch):
    """The recording and the proof with ``_LoudIsSpeech``, and an encoder that hears whoever ``ears`` says."""
    who = {"recorded": ME, "proves": ME}
    monkeypatch.setattr(voice_id_controller, "Recording", lambda: Recording(vad=_LoudIsSpeech()))
    real = voice_id_controller.Proof

    def proof(gate):
        gate._encoder = lambda window: who["proves"]
        return real(gate)

    monkeypatch.setitem(VAD_FACTORIES, "silero", lambda settings: _LoudIsSpeech())  # no model file needed
    monkeypatch.setattr(voice_id_controller, "Proof", proof)
    monkeypatch.setattr(voice_id, "encoder_available", lambda: True)
    monkeypatch.setattr("fire_engine.speech_engines.torch", lambda given, worker=False: None)  # the encoder is made up, so its PyTorch too
    monkeypatch.setattr(voice_id, "compute_embedding", lambda audio, sample_rate=SAMPLE_RATE, **kw: who["recorded"])
    return who


async def _say(controller, audio: np.ndarray) -> None:
    """The page's frames, one chunk each, as the pipeline hands them on."""
    for start in range(0, len(audio) - CHUNK_SIZE + 1, CHUNK_SIZE):
        if not controller.consumes_audio(audio[start:start + CHUNK_SIZE]):
            return
        gate = controller._proof and controller._proof.detector.speaker_gate
        if gate:
            gate.wait_for_pending()
        await controller.enrolment_heard()


async def _record(controller, audio: np.ndarray) -> None:
    await controller.handle("enroll_start")
    await _say(controller, audio)
    await controller.handle("enroll_finish")


def test_only_speech_counts(root, ears, caplog):
    caplog.set_level("INFO", logger="fire_engine.voice_id_controller")
    controller, sent = _controller(root)

    async def run():
        await controller.handle("enroll_start")
        await _say(controller, _silence(20))
        assert len(sent.sent) == 1, "silence moves nothing"
        await _say(controller, _tone(3))
        await _say(controller, _silence(20))
        await controller.handle("enroll_finish")

    asyncio.run(run())
    frames = [f for f in sent.sent if f.get("setup") == "record"]
    assert frames[0]["asked"] == 15 and frames[0]["heard"] == 0
    assert [f["heard"] for f in frames] == [0, 1, 2, 3]
    assert sent.sent[-1]["error"] == TOO_SHORT
    assert "heard only 3." in caplog.text and "it needs 8s" in caplog.text, "the seconds are in the log"


def test_fifteen_seconds_of_silence_are_no_recording(root, ears):
    controller, sent = _controller(root)
    asyncio.run(_record(controller, _silence(15)))
    assert sent.sent[-1]["error"] == TOO_SHORT
    assert sent.sent[-1]["enrolled"] is False and "start" in controller.detector.listening_calls
    assert not (root / "voice_id" / "speaker_embedding_ecapa.npy").exists()


def test_a_recording_turns_nothing_on_until_its_own_gate_lets_the_person_in(root, ears):
    voice_id.set_enabled(root, LOCAL_PRINCIPAL, False)
    controller, sent = _controller(root, cls=_CountingController)

    async def run():
        await _record(controller, _tone(10))
        assert sent.sent[-1]["setup"] == "prove" and sent.sent[-1]["enrolling"] is True
        assert voice_id.load_embedding(root, LOCAL_PRINCIPAL) is None and controller.gate_installs == 0
        await _say(controller, _tone(3))

    asyncio.run(run())
    assert sent.sent[-1]["setup"] == "done" and sent.sent[-1]["enrolled"] is True and "error" not in sent.sent[-1]
    assert np.array_equal(voice_id.load_embedding(root, LOCAL_PRINCIPAL), ME)
    assert controller.gate_installs == 1 and voice_id.is_enabled(root, LOCAL_PRINCIPAL)


def test_a_voice_its_gate_refuses_is_said_so_and_the_recording_from_before_stays(root, ears):
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, ME)
    ears.update(recorded=SOMEONE)  # the new recording holds someone else, or a noise
    controller, sent = _controller(root, cls=_CountingController)

    async def run():
        await _record(controller, _tone(10))
        await _say(controller, _tone(1.5))
        await _say(controller, _silence(3))
        assert sent.sent[-1]["setup"] == "prove", "a word or two decides nothing"
        await _say(controller, _tone(4))
        assert sent.sent[-1]["setup"] == "prove", "not before the sentence is over"
        await _say(controller, _silence(3))

    asyncio.run(run())
    assert sent.sent[-1]["setup"] == "refused" and sent.sent[-1]["enrolling"] is False
    assert np.array_equal(voice_id.load_embedding(root, LOCAL_PRINCIPAL), ME) and controller.gate_installs == 0
    assert controller.consumes_audio(_tone(0.1)) is False


@pytest.mark.parametrize("before", [None, ME])
def test_leaving_halfway_changes_nothing(root, ears, before):
    if before is not None:
        voice_id.save_embedding(root, LOCAL_PRINCIPAL, before)
    controller, sent = _controller(root)

    async def run():
        await _record(controller, _tone(10))
        await controller.handle("enroll_cancel")
        await _say(controller, _tone(5))

    asyncio.run(run())
    kept = voice_id.load_embedding(root, LOCAL_PRINCIPAL)
    assert kept is None if before is None else np.array_equal(kept, before)
    assert "setup" not in sent.sent[-1] and sent.sent[-1]["enrolling"] is False
    assert controller.detector.listening_calls[-1] == "start"


def test_what_cannot_be_used_is_refused_with_its_reason():
    same = lambda piece: ME  # noqa: E731
    assert unusable(_tone(10), same) is None
    assert unusable(_tone(10, level=0.004), same) == TOO_QUIET
    assert unusable(np.clip(_tone(10, level=3.0), -1, 1), same) == TOO_LOUD
    one, two = _tone(6), _tone(6, level=0.2)
    assert unusable(np.concatenate([one, two]), lambda piece: ME if np.abs(piece).max() < 0.15 else SOMEONE) == MORE_VOICES


def test_an_unusable_recording_is_never_kept(root, ears):
    controller, sent = _controller(root)
    asyncio.run(_record(controller, np.clip(_tone(10, level=3.0), -1, 1)))
    assert sent.sent[-1]["error"] == TOO_LOUD and "setup" not in sent.sent[-1]
    assert controller._proof is None and not (root / "voice_id" / "speaker_embedding_ecapa.npy").exists()


def test_finish_reports_a_failed_compute(root, ears, monkeypatch):
    controller, sent = _controller(root)

    def broken(audio, sample_rate=SAMPLE_RATE, **kw):
        raise RuntimeError("encoder exploded")

    monkeypatch.setattr(voice_id, "compute_embedding", broken)
    asyncio.run(_record(controller, _tone(10)))
    assert sent.sent[-1]["error"] == FAILED
    assert not (root / "voice_id" / "speaker_embedding_ecapa.npy").exists()


def test_clear_removes_embedding_and_gate(root):
    controller, sent = _controller(root)
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    controller.detector.speaker_gate = object()
    asyncio.run(controller.handle("enroll_clear"))
    assert voice_id.load_embedding(root, LOCAL_PRINCIPAL) is None
    assert controller.detector.speaker_gate is None
    assert sent.sent[-1]["enrolled"] is False


def test_cancel_drops_the_recording_and_resumes(root, ears):
    controller, sent = _controller(root)

    async def run():
        await controller.handle("enroll_start")
        await controller.handle("enroll_cancel")

    asyncio.run(run())
    assert controller._recording is None
    assert "start" in controller.detector.listening_calls
    assert sent.sent[-1]["event"] == "voice_id"


def test_start_diverts_up_to_thirty_seconds_and_stops_listening(root, ears):
    controller, sent = _controller(root)
    assert controller.consumes_audio(_tone(0.1)) is False  # not enrolling: heard
    asyncio.run(controller.handle("enroll_start"))
    assert controller.detector.listening_calls == ["stop"]
    assert sent.sent[-1]["enrolling"] is True and list(sent.sent[-1])[:7] == FRAME_KEYS
    second = _tone(1)
    for _ in range(33):
        assert controller.consumes_audio(second) is True  # never reaches the VAD/turn pipeline
    assert controller._recording.seconds == pytest.approx(30, abs=0.1)


def test_start_without_the_encoder_is_fires_visible_error(root):
    """Only when the encoder can't come either (no lock for this machine, no uv): Fire's own words."""
    controller, sent = _controller(root)
    with patch.object(voice_id, "encoder_available", return_value=False), \
            patch("fire_engine.voice_id_controller.encoder_offered", return_value=False):
        asyncio.run(controller.handle("enroll_start"))
    status = sent.sent[-1]
    assert status["error"] == NOT_HERE
    assert status["encoder"] is False and status["enrolling"] is False
    assert controller._recording is None and controller.detector.listening_calls == []


# ── Voice ID's libraries come when someone records their voice ──


class _Arrival:
    """The encoder's libraries arriving: fetch_encoder's event, set when ``arrive`` is called."""

    def __init__(self, error: str | None = None) -> None:
        import threading

        self.here = False
        self.event = threading.Event()
        self.fetches = 0
        self.error = error

    def fetch(self):
        self.fetches += 1
        return self.event

    def arrive(self, here: bool = True) -> None:
        self.here = here
        self.event.set()


def test_the_encoder_that_can_come_is_offered_and_the_reading_starts_its_download(root):
    controller, sent = _controller(root)
    arrival = _Arrival()
    with patch.object(voice_id, "encoder_available", lambda: arrival.here), \
            patch("fire_engine.voice_id_controller.encoder_offered", return_value=True), \
            patch("fire_engine.voice_id_controller.fetch_encoder", arrival.fetch):
        assert controller.status()["encoder"] is True  # Fire's dialog lets the person start
        asyncio.run(controller.handle("enroll_start"))
    assert arrival.fetches == 1 and sent.sent[-1]["enrolling"] is True and "error" not in sent.sent[-1]
    assert controller._recording is not None and controller.detector.listening_calls == ["stop"]


def test_the_finished_reading_waits_for_the_encoder_then_asks_for_the_proof(root, ears):
    import threading

    controller, sent = _controller(root, cls=_CountingController)
    controller._recording = Recording(vad=_LoudIsSpeech())
    controller._recording.add(_tone(10))
    arrival = _Arrival()
    threading.Timer(0.2, arrival.arrive).start()
    with patch.object(voice_id, "encoder_available", lambda: arrival.here), \
            patch("fire_engine.voice_id_controller.fetch_encoder", arrival.fetch):
        asyncio.run(controller.handle("enroll_finish"))
    assert arrival.here and sent.sent[-1]["setup"] == "prove" and "error" not in sent.sent[-1]


def test_an_encoder_that_did_not_download_says_why_and_saves_nothing(root, ears):
    controller, sent = _controller(root)
    controller._recording = Recording(vad=_LoudIsSpeech())
    controller._recording.add(_tone(10))
    arrival = _Arrival()
    arrival.arrive(here=False)
    with patch.object(voice_id, "encoder_available", lambda: arrival.here), \
            patch("fire_engine.voice_id_controller.fetch_encoder", arrival.fetch), \
            patch("fire_engine.voice_id_controller.encoder_error", return_value="HTTP 503"):
        asyncio.run(controller.handle("enroll_finish"))
    assert sent.sent[-1]["error"] == NOT_DOWNLOADED
    assert not (root / "voice_id" / "speaker_embedding_ecapa.npy").exists()
    assert "start" in controller.detector.listening_calls  # listening resumes all the same


# ── the gate install (Fire _install_voice_id_gate / _install_ecapa_verifier) ──


def test_disabled_enrollment_does_not_install_speaker_gate(root):
    controller = VoiceIdController(send_json=_Recorder(), state_root=root)
    detector = SpeechDetector()

    class _Gate:
        def reset(self):
            pass

    detector.set_speaker_gate(_Gate())
    with patch.object(voice_id, "is_enabled", return_value=False), \
            patch.object(voice_id, "load_embedding") as load_embedding:
        installed = controller.install_gate(detector)
    assert installed is False and detector.speaker_gate is None
    load_embedding.assert_not_called()


def test_no_enrolment_means_no_gate(root):
    detector = SpeechDetector(voice_id_strategy="faithful_pvad")
    controller = VoiceIdController(send_json=_Recorder(), state_root=root)
    assert controller.install_gate(detector) is False and detector.speaker_gate is None
    assert controller.status() == {"enrolled": False, "enabled": True, "active": False,
                                   "strategy": "faithful_pvad", "encoder": True, "enrolling": False}


def test_faithful_gate_uses_the_tenant_selected_threshold(root):
    controller = VoiceIdController(send_json=_Recorder(), state_root=root)
    detector = SpeechDetector(voice_id_strategy="faithful_pvad")
    embedding = np.ones((1, 192), dtype=np.float32)
    with patch.object(voice_id, "is_enabled", return_value=True), \
            patch.object(voice_id, "load_embedding", return_value=embedding), \
            patch.object(voice_id, "encoder_available", return_value=True), \
            patch.object(voice_id, "get_threshold", return_value=0.37), \
            patch("voice.voice_id_verifier.EcapaOnsetVerifier") as verifier, \
            patch("fire_engine.voice_id_controller.threading.Thread"):
        controller.install_gate(detector)
    verifier.assert_called_once_with(embedding, encoder=ANY, threshold=0.37)


def test_faithful_gate_reads_the_threshold_file(root):
    from voice.voice_id_verifier import EcapaOnsetVerifier

    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    voice_id.set_threshold(root, LOCAL_PRINCIPAL, 0.38)
    detector = SpeechDetector(voice_id_strategy="faithful_pvad")
    controller = VoiceIdController(send_json=_Recorder(), state_root=root)
    with patch("fire_engine.voice_id_controller.threading.Thread") as warm:
        assert controller.install_gate(detector) is True
    assert isinstance(detector.speaker_gate, EcapaOnsetVerifier)
    assert detector.get_state()["voice_id_threshold"] == pytest.approx(0.38)
    assert detector.get_state()["voice_id_similarity"] is None  # "no reading", never 0
    warm.assert_called_once()  # the encoder is warmed on a daemon thread, as Fire did
    assert warm.call_args.kwargs["target"] is voice_id._get_encoder and warm.call_args.kwargs["daemon"] is True
    assert controller.status()["active"] is True and "error" not in controller.status()


def test_faithful_gate_without_the_encoder_installs_nothing_and_says_why(root):
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    detector = SpeechDetector(voice_id_strategy="faithful_pvad")
    controller = VoiceIdController(send_json=_Recorder(), state_root=root)
    with patch.object(voice_id, "encoder_available", return_value=False), \
            patch("fire_engine.voice_id_controller.encoder_offered", return_value=False):
        assert controller.install_gate(detector) is False
        status = controller.status()
    assert detector.speaker_gate is None
    assert status["active"] is False and status["encoder"] is False and status["enrolled"] is True
    assert status["error"] == NOT_HERE


def test_faithful_gate_that_cannot_be_built_says_so(root):
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    detector = SpeechDetector(voice_id_strategy="faithful_pvad")
    controller = VoiceIdController(send_json=_Recorder(), state_root=root)
    with patch("voice.voice_id_verifier.EcapaOnsetVerifier", side_effect=RuntimeError("no torch today")):
        assert controller.install_gate(detector) is False
    assert detector.speaker_gate is None
    assert controller.status()["error"] == FAILED


def test_voice_id_strategy_installs_personalized_vad(root):
    from voice.vad import PersonalizedVAD

    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    detector = SpeechDetector(voice_id_strategy="voice_id")
    controller = VoiceIdController(send_json=_Recorder(), state_root=root)
    assert controller.install_gate(detector) is True
    assert isinstance(detector.speaker_gate, PersonalizedVAD)  # the real pvad.onnx
    assert controller.status()["active"] is True and controller.status()["strategy"] == "voice_id"
    assert "voice_id_similarity" not in detector.get_state()  # Fire's pVAD gate has no reading


def test_personalized_vad_failure_fails_open(root):
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    detector = SpeechDetector(voice_id_strategy="voice_id")
    controller = VoiceIdController(send_json=_Recorder(), state_root=root)
    with patch("voice.vad.PersonalizedVAD", side_effect=FileNotFoundError("pVAD model not found")):
        assert controller.install_gate(detector) is False
    assert detector.speaker_gate is None and "error" not in controller.status()


def test_each_recipe_gets_its_own_fire_strategy_once_per_pipeline(root):
    """nemotron_pvad_candidate -> ECAPA verifier; gpt_realtime_mini -> PersonalizedVAD;
    a posture change reaches the next pipeline only."""
    from conftest import THROWAWAY, FakeStack
    from voice.vad import PersonalizedVAD
    from voice.voice_id_verifier import EcapaOnsetVerifier

    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))

    async def build(recipe):
        lane = ChatLane(FakeOrcaChat(), allowed=None)
        await lane.select(THROWAWAY)
        await lane.close()
        sent = _Recorder()
        stack = FakeStack(recipe)
        return MiniVoicePipeline(sent, lane=lane, resources=FakeResources(), voice_id=VoiceIdController(send_json=sent),
                                 conversation_id=THROWAWAY, stack=stack, stack_session=stack.session)

    with patch("fire_engine.voice_id_controller.threading.Thread"):
        nemotron = asyncio.run(build("nemotron_pvad_candidate"))
        realtime = asyncio.run(build("gpt_realtime_mini"))
        assert isinstance(nemotron.detector.speaker_gate, EcapaOnsetVerifier)
        assert isinstance(realtime.detector.speaker_gate, PersonalizedVAD)
        assert resolve_speech_pipeline("gpt_realtime_mini").voice_id_strategy == "voice_id"
        voice_id.set_enabled(root, LOCAL_PRINCIPAL, False)  # what PUT /api/voice-id {enabled:false} writes
        assert isinstance(nemotron.detector.speaker_gate, EcapaOnsetVerifier)  # the disk alone changes no live gate
        assert asyncio.run(build("nemotron_pvad_candidate")).detector.speaker_gate is None
    assert not hasattr(MiniVoicePipeline, "_adapt_faithful_pvad")  # a transcript never re-targets the gate


# ── GET/PUT /api/voice-id ───────────────────────────────────────────────────


@pytest.fixture
def client(root):
    guard, _app = create_app(port=PORT, lane=ChatLane(FakeOrcaChat(), allowed=None),
                             resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as c:
        yield c


def test_get_voice_id_is_fires_status_body(client, root):
    assert client.get("/api/voice-id").json() == {
        "enrolled": False, "enabled": True, "active": False,
        "threshold": 0.40, "encoder": True, "enrolling": False,
    }
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    assert client.get("/api/voice-id").json()["active"] is True  # HTTP active = enrolled and enabled


@pytest.mark.parametrize("body, error", [
    ([1, 2], "Voice ID settings must be an object"),
    ({}, "enabled or threshold is required"),
    ({"enabled": "yes"}, "enabled must be a boolean"),
    ({"threshold": True}, "threshold must be a number"),
    ({"threshold": "0.38"}, "threshold must be a number"),
    ({"threshold": 0.36}, "threshold must be between 0.37 and 0.40"),
    ({"threshold": 0.41}, "threshold must be between 0.37 and 0.40"),
])
def test_put_voice_id_uses_fires_validation(client, root, body, error):
    response = client.put("/api/voice-id", json=body, headers=ORIGIN)
    assert response.status_code == 400 and response.json() == {"error": error}
    assert not (root / "voice_id" / "threshold").exists()


def test_put_voice_id_writes_fires_posture_files(client, root):
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    off = client.put("/api/voice-id", json={"enabled": False}, headers=ORIGIN).json()
    assert off["enabled"] is False and off["active"] is False and off["enrolled"] is True
    assert (root / "voice_id" / "disabled").is_file()  # the opt-out marker; the embedding stays
    tuned = client.put("/api/voice-id", json={"enabled": True, "threshold": 0.37}, headers=ORIGIN).json()
    assert tuned["enabled"] is True and tuned["threshold"] == pytest.approx(0.37)
    assert not (root / "voice_id" / "disabled").exists()
    assert (root / "voice_id" / "threshold").read_text() == "0.37\n"


def test_put_voice_id_needs_this_origin(client):
    assert client.put("/api/voice-id", json={"enabled": False}).status_code == 403
    assert client.put("/api/voice-id", json={"enabled": False},
                      headers={"Origin": "http://evil.example"}).status_code == 403


@pytest.mark.skipif(shutil.which("node") is None, reason="node missing")
def test_fires_own_client_reads_the_status_body(client):
    """Fire's voice-id-settings.ts normalizeVoiceIdStatus accepts the companion's body."""
    for body in (client.get("/api/voice-id").json(),
                 client.put("/api/voice-id", json={"threshold": 0.38}, headers=ORIGIN).json()):
        script = (
            f"const m = await import({json.dumps(VOICE_ID_SETTINGS.as_uri())});"
            f"const body = {json.dumps(body)};"
            "const fetchVoiceId = async () => ({ ok: true, status: 200, json: async () => body });"
            "console.log(JSON.stringify(await m.loadVoiceIdStatus(fetchVoiceId)));"
        )
        out = subprocess.run(["node", "--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script],
                             capture_output=True, text=True, check=True)
        parsed = json.loads(out.stdout)
        assert {k: parsed[k] for k in body} == body


# ── over the voice sockets ──────────────────────────────────────────────────


@pytest.fixture
def sockets(root, monkeypatch):
    import fire_engine.app as app_module
    from conftest import THROWAWAY, FakeStack

    stacks = {sid: FakeStack(sid) for sid in ("nemotron_pvad_candidate", "gpt_realtime_mini")}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stacks.get((sid or "nemotron_pvad_candidate").lower()))
    guard, app = create_app(port=PORT, lane=ChatLane(FakeOrcaChat(), allowed={THROWAWAY}),
                            resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as c:
        assert c.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN).status_code == 200

        def open_status(pipeline: str, conversation_id: str = THROWAWAY):
            url = f"/api/ws?instance={THROWAWAY}&conversation_id={conversation_id}&speech_pipeline={pipeline}"
            ws_headers = {"Origin": BASE, "Host": f"127.0.0.1:{PORT}"}
            with c.websocket_connect(url, headers=ws_headers) as ws:
                ws.send_json({"event": "start"})
                while True:
                    frame = ws.receive_json()
                    if frame.get("event") == "voice_id":
                        voice = app.state.voice
                        live = voice.pipeline if not conversation_id.startswith("new:") else next(iter(voice.enrolment))
                        return frame, live.detector.speaker_gate

        yield c, open_status


def test_gpt_realtime_mini_socket_installs_personalized_vad(sockets, root):
    from voice.vad import PersonalizedVAD

    _client, open_status = sockets
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    frame, gate = open_status("gpt_realtime_mini")
    assert frame == {"event": "voice_id", "enrolled": True, "enabled": True, "active": True,
                     "strategy": "voice_id", "encoder": True, "enrolling": False}
    assert isinstance(gate, PersonalizedVAD)


def test_disabled_marker_and_threshold_reach_the_next_session(sockets, root):
    from voice.voice_id_verifier import EcapaOnsetVerifier

    client, open_status = sockets
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    with patch("fire_engine.voice_id_controller.threading.Thread"):
        frame, gate = open_status("nemotron_pvad_candidate")
        assert frame["active"] is True and isinstance(gate, EcapaOnsetVerifier)
        assert gate.identity_reading()["voice_id_threshold"] == pytest.approx(0.40)  # Fire's default
        client.put("/api/voice-id", json={"threshold": 0.37}, headers=ORIGIN)
        frame, gate = open_status("nemotron_pvad_candidate")
        assert gate.identity_reading()["voice_id_threshold"] == pytest.approx(0.37)
        client.put("/api/voice-id", json={"enabled": False}, headers=ORIGIN)
        frame, gate = open_status("nemotron_pvad_candidate")
        assert gate is None and frame["active"] is False and frame["enabled"] is False and frame["enrolled"] is True
        client.put("/api/voice-id", json={"enabled": True}, headers=ORIGIN)
        frame, gate = open_status("nemotron_pvad_candidate")
        assert frame["active"] is True and isinstance(gate, EcapaOnsetVerifier)


def test_turned_on_and_off_in_an_open_conversation(sockets, root):
    """The same socket and pipeline go on, with the gate that was asked for and a status frame that says so."""
    from conftest import THROWAWAY
    from voice.voice_id_verifier import EcapaOnsetVerifier

    client, _open_status = sockets
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    voice_id.set_enabled(root, LOCAL_PRINCIPAL, False)
    voice = client.app.app.state.voice
    url = f"/api/ws?instance={THROWAWAY}&conversation_id={THROWAWAY}&speech_pipeline=nemotron_pvad_candidate"

    def status(ws):
        while True:
            frame = ws.receive_json()
            if frame.get("event") == "voice_id":
                return frame

    with patch("fire_engine.voice_id_controller.threading.Thread"), \
            client.websocket_connect(url, headers={"Origin": BASE, "Host": f"127.0.0.1:{PORT}"}) as ws:
        ws.send_json({"event": "start"})
        assert status(ws)["active"] is False
        pipeline = voice.pipeline
        assert pipeline.detector.speaker_gate is None and pipeline.detector.is_listening
        for on in (True, False, True):
            assert client.put("/api/voice-id", json={"enabled": on}, headers=ORIGIN).status_code == 200
            frame = status(ws)
            assert frame["active"] is on and frame["enabled"] is on and "error" not in frame
            assert isinstance(pipeline.detector.speaker_gate, EcapaOnsetVerifier) is on
            assert voice.pipeline is pipeline and not pipeline.shut_down and pipeline.detector.is_listening


def test_turning_voice_id_changes_only_who_may_begin_a_message(root):
    """A message already open goes on; speech the old gate had not let in yet is kept when Voice ID goes off."""
    from voice.pipeline import SpeechState

    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    voice_id.set_enabled(root, LOCAL_PRINCIPAL, False)
    recipe = resolve_speech_pipeline("nemotron_pvad_candidate")
    chunk = np.full(512, 0.1, dtype=np.float32)

    class Speech:
        smoothed_prob = 1.0

        def process_chunk(self, _chunk):
            return 1.0

    def heard():
        controller = VoiceIdController(send_json=_Recorder(), state_root=root)
        detector = SpeechDetector(profile="one_to_one", intake=recipe.intake, components=recipe.components,
                                  voice_id_strategy=recipe.voice_id_strategy)
        detector.vad = Speech()
        controller.install_gate(detector)
        detector.start_listening()
        return controller, detector

    with patch("fire_engine.voice_id_controller.threading.Thread"):
        controller, detector = heard()  # off, in the middle of a message
        for _ in range(5):
            detector.process_chunk(chunk)
        assert detector.state is SpeechState.SPEAKING
        said = len(detector.buffer.active_segment)
        voice_id.set_enabled(root, LOCAL_PRINCIPAL, True)
        asyncio.run(controller.apply_setting())
        detector.process_chunk(chunk)
        assert detector.state is SpeechState.SPEAKING and len(detector.buffer.active_segment) == said + 1

        controller, detector = heard()  # on, not let in yet
        for _ in range(20):
            detector.process_chunk(chunk)
        assert detector.state is SpeechState.QUIET
        voice_id.set_enabled(root, LOCAL_PRINCIPAL, False)
        asyncio.run(controller.apply_setting())
        detector.process_chunk(chunk)
        assert detector.state is SpeechState.STARTING
        assert len(detector.buffer.active_segment) == 21, "every chunk said before the press is in the message, once"


def test_missing_encoder_is_the_visible_status_error_on_both_sockets(sockets, root):
    _client, open_status = sockets
    with patch.object(voice_id, "encoder_available", return_value=False), \
            patch("fire_engine.voice_id_controller.encoder_offered", return_value=False):
        setup, _ = open_status("parakeet_kokoro", "new:voice-id-setup:1")
        assert setup["encoder"] is False and "error" not in setup  # Fire's dialog shows "unsupported"
        voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
        frame, gate = open_status("nemotron_pvad_candidate")
    assert gate is None and frame["active"] is False and frame["encoder"] is False
    assert frame["error"] == NOT_HERE
