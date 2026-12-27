"""Voice ID with the real models: ECAPA offline from the copied weights, Fire's setup
socket enrolment, and the nemotron_pvad_candidate gate on synthetic voices.

Voice A is Kokoro ``af_heart``; voice B is Kokoro ``am_michael``. Nothing is read from
The user's Fire state: every test writes its own enrolment into a scratch state root.
The Orca chat and the speech stack are fakes (no Orca, no Nemotron); the detector,
Silero, SmartTurn, the controller and the ECAPA verifier are the real ones.
Audio is streamed at real-time pace, as Fire's client sends it, so the verifier's
off-loop checks land as they do live (the pipeline never waits for them).
"""

from __future__ import annotations

import base64
import hashlib
import time
import uuid

import numpy as np
import pytest
from fastapi.testclient import TestClient

import fire_engine.app as app_module
from conftest import SERVER, THROWAWAY, FakeOrcaChat, FakeResources, FakeStack, FakeStackSession
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.voice_id_controller import LOCAL_PRINCIPAL
from voice import capabilities, voice_id
from voice.config import SAMPLE_RATE

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
WS = {"Origin": BASE, "Host": f"127.0.0.1:{PORT}"}
ECAPA_DIR = SERVER / "models" / "pvad" / "spkrec-ecapa-voxceleb"
ECAPA_FILES = ("classifier.ckpt", "embedding_model.ckpt", "hyperparams.yaml", "label_encoder.ckpt", "mean_var_norm_emb.ckpt")
# The real ECAPA weights live in engine/models (never committed): a clean checkout skips this file.
# So does one whose venv lacks Voice ID's libraries (they install when someone records their voice).
pytestmark = [pytest.mark.skipif(not all((ECAPA_DIR / name).is_file() for name in ECAPA_FILES),
                                 reason="the ECAPA weights are not in engine/models on this checkout"),
              pytest.mark.skipif(not voice_id.encoder_available(), reason="Voice ID's libraries are not in this venv")]
EMBEDDING_MODEL_SHA256 = "0575cb64845e6b9a10db9bcb74d5ac32b326b8dc90352671d345e2ee3d0126a2"
FRAME = 512
# Fire's first VoiceEnrollmentDialog passage.
PASSAGE = ("On quiet mornings, the city seems to breathe before anyone speaks. Windows gather the first light, "
           "doors begin to open, and every ordinary street holds the feeling that something unexpected might happen.")
REQUEST = "Could you check the build logs and tell me which test failed this morning?"
VOICE_A, VOICE_B = "af_heart", "am_michael"


def test_ecapa_weights_are_real_files_with_the_pinned_checkpoint():
    for name in ECAPA_FILES:
        path = ECAPA_DIR / name
        assert path.is_file() and not path.is_symlink(), f"{name} must be a real copy, not Fire's dead symlink"
    digest = hashlib.sha256((ECAPA_DIR / "embedding_model.ckpt").read_bytes()).hexdigest()
    assert digest == EMBEDDING_MODEL_SHA256
    assert (SERVER / "models" / "pvad" / "pvad.onnx").is_file()


def test_ecapa_loads_offline_from_the_copied_weights():
    import os

    assert os.environ.get("HF_HUB_OFFLINE") == "1"
    assert voice_id._ENCODER_SAVEDIR == ECAPA_DIR
    before = sorted(p.name for p in ECAPA_DIR.iterdir())
    rng = np.random.default_rng(0)
    emb = voice_id.compute_embedding((rng.standard_normal(SAMPLE_RATE * 2) * 0.1).astype(np.float32))
    assert emb.shape == (1, 192) and emb.dtype == np.float32
    assert float(np.linalg.norm(emb)) == pytest.approx(1.0, abs=1e-5)
    assert sorted(p.name for p in ECAPA_DIR.iterdir()) == before  # nothing fetched, nothing linked


# ── synthetic voices ────────────────────────────────────────────────────────


