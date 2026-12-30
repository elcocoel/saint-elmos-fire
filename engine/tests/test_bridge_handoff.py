"""Restarts that leave the bridges running (fire_engine/homes/handoff.py).

A plain Quit stops the bridges the engine started; a restart for an update, armed just before, leaves them running and
the next engine takes them over, proven by process group and start time. A bridge on older code is swapped once its
chats are idle, and a bridge left with no one stops itself. On the fixture home (saint_elmo_kit/fixture_home.py) in a
scratch folder: no real app, nothing opened, nothing on screen. Every wait is capped."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import os
import platform
import runpy
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pytest

from contract_support import CHECK_CHAT, CHECK_SESSION, message, turn_started
from fire_engine.homes import handoff, supervisor
from fire_engine.homes.supervisor import Homes
from saint_elmo_kit import registry

ENGINE = Path(__file__).resolve().parents[1]
posix = pytest.mark.skipif(os.name == "nt", reason="Windows keeps today's behaviour: a restart stops the bridges")


@pytest.fixture
def root():
    # A short folder: the bridge's unix socket path must stay under 104 bytes.
    path = Path(tempfile.mkdtemp(prefix="mh-", dir="/tmp"))
    os.chmod(path, 0o700)
    yield path
    for record in (path / "homes").glob("*.owner.json") if (path / "homes").is_dir() else ():
        pid = (json.loads(record.read_text()) or {}).get("pid")
        if isinstance(pid, int) and pid > 1:
            try:
                os.killpg(pid, signal.SIGKILL)  # whatever a failed test left: its own group only
            except (ProcessLookupError, PermissionError):
                pass
    shutil.rmtree(path, ignore_errors=True)


def register(root: Path, home_id: str = "fx", env: dict | None = None) -> Path:
    """The fixture home's entry, run by Fire from its recipe, in this scratch folder."""
    folder = root / "scratch" / home_id
    folder.mkdir(parents=True, exist_ok=True)
    homes = root / "homes"
    homes.mkdir(mode=0o700, exist_ok=True)
    recipe = {"command": [sys.executable, "-m", "saint_elmo_kit.fixture_home", "--folder", str(folder), "--mode", "full",
                          "--id", home_id, "--delta-ms", "30"],
              "cwd": str(ENGINE), "log": str(root / f"{home_id}.log"), "env": {"PYTHONPATH": str(ENGINE), **(env or {})}}
    path = homes / f"{home_id}.json"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as handle:
        json.dump({"name": "Fixture", "agent": "fixture", "recipe": recipe}, handle)
    return path


def live_pid(root: Path, home_id: str = "fx") -> int | None:
    try:
        return json.loads((root / "homes" / f"{home_id}.live.json").read_text()).get("pid")
    except (OSError, ValueError):
        return None


def alive(pid) -> bool:
    return handoff.identity(pid) is not None


async def until(predicate, timeout_s: float, what: str):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        await asyncio.sleep(0.1)
    raise AssertionError(f"timed out waiting for {what}")


async def connected(homes: Homes, home_id: str = "fx"):
    return await until(lambda: homes.connected(home_id), 60, f"{home_id} to connect")


def run(coro):
    asyncio.run(asyncio.wait_for(coro, 180))


# ── the bridges stay, or stop ─────────────────────────────────────────────────


@posix
def test_a_plain_quit_stops_the_bridge_and_its_record(root):
    async def go():
        register(root)
        homes = Homes(root, tick_s=0.2)
        await homes.start()
        try:
            await connected(homes)
            pid = live_pid(root)
            record = handoff.read_owner(homes.homes_dir, "fx")
            assert record["pid"] == pid == record["pgid"] and handoff.proven(record), "owned, with its proof"
            assert record["engine"] == os.getpid()
        finally:
            await homes.close()
        assert not alive(pid) and handoff.read_owner(homes.homes_dir, "fx") is None
    run(go())


@posix
def test_a_restart_for_an_update_leaves_the_bridge_and_the_next_engine_takes_it_over(root):
    async def go():
        register(root)
        first = Homes(root, tick_s=0.2)
        await first.start()
        await connected(first)
        pid = live_pid(root)
        first.arm_handoff()
        await first.close()
        assert alive(pid), "left running"
        record = handoff.read_owner(first.homes_dir, "fx")
        assert record["pid"] == pid and record.get("leftRunningAt")

        live = registry.read_json(registry.live_path(first.homes_dir, "fx"))
        assert registry.writer_alive(live), "its own live file is not taken for one left over"

        second = Homes(root, tick_s=0.2)
        await second.start()
        try:
            home = await connected(second)
            assert live_pid(root) == pid and home.adopted["pid"] == pid and home.bridge_running(), "the same bridge"
            assert not home.stale, "an agent's own recipe is never swapped"
            assert "leftRunningAt" not in handoff.read_owner(second.homes_dir, "fx")
        finally:
            await second.close()  # a plain Quit, now from the engine that took it over
        assert not alive(pid) and handoff.read_owner(second.homes_dir, "fx") is None
    run(go())


