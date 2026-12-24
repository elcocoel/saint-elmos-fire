"""The connected apps' own limits, for the strip and its panel (``x-saint-elmo/accountUsage``).

Each app is asked by itself, beside everything else: no chat, no connection and no other app waits for an answer. An app is
asked when it connects, every ``READ_S`` after that, and at once when it says that its usage changed
(``x-saint-elmo/usageChanged``: after a sign-in, or with a new reading in the message itself). One that says no, because
nobody is signed in or it can't be reached, is asked again after ``READ_S``, then after twice as long each time, at most
every ``REST_S``. The refresh button asks them all.

A reading stays when a later question fails: it says how old it is. It goes when the app says no.
"""
from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from fire_engine.orca_chat import OrcaCallError

logger = logging.getLogger(__name__)

READ_S = 15 * 60.0
REST_S = 2 * 60 * 60.0
#: An app that reports changes in a loop is still asked at most this often.
GAP_S = 5.0
#: Provider id -> its key in Orca's RateLimitState, where the two differ.
KEYS = {"opencode-go": "opencodeGo"}
READINGS = ("session", "weekly", "monthly", "fableWeekly", "buckets", "extraUsage")


def has_reading(limits: Any) -> bool:
    return isinstance(limits, dict) and any(limits.get(key) for key in READINGS)


@dataclass
class _App:
    link: Any  # its connection when it was last asked: a new one is asked anew
    due: float = float("-inf")
    asked: float = float("-inf")
    refusals: int = 0
    view: dict | None = None
    task: asyncio.Task | None = field(default=None, repr=False)


class AppUsage:
    def __init__(self, layers, changed: Callable[[], None], *, clock: Callable[[], float] = time.monotonic) -> None:
        self.layers, self.changed, self.clock = layers, changed, clock
        self._apps: dict[str, _App] = {}

    def look(self) -> None:
        """Ask every app whose turn it is. Returns at once."""
        homes, now = self.layers.usage_homes(), self.clock()
        for home_id in [known for known in self._apps if known not in homes]:
            self._stop(self._apps.pop(home_id))
        for home_id, link in homes.items():
            app = self._apps.get(home_id)
            if app is None:
                app = self._apps[home_id] = _App(link)
            elif app.link is not link:
                app.link, app.due, app.refusals = link, float("-inf"), 0
            if app.due <= now:
                self._ask(home_id, app)

    def heard(self, home_id: str, usage: Any = None) -> None:
        """The app says its usage changed, with the new reading or without it."""
        if (app := self._apps.get(home_id)) is None:
            return
        app.refusals = 0
        if isinstance(usage, dict) and isinstance(usage.get("rateLimits"), dict):
            self._take(app, usage)
            return
        app.due = max(self.clock(), app.asked + GAP_S)
        if app.due <= self.clock():
            self._ask(home_id, app)

    def views(self) -> dict[str, dict]:
        """Each app's last reading, in one fixed order."""
        return {home_id: app.view for home_id, app in sorted(self._apps.items()) if app.view is not None}

    async def refresh(self) -> dict[str, dict]:
        """The refresh button: every app now."""
        self.look()
        for home_id, app in self._apps.items():
            self._ask(home_id, app, "all")
        return await self.settled()

    async def settled(self, timeout_s: float = 20.0) -> dict[str, dict]:
        if tasks := [app.task for app in self._apps.values() if app.task is not None]:
            await asyncio.wait(tasks, timeout=timeout_s)
        return self.views()

    async def close(self) -> None:
        tasks = [app.task for app in self._apps.values() if app.task is not None]
        for app in self._apps.values():
            self._stop(app)
        await asyncio.gather(*tasks, return_exceptions=True)

    @staticmethod
    def _stop(app: _App) -> None:
        if app.task is not None:
            app.task.cancel()

    def _ask(self, home_id: str, app: _App, refresh: str = "none") -> None:
        if app.task is None:
            app.asked = self.clock()
            app.due = app.asked + READ_S
            app.task = asyncio.create_task(self._read(home_id, app, refresh), name=f"fire-usage-{home_id}")

    async def _read(self, home_id: str, app: _App, refresh: str) -> None:
        try:
            answer = await self.layers.home_usage(home_id, refresh)
        except OrcaCallError as exc:
            logger.info("usage: %s's usage didn't read (%s)", home_id, exc)
            self._refused(app)
        except Exception:  # noqa: BLE001 - one app's fault is not the strip's
            logger.exception("usage: %s's usage didn't read", home_id)
            self._refused(app)
        else:
            if answer.get("refused"):
                if not app.refusals:
                    logger.info("usage: %s gives none (%s)", home_id, answer["refused"])
                self._refused(app)
                if app.view is not None:
                    app.view = None
                    self.changed()
            else:
                app.refusals = 0
                self._take(app, answer)
        finally:
            app.task = None

    def _refused(self, app: _App) -> None:
        app.due = app.asked + min(REST_S, READ_S * 2 ** app.refusals)
        app.refusals += 1

    def _take(self, app: _App, answer: dict) -> None:
        app.due = self.clock() + READ_S
        view = {**answer, "rateLimits": {KEYS.get(row["provider"], row["provider"]): row for row in answer["rateLimits"].values()
                                         if has_reading(row) and isinstance(row.get("provider"), str)}}
        if view != app.view:
            app.view = view
            self.changed()


__all__ = ["AppUsage", "READ_S", "REST_S", "has_reading"]
