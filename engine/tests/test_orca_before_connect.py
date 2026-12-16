"""Orca waits for the person: on a new install it is only listed, and neither its server nor the live connection starts
until they connect it (fire_engine/orca_home.py, earlier_install.py, orca_live.follow). An install an earlier version
set up keeps it, with no press. No real Orca: a scratch app folder, the recorded-frame sidecar, a stand-in server."""

from __future__ import annotations

import asyncio
import json
import os
import signal
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from fire_engine import orca_live
from fire_engine.orca_home import OrcaHome
from fire_engine.orca_keeper import OrcaKeeper
from fire_engine.orca_rpc import OrcaUnavailable

HERE = Path(__file__).resolve().parent


@pytest.fixture
def fire(tmp_path, monkeypatch):
    """A new Fire's data folder on a machine that has Orca, as the app's engine sees it."""
    root = tmp_path / "Fire"
    (root / "state").mkdir(parents=True)
    (tmp_path / "Orca.app").mkdir()
    for name, value in (("FIRE_DIR", root), ("FIRE_STATE", root / "state"), ("FIRE_MODELS", root / "models"),
                        ("FIRE_ORCA_RUNTIME", tmp_path / "orca-runtime.json"), ("FIRE_ORCA_APPS", tmp_path / "Orca.app")):
        monkeypatch.setenv(name, str(value))
    monkeypatch.delenv("FIRE_ORCA_CONNECTED", raising=False)
    return root


def home(root: Path) -> OrcaHome:
    return OrcaHome(root / "state")


def test_a_new_install_lists_orca_to_connect_and_connects_it_on_the_press(fire):
    orca = home(fire)
    assert orca.on is False
    row = orca.entry()
    assert (row["state"], row["action"]) == ("available", "connect"), "found, offered, not connected"
    (fire / "window-tools.json").write_text("{}")  # what this run leaves is no earlier install, after a restart either
    assert home(fire).on is False and home(fire).entry()["action"] == "connect"
    orca.switch(True)
    assert orca.on and home(fire).on
    orca.switch(False)
    assert home(fire).on is False and home(fire).entry()["action"] == "reconnect"


def trace(root: Path, name: str) -> Path:
    path = {"setup": root / "state" / "first_run.json", "settings": root / "window-tools.json",
            "app": root / "homes" / "codex.json", "pairing": root / "orca-pairing" / "serve.out",
            "voice": root / "models" / "voice-boxes" / "first-launch.json"}[name]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{}")
    return path


@pytest.mark.parametrize("name", ["setup", "settings", "app", "pairing", "voice"])
def test_an_install_set_up_before_keeps_orca_connected(fire, name):
    kept = trace(fire, name)
    orca = home(fire)
    assert orca.on is True and orca.entry()["action"] != "connect"
    kept.unlink()
    assert home(fire).on is True, "decided once, then its own word"


def test_an_earlier_disconnect_stays_and_an_earlier_install_without_orca_waits(fire, tmp_path):
    trace(fire, "setup")
    (fire / "state" / "orca.json").write_text('{"connected": false}')
    assert home(fire).on is False and home(fire).entry()["action"] == "reconnect"
    (fire / "state" / "orca.json").unlink()
    (tmp_path / "Orca.app").rmdir()
    assert home(fire).on is False and home(fire).entry() is None
    (tmp_path / "Orca.app").mkdir()  # installed later: offered, as on a new install
    assert home(fire).entry()["action"] == "connect"


class Keeper:
    """Stands in for the keeper: what it was asked, in order."""

    def __init__(self) -> None:
        self.asked, self.state, self.held_until = [], "idle", 0.0
        self.started_at = None
        self.lock = asyncio.Lock()
        self.runtime_json = Path("/nonexistent/orca-runtime.json")

    def default_profile(self) -> bool:
        return False

    def connected(self) -> None:
        pass

    async def keep(self, *, again=False) -> str:
        self.asked.append("keep")
        return "serving"

    async def release(self) -> bool:
        self.asked.append("release")
        return True


async def until(check, timeout: float = 10.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while not check():
        assert asyncio.get_running_loop().time() < deadline, "timed out"
        await asyncio.sleep(0.02)


def test_the_server_and_the_live_connection_run_only_while_orca_is_connected(fire, tmp_path, monkeypatch):
    offer = fire / "orca-pairing" / "serve.out"
    monkeypatch.setenv(orca_live.ENV, str(offer))
    keeper, real = Keeper(), orca_live.OrcaLive
    command = [sys.executable, str(HERE / "fake_apps" / "orca_live_standin.py"),
               str(HERE / "fixtures" / "orca-live-frames.jsonl"), str(tmp_path / "ops.log"), "hold"]
    monkeypatch.setattr(orca_live, "OrcaLive", lambda offer, **_: real(offer, command=command, keeper=keeper))

    async def run():
        orca = home(fire)
        module = orca_live.Module()
        app = SimpleNamespace(state=SimpleNamespace(orca_home=orca))
        module.start(app)
        try:
            live = orca_live.hub()
            orca.on_change(getattr(orca_live, "follow", lambda on: None))
            await asyncio.sleep(0.4)
            assert live is not None and live.proc is None and live.task is None and keeper.asked == []
            assert live.revive(again=True) is None, "nothing starts the server meanwhile"
            for _ in range(2):  # connected, disconnected, and again
                keeper.asked.clear()
                orca.switch(True)
                await until(lambda: live.connected)
                assert "keep" in keeper.asked and "release" not in keeper.asked
                sidecar = live.proc.pid
                orca.switch(False)
                await until(lambda: "release" in keeper.asked and live.turning.done())
                assert live.proc is None and live.task is None and not live.connected
                with pytest.raises(ProcessLookupError):
                    os.kill(sidecar, 0)
            orca.switch(True)
            orca.switch(False)
            orca.switch(True)  # quick presses: the last one counts
            await until(lambda: live.connected and live.turning.done())
        finally:
            await module.close()
        assert orca_live.hub() is None

    asyncio.run(run())


@pytest.mark.skipif(os.name == "nt", reason="Fire keeps Orca's server on a Mac only")
def test_only_a_server_proven_fires_own_is_stopped_on_disconnect(tmp_path, monkeypatch):
    keeper = OrcaKeeper(tmp_path / "serve.out", runtime_json=tmp_path / "orca-runtime.json")
    pid = int(subprocess.run(["/bin/sh", "-c", "sleep 300 >/dev/null 2>&1 & echo $!"], capture_output=True, text=True).stdout)

    async def own():
        return pid

    async def other():
        raise OrcaUnavailable("not Fire's")

    try:
        monkeypatch.setattr(keeper, "_restart_pid", other)
        assert asyncio.run(keeper.release()) is False
        os.kill(pid, 0)
        monkeypatch.setattr(keeper, "_restart_pid", own)
        assert asyncio.run(keeper.release()) is True
        with pytest.raises(ProcessLookupError):
            os.kill(pid, 0)
    finally:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
