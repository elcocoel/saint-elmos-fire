"""Fire's browser for the agents Orca runs: one entry in Orca's own list of tool servers.

Orca starts its agents itself, so Fire can't hand them a server as it does to the chats it starts. Orca has a list of
servers for all of them, with calls of its own to add and take out one (``mcpServers``): Fire adds its browser while Orca is
connected and takes out that one entry, by the id Orca gave it, once it is disconnected. No other entry is read for more
than its name, none is changed, and one the user took out in Orca stays out until they connect Orca again.

Off unless ``FIRE_BROWSER_IN_ORCA`` is on: it is a change in another app, which the user says yes to first.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
from pathlib import Path

from fire_engine import browser_mcp, desktop_platform, orca_live, window_mcp
from fire_engine.orca_rpc import OrcaUnavailable

logger = logging.getLogger(__name__)

SWITCH = "FIRE_BROWSER_IN_ORCA"
LEDGER = "browser-in-orca.json"
#: How often the connection is looked at (a word Fire holds itself). Orca is asked only when it changed.
LOOK_S = 3.0


def launcher(root: Path, address: str) -> Path:
    """What Orca starts: a program in the data folder that stays where it is when Fire updates (as the window's own,
    fire_engine/window_tools.py, whose copy of the relay beside it this uses)."""
    folder = Path(root) / "bin"
    folder.mkdir(parents=True, exist_ok=True)
    beside = Path(browser_mcp.__file__)
    for source in (Path(window_mcp.__file__), beside, beside.with_name("browser_tools.json")):
        kept = folder / (source.name + ".tmp")
        kept.write_bytes(source.read_bytes())
        desktop_platform.replace(kept, folder / source.name)
    target = folder / desktop_platform.launcher_name("fire-browser-mcp")
    target.write_bytes(desktop_platform.launcher_script(
        [(window_mcp.URL_ENV, address), (window_mcp.DIR_ENV, root), (browser_mcp.ORCA_ENV, "1")],
        desktop_platform.python_argv(folder / beside.name),
        "Fire's browser as MCP tools (Fire writes this file each time it starts).", root=root, at=target).encode("utf-8"))
    desktop_platform.make_executable(target)
    return target


def orca_chat_of(asked: str) -> str | None:
    """The chat of Orca's an agent calls from: its id, or the one whose Codex thread this is, as Orca's live status says."""
    if not asked.startswith(window_mcp.THREAD):
        return asked
    live = orca_live.hub()
    thread = asked.removeprefix(window_mcp.THREAD)
    return next((chat for chat, status in (live.state.status if live else {}).items()
                 if (status.get("providerSession") or {}).get("id") == thread), None)


class NotOffered(RuntimeError):
    """This Orca has no such list, or says no: asked again when it is connected anew."""


class OrcaEntry:
    """``rpc`` is Orca's own line, past the switch that keeps Fire quiet: taking the entry out comes after it is off."""

    def __init__(self, root: Path, address: str, orca_home, rpc) -> None:
        self.root, self.address, self.orca_home, self.rpc = Path(root), address, orca_home, rpc
        self.ledger = self.root / LEDGER
        self.wake = asyncio.Event()

    def _held(self) -> dict:
        try:
            held = json.loads(self.ledger.read_text(encoding="utf-8"))
            return held if isinstance(held, dict) else {}
        except (OSError, ValueError):
            return {}

    async def _ask(self, method: str, params: dict | None = None) -> dict:
        answer = await self.rpc.call(method, params)
        if answer.get("ok") is not True:
            raise NotOffered(f"Orca refused {method}: {(answer.get('error') or {}).get('code')}")
        return answer.get("result") or {}

    async def settle(self) -> None:
        """The entry as it should be now. Orca closed or on its way back: nothing, until it answers."""
        status, held = self.orca_home.status(), self._held()
        wanted = (os.environ.get(SWITCH) or "").strip().lower() in ("1", "on", "yes")
        if status == "open" and wanted:
            await self._put(held)
        elif held and (status == "off" or (status == "open" and not wanted)):
            await self._take(held)

    async def _put(self, held: dict) -> None:
        rows = (await self._ask("mcpServers.list")).get("servers") or []
        if held:
            if not held.get("out") and not any(row.get("id") == held.get("id") for row in rows):
                self._keep({"out": True})  # the user took it out in Orca: theirs to decide
            return
        if any(row.get("name") == browser_mcp.NAME for row in rows):
            return  # one of that name that isn't ours
        command = str(await asyncio.to_thread(launcher, self.root, self.address))
        made = await self._ask("mcpServers.add", {"config": {"name": browser_mcp.NAME, "command": command, "args": [], "env": []}})
        self._keep({"id": made["server"]["id"]})
        logger.info("browser: Orca's agents have it")

    async def _take(self, held: dict) -> None:
        if held.get("id") and any(row.get("id") == held["id"] for row in (await self._ask("mcpServers.list")).get("servers") or []):
            await self._ask("mcpServers.remove", {"id": held["id"]})
        self.ledger.unlink(missing_ok=True)
        logger.info("browser: taken out of Orca's list")

    def _keep(self, what: dict) -> None:
        self.ledger.write_text(json.dumps(what), encoding="utf-8")

    async def run(self) -> None:
        if (os.environ.get(SWITCH) or "") and self._held().get("id"):
            await asyncio.to_thread(launcher, self.root, self.address)  # this engine's Python and door
        seen = None
        while True:
            now = self.orca_home.status()
            if now != seen:
                try:
                    await self.settle()
                    seen = now
                except NotOffered as exc:
                    logger.info("browser: %s", exc)
                    seen = now
                except OrcaUnavailable as exc:
                    if seen != "refused":
                        logger.info("browser: Orca's list: %s", exc)
                    seen = "refused"  # again at the next look
                except Exception:  # noqa: BLE001 - one bad look never ends the next
                    logger.exception("browser: Orca's list")
                    seen = now
            try:
                await asyncio.wait_for(self.wake.wait(), LOOK_S)
            except asyncio.TimeoutError:
                pass
            self.wake.clear()
