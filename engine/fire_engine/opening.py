"""Fire opens on its splash and shows a window that works, never a half-empty one.

A shell (the Mac, Windows and Linux apps) keeps its splash over Fire's window until the engine answers it
(``GET /api/surface``) and the page has painted (``fire-splash/door-probe.js``). While Fire opens, the engine gives that
answer only once the chat on screen can be read: the app it belongs to is connected, and its chats have their names.
The splash then says which app it waits for, on the line the shells already read (``progress: ...``). The page keeps the
last moment, until that chat's text is drawn (``packages/fire-floor/src/opening.ts``), so the same picture stays up all
along and no shell needs a change.

It waits for nothing else:

- **Nothing on screen** (a first start, setup skipped, no chat left open) or its app isn't connected to Fire any more:
  no wait.
- **The app can't**: not installed, not running and not being started, refused, or answering with an error: the window
  opens at once, with the line and the way to fix it that Fire has for it.
- **No answer**: ``LIMIT_S`` after the engine came up the window opens, whatever this module's own watch is doing.
- **Once per launch.** The engine starting again under the same shell (a crash, an update's restart) is not an opening:
  ``state/opening.json`` keeps which shell has had its own.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import os
import time
from collections.abc import Callable
from pathlib import Path

from fire_engine.homes.order import on_screen

logger = logging.getLogger(__name__)

STATE_FILE = "opening.json"
#: The window is open this long after the engine came up, at the latest.
LIMIT_S = 30.0
#: What the window itself takes of that: its page loads, paints and fades in.
PAGE_LOAD_S = 2.0
#: How long the page may keep the splash for the chat's text. Under the 4 s the Windows and Linux shell gives a page.
PAGE_S = 3.0
#: A page asked for this long after the wait is another one (a reload, an update), not the one under the splash.
PAGE_ASKED_S = 10.0
#: An app in one of these states is on its way; in any other it needs the user, or isn't there.
ON_ITS_WAY = ("starting", "reconnecting")


class Opening:
    """One launch's wait. ``holding()`` is the shell's answer, ``page_ms()`` the page's."""

    def __init__(self, state_root: Path | str, secret: str, record: dict | None, *, door: str = "fire",
                 say: Callable[[str], None] | None = None, now: Callable[[], float] = time.time,
                 limit_s: float = LIMIT_S) -> None:
        self.path = Path(state_root) / STATE_FILE
        self.door = door
        self.app = next(iter(on_screen(record)), None)
        self.why = ""  # what ended it, for the log
        self._shell = hashlib.sha256(secret.encode()).hexdigest()[:16]
        self._say = say or (lambda line: print(f"progress: {line}", flush=True))
        self._now = now
        self._limit_s = limit_s
        self._ready_at: float | None = None
        self._said: str | None = None
        kept = self._kept()
        mine = kept.get("shell") == self._shell and isinstance(kept.get("began"), (int, float))
        self._over = (mine and kept.get("over") is True) or self.app is None
        # An engine that starts again during the wait goes on with it; the limit counts from the first one.
        self._began = min(now(), kept["began"]) if mine else now()
        if not mine or self._over:
            self._keep()

    def _kept(self) -> dict:
        try:
            kept = json.loads(self.path.read_text())
        except (OSError, ValueError):
            return {}
        return kept if isinstance(kept, dict) else {}

    def _keep(self) -> None:
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"shell": self._shell, "began": self._began, "over": self._over}))
            os.replace(tmp, self.path)
        except OSError as exc:
            logger.warning("opening: %s couldn't be saved (%s)", self.path, exc)

    def _left(self) -> float:
        return self._began + self._limit_s - self._now()

    def holding(self) -> bool:
        """Whether the splash stays. The limit holds here too: it needs nothing that could be stuck."""
        return not self._over and self._left() > PAGE_LOAD_S

    def page_ms(self) -> int:
        """How long the page now being served may keep the splash for the chat's text: only just after a wait ended
        well, so a page loaded later (an update, a new window) never does."""
        if self._ready_at is None or self._now() - self._ready_at > PAGE_ASKED_S:
            return 0
        return int(max(0.0, min(PAGE_S, self._left())) * 1000)

    def end(self, why: str, *, ready: bool = False) -> None:
        if self._over:
            return
        self._over, self.why = True, why
        if ready:
            self._ready_at = self._now()
        self._keep()
        logger.info("opening: the window opens after %.1f s: %s", self._now() - self._began, why)

    def look(self, row: dict | None, value: dict, *, coming: bool = False) -> None:
        """One look at the app's row (as ``/api/homes`` lists it) and at what Fire's window would read now (the shared
        snapshot's trees and errors). ``coming``: its row doesn't speak for it yet."""
        if row is None or row.get("state") == "available":
            return None if coming else self.end(f"{self.app} isn't connected to Fire")
        state, name = row.get("state"), " ".join(str(row.get("name") or self.app).split())[:60]
        if state == "connected":
            if self.app in (value.get("trees") or {}):
                return self.end(f"{name} is connected and its chats have their names", ready=True)
            error = (value.get("errors") or {}).get(self.app)
            if error and not error.get("state"):
                return self.end(f"{name} answered with an error")
        elif not (coming or state in ON_ITS_WAY or (state == "waiting" and not row.get("reason"))):
            return self.end(f"{name}: {row.get('reason') or state}")
        if name != self._said:
            self._said = name
            self._say(f"Connecting to {name}")

    async def follow(self, homes, orca_home, projection) -> None:
        """Looks until it is over: at each change the window would hear of, and every half second."""
        if self._over:
            return
        changes = projection.listen()  # the shared reading runs while someone listens, as it does for an open page
        try:
            if orca_home is not None:
                await orca_home.refresh()
            while self.holding():
                try:
                    # Shielded: a reading cut off halfway would leave the window a snapshot it takes for whole.
                    value = await asyncio.wait_for(asyncio.shield(projection.snapshot()), max(0.1, self._left() - PAGE_LOAD_S))
                except TimeoutError:
                    break
                row = next((row for row in homes.listing(offers=[]) if row["id"] == self.app), None)
                self.look(row, value, coming=homes.expects(self.app) or (row is not None and row.get("builtIn") is True
                                                                         and orca_home is not None and orca_home.settling()))
                if self._over:
                    return
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(changes.get(), 0.5)
            self.end(f"{self.app} didn't answer")
        except Exception:
            logger.exception("opening: the watch failed")
            self.end("the watch failed")
        finally:
            projection.readers.discard(changes)


__all__ = ["LIMIT_S", "PAGE_LOAD_S", "PAGE_S", "Opening"]