@posix
def test_an_armed_restart_that_never_came_is_a_plain_quit_later(root):
    async def go():
        register(root)
        homes = Homes(root, tick_s=0.2)
        await homes.start()
        await connected(homes)
        pid = live_pid(root)
        homes.arm_handoff(seconds=0.05)
        await asyncio.sleep(0.2)
        assert not homes.handing_off()
        await homes.close()
        assert not alive(pid)
    run(go())


@posix
def test_a_bridge_left_running_that_stops_is_started_again(root):
    async def go():
        register(root)
        first = Homes(root, tick_s=0.2)
        await first.start()
        await connected(first)
        first.arm_handoff()
        await first.close()
        second = Homes(root, tick_s=0.2)
        await second.start()
        try:
            home = await connected(second)
            old = home.adopted["pid"]
            os.killpg(old, signal.SIGTERM)  # its group only: the bridge stops, as a crash or its agent would
            await until(lambda: live_pid(root) not in (None, old) and second.connected("fx"), 60, "a new bridge")
            home = second.homes["fx"]
            assert home.proc is not None and home.adopted is None and handoff.read_owner(second.homes_dir, "fx")["pid"] == home.proc.pid
        finally:
            await second.close()
    run(go())


@posix
def test_a_bridge_on_older_code_is_swapped_once_its_chats_are_idle(root, monkeypatch):
    async def go():
        register(root)
        code = {"now": "old"}
        monkeypatch.setattr(handoff, "code_digest", lambda library, home_id, entry: code["now"])
        monkeypatch.setattr(supervisor, "SWAP_QUIET_S", 0.5)
        first = Homes(root, tick_s=0.2)
        await first.start()
        await connected(first)
        old = live_pid(root)
        assert handoff.read_owner(first.homes_dir, "fx")["code"] == "old"
        first.arm_handoff()
        await first.close()

        code["now"] = "new"  # the next release ships other bridge code
        second = Homes(root, tick_s=0.2)
        busy = {"resource": "busy", "title": "A turn", "status": 8}
        opened = supervisor.HomeLink.open

        async def open_busy(link):
            await opened(link)
            if link.pid == old:
                link.sessions["busy"] = busy

        monkeypatch.setattr(supervisor.HomeLink, "open", open_busy)
        await second.start()
        try:
            home = await connected(second)
            assert home.stale and home.adopted["pid"] == old, "a chat in a turn: no swap"
            await asyncio.sleep(1.5)
            assert live_pid(root) == old and alive(old), "never while a chat is in a turn"
            home.link.sessions.pop("busy")
            await until(lambda: live_pid(root) not in (None, old) and second.connected("fx"), 60, "the swap")
            assert not alive(old)
            assert handoff.read_owner(second.homes_dir, "fx")["code"] == "new" and not second.homes["fx"].stale
        finally:
            await second.close()
    run(go())


@posix
def test_an_older_bridges_list_is_never_shown_when_nothing_runs_in_it(root, monkeypatch):
    """After an update the older release's bridge still runs, and its list is the older release's too (rows this one leaves
    out). With nothing of its own running it goes before the app shows as connected."""
    async def go():
        async with taken_over(root, monkeypatch, None) as (old, second, shown):
            home = await connected(second)
            assert home.link.pid != old and old not in shown and not alive(old)
            assert handoff.read_owner(second.homes_dir, "fx")["code"] == "new" and not home.stale
    run(go())


@contextlib.asynccontextmanager
async def taken_over(root, monkeypatch, before):
    """An older release's bridge, what ``before`` did in it, and the next engine: (its pid, the engine, every pid whose
    chats were shown)."""
    register(root)
    code = {"now": "old"}
    monkeypatch.setattr(handoff, "code_digest", lambda library, home_id, entry: code["now"])
    monkeypatch.setattr(supervisor, "SWAP_QUIET_S", 0.5)
    first = Homes(root, tick_s=0.2)
    await first.start()
    home = await connected(first)
    old = live_pid(root)
    if before is not None:
        await home.link.client.subscribe(CHECK_CHAT)
        await before(home.link.client)
    first.arm_handoff()
    await first.close()
    await asyncio.sleep(1)
    code["now"] = "new"
    shown: list = []
    second = Homes(root, tick_s=0.2)
    second.tree_listeners.add(lambda *_: shown.append(home.link.pid) if (home := second.connected("fx")) else None)
    await second.start()
    try:
        yield old, second, shown
    finally:
        await second.close()


