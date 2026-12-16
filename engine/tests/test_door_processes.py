"""The programs a door needs, kept running by the engine (fire_engine/door_processes.py).

- A door file in the data folder names them; the engine starts them in order once the door opens, each when the one
  before it answers, and stops them, newest first, when the door's file goes.
- One that stops is started again after a pause that doubles with each failure in a row, back to the start once it
  answers; one that never starts is said once, as "keeps failing".
- An engine that starts while one still runs from before (kept past a quit, or left by a crash) watches it rather than
  starting a second; ``keep`` leaves it running when the engine quits.
- Each change reaches Fire's notifications as an alert, once.

The programs here are small Python servers on free ports, stopped by the engine under test (or by PID at the end).
"""

from __future__ import annotations

import asyncio
import json
import os
import signal
import socket
import sys
import time
import urllib.request
from pathlib import Path

import pytest

import fire_engine.door_processes as dp
import fire_engine.doors as doors_module
from conftest import THROWAWAY, FakeOrcaChat, FakeResources
from fire_engine.doors import Door, Engine, read_folder
from test_door_folder import _Running, _free_port, _get, _page, _port_free, _until, _write, stacks  # noqa: F401

SERVER = '''
import http.server, os, socketserver, sys, pathlib
port, starts = int(sys.argv[1]), pathlib.Path(sys.argv[2])
with starts.open("a") as f:
    f.write(f"{os.getpid()}\\n")
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.end_headers(); self.wfile.write(str(os.getpid()).encode())
    def log_message(self, *a):
        pass
class Server(http.server.HTTPServer):
    # HTTPServer looks its own address's name up before it listens, and where that lookup is slow these tests give up
    # first; nothing here reads the name
    server_bind = socketserver.TCPServer.server_bind
Server(("127.0.0.1", port), H).serve_forever()
'''

FAILS = '''
import pathlib, sys, time
with pathlib.Path(sys.argv[1]).open("a") as f:
    f.write(f"{time.monotonic()}\\n")
sys.exit(3)
'''


@pytest.fixture
def quick(monkeypatch):
    monkeypatch.setattr(dp, "BACKOFF_S", 0.2)
    monkeypatch.setattr(dp, "BACKOFF_MAX_S", 1.6)
    monkeypatch.setattr(dp, "POLL_S", 0.05)
    monkeypatch.setattr(dp, "CHECK_S", 0.2)
    monkeypatch.setattr(dp, "ALIVE_S", 0.3)


def _server(tmp_path: Path, name: str) -> tuple[dict, int, Path]:
    script = tmp_path / "server.py"
    script.write_text(SERVER)
    port, starts = _free_port(), tmp_path / f"{name}.starts"
    return ({"name": name, "argv": [sys.executable, str(script), str(port), str(starts)],
             "ready": f"http://127.0.0.1:{port}/", "label": f"The {name}"}, port, starts)


def _pids(starts: Path) -> list[int]:
    return [int(x) for x in starts.read_text().split()] if starts.exists() else []


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def _reap(*pids: int) -> None:
    for pid in pids:
        if _alive(pid):
            os.kill(pid, signal.SIGKILL)


