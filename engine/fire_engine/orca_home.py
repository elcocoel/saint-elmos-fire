"""Orca as an app like any other (it works the same as anything
else).

Orca's chats still come over its own runtime RPC (``orca_rpc.py``, ``orca_chat.py``).
What changes: Orca is one of the user's apps now, found if present, with a switch.

- **On this Mac?** Orca.app in /Applications or ~/Applications, or its runtime file. If not, Orca is listed nowhere and
  nothing asks it anything.
- **Open?** The paired status stream says when Orca is up or reconnecting (``orca_connection.py``). Without a paired
  stream, one shared read checks the Unix runtime, backing off from ``PROBE_S`` to ``PROBE_BACKOFF_MAX_S`` while it is
  closed. An installed app stays on the rail while its runtime is away, and its chats come back once it answers.
- **The person's yes.** On a new install Orca found here is only listed, to connect: nothing is asked of it, and
  neither its server nor the live connection starts, until the person connects it. An install an earlier version set up
  stays connected (``earlier_install.py``).
- **The user's switch.** Disconnect (the rail's right-click, ``apps.disconnect`` by voice) turns it off. Connect on the
  "+" card turns it on again. Kept in ``<state>/orca.json``. Its bridge comes with Fire, so there's no entry, no
  paste and no check.

While Orca is off, not on this Mac, closed or reconnecting, every Orca call raises ``OrcaOff`` (an ``OrcaUnavailable``) at the
engine's one ``OrcaRpc`` (``GatedRpc``). So the ~20 Orca-direct modules, which already answer "Orca unavailable" in
words, obey it without an edit of their own. The two reads every page makes on load, the chat list and the tree, answer
empty instead (``GatedOrcaChat``), so a Mac without Orca starts with no error.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from pathlib import Path
from typing import Callable

from fire_engine import desktop_platform as desktop, orca_connection, orca_live
from fire_engine.home_sections import ORCA_SECTIONS, live_sections
from fire_engine.orca_rpc import RUNTIME_ENV as _RUNTIME_ENV, OrcaRpc, OrcaUnavailable, runtime_json_path

logger = logging.getLogger(__name__)

#: Orca's row on the rail when it's connected (the same row the homes listing always had).
ROW = {"id": "orca", "name": "Orca", "agent": "orca", "state": "connected", "reason": "", "builtIn": True}
APP_PATHS = (Path("/Applications/Orca.app"), Path.home() / "Applications/Orca.app")
APPS_ENV = "FIRE_ORCA_APPS"        # tests: ":"-separated Orca.app paths ("" means none)
RUNTIME_ENV = _RUNTIME_ENV  # a scratch Orca's runtime file
STATE_FILE = "orca.json"
PROBE_S = 30.0
PROBE_BACKOFF_MAX_S = 300.0
PROBE_TIMEOUT_S = 5.0

OFF = "Orca is disconnected from Fire. Connect it again from the + on the rail."
NOT_OPEN = "Orca isn't open. Open it and its chats come back here."
RECONNECTING = "Reconnecting to Orca…"
ABSENT = "Orca isn't on this computer. Install it and its chats come back here."
#: While Fire keeps Orca's headless server (fire_engine/orca_keeper.py), its row says what Fire is doing instead.
STARTING = "Starting Orca…"
OPENING = "Opening Orca…"
#: The panel's line while there are no chats to show yet (companion_projection.py says the same of every other app).
STARTING_PANEL = "Starting Orca. Your chats come after that."
NOT_STARTED = "Orca didn’t start. Press Try again, or open Orca."
SILENT = "Orca didn’t answer. Open Orca and its chats come back here."
NEVER = "Orca isn’t connected to Fire yet. Connect it from the + on the rail."
FOUND = "Bring your chats here."
AVAILABLE = "Disconnected. Connect it again from the + on the rail."
#: The states in which Orca's reads answer empty and its writes are refused.
QUIET = ("off", "absent", "closed", "reconnecting")


class OrcaOff(OrcaUnavailable):
    """Orca is switched off, not on this computer, or closed: nothing was sent to it."""


class OrcaReconnecting(OrcaOff):
    """The paired status stream is reconnecting: a pause the shared connection indicator covers."""


class OrcaHome:
    """Is Orca on this computer, is it open, and has the user switched it off? One per engine, shared by every door."""

    def __init__(self, state_root: Path | str | None, *, stand_in: bool = False, runtime_json: Path | None = None,
                 apps: tuple[Path, ...] | None = None, env: dict | None = None) -> None:
        env = self._env = os.environ if env is None else env
        self.runtime_json = Path(runtime_json) if runtime_json else runtime_json_path(env)
        self.discover = apps is None and APPS_ENV not in env
        if apps is None:
            raw = env.get(APPS_ENV)
            apps = APP_PATHS if raw is None else tuple(Path(p) for p in raw.split(os.pathsep) if p)
        self.apps = tuple(apps)
        #: An Orca handed to the engine (tests' fakes): on this Mac and open, as far as the switch can tell.
        self.stand_in = stand_in
        self.path = Path(state_root) / STATE_FILE if state_root is not None else None
        self._present = True if stand_in else self._is_present()
        self.chosen = True  # False: the person has neither connected nor disconnected Orca yet
        self.on = self._read()
        self._open = stand_in
        self._refresh_lock = asyncio.Lock()
        self._next_probe = 0.0
        self._probe_delay = PROBE_S
        self._listeners: list[Callable[[bool], None]] = []
        self.health_listeners: set[Callable[[], None]] = set()

    def __repr__(self) -> str:
        return f"OrcaHome(status={self.status()!r})"

    # ── the user's switch ───────────────────────────────────────────────────

    def _read(self) -> bool:
        if self.path is None:
            return True
        try:
            data = json.loads(self.path.read_text())
        except FileNotFoundError:
            return True if self.stand_in else self._settle()
        except Exception:
            logger.warning("orca: %s is unreadable; Orca stays connected", self.path)
            return True
        data = data if isinstance(data, dict) else {}
        self.chosen = data.get("chosen") is not False
        return data.get("connected") is not False

    def _settle(self) -> bool:
        """No word kept: a new install's Orca waits for the person; an earlier one's stays connected."""
        from fire_engine import earlier_install, preview_mode

        on = earlier_install.orca_connected(self.path.parent, orca_here=lambda: self._present, env=self._env,
                                            keep=not preview_mode.on())
        self.chosen = on
        return on

    def switch(self, on: bool) -> None:
        """Connect (True) or disconnect (False) Orca, kept across restarts. Listeners hear every change."""
        on = bool(on)
        if self.path is not None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"connected": on}))
            os.replace(tmp, self.path)
        changed = on != self.on
        self.on, self.chosen = on, True
        if changed:
            self._next_probe = 0.0
            self._probe_delay = PROBE_S
        logger.info("orca: %s Fire", "connected to" if on else "disconnected from")
        if changed:
            for listener in list(self._listeners):
                try:
                    listener(on)
                except Exception:
                    logger.exception("orca: a listener failed")

    def on_change(self, listener: Callable[[bool], None]) -> None:
        self._listeners.append(listener)

    # ── on this Mac, open ───────────────────────────────────────────────────

    def _is_present(self) -> bool:
        return self.runtime_json.exists() or any(p.exists() for p in self.apps) or (self.discover and bool(desktop.registered_app("orca")))

    def paired(self):
        """The live hub, while its paired status stream reports Orca's health; else None."""
        if self.stand_in:
            return None
        live = orca_live.hub()
        return live if orca_connection.available(live) else None

    async def refresh(self, *, force: bool = False) -> None:
        """Read once for every door where the paired status stream is unavailable: is Orca on this Mac, and does its
        socket take a connection? A closed runtime is read again after a delay that doubles up to PROBE_BACKOFF_MAX_S."""
        if self.stand_in or (not force and (self.paired() or time.monotonic() < self._next_probe)):
            return
        async with self._refresh_lock:
            if self.paired():
                # Once paired, losing the runtime file is a disconnect edge, even on a headless install.
                self._present = self._present or await asyncio.to_thread(self._is_present)
                return
            if time.monotonic() < self._next_probe and not force:
                return  # another caller read it while this one waited
            before = self.status()
            self._present = await asyncio.to_thread(self._is_present)
            self._open = await self._probe() if self.on and self._present else False
            self._next_probe = time.monotonic() + self._probe_delay
            self._probe_delay = PROBE_S if self._open else min(PROBE_BACKOFF_MAX_S, 2 * self._probe_delay)
            if before != self.status():
                for listener in self.health_listeners:
                    listener()

    async def follow_unpaired(self) -> None:
        """Only old or unpaired runtimes need a health read. All doors use this one schedule."""
        if self.stand_in:
            return
        while True:
            if self.paired() is None:
                await self.refresh()
            await asyncio.sleep(max(PROBE_S, self._next_probe - time.monotonic()))

    async def _probe(self) -> bool:
        try:
            frame = await OrcaRpc(self.runtime_json).call("session.tabs.listAll", timeout_s=PROBE_TIMEOUT_S)
            return (isinstance(frame, dict) and frame.get("ok") is True and isinstance(frame.get("result"), dict)
                    and frame["result"].get("ok") is not False)
        except OrcaUnavailable:
            return False

    def status(self) -> str:
        """``absent`` (not on this Mac), ``off`` (the user disconnected it), ``reconnecting`` (paired, between verified
        status answers), ``closed`` (unpaired, installed, not open, as last looked), else ``open``. Presence and the
        user's switch come before runtime health."""
        live = self.paired()
        if not self._present:
            return "absent"
        if not self.on:
            return "off"
        if live is not None:
            return "open" if orca_connection.connected(live) else "reconnecting"
        if not self._open:
            return "closed"
        return "open"

    def settling(self) -> bool:
        """``closed`` isn't an answer yet: Orca hasn't been looked at, or Fire is about to start its server, or that
        server just started and its first answer is on its way (orca_live, orca_keeper)."""
        if self.stand_in or self.paired():
            return False
        if not self._next_probe:
            return True
        live = orca_live.hub()
        return live is not None and live.starting_server()

    def quiet(self) -> bool:
        return self.status() in QUIET

    def refusal(self) -> str:
        if self.status() == "closed" and (kept := _kept()):
            return {"starting": STARTING, "opening": OPENING}.get(kept, NOT_STARTED)
        return {"off": OFF if self.chosen else NEVER, "absent": ABSENT, "closed": NOT_OPEN, "reconnecting": RECONNECTING}.get(self.status(), "")

    def entry(self) -> dict | None:
        """Orca's row in ``/api/homes``: connected; reconnecting (its chats stay while the paired stream comes back);
        not connected (installed, not open); available (never connected, or the user disconnected it, so the "+" card
        offers it); or None,
        when Orca isn't on this Mac."""
        status = self.status()
        if status == "absent":
            return None
        if status == "off" and not self.chosen:
            return {**ROW, "state": "available", "reason": FOUND, "action": "connect"}
        if status == "off":
            return {**ROW, "state": "available", "reason": AVAILABLE, "action": "reconnect"}
        if status == "reconnecting":
            kept = _kept()
            if not kept or kept == "starting":
                return {**ROW, "state": "reconnecting", "reason": RECONNECTING, **live_sections(ORCA_SECTIONS)}
            status = "closed"  # Fire's start of Orca's server failed: the row offers it again, as when closed
        if status == "closed" and (kept := _kept()):
            if kept in ("starting", "opening"):
                return {**ROW, "state": "starting", "reason": STARTING if kept == "starting" else OPENING}
            return {**ROW, "state": "not connected", "reason": NOT_STARTED,
                    "action": "start-orca", "secondaryAction": "open-orca"}
        if status == "closed":
            return {**ROW, "state": "not connected", "reason": NOT_OPEN, "action": "open-orca"}
        return {**ROW, **live_sections(ORCA_SECTIONS)}


