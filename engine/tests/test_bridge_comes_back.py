"""After an engine died without a word, its apps connect again: every time, and with one bridge each.

The bridge notices within ENGINE_CHECK_S and stops; the next engine may look at that very moment. Each test here holds
one of the two at the moment that matters (a bridge kept from ending until a file appears, the records held by the test)
rather than hoping to hit it. The last one kills an engine again and again, at moments spread over the first 5 s, on the
fixture home in a scratch folder. No real app, nothing opened."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time

import pytest

from fire_engine.homes import handoff
from fire_engine.homes.supervisor import Homes
from saint_elmo_kit import host as kit
from saint_elmo_kit import registry
from test_bridge_handoff import (ENGINE, ENGINE_SCRIPT, alive, connected, killed_engine, live_pid, posix, register,
                                 root, run, until)  # noqa: F401 - root is a fixture

pytestmark = posix
#: The fixture home, but once it has closed (its live file gone, its socket shut) it ends only when the test says so, as
#: a bridge does that waits for its own agent to end.
SLOW_END = """
import os, sys, time
from pathlib import Path
from saint_elmo_kit import fixture_home
try:
    fixture_home.main()
finally:
    gate = Path(sys.argv[sys.argv.index("--folder") + 1]) / "may-end"
    until = time.monotonic() + float(os.environ.get("ENDS_WITHIN", "60"))
    while not gate.exists() and time.monotonic() < until:
        time.sleep(0.02)
