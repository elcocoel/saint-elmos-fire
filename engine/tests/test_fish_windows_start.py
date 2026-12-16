"""Fish on a Windows PC that can't start its program:
the payload's speech.exe (speech.cpp v0.11.1, windows-x64-vulkan) imports vulkan-1.dll, and on a PC whose Windows finds
none it never starts (0xC0000135, STATUS_DLL_NOT_FOUND), but only after Fish's 20.8 GB download. The engine asks the
executable itself, launched as Fire launches it (fire_engine/native_launch.py), and Fish's lock, setup's pick and the
download entry all take the one answer. Windows is simulated here (``voice_boxes._windows``): the real launcher runs
stand-in executables (its time limits and the stop of its whole tree included), its Windows-only error mode is checked
with Windows simulated, and the routes are called for real while the question is held open. The real outcome on Windows
is the native proof's, on a Windows VM."""

from __future__ import annotations

import asyncio
import dataclasses
import os
import subprocess
import sys
import threading
import time
import types
from pathlib import Path

import pytest

from boxes_fakes import FakeServer, layout as make_layout, make_venv, tiny_recipe
from conftest import dev_edition
from fire_engine import box_catalog as bc
from fire_engine import first_run as fr
from fire_engine import native_launch
from fire_engine import voice_boxes as vb
from fire_engine.boxes import recipes as rc
from fire_engine.boxes import routes, runner, tiers
from test_box_catalog import engine, mac  # noqa: F401 - the chooser's fixture

DLL_NOT_FOUND = 3221225781  # what Python's returncode is on Windows for 0xC0000135
REASON = "Fish Audio Drama 3 can't start on this machine: Windows doesn't find vulkan-1.dll, which it needs."


@pytest.fixture(autouse=True)
def fresh_answer():
    native_launch.forget()
    yield
    native_launch.forget()


@pytest.fixture
def windows(monkeypatch):
    """A Windows PC; ``refused`` is what Windows answers for speech.exe, ``asked`` the programs the engine asked about,
    ``installed`` whether Fish is installed (not yet)."""
    class PC:
        refused = True
        installed = False
        asked: list[tuple] = []

    def refused(*program):
        PC.asked.append(program)
        return PC.refused

    monkeypatch.setattr(vb, "_start_checks", lambda: vb._WINDOWS_PROGRAM)
    monkeypatch.setattr(native_launch, "refused", refused)
    fish = dataclasses.replace(vb.BY_ID["fish"], installed=lambda: PC.installed)
    monkeypatch.setattr(vb, "BOX_LIST", tuple(fish if box.id == "fish" else box for box in vb.BOX_LIST))
    monkeypatch.setitem(vb.BY_ID, "fish", fish)
    return PC


# ── the question: the shipped executable, through its launcher, as Fire launches it ──────────────────


def script(tmp_path, monkeypatch, body: str) -> Path:
    """A stand-in for speech.exe: the payload's executable is this script, which the real launcher runs."""
    exe = tmp_path / "native" / "speech" / "speech"
    exe.parent.mkdir(parents=True)
    exe.write_text("#!/bin/sh\n" + body + "\n")
    exe.chmod(0o755)
    monkeypatch.setattr(native_launch, "executable", lambda name: exe)
    return exe


def gone(pid_file: Path) -> bool:
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if pid_file.is_file() and pid_file.read_text().strip():
            try:
                os.kill(int(pid_file.read_text()), 0)
            except ProcessLookupError:
                return True
        time.sleep(0.05)
    return False


@pytest.mark.skipif(os.name == "nt", reason="the stand-in is a shell script")
def test_the_launcher_runs_it_from_the_engine_with_the_workers_environment(tmp_path, monkeypatch):
    seen = tmp_path / "seen"
    exe = script(tmp_path, monkeypatch, f'pwd > "{seen}"; echo "$@" >> "{seen}"; '
                                        f'echo "${{FIRE_SESSION_SECRET:-none}} $LD_LIBRARY_PATH" >> "{seen}"; exit 0')
    monkeypatch.setenv("FIRE_SESSION_SECRET", "s3cret")
    assert native_launch.refused("speech", "--version") is False
    cwd, args, env = seen.read_text().splitlines()
    assert Path(cwd).resolve() == native_launch.ENGINE.resolve() and args == "--version"
    assert env.split()[0] == "none" and env.split()[1].split(os.pathsep)[0] == str(exe.parent)


