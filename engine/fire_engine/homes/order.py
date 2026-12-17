"""Who connects first: the app the user looks at, then the other apps on screen, then the rest as the rail lists them.

One line for every app, Orca included. An app takes its turn when every app ahead of it has connected (or said it can't
for now), or has had ``PATIENCE_S``: a slow app keeps its own attempt and holds nobody up for longer than that. The app
at the front never waits, so an app the user clicks starts at once, beside the one being connected.

Only an app's first attempt stands in the line. Starting a stopped bridge again has its own pauses (supervisor.py).
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable, Iterable

ORCA_ID = "orca"
#: How long one app may keep the next one in the line waiting.
PATIENCE_S = 2.0


def app_of(entry: dict) -> str | None:
    """The app a kept chat belongs to: its id says it (``<app>~<id>``), else the app it was open in."""
    app, named, _ = str(entry.get("chat") or "").partition("~")
    return app if named and app else entry.get("app")


def on_screen(record: dict | None) -> list[str]:
    """The apps whose chats Fire showed when it was last left (continuity.py's record): the focused chat's, then those
    of the chats in front in the other panes."""
    if not isinstance(record, dict):
        return []
    entries = [entry for entry in record.get("open") or [] if isinstance(entry, dict)]
    groups = (record.get("panes") or {}).get("groups")
    in_front = {group.get("activeTabId") for group in groups.values() if isinstance(group, dict)} \
        if isinstance(groups, dict) else set()
    shown = [record.get("focused"), *(entry for entry in entries if entry.get("chat") in in_front)]
    return clean([app_of(entry) for entry in shown if isinstance(entry, dict)])


def clean(apps: Iterable) -> list[str]:
    return list(dict.fromkeys(app for app in apps if isinstance(app, str) and app))


class ConnectOrder:
    def __init__(self, front: Iterable[str] = (), *, patience_s: float = PATIENCE_S) -> None:
        self.front = clean(front)
        self.patience_s = patience_s
        self._line: dict[str, float | None] = {}  # app -> when its first attempt began; gone once that ended
        self._listeners: list[Callable[[], None]] = []

    def sort(self, apps: Iterable[str]) -> list[str]:
        """On screen first, then the rail's order: Orca, then the apps by id (supervisor.Homes.listing)."""
        return sorted(apps, key=lambda app: (self.front.index(app) if app in self.front else len(self.front),
                                             app != ORCA_ID, app))

    def on_change(self, listener: Callable[[], None]) -> None:
        self._listeners.append(listener)

    def _changed(self) -> None:
        for listener in list(self._listeners):
            listener()

    def go_first(self, apps: Iterable[str]) -> None:
        """What the page shows, or the app the user clicked followed by what it shows."""
        apps = clean(apps)
        if apps and apps != self.front:
            self.front = apps
            self._changed()

    def join(self, app: str) -> None:
        self._line.setdefault(app, None)

    def waits_in_line(self, app: str) -> float | None:
        """How long ``app`` still waits for those ahead of it; None: not at all (its turn is now, or it had it)."""
        if self._line.get(app, 0.0) is not None:
            return None
        left = 0.0
        for other in self.sort(self._line):
            if other == app:
                break
            began = self._line[other]
            left = max(left, self.patience_s if began is None else began + self.patience_s - time.monotonic())
        return left if left > 0 else None

    def begin(self, app: str) -> None:
        if app in self._line and self._line[app] is None:
            self._line[app] = time.monotonic()

    def done(self, app: str) -> None:
        """It connected, can't for now, or left: the next one's turn."""
        if app in self._line:
            del self._line[app]
            self._changed()

    def keep(self, apps: set[str]) -> None:
        """An app whose entry went before its turn leaves the line."""
        for app in self._line.keys() - apps:
            self.done(app)

    async def turn(self, app: str) -> None:
        """Wait for ``app``'s turn and take it (for an app the supervisor doesn't start: Orca)."""
        self.join(app)
        moved = asyncio.Event()
        self._listeners.append(moved.set)
        try:
            while app in self._line and (left := self.waits_in_line(app)) is not None:
                moved.clear()
                try:
                    await asyncio.wait_for(moved.wait(), left)
                except TimeoutError:
                    pass
            self.begin(app)
        finally:
            self._listeners.remove(moved.set)


__all__ = ["ORCA_ID", "ConnectOrder", "on_screen"]