"""
#: Well under the watcher's repair look (120 s), well over a start.
SOON_S = 20


def slow_to_end(root, within: float = 60):
    entry = register(root, env={"ENDS_WITHIN": str(within)})
    data = json.loads(entry.read_text())
    command = data["recipe"]["command"]
    data["recipe"]["command"] = [command[0], "-c", SLOW_END, *command[3:]]
    entry.write_text(json.dumps(data))
    return root / "scratch" / "fx" / "may-end"


def test_a_taken_over_bridge_that_ends_after_its_live_file_went_is_started_again(root):
    """The fault itself, whatever stops the bridge: its live file goes first, the watcher looks and it still runs, and
    then it ends. The watcher here keeps its own repair look (120 s), as in the app."""
    async def go():
        may_end = slow_to_end(root)
        first = Homes(root, tick_s=0.2)
        await first.start()
        await connected(first)
        first.arm_handoff()
        await first.close()
        second = Homes(root)
        await second.start()
        try:
            old = (await connected(second)).adopted["pid"]
            os.kill(old, 15)
            await until(lambda: live_pid(root) is None and second.homes["fx"].link is None, 10, "it to close")
            await asyncio.sleep(1)  # every look its live file and its link called for is over
            assert alive(old) and second.homes["fx"].proc is None, "it still runs: no second one beside it"
            may_end.touch()
            await until(lambda: live_pid(root) not in (None, old) and second.connected("fx"), SOON_S, "a new bridge")
            assert not alive(old)
        finally:
            await second.close()
    run(go())


def test_a_bridge_that_is_stopping_is_not_taken_over(root):
    """The crossing: the bridge has decided to stop and hasn't ended when the next engine looks."""
    async def go():
        may_end = slow_to_end(root)
        engine = subprocess.Popen([sys.executable, "-c", ENGINE_SCRIPT, str(root)], cwd=ENGINE,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        assert engine.stdout.readline().strip() == "ready"
        engine.kill()
        engine.wait(10)
        engine.stdout.close()
        old = live_pid(root)
        await until(lambda: live_pid(root) is None, 10, "the bridge to stop")
        assert alive(old) and handoff.read_owner(root / "homes", "fx")["stoppingAt"], "decided, and not gone yet"
        second = Homes(root)
        await second.start()
        try:
            await asyncio.sleep(0.5)
            home = second.homes["fx"]
            assert home.adopted is None and home.proc is None, "neither taken over nor a second one beside it"
            assert home.state == "starting" and alive(old)
            may_end.touch()
            home = await until(lambda: second.connected("fx"), SOON_S, "a new bridge")
            assert home.proc is not None and not alive(old)
            assert "stoppingAt" not in handoff.read_owner(root / "homes", "fx")
        finally:
            await second.close()
        assert live_pid(root) is None and handoff.read_owner(root / "homes", "fx") is None
    run(go())


def test_the_engine_gives_way_to_a_bridge_that_decided_while_it_looked(root, monkeypatch, caplog):
    """The bridge writes between the engine's look at the record and its own write."""
    async def go():
        bridge, _child = killed_engine(root, "armed")
        real, crossed = handoff.runtime_changed, []

        def decided_meanwhile(record, *rest):
            if not crossed:
                crossed.append(record)
                registry.write_private_json(handoff.owner_path(root / "homes", "fx"), {**record, "stoppingAt": "now"})
                os.killpg(bridge, 15)
            return real(record, *rest)

        monkeypatch.setattr(handoff, "runtime_changed", decided_meanwhile)
        caplog.set_level("INFO")
        second = Homes(root)
        await second.start()
        try:
            home = await until(lambda: second.connected("fx"), SOON_S, "a new bridge")
            assert crossed and home.adopted is None and home.link.pid != bridge and not alive(bridge)
            assert "is stopping: a new one starts after it" in caplog.text and "carries on" not in caplog.text
        finally:
            await second.close()
    run(go())


def test_records_held_for_a_moment_do_not_keep_an_engine_from_taking_its_bridge_over(root):
    """The folder is locked whole, so it can be another app's bridge that holds it: this one is still taken over at
    once, or a second restart soon after would not know it as its own."""
    async def go():
        bridge, _child = killed_engine(root, "armed")
        second = Homes(root)
        with registry.records_held(root / "homes") as held:
            assert held
            await second.start()
            await asyncio.sleep(0.4)
            assert second.homes["fx"].adopted is None
        try:
            home = await until(lambda: second.connected("fx"), SOON_S, "the bridge")
            assert home.adopted["pid"] == bridge == home.link.pid
        finally:
            await second.close()
        assert not alive(bridge)
    run(go())


def test_two_at_once_at_the_records_go_one_after_the_other(root):
    homes = root / "homes"
    homes.mkdir(mode=0o700)
    with registry.records_held(homes) as mine:
        with registry.records_held(homes) as theirs:
            assert mine and not theirs
    with registry.records_held(homes) as after:
        assert after
    assert not list(homes.iterdir()), "no lock file is left"


#: The two below stand in for the bridge themselves, so their record names this very process: never in ``root``, whose
#: clean-up kills what a record names.
@pytest.mark.parametrize("orphan", [False, True], ids=["its engine died", "left for an engine that never came"])
def test_a_bridge_taken_over_while_it_decides_does_not_stop(tmp_path, monkeypatch, orphan):
    """The other way round: the next engine holds the records and takes the bridge over while the bridge wants to stop."""
    async def go():
        homes = tmp_path / "homes"
        homes.mkdir(mode=0o700)
        path = handoff.owner_path(homes, "fx")
        gone = subprocess.Popen(["true"])
        gone.wait()
        for name, value in (("SAINT_ELMO_ENGINE_PID", gone.pid), ("SAINT_ELMO_OWNER_FILE", path),
                            ("SAINT_ELMO_ORPHAN_EXIT_S", 0.1)):
            monkeypatch.setenv(name, str(value))
        monkeypatch.setattr(kit, "ENGINE_CHECK_S", 0.05)
        stopped = []
        monkeypatch.setattr(kit.Host, "_stop_group", lambda self, owned: stopped.append(owned))
        monkeypatch.setattr(kit.os, "kill", lambda pid, sig, real=os.kill: stopped.append(sig) if sig else real(pid, sig))
        record = {"pid": os.getpgrp(), "engine": gone.pid, **({"leftRunningAt": "earlier"} if orphan else {})}
        registry.write_private_json(path, record)
        host = kit.Host(token="t", server_info={"name": "test", "version": "0"})
        with registry.records_held(homes) as held:
            assert held
            host._watch_alone()
            await asyncio.sleep(0.5)
            assert not stopped, "it waits for its turn at the records"
            registry.write_private_json(path, {"pid": os.getpgrp(), "engine": os.getpid()})  # taken over
        await asyncio.sleep(0.5)
        assert not stopped and "stoppingAt" not in registry.read_json(path)
        registry.write_private_json(path, {"pid": os.getpgrp(), "engine": gone.pid})  # and that engine dies too
        await until(lambda: stopped, 5, "it to stop with its last engine")
        assert registry.read_json(path)["stoppingAt"]
        host._cancel_alone()
    run(go())


def test_a_hand_off_written_just_before_the_engine_ended_is_seen(tmp_path, monkeypatch):
    """The bridge read its record before its engine wrote "left running", and looks for the engine after it ended."""
    homes = tmp_path / "homes"
    homes.mkdir(mode=0o700)
    path = handoff.owner_path(homes, "fx")
    gone = subprocess.Popen(["true"])
    gone.wait()
    monkeypatch.setenv("SAINT_ELMO_OWNER_FILE", str(path))
    registry.write_private_json(path, {"pid": os.getpgrp(), "engine": gone.pid, "leftRunningAt": "now"})
    host = kit.Host(token="t", server_info={"name": "test", "version": "0"})
    host._engine_pid = gone.pid
    assert host._say_stopping() is False and "stoppingAt" not in registry.read_json(path)


def bridges(root) -> list[int]:
    """Every process of the fixture home run in this folder."""
    out = subprocess.run(["ps", "-axww", "-o", "pid=,stat=,args="], capture_output=True, text=True, timeout=10).stdout
    rows = [line.split(None, 2) for line in out.splitlines()]
    return [int(pid) for pid, stat, args in rows if f"--folder {root}/scratch/fx" in args and not stat.startswith("Z")]


def test_an_engine_killed_again_and_again_always_connects_again(root):
    """``FIRE_KILLS`` kills (3 in the gate; 50 is the proof), the next engine looking at moments spread over the 0 to 5 s
    after each. ``FIRE_KILLS_LOG`` keeps how long each took."""
    kills = int(os.environ.get("FIRE_KILLS", "3"))
    script = ENGINE_SCRIPT.replace(", tick_s=0.2", "")  # the watcher's own repair look, as in the app
    took, engine = [], None

    def start():
        return subprocess.Popen([sys.executable, "-c", script, str(root)], cwd=ENGINE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True)

    async def ready(proc) -> None:
        line = await asyncio.wait_for(asyncio.to_thread(proc.stdout.readline), 150)
        assert line.strip() == "ready"

    async def go():
        nonlocal engine
        slow_to_end(root, 2)  # as long as Codex's took: it waits for its own app-server
        engine = start()
        await ready(engine)
        for turn in range(kills):
            before, wait = live_pid(root), 5 * turn / max(1, kills - 1)
            engine.kill()
            engine.wait(10)
            engine.stdout.close()
            await asyncio.sleep(wait)
            began = time.monotonic()
            engine = start()
            await ready(engine)
            now = bridges(root)
            took.append({"after": round(wait, 2), "took": round(time.monotonic() - began, 2),
                         "same": live_pid(root) == before})
            assert now == [live_pid(root)], f"one bridge, at {took[-1]}"
            assert handoff.read_owner(root / "homes", "fx")["engine"] == engine.pid
        engine.kill()
        engine.wait(10)
        await until(lambda: not bridges(root), 15, "the last bridge to end with its engine")
        left = sorted(path.name for path in (root / "homes").iterdir())
        assert left in (["fx.json"], ["fx.json", "fx.owner.json"]), left

    try:
        asyncio.run(asyncio.wait_for(go(), 60 + kills * 160))
    finally:
        if engine is not None and engine.poll() is None:
            engine.kill()
            engine.wait(10)
        if os.environ.get("FIRE_KILLS_LOG"):
            with open(os.environ["FIRE_KILLS_LOG"], "w") as log:
                json.dump(took, log, indent=1)