@pytest.mark.skipif(os.name == "nt", reason="the stand-in is a shell script")
@pytest.mark.parametrize("body", ["exit 0", "exit 1", "exit 3", "kill -SEGV $$"])
def test_a_start_or_a_crash_is_no_refusal(tmp_path, monkeypatch, body):
    script(tmp_path, monkeypatch, body)
    assert native_launch.refused("speech", "--version") is False


@pytest.mark.skipif(os.name == "nt", reason="the stand-in is a shell script")
def test_a_hang_is_stopped_by_the_launcher_and_is_no_answer(tmp_path, monkeypatch):
    pid = tmp_path / "pid"
    script(tmp_path, monkeypatch, f'echo $$ > "{pid}"; exec sleep 60')
    monkeypatch.setattr(native_launch, "INNER_TIMEOUT_S", 0.5)
    started = time.monotonic()
    assert native_launch.refused("speech", "--version") is False
    assert time.monotonic() - started < 5 and gone(pid)


@pytest.mark.skipif(os.name == "nt", reason="the stand-in is a shell script")
def test_a_launcher_that_says_nothing_in_time_is_stopped_with_its_children(tmp_path, monkeypatch):
    pid = tmp_path / "pid"
    script(tmp_path, monkeypatch, f'echo $$ > "{pid}"; exec sleep 60')
    monkeypatch.setattr(native_launch, "INNER_TIMEOUT_S", 60)
    monkeypatch.setattr(native_launch, "OUTER_TIMEOUT_S", 1.0)
    started = time.monotonic()
    assert native_launch.refused("speech", "--version") is False
    assert time.monotonic() - started < 6 and gone(pid)


def _reap(pid_file: Path) -> None:
    try:
        os.kill(int(pid_file.read_text()), 9)
    except (OSError, ValueError):
        pass


@pytest.mark.skipif(os.name == "nt", reason="the stand-in is a shell script")
def test_a_taskkill_that_returns_without_stopping_it_still_stops_the_launcher(tmp_path, monkeypatch):
    """worker_process.kill_tree runs taskkill and never reads its exit code: here it returns having stopped nothing.
    The launcher is stopped directly, the wait for it is bounded, the answer stays unknown and the lock is free."""
    pid = tmp_path / "pid"
    script(tmp_path, monkeypatch, f'echo $$ > "{pid}"; exec sleep 60')
    stopped = []
    monkeypatch.setattr(native_launch, "kill_tree", lambda proc: stopped.append(proc.pid))  # taskkill, failing quietly
    monkeypatch.setattr(native_launch, "INNER_TIMEOUT_S", 60)
    monkeypatch.setattr(native_launch, "OUTER_TIMEOUT_S", 1.0)
    try:
        started = time.monotonic()
        assert native_launch.refused("speech", "--version") is False
        assert time.monotonic() - started < 1.0 + native_launch.REAP_TIMEOUT_S + 1 and len(stopped) == 1
        assert native_launch.known("speech", "--version")
        with pytest.raises(ProcessLookupError):
            os.kill(stopped[0], 0)  # the launcher itself is gone
        assert native_launch._asking.acquire(timeout=1)
        native_launch._asking.release()
    finally:
        _reap(pid)  # the stand-in, which a taskkill that stopped nothing leaves behind


def test_a_launcher_that_never_goes_leaves_the_answer_unknown_and_the_lock_free(tmp_path, monkeypatch):
    """Nothing stops it: not the tree, not a kill. The final wait is bounded all the same."""
    class Stuck:
        pid, returncode = 4242, None
        killed = 0
        waits: list = []

        def communicate(self, timeout=None):
            Stuck.waits.append(timeout)
            assert timeout is not None, "an unbounded wait"
            raise subprocess.TimeoutExpired("launcher", timeout)

        def poll(self):
            return None

        def kill(self):
            Stuck.killed += 1

    monkeypatch.setattr(native_launch, "executable", lambda name: tmp_path / "speech.exe")
    monkeypatch.setattr(native_launch.subprocess, "Popen", lambda cmd, **kw: Stuck())
    monkeypatch.setattr(native_launch, "kill_tree", lambda proc: None)
    done = []
    asking = threading.Thread(target=lambda: done.append(native_launch.refused("speech", "--version")))
    asking.start()
    asking.join(5)
    assert done == [False] and Stuck.killed == 1
    assert Stuck.waits == [native_launch.OUTER_TIMEOUT_S, native_launch.REAP_TIMEOUT_S]
    assert native_launch._asking.acquire(timeout=1)
    native_launch._asking.release()


