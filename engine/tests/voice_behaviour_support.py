"""What the voice behaviour tests share (test_voice_behaviour_*.py; the description is VOICE-BEHAVIOUR.md).

``PACKAGE`` is the one place that names the voice package's import path: when the package moves, change that line.

The stand-in models are real ONNX files, written here byte by byte, that answer what the audio says. The voice code
loads them from a model folder (``FIRE_MODELS``) exactly as it loads the shipped ones, so a test is audio in, events
out, and any implementation can be judged. Nothing here opens a microphone or a speaker.
"""

from __future__ import annotations

import importlib
import os
import struct
import wave
from pathlib import Path
from types import ModuleType

import numpy as np

#: The voice package's import path. One line to change when it moves.
PACKAGE = "voice"

ENGINE = Path(__file__).resolve().parents[1]
SAMPLE = ENGINE / "fire_engine" / "boxes" / "samples" / "check.wav"  # "Hello. I am ready to listen.", a synthetic voice

RATE = 16_000
CHUNK = 512


def voice(module: str) -> ModuleType:
    """A module of the voice package: ``voice("vad")``."""
    return importlib.import_module(f"{PACKAGE}.{module}")


def logger_name(module: str) -> str:
    return f"{PACKAGE}.{module}"


# ── ONNX, written by hand (the ``onnx`` package is not one of the engine's) ─────────────────────────────────────────

FLOAT, INT64 = 1, 7


def _varint(n: int) -> bytes:
    n &= (1 << 64) - 1
    out = bytearray()
    while True:
        n, low = n >> 7, n & 0x7F
        out.append(low | (0x80 if n else 0))
        if not n:
            return bytes(out)


def _int(field: int, n: int) -> bytes:
    return _varint(field << 3) + _varint(n)


def _bytes(field: int, value: bytes | str) -> bytes:
    value = value.encode() if isinstance(value, str) else value
    return _varint(field << 3 | 2) + _varint(len(value)) + value


def _node(op: str, inputs: list[str], outputs: list[str], **ints) -> bytes:
    body = b"".join(_bytes(1, i) for i in inputs) + b"".join(_bytes(2, o) for o in outputs) + _bytes(4, op)
    for name, value in ints.items():
        if isinstance(value, int):
            attribute = _bytes(1, name) + _int(3, value) + _int(20, 2)
        else:
            attribute = _bytes(1, name) + b"".join(_int(8, v) for v in value) + _int(20, 7)
        body += _bytes(5, attribute)
    return body


def _constant(name: str, array: np.ndarray) -> bytes:
    kind = {np.dtype("float32"): FLOAT, np.dtype("int64"): INT64}[array.dtype]
    return b"".join(_int(1, d) for d in array.shape) + _int(2, kind) + _bytes(8, name) + _bytes(9, array.tobytes())


def _value(name: str, kind: int, shape: tuple) -> bytes:
    dims = b"".join(_bytes(1, _int(1, d)) for d in shape)
    return _bytes(1, name) + _bytes(2, _bytes(1, _int(1, kind) + _bytes(2, dims)))


def _model(path: Path, nodes: list[bytes], constants: list[bytes], inputs: list[bytes], outputs: list[bytes]) -> Path:
    graph = (b"".join(_bytes(1, n) for n in nodes) + _bytes(2, "stand-in") + b"".join(_bytes(5, c) for c in constants)
             + b"".join(_bytes(11, i) for i in inputs) + b"".join(_bytes(12, o) for o in outputs))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(_int(1, 8) + _bytes(8, _bytes(1, "") + _int(2, 13)) + _bytes(7, graph))
    return path


def _index(i: int) -> bytes:
    return _constant("at", np.array([i], dtype=np.int64))


SILERO_IN = [("input", FLOAT, (1, 64 + CHUNK)), ("state", FLOAT, (2, 1, 128)), ("sr", INT64, (1,))]


def write_silero(path: Path, *, says: str = "last") -> Path:
    """A stand-in for ``silero_vad.onnx``. ``says``: the probability it answers.

    * ``last``: the chunk's last sample (so a test writes the probability into the audio);
    * ``context``: the first of the 64 samples carried over from the chunk before;
    * ``state``: how many chunks the recurrent state has been through, in hundredths.
    """
    nodes = [_node("Add", ["state", "step"], ["stateN"])]
    if says == "state":
        nodes.append(_node("ReduceMax", ["stateN"], ["peak"], axes=(0, 1, 2), keepdims=1))
        nodes.append(_node("Reshape", ["peak", "one_by_one"], ["output"]))
    else:
        nodes.append(_node("Gather", ["input", "at"], ["output"], axis=1))
    extra = _constant("one_by_one", np.array([1, 1], dtype=np.int64)) if says == "state" else _index(-1 if says == "last" else 0)
    return _model(path, nodes, [_constant("step", np.array([0.01], dtype=np.float32)), extra],
                  [_value(*i) for i in SILERO_IN], [_value("output", FLOAT, (1, 1)), _value("stateN", FLOAT, (2, 1, 128))])


