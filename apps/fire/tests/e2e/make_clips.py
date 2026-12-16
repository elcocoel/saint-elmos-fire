"""Synthetic fake-mic clips for the end-to-end browser run (Kokoro, 16 kHz mono WAV).

Chrome plays one of these as the microphone (--use-file-for-fake-audio-capture),
looping from the moment the page opens the mic. Each clip leads with silence so
the voice session is open before any speech arrives.

    ../.venv/bin/python make_clips.py <out dir>     (run from engine/)
"""

from __future__ import annotations

import sys
import wave
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "engine"))

RATE = 16_000
VOICE = "af_heart"
ASK = "What is the capital of France? Answer in five words."
LONG = "Count slowly from one to thirty in words, one number per sentence."
STOP = "Wait, stop talking for a moment please."
PTT = "Please reply with just the word pineapple."
DICTATE = "Please reply with just the word banana."
APPROVE = "Go ahead."
ENROL = (
    "On quiet mornings, the city seems to breathe before anyone speaks. Windows gather the first light, "
    "doors begin to open, and every ordinary street holds the feeling that something unexpected might happen."
)


def synth(text: str) -> np.ndarray:
    from voice.speaker import render_speech

    audio = render_speech(text, VOICE)  # Kokoro, 24 kHz float32
    assert audio is not None, "Kokoro produced no audio"
    return resample_poly(audio, 2, 3).astype(np.float32)


def sil(seconds: float) -> np.ndarray:
    return np.zeros(int(RATE * seconds), dtype=np.float32)


def write(path: Path, audio: np.ndarray) -> None:
    # Kokoro renders quietly (voiced-frame RMS ~0.035); a person at a laptop mic is
    # louder. Normalise to a 0.9 peak so Fire's client barge gate (RMS > 0.05 on 10 of
    # 14 frames, conversation-session.ts) sees speech the way it would from a person.
    audio = audio * (0.9 / max(float(np.abs(audio).max()), 1e-6))
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm.tobytes())
    print(f"{path.name} {len(audio) / RATE:.1f}s")


def main(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    # Conversation: leave time for the voice socket to start before the question.
    write(out / "ask.wav", np.concatenate([sil(5.0), synth(ASK), sil(47.0)]))
    # Barge-in: a long spoken reply, then an interjection while it is still playing.
    write(out / "barge.wav", np.concatenate([sil(2.0), synth(LONG), sil(14.0), synth(STOP), sil(50.0)]))
    # Push to talk / dictation: the words arrive 6 s after the mic opens.
    write(out / "ptt.wav", np.concatenate([sil(6.0), synth(PTT), sil(50.0)]))
    write(out / "dictate.wav", np.concatenate([sil(6.0), synth(DICTATE), sil(50.0)]))
    # A parked approval answered by voice. The lead silence also covers a cold start in the Agency walk.
    write(out / "approve.wav", np.concatenate([sil(8.0), synth(APPROVE), sil(45.0)]))
    # Voice ID setup: Fire's dialog records 15 s.
    write(out / "enrol.wav", np.concatenate([sil(0.5), synth(ENROL), sil(1.0), synth(ENROL), sil(0.8)]))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