def test_unrun_or_missing_is_no_answer(tmp_path, monkeypatch):
    exe = script(tmp_path, monkeypatch, "exit 0")
    exe.chmod(0o644)  # the launcher can't run it
    assert native_launch.refused("speech", "--version") is False
    native_launch.forget()
    monkeypatch.setattr(native_launch, "executable", lambda name: next(iter(())))  # not in the payload
    assert native_launch.refused("speech", "--version") is False


@pytest.mark.parametrize("line, refused", [(f"exit {DLL_NOT_FOUND}", True), ("exit 0", False), ("exit 1", False),
                                           ("exit 3221225477", False), ("timeout", False), ("unrun", False),
                                           (None, False), (f"exit {DLL_NOT_FOUND} more", False), ("", False)])
def test_only_windows_refusing_to_load_it_is_a_refusal(monkeypatch, tmp_path, line, refused):
    monkeypatch.setattr(native_launch, "executable", lambda name: tmp_path / "speech.exe")
    asked = []
    monkeypatch.setattr(native_launch, "_launch", lambda exe, args: asked.append(args) or line)
    assert native_launch.refused("speech", "--version") is refused
    assert native_launch.known("speech", "--version") and native_launch.refused("speech", "--version") is refused
    assert asked == [("--version",)]  # asked once per engine run


def test_on_windows_the_launcher_quiets_the_loader_before_it_starts_the_program(monkeypatch, capsys):
    """The launcher's own code, with Windows simulated: the error mode (fail critical errors, no fault or file-open
    boxes) is set before speech.exe starts, and speech.exe is started with no flags, so it inherits that mode (no
    CREATE_DEFAULT_ERROR_MODE) and Windows' loader returns the status instead of showing its dialog."""
    calls = []

    class Kernel32:
        mode = 0x0004  # whatever the process had

        def SetErrorMode(self, mode):
            calls.append(("SetErrorMode", mode))
            old, Kernel32.mode = Kernel32.mode, mode
            return old

    fake_ctypes = types.ModuleType("ctypes")
    fake_ctypes.WinDLL = lambda name: calls.append(("WinDLL", name)) or Kernel32()

    def run(cmd, **kw):
        calls.append(("run", cmd, kw))
        return subprocess.CompletedProcess(cmd, DLL_NOT_FOUND)

    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)
    monkeypatch.setattr(subprocess, "run", run)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sys, "argv", ["-c", r"C:\payload\engine\native\speech\speech.exe", "10.0", "--version"])
    exec(compile(native_launch.LAUNCHER, "<launcher>", "exec"), {"__name__": "__main__"})
    monkeypatch.undo()
    assert calls[0] == ("WinDLL", "kernel32") and calls[-1][0] == "run"
    assert Kernel32.mode == 0x0004 | 0x0001 | 0x0002 | 0x8000
    _, cmd, kw = calls[-1]
    assert cmd == [r"C:\payload\engine\native\speech\speech.exe", "--version"] and kw["timeout"] == 10.0
    assert "creationflags" not in kw and "startupinfo" not in kw
    assert capsys.readouterr().out.split() == ["exit", str(DLL_NOT_FOUND)]


def test_the_launcher_is_the_engines_python_isolated_in_its_own_group(monkeypatch, tmp_path):
    seen = {}

    class Proc:
        returncode = 0

        def communicate(self, timeout=None):
            seen["timeout"] = timeout
            return f"exit {DLL_NOT_FOUND}\n", None

    monkeypatch.setattr(native_launch, "executable", lambda name: tmp_path / "speech.exe")
    monkeypatch.setattr(native_launch.subprocess, "Popen", lambda cmd, **kw: seen.update(cmd=cmd, **kw) or Proc())
    assert native_launch.refused("speech", "--version") is True
    assert seen["cmd"][:5] == [sys.executable, "-I", "-S", "-c", native_launch.LAUNCHER]
    assert seen["cmd"][5:] == [str(tmp_path / "speech.exe"), str(native_launch.INNER_TIMEOUT_S), "--version"]
    assert seen["timeout"] == native_launch.OUTER_TIMEOUT_S > native_launch.INNER_TIMEOUT_S
    assert all(seen.get(k) == v for k, v in native_launch.group_options().items())  # no window; its own group