async def _until_async(check, seconds: float = 10.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if value := check():
            return value
        await asyncio.sleep(0.05)
    return check()


# ── the door file ───────────────────────────────────────────────────────────


def test_a_door_file_names_its_programs_and_a_wrong_list_skips_the_door(tmp_path):
    folder = tmp_path / "doors"
    page = str(_page(tmp_path, "desk"))
    exe = sys.executable
    _write(folder, "desk", {"port": 9101, "page": page, "title": "Desk", "processes": [
        {"name": "exchange", "argv": [exe, "-m", "x"], "ready": "http://127.0.0.1:9102/", "keep": True},
        {"name": "engine", "argv": [exe, "-m", "y"], "cwd": str(tmp_path), "env": {"A": "1"}}]})
    _write(folder, "relative", {"port": 9103, "page": page, "processes": [{"name": "a", "argv": ["python"]}]})
    _write(folder, "twice", {"port": 9104, "page": page, "processes": [{"name": "a", "argv": [exe]}, {"name": "a", "argv": [exe]}]})
    _write(folder, "far", {"port": 9105, "page": page, "processes": [{"name": "a", "argv": [exe], "ready": "http://example.com/"}]})
    found = read_folder(folder)
    assert set(found) == {"desk"}
    desk = found["desk"]
    assert desk.title == "Desk" and [p.name for p in desk.processes] == ["exchange", "engine"]
    assert desk.processes[0].keep and not desk.processes[1].keep and dict(desk.processes[1].env) == {"A": "1"}
    assert read_folder(folder)["desk"].processes == desk.processes


# ── keeping them running ────────────────────────────────────────────────────


def test_a_program_that_stops_is_started_again_and_a_failing_one_waits_longer_each_time(tmp_path, quick):
    spec, port, starts = _server(tmp_path, "engine")
    failing = tmp_path / "fails.py"
    failing.write_text(FAILS)
    tries = tmp_path / "tries"
    said: list[dict] = []

    async def scenario():
        kept = dp.DoorProcesses("desk", dp.parse([spec]), tmp_path / "run", notify=said.append)
        kept.start()
        try:
            assert await _until_async(lambda: kept.status()["state"] == "ready")
            first = _pids(starts)[0]
            os.kill(first, signal.SIGKILL)                       # it crashes
            assert await _until_async(lambda: len(_pids(starts)) == 2 and kept.status()["state"] == "ready")
            second = _pids(starts)[1]
            assert second != first and _get(f"http://127.0.0.1:{port}/")[1] == str(second)
            row = kept.status()["processes"][0]
            assert row["restarts"] == 1 and row["last_exit"] == -signal.SIGKILL and row["pid"] == second
            assert [(e["what"], e["level"]) for e in said] == [("restarting", "error"), ("back", "info")]
            assert said[0]["text"] == f"The engine stopped (exit {-signal.SIGKILL}); starting it again"
        finally:
            await kept.stop()
        assert not _alive(second) and kept.status()["state"] == "stopped"
        assert not (tmp_path / "run" / "engine.pid").exists()

        said.clear()
        bad = dp.DoorProcesses("desk", dp.parse([{"name": "bad", "argv": [sys.executable, str(failing), str(tries)]}]),
                               tmp_path / "run", notify=said.append)
        bad.start()
        try:
            assert await _until_async(lambda: len(tries.read_text().split()) >= 5 if tries.exists() else False, 15)
        finally:
            await bad.stop()
        times = [float(x) for x in tries.read_text().split()]
        gaps = [b - a for a, b in zip(times, times[1:])]
        assert gaps[0] >= 0.2 and gaps[1] >= 0.4 and gaps[2] >= 0.8, gaps     # the pause doubles: 0.2, 0.4, 0.8
        assert gaps[3] < 1.6 + 1.0, gaps                                       # and stops growing at the cap
        assert [e["what"] for e in said] == ["failing"], said                  # said once, not on every try
        assert "keeps failing to start (exit 3)" in said[0]["text"]

    asyncio.run(scenario())


def test_programs_start_in_order_and_stop_newest_first(tmp_path, quick):
    first, _, first_starts = _server(tmp_path, "exchange")
    second, _, second_starts = _server(tmp_path, "engine")
    order: list[str] = []

    async def scenario():
        kept = dp.DoorProcesses("desk", dp.parse([first, second]), tmp_path / "run")
        kept.start()
        try:
            assert await _until_async(lambda: kept.status()["state"] == "ready")
            a, b = _pids(first_starts)[0], _pids(second_starts)[0]
            assert (tmp_path / "run" / "exchange.log").exists()
        finally:
            real = dp.DoorProcesses._end

            async def end(self, proc):
                order.append(proc.spec.name)
                await real(self, proc)

            dp.DoorProcesses._end = end
            try:
                await kept.stop()
            finally:
                dp.DoorProcesses._end = real
        assert order == ["engine", "exchange"] and not _alive(a) and not _alive(b)

    asyncio.run(scenario())


def test_a_kept_program_outlives_the_engine_and_the_next_engine_watches_it(tmp_path, quick):
    spec, port, starts = _server(tmp_path, "engine")
    spec = {**spec, "keep": True}

    async def scenario():
        kept = dp.DoorProcesses("desk", dp.parse([spec]), tmp_path / "run")
        kept.start()
        assert await _until_async(lambda: kept.status()["state"] == "ready")
        pid = _pids(starts)[0]
        await kept.stop(engine_quitting=True)                  # Fire quits: the program keeps running
        assert _alive(pid) and _get(f"http://127.0.0.1:{port}/")[0] == 200
        again = dp.DoorProcesses("desk", dp.parse([spec]), tmp_path / "run")
        again.start()                                          # the next engine: the same program, watched
        try:
            assert await _until_async(lambda: again.status()["state"] == "ready")
            assert _pids(starts) == [pid] and again.status()["processes"][0]["pid"] == pid
            os.kill(pid, signal.SIGKILL)                       # and kept running: it crashes, it comes back
            os.waitpid(pid, 0)  # reaped, as the system reaps a program whose engine has gone (here, this test started it)
            assert await _until_async(lambda: len(_pids(starts)) == 2 and again.status()["state"] == "ready")
        finally:
            await again.stop()                                 # the door closes: it stops
        assert not any(_alive(p) for p in _pids(starts))

    try:
        asyncio.run(scenario())
    finally:
        _reap(*_pids(starts))


# ── on the running engine ───────────────────────────────────────────────────


def test_the_engine_opens_the_door_starts_its_programs_restarts_one_and_stops_them_with_the_door(
        tmp_path, monkeypatch, stacks, quick):  # noqa: F811
    monkeypatch.setattr(doors_module, "FOLLOW_S", 0.1)
    fire, desk = _free_port(), _free_port()
    folder = tmp_path / "data" / "doors"
    exchange, _, exchange_starts = _server(tmp_path, "exchange")
    engine_spec, _, engine_starts = _server(tmp_path, "engine")
    engine = Engine([Door("fire", "fire", fire, _page(tmp_path, "fire"))], resources=FakeResources(),
                    orca=FakeOrcaChat(), allowed={THROWAWAY}, warm=False, folder=folder)
    try:
        with _Running(engine, fire):
            _write(folder, "desk", {"port": desk, "page": str(_page(tmp_path, "desk")), "title": "Desk",
                                    "processes": [exchange, engine_spec]})
            ready = lambda: json.loads(_get(f"http://127.0.0.1:{desk}/api/door/processes")[1] or "{}")  # noqa: E731
            assert _until(lambda: ready().get("state") == "ready", 15)
            assert [p["name"] for p in ready()["processes"]] == ["exchange", "engine"]
            killed = _pids(engine_starts)[0]
            os.kill(killed, signal.SIGKILL)
            assert _until(lambda: len(_pids(engine_starts)) == 2 and ready().get("state") == "ready", 15)
            assert ready()["restarts"] == 1
            # Fire's notifications: Fire's door feed has the alert, and the page reads its words and voice line
            feed = engine.app("fire").state.notification_feed
            alerts = [e for _, e in feed.recent if e["kind"] == "alert"]
            assert [(a["home"], a["title"], a["level"]) for a in alerts] == [("desk", "Desk", "error"), ("desk", "Desk", "info")]
            assert alerts[0]["message"].startswith("The engine stopped") and alerts[1]["message"] == "The engine is running again"
            # the door's file goes: the door closes and both programs stop
            (folder / "desk.json").unlink()
            assert _until(lambda: _port_free(desk) and "desk" not in engine.door_processes, 15)
            assert not any(_alive(p) for p in _pids(engine_starts) + _pids(exchange_starts))
    finally:
        _reap(*_pids(engine_starts), *_pids(exchange_starts))


def test_a_door_module_says_things_through_fires_notifications(tmp_path, stacks):  # noqa: F811
    fire = _free_port()
    engine = Engine([Door("fire", "fire", fire, _page(tmp_path, "fire"))], resources=FakeResources(),
                    orca=FakeOrcaChat(), allowed={THROWAWAY}, warm=False, folder=None)
    with _Running(engine, fire):
        event = engine.notify("desk", "Stop BTC fired at 98,000", level="error", key="stop:1", title="Desk")
        engine.notify("desk", "Stop BTC fired at 98,000", level="error", key="stop:1", title="Desk")   # said once
        feed = engine.app("fire").state.notification_feed
        assert [e["id"] for _, e in feed.recent] == [event["id"]]
        assert event["kind"] == "alert" and event["message"] == "Stop BTC fired at 98,000"
    from fire_engine.fire_notifications import DEFAULTS

    assert DEFAULTS["alert"] is True  # on unless the user turns notifications off


def test_where_the_system_wont_say_when_a_program_started_it_is_still_taken_over_not_started_twice(
        tmp_path, quick, monkeypatch):
    monkeypatch.setattr(dp, "_identity", lambda pid: None)   # ps refused, as in a sandbox
    spec, port, starts = _server(tmp_path, "engine")
    spec = {**spec, "keep": True}

    async def scenario():
        kept = dp.DoorProcesses("desk", dp.parse([spec]), tmp_path / "run")
        kept.start()
        assert await _until_async(lambda: kept.status()["state"] == "ready")
        await kept.stop(engine_quitting=True)
        again = dp.DoorProcesses("desk", dp.parse([spec]), tmp_path / "run")
        again.start()
        try:
            assert await _until_async(lambda: again.status()["state"] == "ready")
            assert len(_pids(starts)) == 1, "the running one is watched: it leads its own group and answers"
        finally:
            await again.stop()
        pid = _pids(starts)[0]
        # stopped by the second; reaped here, as this test started it (the system reaps it for Fire)
        assert await _until_async(lambda: os.waitpid(pid, os.WNOHANG)[0] == pid, 5)

    try:
        asyncio.run(scenario())
    finally:
        _reap(*_pids(starts))
