"""``python -m fire_engine`` with a made-up voice, for a page test: no speech model, no sound (test_app_behaviours_page.py).

Every speech pipeline is a stand-in that says each phrase as a short silent clip, and two routes of its own, for the test alone:
``/test-fixture/turn`` sends words to any chat, in view or not, and waits for the answer; ``/test-fixture/spoken`` gives the phrases the voice was asked to say since
the last turn.
"""
import asyncio
import io
import os
import sys
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path[:0] = [str(ROOT / "engine/tests"), str(ROOT / "engine"), str(ROOT / "tools")]
from engine_env import fence  # noqa: E402
fence()
given = dict(os.environ)
from conftest import FakeStack, FakeStackSession  # noqa: E402
os.environ.clear()
os.environ.update(given)  # conftest makes a world for the unit tests; this engine keeps the one it was started with
from fire_engine import app as routes  # noqa: E402
from fire_engine.__main__ import main  # noqa: E402

SPOKEN: list[str] = []


def silent_clip() -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as clip:
        clip.setnchannels(1)
        clip.setsampwidth(2)
        clip.setframerate(16_000)
        clip.writeframes(bytes(6_400))
    return out.getvalue()


class SilentSession(FakeStackSession):
    async def speak(self, text, *, generation, send_media, cancelled, voice_id=None) -> bool:
        if cancelled():
            return False
        SPOKEN.append(text)
        return await send_media(silent_clip(), "audio/wav", generation)


create = routes.create_app


def create_app(*args, **options):
    guard, app = create(*args, **options)

    @app.post("/test-fixture/turn")
    async def turn(body: dict):
        SPOKEN.clear()
        chats = app.state.lane._chat
        sent = await chats.send(body["chat"], body["text"])
        for _ in range(300):
            page = await chats.history(body["chat"], 0)
            if not page["working"] and page["items"][-1]["body"]["kind"] != "turn":
                return {"ok": sent.ok}
            await asyncio.sleep(0.05)
        return {"ok": False}

    @app.get("/test-fixture/spoken")
    async def spoken():
        return SPOKEN

    app.router.routes[:0] = [app.router.routes.pop(), app.router.routes.pop()]  # before the page, which answers every path
    return guard, app


if __name__ == "__main__":
    routes.resolve_stack = lambda _: FakeStack(session=SilentSession())
    routes.create_app = create_app
    raise SystemExit(main())