def test_the_voice_runs_the_very_executable_and_environment_asked_about(monkeypatch, tmp_path):
    import importlib.util

    spec = importlib.util.spec_from_file_location("desktop_speech", native_launch.ENGINE / "tools" / "desktop_speech.py")
    desktop_speech = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(desktop_speech)
    exe = tmp_path / "native" / "speech" / "speech.exe"
    monkeypatch.setattr(native_launch, "executable", lambda name: exe)
    monkeypatch.setenv("FIRE_SESSION_SECRET", "s3cret")
    seen = {}

    def run(cmd, **kw):
        seen.update(cmd=cmd, **kw)
        return subprocess.CompletedProcess(cmd, 0, stdout="speech.cpp 0.11.1\n")

    monkeypatch.setattr(desktop_speech.subprocess, "run", run)
    assert desktop_speech.command("speech", "--version") == "speech.cpp 0.11.1"
    assert seen["cmd"] == [str(exe), "--version"] and seen["env"] == native_launch.environment(exe)


# ── the lock: Voice settings' row and the first run's sets ──────────────────────────────────


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_blocked_windows_locks_fish_with_one_line(windows):
    rows = {row["id"]: row for row in vb.rows(None, memory_gb=128)["boxes"]}
    assert rows["fish"]["locked"] is True and rows["fish"]["lockReason"] == REASON
    assert [k for k, row in rows.items() if row["locked"]] == ["fish"]
    assert vb.lock_reason(vb.BY_ID["fish"], 64) == REASON  # memory is no reason here: the missing DLL is
    assert windows.asked and set(windows.asked) == {("speech", "--version")}
    # Memory says it first, as before: a 16 GB PC is told about memory and Windows is never asked.
    windows.asked.clear()
    assert vb.lock_reason(vb.BY_ID["fish"], 16).startswith("Fish Audio Drama 3 uses 25-28 GB of memory")
    assert windows.asked == []


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_viable_windows_leaves_fish_as_it_was(windows):
    windows.refused = False
    rows = {row["id"]: row for row in vb.rows(None, memory_gb=128)["boxes"]}
    assert not any(row["locked"] for row in rows.values()) and rows["fish"]["lockReason"] is None


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_an_installed_fish_is_never_asked_about(windows):
    windows.installed = True
    assert vb.lock_reason(vb.BY_ID["fish"], 128) is None and windows.asked == []


def test_other_systems_and_boxes_never_ask(monkeypatch):
    def never(*_):
        raise AssertionError("asked")

    monkeypatch.setattr(native_launch, "refused", never)
    monkeypatch.setattr(vb, "_start_checks", lambda: {})
    assert all(vb.lock_reason(box, 128) is None for box in vb.BOX_LIST)  # Mac and Linux: as before
    monkeypatch.setattr(vb, "_start_checks", lambda: vb._WINDOWS_PROGRAM)
    assert all(vb.start_reason(box) is None for box in vb.BOX_LIST if box.id != "fish")


