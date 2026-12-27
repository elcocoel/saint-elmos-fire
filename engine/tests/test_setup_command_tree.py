"""connection_setup.command ends a setup command's whole tree when it times out or is cancelled: taskkill on Windows,
the detached command's session group on the Mac and Linux.

Fake subprocesses only: nothing here starts taskkill or any real program.
"""
import asyncio
import signal
import subprocess

import pytest

from fire_engine import connection_setup, worker_process

ROOT_PID = 4242


class FakeProc:
    """pipes_held: like asyncio on a child whose own child kept the inherited pipes, wait() stays pending after the
    exit. kill_error: the direct kill raises this OS error."""

    def __init__(self, pid, *, hang=False, code=0, out=b"", log=None, pipes_held=False, kill_error=None):
        self.pid, self.hang, self.code, self.out, self.log = pid, hang, code, out, log
        self.pipes_held, self.kill_error = pipes_held, kill_error
        self.returncode = None
        self.ended = asyncio.Event()
        self.released = asyncio.Event()
        self.communicating = asyncio.Event()

    def end(self, code):
        if self.returncode is None:
            self.returncode = code
        self.ended.set()
        if not self.pipes_held:
            self.released.set()

    async def communicate(self):
        self.communicating.set()
        if self.hang:
            await self.ended.wait()
            return b"", b""
        self.end(self.code)
        return self.out, b""

    def kill(self):
        self.log.append(("kill", self.pid))
        if self.kill_error:
            raise self.kill_error
        if self.returncode is not None:
            raise ProcessLookupError
        self.end(-9)

    async def wait(self):
        await self.released.wait()
        return self.returncode


class Machine:
    """A fake create_subprocess_exec: the first launch is the setup command, every later one is taskkill."""

    def __init__(self, *, root_hangs, taskkill="ends-tree", root_pipes_held=False, root_kill_error=None,
                 killer_pipes_held=False):
        self.log, self.taskkill, self.killer_pipes_held = [], taskkill, killer_pipes_held
        self.root = FakeProc(ROOT_PID, hang=root_hangs, out=b"ok", log=self.log, pipes_held=root_pipes_held,
                             kill_error=root_kill_error)
        self.killers = []

    async def exec(self, *argv, **options):
        if not self.log:
            self.log.append(("start", argv))
            return self.root
        self.log.append(("taskkill", argv, options.get("creationflags"), options.get("stdin"),
                         options.get("stdout"), options.get("stderr")))
        if self.taskkill == "missing":
            raise FileNotFoundError("taskkill.exe")
        killer = FakeProc(9000 + len(self.killers), hang=True, log=self.log, pipes_held=self.killer_pipes_held)
        self.killers.append(killer)
        if self.taskkill == "ends-tree":
            self.root.end(1)  # taskkill /F gives the ended root exit code 1
            killer.end(0)
        elif self.taskkill == "refused":
            killer.end(128)  # e.g. access denied: the root is still running
        return killer  # "hangs": never ends by itself


@pytest.fixture
def machine(monkeypatch, tmp_path):
    def build(*, windows=True, root_hangs=True, taskkill="ends-tree", **stuck):
        fake = Machine(root_hangs=root_hangs, taskkill=taskkill, **stuck)
        monkeypatch.setattr(worker_process, "process_groups", lambda: not windows)  # the system's process model
        monkeypatch.setattr(worker_process, "TREE_STOP_S", 0.05)
        monkeypatch.setattr(worker_process, "KILLED_WAIT_S", 0.05)
        monkeypatch.setattr(worker_process, "TERM_WAIT_S", 0.05)
        monkeypatch.setattr(connection_setup, "launch", lambda args, env, *, app=None: (list(args), env))
        monkeypatch.setattr(connection_setup, "program_env", lambda program: {})
        monkeypatch.setattr(connection_setup, "fire_folder", lambda: tmp_path)
        monkeypatch.setattr(connection_setup.asyncio, "create_subprocess_exec", fake.exec)
        monkeypatch.setattr(subprocess, "CREATE_NO_WINDOW", 0x08000000, raising=False)
        return fake
    return build


def taskkill_calls(fake):
    return [entry for entry in fake.log if entry[0] == "taskkill"]


def assert_headless_tree_kill(call):
    _, argv, flags, *pipes = call
    assert argv == ("taskkill.exe", "/F", "/T", "/PID", str(ROOT_PID))
    assert flags == 0x08000000, "no console window"
    assert pipes == [asyncio.subprocess.DEVNULL] * 3


def test_a_timed_out_windows_command_ends_its_whole_tree(machine):
    fake = machine()
    with pytest.raises(TimeoutError):
        asyncio.run(connection_setup.command("npm.cmd", "install", timeout=0.01))
    calls = taskkill_calls(fake)
    assert len(calls) == 1
    assert_headless_tree_kill(calls[0])
    assert fake.root.returncode == 1, "the tree kill ended the root; the direct kill wasn't needed"
    assert ("kill", ROOT_PID) not in fake.log


def test_a_cancelled_windows_command_ends_its_whole_tree_and_stays_cancelled(machine):
    fake = machine()

    async def scenario():
        task = asyncio.create_task(connection_setup.command("powershell.exe", "-File", "install.ps1", timeout=60))
        await fake.root.communicating.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(scenario())
    calls = taskkill_calls(fake)
    assert len(calls) == 1
    assert_headless_tree_kill(calls[0])
    assert fake.root.ended.is_set()


def test_a_windows_command_that_finishes_is_never_tree_killed(machine):
    fake = machine(root_hangs=False)
    assert asyncio.run(connection_setup.command("codex.cmd", "--version")) == (0, "ok", "")
    assert taskkill_calls(fake) == []
    assert ("kill", ROOT_PID) not in fake.log