@posix
def test_a_turn_keeps_an_older_bridge_until_its_end_whatever_its_date(root, monkeypatch):
    """A turn's date is its sender's: here from long before the bridge started."""
    async def begin(client):
        await client.dispatch(CHECK_CHAT, turn_started("t1", " ".join(["word"] * 150)))
        await client.wait_for(lambda c: c.states[CHECK_CHAT].get("activeTurn"))

    async def go():
        async with taken_over(root, monkeypatch, begin) as (old, second, _shown):
            home = await connected(second)
            assert home.link.pid == old and home.stale
            began = supervisor._ms(home.adopted["at"])
            assert supervisor._ms(home.link.sessions[CHECK_SESSION]["modifiedAt"]) < began, "an old date in the list"
            client = home.link.client
            chat = await client.subscribe(CHECK_CHAT)
            assert chat["activeTurn"]["id"] == "t1"
            await until(lambda: client.states.get(CHECK_CHAT, {}).get("turns") or not alive(old), 30, "the answer")
            assert alive(old) and client.states[CHECK_CHAT]["turns"][0]["state"] == "complete", "nothing of it lost"
            await until(lambda: live_pid(root) not in (None, old) and second.connected("fx"), 30, "the swap after it")
    run(go())


@posix
def test_a_message_waiting_between_two_turns_keeps_an_older_bridge(root, monkeypatch):
    """The first turn was stopped, so the chat is idle and its queue waits for the user. The list says nothing of it."""
    async def leave_one_waiting(client):
        await client.dispatch(CHECK_CHAT, turn_started("t1", " ".join(["word"] * 150)))
        await client.wait_for(lambda c: c.states[CHECK_CHAT].get("activeTurn"))
        await client.dispatch(CHECK_CHAT, {"type": "chat/pendingMessageSet", "kind": "queued", "id": "m1", "message": message("and then this")})
        await client.dispatch(CHECK_CHAT, {"type": "chat/turnCancelled", "turnId": "t1", "duration": 1})
        await client.wait_for(lambda c: not c.states[CHECK_CHAT].get("activeTurn"))

    async def go():
        async with taken_over(root, monkeypatch, leave_one_waiting) as (old, second, _shown):
            home = await connected(second)
            assert home.link.pid == old and home.stale
            assert supervisor.tree_state(home.link.sessions[CHECK_SESSION])[0] not in supervisor.BUSY
            await asyncio.sleep(2)  # four quiet times
            assert live_pid(root) == old and alive(old)
            client = second.connected("fx").link.client
            assert [m["id"] for m in (await client.subscribe(CHECK_CHAT))["queuedMessages"]] == ["m1"]
            await client.request("x-saint-elmo/queueResume", {"channel": CHECK_CHAT})
            await until(lambda: len(client.states.get(CHECK_CHAT, {}).get("turns") or []) == 2 or not alive(old), 30, "its turn")
            assert client.states[CHECK_CHAT]["turns"][1]["message"]["text"] == "and then this"
            await until(lambda: live_pid(root) not in (None, old) and second.connected("fx"), 30, "the swap after it")
    run(go())


@posix
def test_an_older_bridge_that_does_not_say_what_its_chats_do_is_kept_as_before(root, monkeypatch):
    """No answer is no proof: its list is shown, and it goes once that has been quiet for as long as ever."""
    async def nothing(*_, **__):
        return None

    async def go():
        monkeypatch.setattr(supervisor, "at_work", nothing)
        async with taken_over(root, monkeypatch, None) as (old, second, shown):
            await until(lambda: live_pid(root) not in (None, old) and second.connected("fx"), 60, "the swap")
            assert shown[0] == old
    run(go())


@posix
def test_a_bridge_run_from_an_older_release_folder_is_swapped_though_its_code_is_the_same(root, monkeypatch):
    """A bridge that outlived two updates: same code, so no code swap, but its files sit in a release
    folder about to be pruned. Another folder, or a record that names none, is swapped once the chats are idle."""
    async def go():
        register(root)
        folder = {"now": "/payload/old/engine"}
        monkeypatch.setattr(handoff, "code_digest", lambda library, home_id, entry: "same")
        monkeypatch.setattr(handoff, "release_folder", lambda library: folder["now"])
        monkeypatch.setattr(supervisor, "SWAP_QUIET_S", 0.5)
        first = Homes(root, tick_s=0.2)
        await first.start()
        await connected(first)
        old = live_pid(root)
        assert handoff.read_owner(first.homes_dir, "fx")["folder"] == "/payload/old/engine"
        first.arm_handoff()
        await first.close()

        second = Homes(root, tick_s=0.2)  # the same release folder again: carried on, never swapped
        await second.start()
        try:
            home = await connected(second)
            assert home.adopted["pid"] == old and not home.stale
            second.arm_handoff()
        finally:
            await second.close()

        folder["now"] = "/payload/new/engine"  # the next release: other folder, identical bridge code
        third = Homes(root, tick_s=0.2)
        await third.start()
        try:
            await connected(third)
            await until(lambda: live_pid(root) not in (None, old) and third.connected("fx"), 60, "the swap")
            assert not alive(old)
            assert handoff.read_owner(third.homes_dir, "fx")["folder"] == "/payload/new/engine"
            assert not third.homes["fx"].stale
        finally:
            await third.close()
    run(go())