def write_smart_turn(path: Path, confidence: float | None) -> Path:
    """A stand-in for ``smart_turn_v3.onnx``: always ``confidence``; with None, the mean of the features it was given."""
    if confidence is None:
        nodes = [_node("ReduceMean", ["input_features"], ["mean"], axes=(0, 1, 2), keepdims=1),
                 _node("Reshape", ["mean", "one_by_one"], ["logits"])]
        constant = _constant("one_by_one", np.array([1, 1], dtype=np.int64))
    else:
        nodes = [_node("Identity", ["said"], ["logits"])]
        constant = _constant("said", np.array([[confidence]], dtype=np.float32))
    return _model(path, nodes, [constant],
                  [_value("input_features", FLOAT, (1, 80, 800))], [_value("logits", FLOAT, (1, 1))])


def write_pvad(folder: Path) -> Path:
    """A stand-in for ``pvad.onnx``: each 10 ms frame's probability is the frame's last sample."""
    _model(folder / "pvad.onnx",
           [_node("Gather", ["input_audio", "at"], ["sigmoid_out"], axis=1),
            _node("Identity", ["sigmoid_out"], ["linear_out"]),
            _node("Identity", ["mel_buffer"], ["mel_buffer_out"]),
            _node("Identity", ["gru_buffer"], ["gru_buffer_out"])],
           [_index(-1)],
           [_value("input_audio", FLOAT, (1, 160)), _value("spkemb", FLOAT, (1, 192)),
            _value("mel_buffer", FLOAT, (1, 80, 15)), _value("gru_buffer", FLOAT, (2, 1, 256))],
           [_value("linear_out", FLOAT, (1, 1)), _value("sigmoid_out", FLOAT, (1, 1)),
            _value("mel_buffer_out", FLOAT, (1, 80, 15)), _value("gru_buffer_out", FLOAT, (2, 1, 256))])
    return folder


def write_models(folder: Path, *, smart_turn: float | None = 0.95, turn_model: bool = True) -> Path:
    """A whole model folder for ``FIRE_MODELS``. A fresh folder per test: the code may keep a session per path."""
    write_silero(folder / "silero_vad.onnx")
    write_pvad(folder / "pvad")
    if turn_model:
        write_smart_turn(folder / "smart_turn_v3.onnx", smart_turn)
    return folder


# ── audio that says what it is ──────────────────────────────────────────────────────────────────────────────────────

SPEECH, SILENCE = 1.0, 0.0
#: A chunk's number is written in its first sample, this small so that silence stays silent.
TAG = 1e-5


def chunk(probability: float, tag: float = 0.0, *, speaker: float | None = None) -> np.ndarray:
    """One 32 ms chunk. The stand-in Silero answers ``probability``; the first sample carries ``tag`` (which chunk this
    is); ``speaker`` is what the stand-in pVAD answers for each of its three 10 ms frames."""
    out = np.zeros(CHUNK, dtype=np.float32)
    if speaker is not None:
        out[[159, 319, 479]] = speaker
    out[0] = tag * TAG
    out[-1] = probability
    return out


class Tape:
    """Feeds a detector numbered chunks and keeps what came out: ``events`` is ``[(chunk number, [events])]``, counted
    from 1; ``segments`` is the chunk numbers each cut segment held."""

    def __init__(self, detector, *, speaker: float | None = None) -> None:
        self.detector, self.speaker = detector, speaker
        self.n = 0
        self.events: list[tuple[int, list[str]]] = []
        self.states: list[str] = []
        self.segments: list[list[int]] = []

    def play(self, probability: float, count: int = 1, *, speaker: float | None = None) -> "Tape":
        for _ in range(count):
            self.n += 1
            said = self.speaker if speaker is None else speaker
            events = self.detector.process_chunk(chunk(probability, self.n, speaker=said))
            self.states.append(self.detector.get_state()["state"])
            if events:
                self.events.append((self.n, list(events)))
            if "transcribe" in events:
                self.segments.append(tags(self.detector.current_segment))
        return self


def tags(segment: np.ndarray) -> list[int]:
    """The chunk numbers inside a segment made of ``chunk()``s."""
    assert len(segment) % CHUNK == 0
    return [int(round(float(v) / TAG)) for v in segment[::CHUNK]]


def span(first: int, last: int) -> list[int]:
    return list(range(first, last + 1))


def sample_audio() -> np.ndarray:
    with wave.open(str(SAMPLE), "rb") as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (RATE, 1, 2)
        return np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768.0


def shipped_model(name: str) -> Path | None:
    """The real model file, where this machine has it (``FIRE_MODELS``, else ``engine/models``)."""
    path = Path(os.environ.get("FIRE_MODELS") or ENGINE / "models") / name
    return path if path.is_file() else None
