"""What an app's chats used in the last 30 days, added up from what the app wrote in its own file of each chat: for an app
that counts every answer and gives no count over its chats. The result is the ``usageReport`` rows of its world
(``usage.py``): Settings, Stats & Usage.

Only the files written to in those days are read, each once for every change, off the event loop and one count at a time. A
first count of many files may take longer than the page waits: it goes on, and the next one asked for has it.
"""
from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterable
from datetime import date, datetime, timedelta
import os
from pathlib import Path

from saint_elmo_kit import usage as shape
from saint_elmo_kit.chat_files import Disk

DAYS = 30
#: How long an answer waits for the count: the page asks every app at once and gives each ten seconds.
WAIT_S = 7.0


def day_of(stamp) -> date | None:
    """The user's day an app's own time falls on (ISO text)."""
    try:
        return datetime.fromisoformat(stamp).astimezone().date()
    except (TypeError, ValueError, OverflowError, OSError):
        return None


class UsageDays:
    """``walk()``: every chat's file with when it was written (``chat_files.listing``). ``read(path)``: each answer's day, its
    model and its counts, named as ``usage.tokens`` has them, and ``cost``. ``how``: what the app's counts hold
    (``cache_in_input``, ``reasoning_in_output``)."""

    def __init__(self, walk: Callable[[], Iterable[tuple[int, str]]],
                 read: Callable[[Path], Iterable[tuple[date | None, str, dict]]], **how) -> None:
        self.walk, self.read, self.how = walk, read, how
        self.disk = Disk()
        self.files: dict[str, tuple[tuple, dict]] = {}
        self.counting: asyncio.Task | None = None

    async def reports(self) -> list[tuple[str, dict]]:
        """The reports, by id. ``TimeoutError``: still counting."""
        if self.counting is None or self.counting.done():
            self.counting = asyncio.ensure_future(self.disk.run("usage", self.count))
        return await asyncio.wait_for(asyncio.shield(self.counting), WAIT_S)

    def _file(self, path: str) -> dict:
        about = os.stat(path)
        mark = (about.st_ino, about.st_mtime_ns, about.st_size)
        if (known := self.files.get(path)) is None or known[0] != mark:
            found: dict = {}
            for day, model, counts in self.read(Path(path)):
                if day is not None:
                    _add(found.setdefault((day, model), {}), counts)
            known = self.files[path] = mark, found
        return known[1]

    def count(self) -> list[tuple[str, dict]]:
        today = date.today()
        first = today - timedelta(days=DAYS - 1)
        since = datetime.combine(first, datetime.min.time()).timestamp() * 1e9
        days: dict[date, dict] = {}
        models: dict[str, dict] = {}
        chats, seen = 0, set()
        for when, path in self.walk():
            if when < since:
                continue
            seen.add(path)
            try:
                found = self._file(path)
            except (OSError, ValueError, RecursionError):
                continue
            rows = [(day, model, counts) for (day, model), counts in found.items() if first <= day <= today]
            chats += bool(rows)
            for day, model, counts in rows:
                _add(days.setdefault(day, {}), counts)
                _add(models.setdefault(model, {}), counts)
        self.files = {path: known for path, known in self.files.items() if path in seen}
        if not days:
            return []
        whole: dict = {}
        for counts in models.values():
            _add(whole, counts)
        activity = [{"date": day.isoformat(), "count": self._tokens(days.get(day, {}))}
                    for day in (first + timedelta(days=n) for n in range(DAYS))]
        out = [("overview", shape.report("Overview", [*self._metrics(whole), *shape.metrics(sessions=chats, activeDays=len(days))],
                                         activity=activity, activityUnit="tokens", startDate=first.isoformat(), endDate=today.isoformat()))]
        out.extend((f"model:{model}", shape.report(model, self._metrics(counts), category="Models", machineTitle=True))
                   for model, counts in sorted(models.items(), key=lambda one: -self._tokens(one[1])))
        return [(ident, found) for ident, found in out if found]

    def _metrics(self, counts):
        named = dict(counts)
        # A price of 0 is a model the app knows no price for.
        cost = named.pop("cost", None) or None
        return [*shape.tokens(**named, **self.how), *shape.metrics(cost=cost)]

    def _tokens(self, counts) -> int:
        return next((metric["value"] for metric in self._metrics(counts) if metric["id"] == "tokens"), 0)


def _add(into: dict, counts: dict) -> None:
    for name, value in counts.items():
        if shape.number(value) is not None:
            into[name] = into.get(name, 0) + value


__all__ = ["DAYS", "UsageDays", "day_of"]
