"""Shared pieces for the contract tests: a fixture home served on a short unix socket, and a client to it."""

from __future__ import annotations

import asyncio
import contextlib
import os
import shutil
import sys
import tempfile
from pathlib import Path

from fire_engine.homes.client import HomeClient
from saint_elmo_kit import fixture_home, registry

PACKAGE = Path(__file__).resolve().parents[2] / "packages" / "saint-elmo-contract"
TIMEOUT_S = 30


def short_dir() -> Path:
    """A scratch folder short enough for a unix socket path (macOS: 104 bytes)."""
    return Path(tempfile.mkdtemp(prefix="me-", dir=os.environ.get("TMPDIR") or "/tmp"))


@contextlib.asynccontextmanager
async def served(mode: str = "full", *, tcp: bool = False, delta_ms: int = 20, replay_limit: int | None = None):
    base = short_dir()
    folder = base / "check"
    folder.mkdir()
    host, home = fixture_home.build(folder, mode=mode, delta_ms=delta_ms)
    if replay_limit is not None:
        from collections import deque
        host.replay = deque(maxlen=replay_limit)
    url = await (host.serve_tcp(0) if tcp else host.serve_unix(base / "fixture.sock"))
    try:
        yield host, home, url, host._token
    finally:
        await host.close()
        shutil.rmtree(base, ignore_errors=True)


async def client_for(url: str, token: str, **kwargs) -> HomeClient:
    client = HomeClient(url, token, **kwargs)
    await client.connect()
    return client


def run(coro, timeout_s: float = TIMEOUT_S):
    async def bounded():
        return await asyncio.wait_for(coro, timeout_s)
    return asyncio.run(bounded())


def spec_schemas():
    """The contract's own schemas (packages/saint-elmo-contract/tools/spec_check.py), to validate answers."""
    tools = str(PACKAGE / "tools")
    if tools not in sys.path:
        sys.path.insert(0, tools)
    from spec_check import Checker
    return Checker()


CHECK_CHAT = "ahp-chat:/fixture-check"
CHECK_SESSION = "ahp-session:/fixture-check"
HISTORY_CHAT = "ahp-chat:/fixture-history"


def message(text: str, **extra) -> dict:
    return {"text": text, "origin": {"kind": "user"}, **extra}


def turn_started(turn_id: str, text: str, **extra) -> dict:
    return {"type": "chat/turnStarted", "turnId": turn_id, "startedAt": "2026-11-18T10:00:00.000Z",
            "message": message(text, **extra)}


def completed_turns(client: HomeClient, channel: str = CHECK_CHAT) -> list[dict]:
    return (client.states.get(channel) or {}).get("turns") or []


__all__ = ["CHECK_CHAT", "CHECK_SESSION", "HISTORY_CHAT", "client_for", "completed_turns", "message", "registry", "run",
           "served", "short_dir", "spec_schemas", "turn_started"]