@posix
def test_a_bridge_whose_record_names_no_folder_is_swapped_once_idle(root, monkeypatch):
    async def go():
        register(root)
        monkeypatch.setattr(handoff, "code_digest", lambda library, home_id, entry: "same")
        monkeypatch.setattr(handoff, "release_folder", lambda library: "/payload/now/engine")
        monkeypatch.setattr(supervisor, "SWAP_QUIET_S", 0.5)
        first = Homes(root, tick_s=0.2)
        await first.start()
        await connected(first)
        old = live_pid(root)
        record = handoff.read_owner(first.homes_dir, "fx")
        record.pop("folder")  # a record from before folders were kept
        handoff.write_owner(first.homes_dir, "fx", record)
        first.arm_handoff()
        await first.close()
        second = Homes(root, tick_s=0.2)
        await second.start()
        try:
            await connected(second)
            await until(lambda: live_pid(root) not in (None, old) and second.connected("fx"), 60, "the swap")
            assert not alive(old)
        finally:
            await second.close()
    run(go())


@posix
def test_a_bridge_left_for_an_app_removed_since_is_stopped(root):
    async def go():
        entry = register(root)
        first = Homes(root, tick_s=0.2)
        await first.start()
        await connected(first)
        pid = live_pid(root)
        first.arm_handoff()
        await first.close()
        entry.unlink()  # its agent removed it while no engine ran
        second = Homes(root, tick_s=0.2)
        await second.start()
        try:
            await until(lambda: not alive(pid), 15, "the bridge to stop")
            assert handoff.read_owner(second.homes_dir, "fx") is None
        finally:
            await second.close()
    run(go())


@posix
def test_a_bridge_left_with_no_one_stops_itself(root):
    async def go():
        register(root, env={handoff.ORPHAN_ENV: "1"})
        homes = Homes(root, tick_s=0.2)
        await homes.start()
        await connected(homes)
        pid = live_pid(root)
        await asyncio.sleep(2.5)
        assert alive(pid), "a client is connected: it stays"
        homes.arm_handoff()
        await homes.close()
        await until(lambda: not alive(pid), 15, "the bridge to stop itself")
        assert live_pid(root) is None, "it stopped the way it stops at SIGTERM: its live file is gone"
    run(go())


@posix
def test_the_proof_refuses_a_reused_pid(root):
    async def go():
        register(root)
        sleeper = subprocess.Popen(["/bin/sleep", "30"], start_new_session=True)
        try:
            now = handoff.identity(sleeper.pid)
            homes = Homes(root, tick_s=0.2)
            (root / "homes").mkdir(exist_ok=True)
            fake = {"pid": sleeper.pid, "pgid": sleeper.pid, "started": "Thu Jan  1 00:00:00 1970", "engine": 1,
                    "leftRunningAt": "earlier"}
            handoff.owner_path(homes.homes_dir, "fx").write_text(json.dumps(fake))
            assert now is not None and not handoff.proven(fake), "another process now has that pid"
            assert handoff.proven({**fake, "started": now["started"]})
            home = supervisor.Home("fx", entry={})
            await homes._adopt(home)
            assert home.adopted is None and handoff.read_owner(homes.homes_dir, "fx") is None
            assert sleeper.poll() is None, "never signalled"
        finally:
            sleeper.kill()
            sleeper.wait()
    run(go())


@posix
def test_a_bridge_whose_python_environment_changed_since_is_stopped_not_taken_over(root, monkeypatch):
    """Another release than the one checked started (an app update, a rollback): its bootstrap set the shared
    environment up again, so the bridge is stopped, as a plain restart would have, and started again from this one."""
    async def go():
        register(root)
        first = Homes(root, tick_s=0.2)
        await first.start()
        await connected(first)
        old = live_pid(root)
        assert handoff.read_owner(first.homes_dir, "fx")["runtime"] == handoff.runtime_identity()
        first.arm_handoff()
        await first.close()
        assert alive(old)
        mine = handoff.runtime_identity()
        monkeypatch.setattr(handoff, "runtime_identity", lambda engine_dir=None: {**mine, "lock": "another release"})
        second = Homes(root, tick_s=0.2)
        await second.start()
        try:
            await until(lambda: not alive(old), 15, "the bridge on the changed environment to stop")
            await until(lambda: live_pid(root) not in (None, old) and second.connected("fx"), 60, "a fresh bridge")
            home = second.homes["fx"]
            assert home.proc is not None and home.adopted is None, "started by this engine, not taken over"
        finally:
            await second.close()
    run(go())