@pytest.mark.parametrize("taskkill", ["missing", "refused", "hangs"])
def test_a_failed_tree_kill_falls_back_to_the_direct_kill(machine, taskkill):
    """taskkill absent, refused, or stuck past TREE_STOP_S: the command still ends and still raises its timeout."""
    fake = machine(taskkill=taskkill)
    with pytest.raises(TimeoutError):
        asyncio.run(connection_setup.command("npm.cmd", "install", timeout=0.01))
    assert len(taskkill_calls(fake)) == 1
    assert ("kill", ROOT_PID) in fake.log
    assert fake.root.returncode == -9
    for killer in fake.killers:
        assert killer.returncode is not None, "a stuck taskkill is itself ended, never left running"


def test_mac_and_linux_keep_the_direct_kill(machine):
    fake = machine(windows=False)
    with pytest.raises(TimeoutError):
        asyncio.run(connection_setup.command("/bin/bash", "install.sh", timeout=0.01))
    assert taskkill_calls(fake) == []
    assert ("kill", ROOT_PID) in fake.log
    assert fake.root.returncode == -9


GUARD_S = 2.0  # far above every bound the fixture sets; reaching it means the cleanup waited without end


def outcome(fake, *, cancel):
    """Run one setup command that times out (or is cancelled) and report how it ended, without waiting forever."""
    async def scenario():
        task = asyncio.create_task(connection_setup.command("npm.cmd", "install", timeout=60 if cancel else 0.01))
        if cancel:
            await fake.root.communicating.wait()
            task.cancel()
        done, _ = await asyncio.wait({task}, timeout=GUARD_S)
        if not done:
            return "still waiting"
        return "cancelled" if task.cancelled() else type(task.exception())
    return asyncio.run(scenario())


@pytest.mark.parametrize("cancel,expected", [(False, TimeoutError), (True, "cancelled")], ids=["timeout", "cancel"])
@pytest.mark.parametrize("taskkill", ["missing", "refused", "hangs"])
def test_a_killed_root_whose_pipes_stay_open_doesnt_hold_setup(machine, taskkill, cancel, expected):
    """The direct kill ends the root, but a child still holds its pipes so asyncio's wait() never returns: the
    command gives up waiting and its own TimeoutError or CancelledError comes back."""
    fake = machine(taskkill=taskkill, root_pipes_held=True)
    assert outcome(fake, cancel=cancel) == expected
    assert ("kill", ROOT_PID) in fake.log and fake.root.returncode == -9


@pytest.mark.parametrize("cancel,expected", [(False, TimeoutError), (True, "cancelled")], ids=["timeout", "cancel"])
def test_a_stuck_taskkill_whose_wait_stays_open_doesnt_hold_setup(machine, cancel, expected):
    fake = machine(taskkill="hangs", killer_pipes_held=True)
    assert outcome(fake, cancel=cancel) == expected
    assert fake.killers[0].returncode == -9, "the stuck taskkill was ended"
    assert ("kill", ROOT_PID) in fake.log and fake.root.returncode == -9


@pytest.mark.parametrize("cancel,expected", [(False, TimeoutError), (True, "cancelled")], ids=["timeout", "cancel"])
@pytest.mark.parametrize("error", [PermissionError(13, "Access is denied"), OSError(6, "The handle is invalid")],
                         ids=["denied", "bad-handle"])
def test_an_os_error_in_cleanup_keeps_the_commands_own_exception(machine, error, cancel, expected):
    fake = machine(taskkill="missing", root_kill_error=error, root_pipes_held=True)
    assert outcome(fake, cancel=cancel) == expected
    assert ("kill", ROOT_PID) in fake.log


@pytest.fixture
def groups(monkeypatch):
    killed = []
    monkeypatch.setattr(connection_setup.os, "killpg", lambda pid, sig: killed.append((pid, sig)))
    return killed


@pytest.mark.parametrize("cancel,expected", [(False, TimeoutError), (True, "cancelled")], ids=["timeout", "cancel"])
def test_a_detached_posix_installer_ends_with_everything_it_started(machine, groups, cancel, expected):
    """A vendor script run detached leads its own session; its download child kept the pipes. The whole group ends,
    and setup gets its timeout or cancel back instead of waiting on the pipes."""
    fake = machine(windows=False, root_pipes_held=True)

    async def scenario():
        task = asyncio.create_task(connection_setup.command("/bin/bash", "install.sh", timeout=60 if cancel else 0.01,
                                                            detached=True))
        if cancel:
            await fake.root.communicating.wait()
            task.cancel()
        done, _ = await asyncio.wait({task}, timeout=GUARD_S)
        if not done:
            return "still waiting"
        return "cancelled" if task.cancelled() else type(task.exception())

    assert asyncio.run(scenario()) == expected
    assert groups == [(ROOT_PID, signal.SIGTERM), (ROOT_PID, signal.SIGKILL)]  # first the script tidies up after itself
    assert taskkill_calls(fake) == []


def test_a_finished_detached_command_leaves_what_it_started(machine, groups):
    fake = machine(windows=False, root_hangs=False)
    assert asyncio.run(connection_setup.command("/bin/bash", "install.sh", detached=True)) == (0, "ok", "")
    assert groups == [] and ("kill", ROOT_PID) not in fake.log


def test_a_posix_root_whose_pipes_stay_open_doesnt_hold_setup(machine, groups):
    fake = machine(windows=False, root_pipes_held=True)
    assert outcome(fake, cancel=False) is TimeoutError
    assert ("kill", ROOT_PID) in fake.log and groups == []
