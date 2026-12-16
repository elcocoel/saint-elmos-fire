"""The shipped models behind the voice code (VOICE-BEHAVIOUR.md, section 18).

Each is run twice on the same audio: through the voice package, and directly. Then the whole detector hears the sample
clip and must give its exact chunks. The models are not in git: where this machine doesn't have them (``FIRE_MODELS``, else
``engine/models``), or has others, these tests are skipped and say so. The clip is a synthetic voice.
"""

from __future__ import annotations

import hashlib

import numpy as np
import pytest

from voice_behaviour_support import CHUNK, RATE, sample_audio, shipped_model, voice

SHA256 = {
    "silero_vad.onnx": "2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f",
    "smart_turn_v3.onnx": "07a133aba31e2d0b523f17f8c2e4e65efe6d8f685efd12ca4fe21ebf4e798991",
    "pvad/pvad.onnx": "2114fd3c3fa87b560eaf4cad6a6e1a0a73aefba08da05521a27bfe2382ef4bdd",
}


def model(name: str):
    path = shipped_model(name)
    if path is None:
        pytest.skip(f"needs {name} in the models folder")
    if hashlib.sha256(path.read_bytes()).hexdigest() != SHA256[name]:
        pytest.skip(f"{name} is another version than the one these numbers were taken with")
    return path


def direct(path):
    import onnxruntime as ort

    return ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])


def heard() -> np.ndarray:
    """One second of silence, the clip (2.7 s), nine seconds of silence."""
    return np.concatenate([np.zeros(RATE), sample_audio(), np.zeros(9 * RATE)]).astype(np.float32)


def chunks(audio: np.ndarray) -> list[np.ndarray]:
    return [audio[i:i + CHUNK] for i in range(0, len(audio) - CHUNK + 1, CHUNK)]


def test_silero_is_run_as_its_makers_meant():
    path = model("silero_vad.onnx")
    session, state, carried = direct(path), np.zeros((2, 1, 128), dtype=np.float32), np.zeros(64, dtype=np.float32)
    vad, smoothed = voice("vad").SileroVAD(str(path)), 0.0
    for part in chunks(heard()):
        said, state = session.run(["output", "stateN"], {
            "input": np.concatenate([carried, part])[None], "state": state, "sr": np.array([RATE], dtype=np.int64)})
        carried, smoothed = part[-64:], 0.9 * smoothed + 0.1 * float(said[0, 0])
        assert vad.process_chunk(part) == pytest.approx(smoothed, abs=1e-6)


def test_the_personalised_model_is_run_as_its_makers_meant():
    path = model("pvad/pvad.onnx")
    session, speaker = direct(path), np.zeros((1, 192), dtype=np.float32)
    mel, gru = np.zeros((1, 80, 15), dtype=np.float32), np.zeros((2, 1, 256), dtype=np.float32)
    gate, smoothed, admitted = voice("vad").PersonalizedVAD(model_dir=str(path.parent)), 0.0, []
    for part in chunks(heard()):
        admitted.append(gate.process_chunk(part))
        for i in range(0, 480, 160):
            said, mel, gru = session.run(["sigmoid_out", "mel_buffer_out", "gru_buffer_out"], {
                "input_audio": part[None, i:i + 160], "spkemb": speaker, "mel_buffer": mel, "gru_buffer": gru})
            smoothed = 0.2 * smoothed + 0.8 * float(said.reshape(-1)[0])
        assert gate.probability == pytest.approx(smoothed, abs=1e-6)
    # With no voice enrolled it admits any speech: the clip, from its 75th chunk to its 97th.
    assert [i + 1 for i, a in enumerate(admitted) if a] == list(range(75, 98))


@pytest.mark.parametrize("quiet, confidence", [(0, 0.97395), (1600, 0.97032), (8000, 0.97308)])
def test_smart_turn_on_the_clip(quiet, confidence):
    pytest.importorskip("transformers")
    turn = voice("vad").EndOfUtteranceDetector(str(model("smart_turn_v3.onnx")))
    turn.add_audio(np.concatenate([np.zeros(4 * RATE), sample_audio(), np.zeros(quiet)]).astype(np.float32))
    said = turn.detect()
    assert said["ended"] is True and said["confidence"] == pytest.approx(confidence, abs=1e-3)


def test_the_whole_detector_on_the_clip(monkeypatch):
    pytest.importorskip("transformers")
    folder = model("silero_vad.onnx").parent
    model("smart_turn_v3.onnx")
    monkeypatch.setenv("FIRE_MODELS", str(folder))
    detector = voice("pipeline").SpeechDetector(text_provider=lambda: "Hello. I am ready to listen.")
    detector.start_listening()
    events, cut, probabilities = [], None, []
    for n, part in enumerate(chunks(heard()), 1):
        said = detector.process_chunk(part)
        probabilities.append(detector.vad.smoothed_prob)
        if said:
            events.append((n, said))
        if "transcribe" in said:
            cut = detector.current_segment
    assert events == [(54, ["speech_start"]), (106, ["transcribe"]), (125, ["speech_end", "respond"])]
    assert np.array_equal(cut, heard()[42 * CHUNK:106 * CHUNK])  # chunks 43 to 106: 12 of pre-roll with the onset's own
    assert [probabilities[n - 1] for n in (53, 54, 94, 105, 106)] == pytest.approx(
        [0.2312, 0.3071, 0.9706, 0.3329, 0.2996], abs=2e-4)