def test_the_runtime_check_reads_the_environments_own_stamp(tmp_path):
    environment = tmp_path / "rt" / ".venv"
    environment.mkdir(parents=True)
    (environment / handoff.STAMP).write_text("3.12.13 aaa  requirements.lock\n")
    record = {"runtime": {"environment": str(environment), "stamp": "3.12.13 aaa  requirements.lock",
                          "python": "3.12.13", "lock": "aaa"}}
    assert handoff.runtime_changed(record) is None, "a release with the same packages: the bridge may stay"
    (environment / handoff.STAMP).write_text("3.12.13 bbb  requirements.lock\n")
    assert "set up again" in handoff.runtime_changed(record)
    (environment / handoff.STAMP).unlink()
    assert handoff.runtime_changed(record), "a set-up that didn't finish"
    assert handoff.runtime_changed({"pid": 1}) == "Its runtime wasn't recorded."
    own = handoff.runtime_identity()
    assert handoff.runtime_changed({"runtime": own}) is None
    assert handoff.runtime_changed({"runtime": {**own, "lock": "older"}}), "the same environment, other packages"


@posix
def test_an_unreadable_bridge_keeps_its_record_and_is_never_signalled(root, monkeypatch):
    """ps failing or timing out (a busy machine) is not "gone": nothing is removed, adopted or signalled, and the next
    look takes it over."""
    async def go():
        register(root)
        first = Homes(root, tick_s=0.2)
        await first.start()
        await connected(first)
        pid = live_pid(root)
        first.arm_handoff()
        await first.close()

        real = handoff.probe
        blind = {"on": True}
        monkeypatch.setattr(handoff, "probe", lambda p: handoff.UNKNOWN if blind["on"] and p == pid else real(p))
        assert handoff.proven(handoff.read_owner(root / "homes", "fx")) is None
        second = Homes(root, tick_s=0.2)
        await second.start()
        try:
            await asyncio.sleep(1.5)
            home = second.homes["fx"]
            assert home.adopted is None and home.proc is None, "not taken over, and no second bridge started"
            assert handoff.read_owner(root / "homes", "fx")["pid"] == pid and registry.pid_alive(pid)
            await second._stop_bridge(supervisor.Home("fx", adopted=handoff.read_owner(root / "homes", "fx")))
            assert registry.pid_alive(pid) and handoff.read_owner(root / "homes", "fx") is not None, "never signalled unproven"
            blind["on"] = False
            await until(lambda: second.homes["fx"].adopted is not None, 15, "the next look to take it over")
            assert second.homes["fx"].adopted["pid"] == pid
        finally:
            await second.close()
        assert not alive(pid)
    run(go())


def test_a_quit_stops_every_bridge_at_once(tmp_path, monkeypatch):
    """Every bridge gets its stop at the start, so several of them still stop within the app's 4 s."""
    async def go():
        homes = Homes(tmp_path)
        began = []

        async def slow_teardown(home):
            began.append(time.monotonic())
            await asyncio.sleep(1)

        monkeypatch.setattr(homes, "_teardown", slow_teardown)
        for name in ("one", "two", "three"):
            homes.homes[name] = supervisor.Home(name)
        start = time.monotonic()
        await homes.close()
        assert len(began) == 3 and max(began) - min(began) < 0.2 and time.monotonic() - start < 1.8
    run(go())


# ── may the bridges stay for this restart? ─────────────────────────────────────


def release(data: Path, lock: bytes, python: str) -> None:
    """A staged release (payload/pending) with its lock and its bootstrap's Python."""
    version = "c" * 40
    engine = data / "payload" / version / "engine"
    engine.mkdir(parents=True)
    (engine.parent / "manifest.json").write_text("{}")
    (engine / "requirements.lock").write_bytes(lock)
    (engine / "bootstrap").write_text(f"#!/bin/bash\nversion={python}\n")
    os.symlink(version, data / "payload" / "pending")


@posix
def test_the_bridges_stay_only_when_the_next_release_keeps_python_and_its_packages(tmp_path):
    here = tmp_path / "engine"
    here.mkdir()
    (here / "requirements.lock").write_bytes(b"websockets==15.0\n")
    data = tmp_path / "data"
    assert handoff.bridges_stay("payload", {"FIRE_DIR": str(data)}, here) == (True, "The same release starts again.")
    assert handoff.bridges_stay("frame", {"FIRE_DIR": str(data)}, here)[0] is False, "an app update"
    release(data, b"websockets==15.0\n", platform.python_version())
    assert handoff.bridges_stay("payload", {"FIRE_DIR": str(data)}, here)[0] is True
    (data / "payload" / "pending" / "engine" / "requirements.lock").write_bytes(b"websockets==16.0\n")
    stay, why = handoff.bridges_stay("payload", {"FIRE_DIR": str(data)}, here)
    assert not stay and "packages" in why
    (data / "payload" / "pending" / "engine" / "requirements.lock").write_bytes(b"websockets==15.0\n")
    (data / "payload" / "pending" / "engine" / "bootstrap").write_text("version=3.99.0\n")
    stay, why = handoff.bridges_stay("payload", {"FIRE_DIR": str(data)}, here)
    assert not stay and "Python" in why
    linux = {"FIRE_DIR": str(data), "FIRE_RUNTIME": str(data / "rt" / "environments" / "c")}
    assert handoff.bridges_stay("payload", linux, here) == (True, "Each release keeps its own Python environment.")