@pytest.fixture(scope="module")
def voices():
    if not voice_id.encoder_available():
        pytest.skip("speechbrain/torch are not installed in this venv")
    try:
        from scipy.signal import resample_poly

        from voice.speaker import render_speech

        def synth(text, voice):
            audio = render_speech(text, voice)  # Kokoro, 24 kHz float32
            assert audio is not None and len(audio)
            return resample_poly(audio, 2, 3).astype(np.float32)

        enrol = synth(PASSAGE, VOICE_A)
        a, b = synth(REQUEST, VOICE_A), synth(REQUEST, VOICE_B)
    except Exception as exc:  # Kokoro weights or MLX unavailable
        pytest.skip(f"Kokoro synthesis unavailable: {exc}")
    # Fire's dialog records a fixed 15 s wall clock (voice-enrollment-controller.ts), pauses included.
    enrol = np.concatenate([enrol, np.zeros(max(0, 15 * SAMPLE_RATE - len(enrol)), dtype=np.float32)])
    return {"enrol": enrol, "A": a, "B": b}


@pytest.fixture
def served(tmp_path, monkeypatch):
    """The real app on a fake Orca chat and a fake (recording) nemotron_pvad_candidate stack."""
    monkeypatch.setattr(capabilities, "DEFAULT_STATE_ROOT", tmp_path)

    class HearingSession(FakeStackSession):
        def __init__(self):
            super().__init__([REQUEST])
            self.heard = 0

        async def transcribe(self, audio, sample_rate):
            self.heard += 1
            return await super().transcribe(audio, sample_rate)

    session = HearingSession()
    stacks = {"nemotron_pvad_candidate": FakeStack("nemotron_pvad_candidate", session=session)}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stacks.get((sid or "nemotron_pvad_candidate").lower()))
    chat = FakeOrcaChat()
    guard, app = create_app(port=PORT, lane=ChatLane(chat, allowed={THROWAWAY}), resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        assert client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN).status_code == 200
        yield client, chat, session, app, tmp_path


def _media(chunk: np.ndarray, sequence: int) -> dict:
    return {"event": "media", "audio": base64.b64encode(chunk.astype(np.float32).tobytes()).decode(), "sequence": sequence}


def _chunks(audio: np.ndarray):
    for start in range(0, len(audio), FRAME):
        chunk = audio[start:start + FRAME]
        yield np.pad(chunk, (0, FRAME - len(chunk))) if len(chunk) < FRAME else chunk


def _until(ws, event: str, frames: list) -> dict:
    while True:
        frame = ws.receive_json()
        frames.append(frame)
        if frame.get("event") == event:
            return frame


class _Stream:
    """Fire's client pace: one 512-sample frame per 32 ms, with a monotonic sequence."""

    def __init__(self, ws) -> None:
        self.ws = ws
        self.sequence = 0

    def send(self, audio: np.ndarray, *, answered: bool) -> list[dict]:
        frames: list[dict] = []
        next_at = time.monotonic()
        for chunk in _chunks(audio):
            self.ws.send_json(_media(chunk, self.sequence))
            self.sequence += 1
            if answered:  # a conversation socket answers every media frame with a state frame
                _until(self.ws, "state", frames)
            next_at += FRAME / SAMPLE_RATE
            time.sleep(max(0.0, next_at - time.monotonic()))
        return frames


