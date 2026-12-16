"""Orca's verified connection, read from the frames the live hub publishes.

The paired status stream counts as connected once a status snapshot arrives. A closed or failed status stream (the
sidecar stopping publishes a failed one) or a new runtime makes it reconnecting until the next snapshot. ``orca_live``
keeps a looser ``connected`` flag for its own log and its keeper; Orca's health, its row on the rail and the shared
tree read this one. Pages derive the same edge from the same frames (``packages/orca-client/src/orca-live.ts``).

The paired stream speaks for Orca's health while the hub's sidecar runs and the stream has answered: connected, or
down for less than ``RECONNECT_S`` (the sidecar retries Orca's streams by itself through a runtime gap). Before its
first answer, after a longer gap, or with no sidecar (live off, no offer to pair with, Orca's client files changed),
``OrcaHome`` reads the Unix runtime on one backed-off schedule instead, so a slow or lost stream never stops Fire from
reaching an Orca that answers.
"""

from __future__ import annotations

import asyncio
import time
import weakref

from fire_engine import orca_live

#: How long after a verified connection drops the paired stream still speaks for Orca: a reconnect, not an absence.
RECONNECT_S = 30.0


class _Link:
    def __init__(self, live: orca_live.OrcaLive) -> None:
        self.connected = bool(live.connected) and live.state.streams.get("status") == "open"
        self.down_since: float | None = None  # when a verified connection last dropped
        #: Set by the first verified answer, so a caller waiting on engine startup can read it.
        self.answered = asyncio.Event()
        if self.connected:
            self.answered.set()
        self.listeners: set = set()

    def set(self, connected: bool) -> None:
        if connected:
            self.answered.set()
        if connected == self.connected:
            return
        self.connected = connected
        self.down_since = None if connected else time.monotonic()
        for listener in list(self.listeners):
            listener(connected)


_links: weakref.WeakKeyDictionary = weakref.WeakKeyDictionary()


def _link(live: orca_live.OrcaLive) -> _Link:
    link = _links.get(live)
    if link is None:
        link = _links[live] = _Link(live)
    return link


def _frame(live: orca_live.OrcaLive, frame: dict) -> None:
    kind = frame.get("type")
    if kind == "stream" and frame.get("key") == "status" and frame.get("state") != "open":
        _link(live).set(False)
    elif kind == "runtime" and frame.get("restarted"):
        _link(live).set(False)
    elif kind == "status" and frame.get("replace"):
        _link(live).set(True)


orca_live.add_hook(_frame)


def available(live: orca_live.OrcaLive | None) -> bool:
    """The hub speaks for Orca's health: its sidecar runs, and its status stream is connected or reconnecting."""
    proc = getattr(live, "proc", None)
    if proc is None or proc.returncode is not None:
        return False
    link = _link(live)
    return link.connected or (link.down_since is not None and time.monotonic() - link.down_since < RECONNECT_S)


def connected(live: orca_live.OrcaLive) -> bool:
    return _link(live).connected


async def first_answer(live: orca_live.OrcaLive, timeout_s: float) -> None:
    """Wait (up to ``timeout_s``) for the first verified status answer of this hub."""
    try:
        await asyncio.wait_for(_link(live).answered.wait(), timeout_s)
    except TimeoutError:
        pass


def on_change(live: orca_live.OrcaLive, listener) -> None:
    _link(live).listeners.add(listener)


__all__ = ["available", "connected", "first_answer", "on_change"]
