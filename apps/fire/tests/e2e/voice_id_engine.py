"""``python -m fire_engine`` as it runs, for the Voice ID suite: ears that hear nothing, a voice that says each phrase as
1.2 s of digital silence, and a made-up enrolled voice (never a person's). Voice ID's own gate, encoder and settings are
the real ones. Started by test_voice_id_press.py with a scratch FIRE_STATE.

    <repo>/.venv/bin/python voice_id_engine.py --door fire=<port>   (cwd engine/, environment from tools/engine_env.py)
"""
import io
import os
import runpy
import sys
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path[:0] = [str(ROOT / "engine")]
sys.path.append(str(ROOT / "tools"))
from engine_env import fence  # noqa: E402
fence(world=False)
import numpy as np  # noqa: E402

from fire_engine import app as routes  # noqa: E402
from fire_engine.voice_id_controller import LOCAL_PRINCIPAL  # noqa: E402
from voice import voice_id  # noqa: E402

PHRASE_S = 1.2


def phrase() -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"\x00\x00" * int(16000 * PHRASE_S))
    return out.getvalue()


class StandInSession:
    phrase_streaming = True

    async def transcribe(self, audio, sample_rate):
        return ""

    async def speak(self, text, *, generation, send_media, cancelled, voice_id=None) -> bool:
        return False if cancelled() else await send_media(phrase(), "audio/wav", generation)

    async def cancel_speech(self) -> None:
        return None

    async def close(self) -> None:
        return None


class StandInStack:
    id = fire_recipe = label = description = "nemotron_pvad_candidate"

    def availability(self, *, voice: bool = True):
        return True, None

    async def open_session(self, *, send_json, resources):
        return StandInSession()


state = Path(os.environ["FIRE_STATE"])
voice_id.save_embedding(state, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
voice_id.set_enabled(state, LOCAL_PRINCIPAL, False)
routes.resolve_stack = lambda _: StandInStack()
runpy.run_module("fire_engine", run_name="__main__", alter_sys=True)