def test_fires_dialog_enrols_over_its_own_setup_socket(served, voices):
    client, chat, _session, app, root = served
    conversation_id = f"new:voice-id-setup:{uuid.uuid4()}"  # VoiceEnrollmentDialog.newEnrollmentId
    url = f"/api/ws?instance={THROWAWAY}&conversation_id={conversation_id}&speech_pipeline=parakeet_kokoro"
    frames: list[dict] = []
    with client.websocket_connect(url, headers=WS, subprotocols=["bearer", "fire-local"]) as ws:
        ws.send_json({"event": "dispatch", "mode": "auto"})
        _until(ws, "dispatch_state", frames)
        ws.send_json({"event": "start"})
        ready = _until(ws, "voice_id", frames)
        assert ready == {"event": "voice_id", "enrolled": False, "enabled": True, "active": False,
                         "strategy": "voice_id", "encoder": True, "enrolling": False}
        ws.send_json({"event": "enroll_start"})
        assert _until(ws, "voice_id", frames)["enrolling"] is True
        _Stream(ws).send(voices["enrol"], answered=False)  # diverted: no state, no turn
        ws.send_json({"event": "enroll_finish"})
        while (asked := _until(ws, "voice_id", frames)).get("setup") == "record":
            pass
        assert asked["setup"] == "prove" and asked["enrolled"] is False, asked
        assert not (root / "voice_id" / "speaker_embedding_ecapa.npy").exists()
        # One more sentence: somebody else's is refused by the gate that will guard the microphone, ...
        quiet = np.zeros(int(SAMPLE_RATE * 1.5), dtype=np.float32)
        _Stream(ws).send(np.concatenate([voices["B"], quiet]), answered=False)
        refused = _until(ws, "voice_id", frames)
        assert refused["setup"] == "refused" and refused["enrolled"] is False
        # ... and the person's own turns it on.
        ws.send_json({"event": "enroll_start"})
        _Stream(ws).send(voices["enrol"], answered=False)
        ws.send_json({"event": "enroll_finish"})
        while (asked := _until(ws, "voice_id", frames)).get("setup") == "record":
            pass
        assert asked["setup"] == "prove"
        _Stream(ws).send(np.concatenate([voices["A"], quiet]), answered=False)
        done = _until(ws, "voice_id", frames)
    assert done["setup"] == "done" and done["enrolled"] is True and "error" not in done
    heard = [f["heard"] for f in frames if f.get("setup") == "record"]
    assert heard[-1] >= 8 and heard[-1] < 15, "the passage is about twelve seconds: the silence after it doesn't count"
    assert done["active"] is True and done["strategy"] == "voice_id"  # the dialog's recipe re-installs its own gate
    path = root / "voice_id" / "speaker_embedding_ecapa.npy"
    stored = np.load(path)
    assert stored.shape == (1, 192) and float(np.linalg.norm(stored)) == pytest.approx(1.0, abs=1e-5)
    assert not any(f.get("event") in ("speech_start", "text") for f in frames)  # the reading never became a turn
    assert chat.sent == []
    assert client.get("/api/voice-id").json()["enrolled"] is True


def test_on_nemotron_pvad_candidate_voice_a_opens_turns_and_voice_b_does_not(served, voices):
    client, chat, session, app, root = served
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, voice_id.compute_embedding(voices["enrol"]))
    url = f"/api/ws?instance={THROWAWAY}&conversation_id={THROWAWAY}&speech_pipeline=nemotron_pvad_candidate"
    frames: list[dict] = []
    with client.websocket_connect(url, headers=WS) as ws:
        ws.send_json({"event": "dispatch", "mode": "auto"})
        _until(ws, "dispatch_state", frames)
        ws.send_json({"event": "start"})
        status = _until(ws, "voice_id", frames)
        # active -> the strip reads "Mic open. Only your voice opens turns."
        assert status == {"event": "voice_id", "enrolled": True, "enabled": True, "active": True,
                          "strategy": "faithful_pvad", "encoder": True, "enrolling": False}
        stream = _Stream(ws)
        quiet = np.zeros(int(SAMPLE_RATE * 2.0), dtype=np.float32)

        heard_b = stream.send(np.concatenate([voices["B"], quiet]), answered=True)
        b_states = [f for f in heard_b if f.get("event") == "state"]
        b_similarities = [f["voice_id_similarity"] for f in b_states if f.get("voice_id_similarity") is not None]
        assert not any(f.get("event") == "speech_start" for f in heard_b), "voice B opened a turn"
        assert b_similarities and max(b_similarities) < 0.40
        assert not any(f["voice_id_accepted"] for f in b_states)
        assert session.heard == 0 and chat.sent == []  # nothing reached STT, nothing reached Orca

        heard_a = stream.send(np.concatenate([voices["A"], quiet]), answered=True)
        a_similarities = [f["voice_id_similarity"] for f in heard_a
                          if f.get("event") == "state" and f.get("voice_id_similarity") is not None]
        assert any(f.get("event") == "speech_start" for f in heard_a), "voice A did not open a turn"
        assert a_similarities and max(a_similarities) >= 0.40
        assert session.heard >= 1
        assert chat.sent == [(THROWAWAY, REQUEST)]
    print(f"\nvoice B max cosine {max(b_similarities):.3f}; voice A max cosine {max(a_similarities):.3f} (threshold 0.40)")