def _kept() -> str | None:
    """``starting``, ``opening`` or ``failed`` while Fire keeps Orca's headless server and it isn't up, else None."""
    from fire_engine import orca_live

    live = orca_live.hub()
    keeper = live.keeper if live is not None else None
    if keeper is None or keeper.state == "idle":
        return None
    return keeper.state


class GatedRpc:
    """The engine's one OrcaRpc, behind Orca's switch: while Orca is quiet a call raises OrcaOff and reaches nothing."""

    def __init__(self, rpc, home: OrcaHome) -> None:
        self.rpc = rpc
        self.home = home

    def __repr__(self) -> str:
        return f"GatedRpc({self.rpc!r})"

    def __getattr__(self, name):
        return getattr(self.rpc, name)

    async def call(self, method: str, params: dict | None = None, *, timeout_s: float = 8.0, **envelope) -> dict:
        if self.home.on:
            await self.home.refresh()
        status = self.home.status()
        if status == "reconnecting":
            raise OrcaReconnecting(RECONNECTING)
        if status in QUIET:
            raise OrcaOff(self.home.refusal())
        return await self.rpc.call(method, params, timeout_s=timeout_s, **envelope)


class GatedOrcaChat:
    """The lane's Orca side, behind the switch: everything is Orca's own (``rpc`` is gated), but the chat list and the tree
    answer empty while Orca is quiet, so a page's first reads never error on a Mac without Orca."""

    def __init__(self, inner, home: OrcaHome) -> None:
        self._inner = inner
        self.home = home

    def __getattr__(self, name):
        return getattr(self._inner, name)

    async def _quiet(self) -> bool:
        if self.home.on:
            await self.home.refresh()
        return self.home.quiet()

    async def list_chats(self):
        if await self._quiet():
            return []
        try:
            return await self._inner.list_chats()
        except OrcaOff:
            return []

    async def list_tree(self, **kwargs) -> dict:
        """Orca's tree, or, while Orca is quiet, an empty answer that says why (``homeState``): a page keeps its last
        tree through ``reconnecting`` and ``closed``, and lets it go for ``off`` and ``absent``."""
        if not await self._quiet():
            try:
                tree = await self._inner.list_tree(**kwargs)
                if not self.home.quiet():
                    return tree
            except OrcaUnavailable:
                if not self.home.quiet():
                    raise
        return {"capturedAt": int(time.time() * 1000), "selected": kwargs.get("selected"), "projects": [],
                "connected": False, "homeState": self.home.status(),
                "reason": STARTING_PANEL if (why := self.home.refusal()) == STARTING else why}


__all__ = ["GatedOrcaChat", "GatedRpc", "OrcaHome", "OrcaOff", "OrcaReconnecting", "ROW"]