# ── setup's pick ──────────────────────────────────────────────────────────────────────


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_setup_never_suggests_fish_on_blocked_windows(engine, windows):  # noqa: F811
    premium = fr.chooser(mac(128), need=["EN"], mode="premium", budget_gb=128, inventory=False)
    assert "fish" not in premium["picked"] and "fish" not in premium["choice"]["downloads"]
    assert premium["picked"] == ["unified", "chatterbox", "kitten"]
    assert "fish" not in fr.chooser(mac(128), need=["EN"], mode="all", inventory=False)["picked"]
    assert "fish" not in bc.optimize([fr._lang({r["id"]: r for r in fr.chooser_languages()}["EN"])], [], 256,
                                     level="unlimited")
    # Its row is still listed, with the lock's own line (frames.tsx shows it), never a memory line.
    rows = {row["id"]: row for row in fr.chooser(mac(128), need=["EN"], mode="premium", budget_gb=128)["options"]}
    assert rows["fish"]["installError"] == REASON and rows["fish"]["picked"] is False
    assert "installError" not in rows["chatterbox"]


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_fish_ticked_by_hand_on_blocked_windows_stays_ticked_and_downloads_nothing(engine, windows):  # noqa: F811
    """Setup never refuses a choice, and never promises what a missing system file stops. Fish ticked by
    hand stays ticked; nothing downloads, nothing claims it speaks, and its row says why (the DLL), not memory."""
    for inventory in (False, True):
        mine = fr.chooser(mac(128), need=["EN"], mode="mine", picked=["unified", "fish"], budget_gb=128, inventory=inventory)
        assert "fish" in mine["picked"] and "fish" not in mine["choice"]["downloads"]
        assert mine["choice"]["voices"] == [] and mine["choice"]["missing"] == [{"id": "EN", "ears": True, "voice": False}]
        fish = {row["id"]: row for row in mine["options"]}["fish"]
        assert fish["picked"] is True and fish["installError"] == REASON and fish["fits"] is True
        if inventory:
            assert "fish" not in mine["installation"]["ids"]
    # With a voice that starts, that one speaks: Fish stays ticked beside it.
    both = fr.chooser(mac(128), need=["EN"], mode="mine", picked=["unified", "fish", "kitten"], inventory=False)
    assert {"fish", "kitten"} <= set(both["picked"]) and both["choice"]["voices"] == ["kitten"]
    assert both["choice"]["downloads"] == ["unified", "kitten"] and both["choice"]["pipeline"] == "kitten_unified_pvad"


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_setup_picks_fish_on_viable_windows(engine, windows):  # noqa: F811
    windows.refused = False
    premium = fr.chooser(mac(128), need=["EN"], mode="premium", budget_gb=128, inventory=False)
    assert premium["picked"] == ["unified", "fish", "chatterbox", "kitten"]
    assert "fish" in premium["choice"]["downloads"]


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_an_installed_fish_stays_in_setup(engine, windows):  # noqa: F811
    engine.installed["fish"] = windows.installed = True
    answer = fr.chooser(mac(128), need=["EN"], mode="premium", budget_gb=128, inventory=False)
    assert "fish" in answer["picked"] and "fish" not in answer["choice"]["downloads"] and windows.asked == []


# ── the download entry ──────────────────────────────────────────────────────────────────


