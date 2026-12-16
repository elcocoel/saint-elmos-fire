"""A scratch engine (real HOME, FIRE_ORCA_RUNTIME set) never opens the real Orca's runtime file.

The trap (headless-Orca batch 1): the Orca client's default path followed HOME and only the home probe read
FIRE_ORCA_RUNTIME, so a scratch engine started with the real HOME would have talked to the real Orca.
"""

from __future__ import annotations

import asyncio
import builtins
import json
import os
from pathlib import Path

import pytest

from fire_engine import orca_rpc
from fire_engine.orca_chat import OrcaChat
from fire_engine.orca_home import OrcaHome
from fire_engine.orca_rpc import OrcaRpc, OrcaUnavailable, runtime_json_path

REAL = orca_rpc.DEFAULT_RUNTIME_JSON  # under the real HOME


@pytest.fixture
def touched(monkeypatch, tmp_path):
    """Every way Python opens, reads, or stats a path, recorded when it is the real runtime file."""
    seen: list[str] = []

    real = os.path.realpath(REAL)
    busy = []

    def is_real(p) -> bool:
        if busy:  # resolving a path stats it: don't count (or recurse into) our own check
            return False
        busy.append(1)
        try:
            return os.path.realpath(os.path.expanduser(os.fspath(p))) == real
        except Exception:
            return False
        finally:
            busy.pop()

    def wrap_path(name):
        orig = getattr(Path, name)

        def inner(self, *a, **k):
            if is_real(self):
                seen.append(f"Path.{name}")
            return orig(self, *a, **k)
        monkeypatch.setattr(Path, name, inner)

    real_stat = os.stat

    def spy_stat(path, *a, **k):
        if isinstance(path, (str, Path)) and is_real(path):
            seen.append("os.stat")
        return real_stat(path, *a, **k)
    monkeypatch.setattr(os, "stat", spy_stat)
    for name in ("read_text", "read_bytes", "exists", "is_file", "open"):
        wrap_path(name)
    real_open = builtins.open

    def spy_open(file, *a, **k):
        if isinstance(file, (str, Path)) and is_real(file):
            seen.append("open")
        return real_open(file, *a, **k)
    monkeypatch.setattr(builtins, "open", spy_open)
    monkeypatch.setenv("FIRE_ORCA_RUNTIME", str(tmp_path / "scratch" / "orca-runtime.json"))
    monkeypatch.setenv("FIRE_ORCA_APPS", "")
    return seen


def test_every_default_client_follows_the_env_not_home(touched, tmp_path):
    scratch = tmp_path / "scratch" / "orca-runtime.json"
    assert runtime_json_path() == scratch
    assert OrcaRpc().runtime_json == scratch
    assert OrcaChat().rpc.runtime_json == scratch
    assert OrcaHome(None).runtime_json == scratch
    assert OrcaRpc(None).runtime_json == scratch


def test_calls_read_only_the_scratch_file(touched, tmp_path):
    scratch = tmp_path / "scratch" / "orca-runtime.json"
    # Scratch Orca not running: the call fails on the scratch path, never falling back to the real one.
    with pytest.raises(OrcaUnavailable):
        asyncio.run(OrcaRpc().call("session.tabs.listAll"))
    with pytest.raises(OrcaUnavailable):
        asyncio.run(OrcaChat().rpc.call("worktree.list"))
    # And with a (broken) scratch file present: it is the one that is read.
    scratch.parent.mkdir()
    scratch.write_text(json.dumps({"authToken": "t", "transports": []}))
    with pytest.raises(OrcaUnavailable, match="no unix transport"):
        asyncio.run(OrcaRpc().call("session.tabs.listAll"))
    home = OrcaHome(None)
    assert home.runtime_json.exists()
    assert touched == [], f"the real runtime file was touched: {touched}"


def test_without_the_env_the_default_is_still_home(monkeypatch):
    monkeypatch.delenv("FIRE_ORCA_RUNTIME", raising=False)
    assert runtime_json_path() == REAL
    assert OrcaRpc().runtime_json == REAL
