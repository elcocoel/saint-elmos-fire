"""The live picture: Chromium films a chat's page itself, as video, and its sound (``film/film.js``).

As a tab is shown on a Chromecast: the system's own video encoder, sixty pictures a second at a sharp screen's full size,
nothing while the page holds still. The engine only passes the pieces on. One page of Fire's own films every chat's.
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
from pathlib import Path

from fire_engine.browser.cdp import Refused

logger = logging.getLogger(__name__)
FOLDER = Path(__file__).with_name("film")
SCRIPT = (FOLDER / "film.js").read_text(encoding="utf-8")
#: What Chromium calls it, by the key in its manifest.
NAME = "ejmlemmjgpddofpakdccmjhcngllmilc"
FILMS = f"chrome-extension://{NAME}/film.html"
TELLS = "fireFilm"
FLAGS = (f"--load-extension={FOLDER}", f"--allowlisted-extension-id={NAME}")


def piece(head: dict, data: bytes) -> bytes:
    """One piece for the pane: the length of its words, the words, the video or sound."""
    words = json.dumps(head, separators=(",", ":")).encode()
    return len(words).to_bytes(2, "little") + words + data


class Films:
    def __init__(self, browser) -> None:
        self.browser = browser
        self.session: str | None = None
        self._target: str | None = None
        self._opening = asyncio.Lock()

    def forget(self) -> None:
        """The browser is a new one."""
        self.session = self._target = None

    async def _open(self) -> None:
        async with self._opening:
            if self.session is not None:
                return
            cdp = self.browser.cdp
            # A window of its own: a page behind another is slowed down.
            self._target = (await cdp.command("Target.createTarget", {"url": FILMS, "newWindow": True, "background": True}))["targetId"]
            session = (await cdp.command("Target.attachToTarget", {"targetId": self._target, "flatten": True}))["sessionId"]
            for method, params in (("Page.enable", {}), ("Inspector.enable", {}), ("Runtime.enable", {}), ("Runtime.addBinding", {"name": TELLS})):
                await cdp.command(method, params, session)
            for _ in range(100):  # the page itself may still be on its way
                with contextlib.suppress(Refused):
                    put = await cdp.command("Runtime.evaluate", {"expression": f"if (chrome.tabCapture && document.readyState === 'complete') {{ {SCRIPT} }}; !!globalThis.__film", "returnByValue": True}, session)
                    if put["result"].get("value"):
                        break
                await asyncio.sleep(0.05)
            else:
                raise Refused("the page can't be filmed")
            self.session = session

    def _say(self, what: str, *with_: object) -> None:
        if self.session is not None:
            self.browser.cdp.send("Runtime.evaluate", {"expression": f"__film.{what}({', '.join(map(json.dumps, with_))})"}, self.session)

    async def start(self, target: str, sharp: tuple, plain: tuple, can: list[str]) -> None:
        await self._open()
        self._say("start", target, sharp, plain, can)

    def stop(self, target: str, hush: bool) -> None:
        self._say("stop", target, hush)

    def gone(self, target: str) -> None:
        self._say("gone", target)

    def begin(self, target: str) -> None:
        self._say("begin", target)

    def seen(self, target: str, number: int) -> None:
        self._say("seen", target, number)

    def event(self, method: str, params: dict) -> None:
        if method == "Inspector.targetCrashed":
            logger.warning("browser: the page that films fell over")
            old = self._target
            self.forget()
            self.browser.task(self.browser.cdp.command("Target.closeTarget", {"targetId": old}))
            for page in self.browser.chats.values():
                page.casting = None
                self.browser.task(page.cast())
        elif method == "Runtime.bindingCalled" and params.get("name") == TELLS:
            words, data = params["payload"].split("\n", 1)
            head = json.loads(words)
            page = self.browser.owner.get(head.pop("target"))
            if head["t"] == "failed":
                logger.warning("browser: a page can't be filmed: %s", head["why"])
                if page is not None:
                    page.say(t="failed")
            elif page is not None:
                page.filmed(head, base64.b64decode(data))
