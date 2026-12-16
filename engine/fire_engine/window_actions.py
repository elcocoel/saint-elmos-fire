"""Owner actions from Fire's Window settings and Mac shell."""
from __future__ import annotations

import asyncio
import os
import secrets
import time

from fastapi import FastAPI, HTTPException, Request

from fire_engine import orca_world, update_routes
from fire_engine.homes import handoff
from fire_engine.worker_process import process_groups
from fire_engine.homes.client import agent_request
from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_rpc import OrcaUnavailable


def owner(request: Request):
    lane = request.app.state.lane
    if agent_request.get() or "authorization" in request.headers or lane.allowed is not None:
        raise HTTPException(403, "Use the owner's Fire window.")
    return lane


# Orca's floating workspace (FLOATING_TERMINAL_WORKTREE_ID): one per host, no repo, folder or worktree row. Its
# terminals start in Orca's floating folder (its floatingTerminalCwd, '~' by default; the host takes no cwd for them).
# settings.get does not serve that setting, so a folder the user picked in Fire (Fire's copy) is entered by the shell.
FLOATING_WORKSPACE = "global-floating-terminal"


async def open_terminal(rpc, path: str) -> str:
    if path and (not os.path.isabs(path) or not os.path.isdir(path)):
        raise HTTPException(409, "Could not enter the terminal directory.")
    token = "Fire-directory-" + secrets.token_hex(16)
    enter = {"startupCommandDelivery": "shell-ready",
             "command": ('cd -- "$FIRE_FLOATING_DIRECTORY" && printf "%s:ok\\n" "$FIRE_FLOATING_READY" '
                         '|| printf "%s:failed\\n" "$FIRE_FLOATING_READY"'),
             "env": {"FIRE_FLOATING_DIRECTORY": path, "FIRE_FLOATING_READY": token}} if path else {}
    opened, _ = await orca_world.call(rpc, "terminal.create", {
        "worktree": "id:" + FLOATING_WORKSPACE, "presentation": "background", **enter,
    }, timeout=15, writes=True)
    terminal = opened.get("terminal") if isinstance(opened, dict) else None
    handle = terminal.get("handle") if isinstance(terminal, dict) else None
    if not isinstance(handle, str) or not handle:
        raise HTTPException(503, "Orca did not identify the floating terminal.")
    ready = False
    try:
        if terminal.get("executionHostId") not in (None, "", "local"):
            raise HTTPException(403, "The floating workspace runs on this machine's Orca.")
        if not path:
            ready = True
            return handle
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            value, _ = await orca_world.call(rpc, "terminal.read", {"terminal": handle, "limit": 24, "screen": True})
            body = value.get("terminal") if isinstance(value, dict) else None
            lines = body.get("tail", []) if isinstance(body, dict) else []
            receipts = {line.strip() for line in lines if isinstance(line, str)}
            if token + ":ok" in receipts:
                ready = True
                return handle
            if token + ":failed" in receipts:
                break
            await asyncio.sleep(.15)
        raise HTTPException(409, "Could not enter the terminal directory.")
    finally:
        if not ready:
            try:
                await orca_world.call(rpc, "terminal.close", {"terminal": handle}, writes=True)
            except orca_world.CallFailed:
                pass


def mount(app: FastAPI) -> None:
    @app.post("/api/window/lifecycle")
    async def lifecycle(request: Request, body: dict):
        homes = update_routes.homes_of(owner(request))
        action = body.get("action")
        if body.get("confirmed") is not True or action not in ("restart", "quit", "quitStopped"):
            raise HTTPException(400, "Confirm the window action.")
        if homes is None:
            return {"ready": True}
        if action != "restart":  # a quit stops Fire's bridges with it; only the next engine's return keeps them
            homes.disarm_handoff()
            return {"ready": True}
        # Without process groups (Windows: the shell's job ends Fire's whole tree) bridges can't outlive a restart.
        if not process_groups() or any(
                home.bridge_running() and not handoff.proven(handoff.read_owner(homes.homes_dir, home.id))
                for home in homes.homes.values()):
            raise HTTPException(409, "Could not keep Fire-owned bridges running.")
        homes.arm_handoff()
        return {"ready": True}

    @app.post("/api/window/stop-session")
    async def stop_session(request: Request, body: dict):
        lane = owner(request)
        session = body.get("sessionId")
        if body.get("confirmed") is not True or not isinstance(session, str) or not session:
            raise HTTPException(400, "Confirm the session stop.")
        try:
            result = await lane.layers.close(session, stop=True, verified=True) if lane.layers is not None else None
            if result is None:
                # A tab close can succeed while this provider call fails. Only this acknowledgment
                # means Orca retired the provider and its session surface.
                stopped, _ = await orca_world.call(orca_world.rpc_for(app), "agentSession.close", {"sessionId": session},
                                                    timeout=15, writes=True)
                if not isinstance(stopped, dict) or stopped.get("ok") is not True:
                    raise OrcaCallError("Orca did not acknowledge the session stop.")
        except (OrcaCallError, OrcaUnavailable, orca_world.CallFailed) as exc:
            raise HTTPException(409, "The app did not confirm the session stop.") from exc
        return {"acknowledged": True}

    @app.post("/api/window/terminal")
    async def terminal(request: Request, body: dict):
        owner(request)
        path = body.get("path")
        if body.get("confirmed") is not True or not isinstance(path, str) or "\0" in path or len(path) > 4096:
            raise HTTPException(400, "Confirm the terminal directory.")
        try:
            handle = await open_terminal(orca_world.rpc_for(app), path)
        except orca_world.CallFailed as exc:
            raise HTTPException(exc.status, str(exc)) from exc
        return {"handle": handle}