def test_a_shipped_bridges_fingerprint_follows_its_code(tmp_path):
    connections = tmp_path / "engine" / "connections"
    (connections / "codex").mkdir(parents=True)
    (tmp_path / "engine" / "saint_elmo_kit").mkdir()
    (connections / "codex" / "bridge.py").write_text("print('bridge')\n")
    (tmp_path / "engine" / "saint_elmo_kit" / "host.py").write_text("# kit\n")
    class Library:  # the shipped connections, as fire_engine/connections.py has them
        library_dir = connections

        def __contains__(self, home_id):
            return home_id == "codex"

        def bridge(self, home_id):
            return connections / home_id / "bridge.py"

    library = Library()
    entry = {"library": "codex", "recipe": {"cwd": "/x", "env": {"CODEX": "/bin/codex"}}}
    first = handoff.code_digest(library, "codex", entry)
    assert first and first == handoff.code_digest(library, "codex", {**entry, "recipe": {**entry["recipe"], "command": ["other"]}}), \
        "the release folder in the command doesn't count"
    (tmp_path / "engine" / "saint_elmo_kit" / "host.py").write_text("# kit, changed\n")
    assert handoff.code_digest(library, "codex", entry) != first
    assert handoff.code_digest(library, "codex", {"recipe": {}}) is None, "an agent's own bridge"
    assert handoff.code_digest(None, "codex", entry) is None


COMPILE = ENGINE.parent / "apps" / "mac" / "scripts" / "compile-payload.py"


def test_payload_keeps_every_bridge_entry(tmp_path):
    """Every bridge a release ships can start: a stub of Fire's bytecode, or its source (the skeleton handed to agents)."""
    names = runpy.run_path(str(COMPILE))
    entry_paths, source_paths = names["entry_paths"], names["source_paths"]
    for folder in (ENGINE / "connections", ENGINE.parent / "packages/saint-elmo-contract/connect/examples"):
        bridges = set(folder.rglob("bridge.py"))
        assert bridges
        assert bridges <= entry_paths(ENGINE.parent) | source_paths(ENGINE.parent)
        assert not entry_paths(ENGINE.parent) & source_paths(ENGINE.parent)

        # A new app or example needs no corresponding edit to the compiler.
        bridge = tmp_path / folder.relative_to(ENGINE.parent) / "new-app" / "bridge.py"
        bridge.parent.mkdir(parents=True)
        bridge.touch()
        assert bridge in entry_paths(tmp_path)


def test_payload_hands_agents_the_kit_and_skeleton_as_source():
    """An agent's bridge runs the host kit (kit-py) and the Python skeleton on the agent's own Python (3.11 or newer,
    skeleton-py/README.md), not Fire's: a release must ship them as source. As Fire's 3.12 bytecode, they failed on
    any other Python, and an agent copying the skeleton got a two-line stub instead of a bridge to read."""
    sources = runpy.run_path(str(COMPILE))["source_paths"](ENGINE.parent)
    skeleton = ENGINE.parent / "packages/saint-elmo-contract/connect/examples/skeleton-py"
    assert set((ENGINE / "saint_elmo_kit").glob("*.py")) <= sources
    assert skeleton / "bridge.py" in sources


def test_payload_keeps_the_source_of_what_hermes_runs_with_its_own_python():
    """Hermes's interpreter (not Fire's, another Python version) runs the Hermes connection's `*_api.py` by path and
    imports their neighbours: a release must ship them as source. Missing, every Hermes Desktop read failed in an
    installed Fire (settings, capabilities, messaging, artifacts, projects, search)."""
    names = runpy.run_path(str(COMPILE))
    hermes = ENGINE / "connections" / "hermes"
    sources = names["source_paths"](ENGINE.parent)
    assert set(hermes.glob("*_api.py")) <= sources
    for script in hermes.glob("*_api.py"):
        for line in script.read_text().splitlines():
            if line.startswith("from ") and (hermes / (line.split()[1] + ".py")).is_file():
                assert hermes / (line.split()[1] + ".py") in sources, (script.name, line)
    assert hermes / "bridge.py" not in sources