def fish_queue(tmp_path, monkeypatch):
    lay = make_layout(tmp_path)
    make_venv(lay, "core", ours=True)
    server = FakeServer()
    recipe = tiny_recipe(server, box_id="fish")
    real = rc.load
    monkeypatch.setattr(rc, "load", lambda box_id: recipe if box_id == "fish" else real(box_id))
    return runner.Downloads(layout=lay, opener=server, uv=None, check=lambda *_: {"ok": True}), server, lay


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_blocked_windows_downloads_nothing(windows, tmp_path, monkeypatch):
    mgr, server, _ = fish_queue(tmp_path, monkeypatch)
    with pytest.raises(runner.BoxLocked, match="vulkan-1.dll"):
        mgr.start("fish")
    assert mgr.wait_idle(2) and mgr.list() == [] and server.requests == []


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_viable_windows_downloads_fish(windows, tmp_path, monkeypatch):
    windows.refused = False
    mgr, server, _ = fish_queue(tmp_path, monkeypatch)
    mgr.start("fish")
    assert mgr.wait_idle(5) and mgr.list()[0]["state"] == "ready" and server.requests


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_the_route_refuses_with_the_lock_line(windows, tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    mgr, server, _ = fish_queue(tmp_path, monkeypatch)
    app = FastAPI()
    routes.mount(app, mgr)
    with TestClient(app) as client:
        answer = client.post("/api/voice-boxes/fish/download")
        assert answer.status_code == 409 and answer.json() == {"error": REASON, "locked": True}
        assert client.get("/api/voice-boxes/downloads").json() == []
    assert server.requests == []


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_a_first_launch_drops_a_fish_it_cant_start(windows, tmp_path, monkeypatch):
    mgr, server, lay = fish_queue(tmp_path, monkeypatch)
    started = mgr.first_launch(lambda: {"language": "en", "group": "EN", "boxes": ["fish"]})
    assert started == [] and server.requests == [] and tiers.read(lay)["dropped"] == ["fish"]
    assert tiers.read(lay)["state"] == "done"


# ── the call boundary: async routes never wait for the program on the event loop ─────────────────────


def test_mac_and_linux_routes_ask_nothing_and_use_no_thread(monkeypatch):
    def never(*_args, **_kw):
        raise AssertionError("asked")

    monkeypatch.setattr(vb, "_start_checks", lambda: {})
    monkeypatch.setattr(vb.asyncio, "to_thread", never)
    monkeypatch.setattr(native_launch, "refused", never)
    asyncio.run(vb.asked())


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_an_installed_fish_or_a_known_answer_asks_nothing(windows, monkeypatch):
    monkeypatch.setattr(vb.asyncio, "to_thread", lambda *_a, **_k: (_ for _ in ()).throw(AssertionError("asked")))
    windows.installed = True
    asyncio.run(vb.asked())
    windows.installed = False
    monkeypatch.setattr(native_launch, "known", lambda *program: True)
    asyncio.run(vb.asked())


@pytest.fixture
def windows_engine(engine, monkeypatch, tmp_path):  # noqa: F811
    """The real routes (Voice settings, setup's two, the download) on a simulated Windows PC whose Fish isn't
    installed. The real ``native_launch.refused`` and its once-per-run answer; only the launch (``_launch``) is a
    stand-in, which waits for ``release`` and records the thread it ran on. ``answer``: the launcher's line."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    class Probe:
        answer = f"exit {DLL_NOT_FOUND}"
        release = threading.Event()
        threads: list[int] = []
        on_loop: list[bool] = []

    def launch(exe, args):
        Probe.threads.append(threading.get_ident())
        try:
            asyncio.get_running_loop()
            Probe.on_loop.append(True)
        except RuntimeError:
            Probe.on_loop.append(False)
        assert Probe.release.wait(10), "never released"
        return Probe.answer

    monkeypatch.setattr(vb, "_start_checks", lambda: vb._WINDOWS_PROGRAM)
    monkeypatch.setattr(vb, "this_macs_memory_gb", lambda: 128.0)  # memory never locks Fish here, on any test machine
    monkeypatch.setattr(fr, "sense_mac", lambda: mac(128))
    monkeypatch.setattr(native_launch, "executable", lambda name: Path("speech.exe"))
    monkeypatch.setattr(native_launch, "_launch", launch)
    lay = make_layout(tmp_path)
    make_venv(lay, "core", ours=True)
    server = FakeServer()
    tiny = tiny_recipe(server)  # Kokoro's download, served by the fake
    real = rc.load
    monkeypatch.setattr(rc, "load", lambda box_id: tiny if box_id == "kokoro" else real(box_id))
    mgr = runner.Downloads(layout=lay, opener=server, uv=None, check=lambda *_: {"ok": True})
    monkeypatch.setattr(routes, "_downloads", mgr)
    app = FastAPI()
    vb.mount(app)

    async def listing():
        return []

    fr.mount(app, listing)

    @app.get("/ping")
    async def ping():
        return {"ok": True}

    with TestClient(app) as client:
        Probe.client, Probe.manager = client, mgr
        yield Probe
        Probe.release.set()
        mgr.wait_idle(5)
    Probe.release.set()


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_the_event_loop_keeps_answering_while_windows_is_asked(windows_engine):
    probe = windows_engine
    answers = {}
    first = threading.Thread(target=lambda: answers.update(rows=probe.client.get("/api/voice-boxes?pipeline=")))
    first.start()
    deadline = time.monotonic() + 5
    while not probe.threads and time.monotonic() < deadline:
        time.sleep(0.01)
    assert probe.threads, "the route never asked"
    started = time.monotonic()
    assert probe.client.get("/ping").json() == {"ok": True}  # served while the question is still open
    assert time.monotonic() - started < 2 and first.is_alive()
    probe.release.set()
    first.join(10)
    assert probe.on_loop == [False] and probe.threads[0] != threading.get_ident()
    fish = {row["id"]: row for row in answers["rows"].json()["boxes"]}["fish"]
    assert fish["locked"] is True and fish["lockReason"] == REASON


FIRST = {
    "voice settings": lambda c: c.get("/api/voice-boxes"),
    "setup's chooser": lambda c: c.get("/api/first-run/chooser?need=EN&mode=premium&budgetGb=128"),
    "setup's plan": lambda c: c.get("/api/first-run"),
    "the download": lambda c: c.post("/api/voice-boxes/fish/download"),
}


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
@pytest.mark.parametrize("first", list(FIRST))
def test_every_affected_route_asks_off_the_loop_and_takes_the_one_answer(windows_engine, first):
    probe = windows_engine
    probe.release.set()
    c = probe.client
    FIRST[first](c)
    assert probe.on_loop == [False], first  # whichever route comes first asks, off the loop; the rest read the answer
    fish = {row["id"]: row for row in c.get("/api/voice-boxes").json()["boxes"]}["fish"]
    assert fish["locked"] is True and fish["lockReason"] == REASON
    options = {row["id"]: row for row in FIRST["setup's chooser"](c).json()["options"]}
    assert options["fish"]["installError"] == REASON and options["fish"]["picked"] is False
    assert FIRST["setup's plan"](c).status_code == 200
    refused = FIRST["the download"](c)
    assert refused.status_code == 409 and refused.json() == {"error": REASON, "locked": True}
    assert probe.manager.list() == [] and probe.on_loop == [False]


def test_setup_plan_does_not_wait_for_fish_when_it_cannot_be_recommended(windows_engine, monkeypatch):
    probe = windows_engine
    monkeypatch.setattr(fr, "sense_mac", lambda: mac(8))
    answers = []
    first = threading.Thread(target=lambda: answers.append(probe.client.get("/api/first-run")))
    first.start()
    try:
        first.join(2)
        assert not first.is_alive()
        assert answers[0].status_code == 200 and answers[0].json()["mac"]["memoryGb"] == 8
        assert probe.threads == []
    finally:
        probe.release.set()
        first.join(10)


def test_a_download_of_another_box_never_waits_for_fishs_question(windows_engine):
    probe = windows_engine  # the question would hang until released: it is never asked
    started = time.monotonic()
    answer = probe.client.post("/api/voice-boxes/kokoro/download")
    assert answer.status_code == 200 and answer.json()["id"] == "kokoro"
    assert time.monotonic() - started < 2 and probe.threads == []
    assert probe.manager.wait_idle(5) and probe.manager.list()[0]["state"] == "ready"
    assert probe.threads == []


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_a_question_that_cant_be_answered_leaves_fish_as_before(windows_engine):
    probe = windows_engine
    probe.answer = None  # timed out, or the launcher said nothing
    probe.release.set()
    fish = {row["id"]: row for row in probe.client.get("/api/voice-boxes").json()["boxes"]}["fish"]
    assert fish["locked"] is False and fish["lockReason"] is None


# ── Linux ARM64: no speech program is pinned, the same lock ──────────────────────────────────────────


ARM_REASON = "Fish Audio Drama 3 can't start on this machine: its speech program isn't built for Linux ARM64."


@pytest.fixture
def linux_arm64(monkeypatch):
    from fire_engine import platform_data
    monkeypatch.setattr(platform_data, "platform_key", lambda: "linux-arm64")
    rc.load.cache_clear()
    yield
    monkeypatch.undo()
    rc.load.cache_clear()


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
def test_fish_on_linux_arm64_is_locked_with_one_line_and_downloads_nothing(engine, linux_arm64):  # noqa: F811
    fish = vb.BY_ID["fish"]
    assert vb.start_reason(fish) == ARM_REASON and vb.lock_reason(fish, 128) == ARM_REASON
    assert all(vb.start_reason(box) is None for box in vb.BOX_LIST if box.id != "fish")
    assert runner._start_reason("fish") == ARM_REASON  # the download never starts: nothing is fetched
    premium = fr.chooser(mac(128), need=["EN"], mode="premium", budget_gb=128, inventory=False)
    assert "fish" not in premium["picked"] and "fish" not in premium["choice"]["downloads"]
    rows = {row["id"]: row for row in fr.chooser(mac(128), need=["EN"], mode="premium", budget_gb=128)["options"]}
    assert rows["fish"]["installError"] == ARM_REASON and rows["fish"]["picked"] is False  # still listed, one line
    mine = fr.chooser(mac(128), need=["EN"], mode="mine", picked=["unified", "fish"], budget_gb=128, inventory=False)
    assert "fish" in mine["picked"] and "fish" not in mine["choice"]["downloads"]


@dev_edition("Fish's start check on Windows and Linux; Fish is the dev edition's box")
@pytest.mark.parametrize("platform", ["mac-arm64", "win-x64", "linux-x64"])
def test_fish_stays_available_where_its_speech_program_is_pinned(platform, monkeypatch):
    from fire_engine import platform_data
    monkeypatch.setattr(platform_data, "platform_key", lambda: platform)
    assert vb.start_reason(vb.BY_ID["fish"]) is None
