"""``python -m fire_engine`` as it runs, with ears that need nothing installed: every voice socket opens on a stand-in
stack that hears nothing and says nothing, so a test that writes its own transcripts and replies never needs a
recogniser, its venv or its weights in the Hugging Face cache. The rest is the real engine: arguments, doors, homes and
the voice pipeline (Silero's VAD still loads from engine/models).

    <repo>/.venv/bin/python fake_ears_engine.py --door fire=<port>   (cwd engine/, environment from tools/engine_env.py)

The stand-in is written here rather than taken from engine/tests/conftest.py: importing that rewrites the environment
(FIRE_STATE, FIRE_WEB_DIST, ...) the caller set.
"""
import runpy
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path[:0] = [str(ROOT / "engine")]
sys.path.append(str(ROOT / "tools"))
from engine_env import fence  # noqa: E402
fence(world=False)  # as its caller's engine_env(..., world=False): no live connection, no Orca.app (tools/engine_env.py)
from fire_engine import app as routes  # noqa: E402


class StandInSession:
    phrase_streaming = True

    async def transcribe(self, audio, sample_rate):
        return ""

    async def speak(self, text, *, generation, send_media, cancelled, voice_id=None) -> bool:
        return False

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


routes.resolve_stack = lambda _: StandInStack()
runpy.run_module("fire_engine", run_name="__main__", alter_sys=True)
