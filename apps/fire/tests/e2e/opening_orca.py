"""The real engine with a made-up Orca for test_opening.py: five chats, and a start that takes as long as the test says
(OPENING_ORCA: the seconds until it is open, ``never``, or ``closed``: installed, and nobody starts it). It stands at
the one place the engine asks Orca anything; the installed Orca is never looked for (tools/engine_env.py)."""
import asyncio
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path[:0] = [str(ROOT / "engine/tests"), str(ROOT / "engine"), str(ROOT / "tools")]
from engine_env import fence  # noqa: E402

fence(world=False)
kept_env = dict(os.environ)
from conftest import FakeOrcaChat  # noqa: E402  (it clears the environment for unit tests)

os.environ.clear()
os.environ.update(kept_env)
from fire_engine import orca_chat, orca_home  # noqa: E402
from fire_engine.__main__ import main  # noqa: E402

MODE = os.environ["OPENING_ORCA"]
BEGAN = time.monotonic()
CHATS = [orca_chat.ChatInfo(f"claude_7c1e52ab-90d4-4f1b-a1c3-55e0c9d20b1{n}", title, "claude", "Fire", "done", True)
         for n, title in enumerate(("Plan the herb garden", "Water the seedlings"))]


def is_open() -> bool:
    return MODE not in ("never", "closed") and time.monotonic() - BEGAN >= float(MODE)


class Orca(FakeOrcaChat):
    def __init__(self, *_a, **_k) -> None:
        super().__init__(chats=CHATS)
        self.rpc = self

    async def call(self, *_a, **_k):
        self.gate()
        return {"ok": True, "result": {"entries": [], "items": [], "sessions": []}}

    def gate(self) -> None:
        if not is_open():
            raise orca_home.OrcaOff(orca_home.NOT_OPEN if MODE == "closed" else orca_home.STARTING)

    async def list_tree(self, *, allowed=None, selected=None, **_k):
        self.gate()
        return await super().list_tree(allowed=allowed, selected=selected)

    async def history(self, session_id, limit=30):
        self.gate()
        title = next(chat.title for chat in CHATS if chat.session_id == session_id)

        def said(n, role, text):
            return {"itemId": f"{session_id}-{n}", "revision": 0, "sequence": n,
                    "body": {"kind": "message", "role": role, "blocks": [{"type": "text", "text": text}]}}

        return {"items": [said(1, "user", f"{title}: where are we?"), said(2, "assistant", "Two beds are ready.")],
                "working": False, "fence": 1}

    async def home_outline(self, session_id):
        self.gate()
        return {"entries": []}

    async def outline(self, session_id, *_a, **_k):
        self.gate()
        return {"entries": []}

    async def chat_options(self, session_id):
        self.gate()
        return await super().chat_options(session_id)

    async def chat_where(self, session_id):
        self.gate()
        return await super().chat_where(session_id)

    def invalidate_model_catalogs(self) -> None:
        pass

    def invalidate_sidebar(self) -> None:
        pass


class Home(orca_home.OrcaHome):
    heard = False  # the engine's own look has found Orca open

    def _is_present(self) -> bool:
        return True

    async def _probe(self) -> bool:
        Home.heard = is_open()
        return Home.heard

    async def follow_unpaired(self) -> None:
        while True:
            await self.refresh(force=True)
            await asyncio.sleep(0.2)


orca_chat.OrcaChat = Orca
orca_home.OrcaHome = Home
# "Starting" lasts until the engine has heard that Orca is open, as in Fire (OrcaHome.settling). Ended by the clock, it left up
# to 0.2 s in which Orca was neither, and a start that looked just then opened its window with "Orca isn't open".
orca_home._kept = lambda: None if MODE == "closed" or Home.heard else "starting"
raise SystemExit(main())