@pytest.mark.skipif(sys.version_info[:3] != (3, 12, 13), reason="the release compiler needs Python 3.12.13")
def test_the_release_compiler_leaves_hermes_scripts_runnable(tmp_path):
    hermes = tmp_path / "engine" / "connections" / "hermes"
    hermes.mkdir(parents=True)
    (tmp_path / "packages").mkdir()
    (hermes / "bridge.py").write_text("import world\n")
    (hermes / "world.py").write_text("VALUE = 1\n")
    (hermes / "desktop_api.py").write_text("from world import VALUE\nprint(VALUE)\n")
    done = subprocess.run([sys.executable, str(COMPILE), str(tmp_path)], capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stderr
    assert (hermes / "desktop_api.py").read_text().startswith("from world import VALUE")
    assert (hermes / "world.py").read_text() == "VALUE = 1\n"
    assert "SourcelessFileLoader" in (hermes / "bridge.py").read_text()
    # As the Hermes bridge runs it (bridge.native_program): an isolated Python that adds the script's folder and writes
    # no bytecode into the payload.
    boot = ("import os, sys, runpy; sys.dont_write_bytecode = True; sys.path.append(os.path.dirname(sys.argv[1])); "
            "runpy.run_path(sys.argv[1], run_name='__main__')")
    ran = subprocess.run([sys.executable, "-I", "-c", boot, str(hermes / "desktop_api.py")],
                         capture_output=True, text=True, timeout=30)
    assert ran.stdout.strip() == "1", ran.stderr
    assert not (hermes / "__pycache__").exists()
    assert not (hermes / "world.pyc").exists() and not (hermes / "desktop_api.pyc").exists(), "shipped once, as source"


#: An agent's own Python: each of these found on this machine runs the kit and the skeleton from a compiled release.
AGENT_PYTHONS = [found for version in ("3.11", "3.12", "3.13", "3.14") if (found := shutil.which(f"python{version}"))]


@pytest.mark.skipif(sys.version_info[:3] != (3, 12, 13), reason="the release compiler needs Python 3.12.13")
@pytest.mark.skipif(not AGENT_PYTHONS, reason="no other Python on this machine")
def test_the_release_compiler_leaves_the_kit_and_skeleton_runnable_on_any_python(tmp_path):
    root = ENGINE.parent
    for rel in ("engine/saint_elmo_kit", "packages/saint-elmo-contract/connect/examples/skeleton-py"):
        shutil.copytree(root / rel, tmp_path / rel, ignore=shutil.ignore_patterns("__pycache__"))
    done = subprocess.run([sys.executable, str(COMPILE), str(tmp_path)], capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stderr
    kit = tmp_path / "engine" / "saint_elmo_kit"
    skeleton = tmp_path / "packages/saint-elmo-contract/connect/examples/skeleton-py"
    assert not list(kit.glob("*.pyc")) and not list(skeleton.glob("*.pyc")), "shipped once, as source"
    # Parse every file and import the modules that need no third-party package (host.py needs the agent's websockets).
    check = ("import ast, pathlib, sys; [ast.parse(p.read_text(), str(p)) for a in sys.argv[1:] for p in pathlib.Path(a).rglob('*.py')]; "
             "sys.path.insert(0, sys.argv[1]); import saint_elmo_kit.negotiate, saint_elmo_kit.ahp_reducers, saint_elmo_kit.registry; print('ok')")
    for python in AGENT_PYTHONS:
        ran = subprocess.run([python, "-I", "-B", "-c", check, str(kit.parent), str(skeleton)],
                             capture_output=True, text=True, timeout=60)
        assert ran.stdout.strip() == "ok", (python, ran.stderr)


@pytest.mark.skipif(sys.version_info[:3] != (3, 12, 13), reason="the release compiler needs Python 3.12.13")
def test_the_fingerprint_follows_compiled_code_as_a_release_ships_it(tmp_path):
    """A release keeps only bytecode (compile-payload.py): the sources go, the entry points become the same two-line
    stub. The fingerprint still moves with the code, and not with the folder it was built in."""
    def release(folder: Path, body: str) -> Path:
        engine = folder / "engine"
        (engine / "connections" / "codex").mkdir(parents=True)
        (engine / "saint_elmo_kit").mkdir()
        (engine / "fire_engine").mkdir()
        (folder / "packages").mkdir()
        (engine / "connections" / "codex" / "bridge.py").write_text("import base\n")
        (engine / "connections" / "codex" / "base.py").write_text(body)
        (engine / "saint_elmo_kit" / "host.py").write_text("HOST = 1\n")
        (engine / "fire_engine" / "cli_launch.py").write_text("LAUNCH = 1\n")
        run_ = subprocess.run([sys.executable, str(COMPILE), str(folder)], capture_output=True, text=True, timeout=60)
        assert run_.returncode == 0, run_.stderr
        assert not (engine / "connections" / "codex" / "base.py").exists(), "shipped as bytecode only"
        return engine / "connections"

    class Library:
        def __init__(self, connections):
            self.library_dir = connections

        def __contains__(self, home_id):
            return home_id == "codex"

        def bridge(self, home_id):
            return self.library_dir / home_id / "bridge.py"

    entry = {"library": "codex", "recipe": {"cwd": "/state/codex", "env": {}}}
    four = handoff.code_digest(Library(release(tmp_path / "four", "def turn():\n    return 1\n")), "codex", entry)
    again = handoff.code_digest(Library(release(tmp_path / "again", "def turn():\n    return 1\n")), "codex", entry)
    five = handoff.code_digest(Library(release(tmp_path / "five", "def turn():\n    return 2\n")), "codex", entry)
    assert four == again, "the same code built elsewhere: no swap"
    assert four != five, "a change in compiled bridge code: swapped once idle"


def test_a_bridge_is_busy_while_a_client_is_on_or_a_turn_runs():
    from saint_elmo_kit.ahp_reducers import UNDEF
    from saint_elmo_kit.host import Host

    host = Host(token="t", server_info={"name": "test", "version": "0"})
    assert not host.busy()
    host.states["ahp-chat:/x"] = {"activeTurn": {"id": "t1"}}
    assert host.busy()
    host.states["ahp-chat:/x"] = {"activeTurn": UNDEF}
    assert not host.busy()
    host.conns.add(object())
    assert host.busy()


# ── Fire gone without a word ──────────────────────────────────────────────────

ENGINE_SCRIPT = """
import asyncio, sys
from pathlib import Path
from fire_engine.homes.supervisor import Homes

async def main():
    homes = Homes(Path(sys.argv[1]), tick_s=0.2)
    await homes.start()
    while not homes.connected("fx"):
        await asyncio.sleep(0.05)
    if "armed" in sys.argv:
        homes.arm_handoff()
    print("ready", flush=True)
    await asyncio.sleep(300)

asyncio.run(main())
"""


def killed_engine(root: Path, *how: str) -> tuple[int, int]:
    """An engine in its own process with the fixture connected, then killed outright. The bridge and a child it has."""
    register(root)
    entry = root / "homes" / "fx.json"
    data = json.loads(entry.read_text())
    child = root / "child.pid"  # what an agent app's bridge has: a program of its own, in its group
    data["recipe"]["command"] = ["/bin/sh", "-c", f'sleep 300 & echo $! > "{child}"; exec "$@"', "sh",
                                 *data["recipe"]["command"]]
    entry.write_text(json.dumps(data))
    engine = subprocess.Popen([sys.executable, "-c", ENGINE_SCRIPT, str(root), *how], cwd=ENGINE,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    try:
        assert engine.stdout.readline().strip() == "ready"
        return live_pid(root), int(child.read_text())
    finally:
        engine.kill()
        engine.wait(10)
        engine.stdout.close()


@posix
def test_a_killed_engines_bridge_and_its_children_stop_within_seconds(root):
    async def go():
        bridge, child = killed_engine(root)
        assert alive(bridge) and alive(child), "nothing told them yet"
        await until(lambda: not alive(bridge) and not alive(child), 10, "the bridge and its child to stop")
        assert live_pid(root) is None, "it stopped as it stops at SIGTERM"
    run(go())


@posix
def test_an_engine_killed_while_a_hand_off_is_armed_leaves_its_bridge_to_the_next(root):
    async def go():
        bridge, _child = killed_engine(root, "armed")
        await asyncio.sleep(5)
        assert alive(bridge), "the update's restart still keeps it"
        second = Homes(root, tick_s=0.2)
        await second.start()
        try:
            home = await connected(second)
            assert home.adopted["pid"] == bridge
            record = handoff.read_owner(second.homes_dir, "fx")
            assert "handoffUntil" not in record and "leftRunningAt" not in record
        finally:
            await second.close()
        assert not alive(bridge)
    run(go())


@posix
def test_a_disarmed_hand_off_is_taken_out_of_the_record(root):
    async def go():
        register(root)
        homes = Homes(root, tick_s=0.2)
        await homes.start()
        try:
            await connected(homes)
            homes.arm_handoff()
            assert handoff.read_owner(homes.homes_dir, "fx")["handoffUntil"] > time.time()
            homes.disarm_handoff()
            assert "handoffUntil" not in handoff.read_owner(homes.homes_dir, "fx")
        finally:
            await homes.close()
    run(go())


@posix
def test_a_turn_still_running_does_not_keep_a_bridge_whose_engine_is_gone(monkeypatch, tmp_path):
    from saint_elmo_kit import host as kit

    async def go():
        gone = subprocess.Popen(["true"])
        gone.wait()
        for env, value in (("SAINT_ELMO_ENGINE_PID", str(gone.pid)), ("SAINT_ELMO_ORPHAN_EXIT_S", "900"),
                           ("SAINT_ELMO_OWNER_FILE", str(tmp_path / "fx.owner.json"))):
            monkeypatch.setenv(env, value)
        monkeypatch.setattr(kit, "ENGINE_CHECK_S", 0.05, raising=False)
        stopped = []
        monkeypatch.setattr(kit.Host, "_stop_group", lambda self, owned: stopped.append(owned), raising=False)
        host = kit.Host.__new__(kit.Host)
        host.conns, host.states = set(), {"chat": {"activeTurn": {"id": "t"}}}
        host._alone_timer, host._orphan_limit, host._engine_pid, host._handed_over = None, 0.0, 0, False
        host._watch_alone()
        assert host.busy()
        await asyncio.sleep(0.3)
        assert stopped == [False]
    run(go())
