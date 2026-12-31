"""Apps the user opens from Fire on Windows outlive Fire (fire_engine/desktop_platform.launch_outside): a relay is created
with the shell as its parent (PROC_THREAD_ATTRIBUTE_PARENT_PROCESS), so it and what it opens take the shell's job, not
the broker's kill-on-close job, and sit outside the engine tree that taskkill /T ends. Fire's own engine, bridges and
workers keep both. Runs on any machine: the Win32 calls are a recorder, and nothing is launched."""

from __future__ import annotations

import asyncio
import ctypes
import importlib.util
import os
import re
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from fire_engine import connection_setup
from fire_engine import connections as lib
from fire_engine import desktop_platform as desktop

ENGINE = Path(__file__).resolve().parents[1]
BROKER = ENGINE.parent / "apps" / "desktop" / "broker.py"
SHELL_WINDOW, SHELL_PID, SHELL_HANDLE, PROCESS, THREAD = 0x10010, 4242, 0x3A0, 0x500, 0x504


class Win32:
    """Records every call launch_outside makes and answers as Windows would."""

    def __init__(self, *, window=SHELL_WINDOW, pid=SHELL_PID, opened=SHELL_HANDLE, create_error=0, waited=0,
                 exit_code=0):
        self.window, self.pid, self.opened = window, pid, opened
        self.create_error, self.waited, self.exit_code = create_error, waited, exit_code
        self.calls, self.closed, self.error, self.attributes = [], [], 0, None
        self.user32 = SimpleNamespace(GetShellWindow=self.GetShellWindow,
                                      AllowSetForegroundWindow=lambda pid: self.calls.append(("allow", pid)),
                                      GetWindowThreadProcessId=self.GetWindowThreadProcessId)
        self.kernel32 = SimpleNamespace(**{name: getattr(self, name) for name in (
            "OpenProcess", "InitializeProcThreadAttributeList", "UpdateProcThreadAttribute",
            "DeleteProcThreadAttributeList", "CreateProcessW", "ResumeThread", "WaitForSingleObject", "GetExitCodeProcess",
            "CloseHandle", "DuplicateHandle", "GetCurrentProcess")})

    def os_handle(self, fd):
        return 0x700 + fd

    def GetCurrentProcess(self):
        return -1

    def DuplicateHandle(self, source, handle, target, copy, access, inherit, options):
        self.calls.append(("DuplicateHandle", source, getattr(handle, "value", handle), target, inherit, options))
        if copy is not None:
            copy._obj.value = 0x900
        return 1

    def last_error(self):
        return self.error

    def GetShellWindow(self):
        self.calls.append(("GetShellWindow",))
        return self.window

    def GetWindowThreadProcessId(self, window, pid):
        self.calls.append(("GetWindowThreadProcessId", window))
        pid._obj.value = self.pid
        return 7

    def OpenProcess(self, access, inherit, pid):
        self.calls.append(("OpenProcess", access, inherit, pid))
        self.error = 0 if self.opened else 5
        return self.opened

    def InitializeProcThreadAttributeList(self, buffer, count, flags, size):
        self.calls.append(("InitializeProcThreadAttributeList", buffer is None, count, flags))
        if buffer is None:
            size._obj.value = 48
            self.error = 122  # ERROR_INSUFFICIENT_BUFFER, as documented for the sizing call
            return 0
        assert ctypes.sizeof(buffer) == 48
        self.attributes = buffer
        return 1

    def UpdateProcThreadAttribute(self, buffer, flags, attribute, value, size, previous, returned):
        assert buffer is self.attributes
        self.calls.append(("UpdateProcThreadAttribute", flags, attribute, value._obj.value, size, previous, returned))
        return 1

    def DeleteProcThreadAttributeList(self, buffer):
        assert buffer is self.attributes
        self.calls.append(("DeleteProcThreadAttributeList",))

    def CreateProcessW(self, application, line, process_attributes, thread_attributes, inherit, flags, environment,
                       cwd, startup, information):
        info = startup._obj
        self.calls.append(("CreateProcessW", application, line.value, process_attributes, thread_attributes, inherit,
                           flags, environment, cwd, info.StartupInfo.cb, ctypes.sizeof(info),
                           info.lpAttributeList == ctypes.addressof(self.attributes)))
        if self.create_error:
            self.error = self.create_error
            return 0
        information._obj.dwProcessId = 4321
        information._obj.hProcess, information._obj.hThread = PROCESS, THREAD
        return 1

    def ResumeThread(self, handle):
        self.calls.append(("resume", handle))
        return 1

    def WaitForSingleObject(self, handle, milliseconds):
        self.calls.append(("WaitForSingleObject", handle, milliseconds))
        self.error = 6 if self.waited == 0xFFFFFFFF else 0
        return self.waited

    def GetExitCodeProcess(self, handle, code):
        self.calls.append(("GetExitCodeProcess", handle))
        code._obj.value = self.exit_code
        return 1

    def CloseHandle(self, handle):
        self.closed.append(handle)
        return 1

    def created(self):
        return next(call for call in self.calls if call[0] == "CreateProcessW")


@pytest.fixture
def no_startfile(monkeypatch):
    opened = []
    monkeypatch.setattr(os, "startfile", lambda target, *, show_cmd: opened.append((target, show_cmd)), raising=False)
    return opened


@pytest.fixture
def pythonw(tmp_path, monkeypatch):
    base = tmp_path / "Python 3.12 Zoë"
    base.mkdir()
    (base / "python.exe").write_bytes(b"MZ")
    (base / "pythonw.exe").write_bytes(b"MZ")
    venv = tmp_path / "venv" / "Scripts"
    venv.mkdir(parents=True)
    (venv / "python.exe").write_bytes(b"MZ")
    monkeypatch.setattr(sys, "_base_executable", str(base / "python.exe"), raising=False)
    monkeypatch.setattr(sys, "executable", str(venv / "python.exe"))
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path / "Zoë"))
    return base / "pythonw.exe"


TARGET = r"C:\Users\Zoë\AppData\Local\Programs\Orca\Orca.exe"


def test_the_relay_is_a_child_of_the_shell_with_no_breakaway_and_no_inherited_handles(pythonw, no_startfile):
    api = Win32()
    desktop.launch_outside(TARGET, api=api)
    assert api.calls[:4] == [("GetShellWindow",), ("GetWindowThreadProcessId", SHELL_WINDOW),
                             ("OpenProcess", 0x0080, False, SHELL_PID),  # PROCESS_CREATE_PROCESS only
                             ("InitializeProcThreadAttributeList", True, 1, 0)]
    assert ("UpdateProcThreadAttribute", 0, 0x00020000, SHELL_HANDLE, ctypes.sizeof(ctypes.c_void_p), None, None) \
        in api.calls
    _, application, line, process_attributes, thread_attributes, inherit, flags, environment, cwd, cb, size, listed = \
        api.created()
    assert application == str(pythonw) and Path(application).is_absolute()  # no search for the relay's program
    assert process_attributes is None and thread_attributes is None and environment is None
    assert inherit is False and listed and cb == size
    assert flags == 0x00080000 | 0x00000400 | 0x08000000 | 0x4  # extended, unicode, no console, suspended
    assert not flags & 0x01000000  # never CREATE_BREAKAWAY_FROM_JOB: Fire's job is not asked to let anything go
    assert line == subprocess.list2cmdline([str(pythonw), "-I", "-c", desktop._RELAY, TARGET])
    assert api.calls.index(("allow", 4321)) < api.calls.index(("resume", THREAD))
    assert cwd == str(Path.home())  # a payload folder is never the cwd of an app that outlives it
    assert ("DeleteProcThreadAttributeList",) in api.calls
    assert ("WaitForSingleObject", PROCESS, 30000) in api.calls and ("GetExitCodeProcess", PROCESS) in api.calls
    assert sorted(api.closed) == sorted([SHELL_HANDLE, THREAD, PROCESS])
    assert not no_startfile  # nothing opened from inside Fire's job


def test_the_relay_hands_its_one_argument_to_shell_execute(monkeypatch):
    opened = []
    monkeypatch.setattr(os, "startfile", lambda target, *, show_cmd: opened.append((target, show_cmd)), raising=False)
    monkeypatch.setattr(sys, "argv", ["-c", "claude://code/new"])
    exec(compile(desktop._RELAY, "<relay>", "exec"), {})
    assert opened == [("claude://code/new", 9)]


def test_the_relay_is_the_base_windowless_interpreter_when_there_is_one(pythonw, monkeypatch):
    assert desktop._relay_python() == pythonw
    pythonw.unlink()
    monkeypatch.setattr(sys, "_base_executable", None, raising=False)
    assert desktop._relay_python() == Path(sys.executable)


def test_a_launch_that_failed_in_the_relay_is_an_error(pythonw, no_startfile):
    api = Win32(exit_code=1)
    with pytest.raises(OSError, match="could not open"):
        desktop.launch_outside("ms-unknown://x", api=api)
    assert sorted(api.closed) == sorted([SHELL_HANDLE, THREAD, PROCESS]) and not no_startfile


def test_a_relay_still_waiting_for_consent_counts_as_opened(pythonw, no_startfile):
    api = Win32(waited=0x102)
    desktop.launch_outside(r"C:\Users\Zoë\AppData\Roaming\Fire\installers\orca-windows-setup.exe", wait=2,
                           api=api)
    assert ("WaitForSingleObject", PROCESS, 2000) in api.calls
    assert not any(call[0] == "GetExitCodeProcess" for call in api.calls) and PROCESS in api.closed


def test_a_failed_wait_is_an_error(pythonw, no_startfile):
    api = Win32(waited=0xFFFFFFFF)
    with pytest.raises(OSError):
        desktop.launch_outside(TARGET, api=api)
    assert PROCESS in api.closed and not no_startfile


@pytest.mark.parametrize("api", [Win32(window=0), Win32(pid=0), Win32(opened=0), Win32(create_error=5)],
                         ids=["no shell window", "no shell process", "shell refused", "parent refused"])
def test_without_a_shell_to_parent_it_opens_as_before_inside_fire(pythonw, no_startfile, api, caplog):
    desktop.launch_outside(TARGET, api=api)
    assert no_startfile == [(TARGET, 9)]
    assert "closes with Fire" in caplog.text and TARGET not in caplog.text
    assert SHELL_HANDLE in api.closed or not any(call[0] == "CreateProcessW" for call in api.calls)


def test_the_fallback_log_never_holds_the_link(pythonw, no_startfile, caplog):
    link = "https://auth.example.invalid/oauth/authorize?client_id=fire&code=oauth-secret-4711&state=st-0815"
    desktop.launch_outside(link, api=Win32(window=0))
    desktop.launch_outside(link, api=Win32(opened=0))
    desktop.launch_outside(link, api=Win32(create_error=5))
    assert no_startfile == [(link, 9)] * 3 and len(caplog.records) == 3
    for secret in ("oauth-secret-4711", "st-0815", "client_id", "auth.example.invalid"):
        assert secret not in caplog.text


def test_a_real_creation_error_is_raised_not_retried_inside_fire(pythonw, no_startfile):
    api = Win32(create_error=2)
    with pytest.raises(OSError):
        desktop.launch_outside(TARGET, api=api)
    assert not no_startfile and ("DeleteProcThreadAttributeList",) in api.calls and api.closed == [SHELL_HANDLE]


# Setup's buttons: every Windows path that opens the user's app, its installer or a link goes through the relay.


@pytest.fixture
def windows(monkeypatch):
    launched = []
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(connection_setup.desktop, "launch_outside", lambda target: launched.append(str(target)))

    def refuse(*args, **kwargs):
        raise AssertionError("opened inside Fire's job")
    monkeypatch.setattr(os, "startfile", refuse, raising=False)
    monkeypatch.setattr(subprocess, "Popen", refuse)
    return launched


def test_open_orca_opens_the_installed_exe_outside_fire(windows, tmp_path, monkeypatch):
    exe = tmp_path / "Programs" / "Orca" / "Orca.exe"
    exe.parent.mkdir(parents=True)
    exe.write_bytes(b"MZ")
    monkeypatch.setattr(connection_setup.desktop, "registered_app", lambda name: exe if name == "orca" else None)
    asyncio.run(connection_setup.open_app("orca"))
    assert windows == [str(exe)]


def test_a_packaged_app_opens_its_manifest_executable_outside_fire(windows, tmp_path, monkeypatch):
    package = tmp_path / "WindowsApps" / "Claude_1.0.0.0_x64__pzs8sxrjxfjjc"
    package.mkdir(parents=True)
    (package / "AppxManifest.xml").write_text(
        '<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"><Applications>'
        '<Application Id="Claude" Executable="app\\Claude.exe"/></Applications></Package>')
    monkeypatch.setattr(connection_setup.desktop, "registered_app", lambda name: package)
    asyncio.run(connection_setup.open_app("claude"))
    assert windows == [str(package / "app\\Claude.exe")]


def test_an_apps_own_page_opens_and_without_it_the_app(windows, tmp_path, monkeypatch):
    """Hermes' Sign in: its window at its providers, where a program answers its link."""
    exe = tmp_path / "Hermes Agent.exe"
    exe.write_bytes(b"MZ")
    monkeypatch.setattr(connection_setup.desktop, "registered_app", lambda name: exe)
    page = connection_setup.acp_agents.sign_in("hermes")["login"]["page"]
    asyncio.run(connection_setup.open_app("hermes", page))
    assert windows == [page] and page.startswith("hermes://")

    def answered_by_nothing(target):
        if str(target) == page:
            raise OSError("no program for it")
        windows.append(str(target))
    monkeypatch.setattr(connection_setup.desktop, "launch_outside", answered_by_nothing)
    asyncio.run(connection_setup.open_app("hermes", page))
    assert windows == [page, str(exe)]


def test_an_app_alias_names_its_program():
    """The link behind ...\\Microsoft\\WindowsApps\\hermes.exe, as Windows 11 gave it."""
    words = "NousResearch.HermesBundled_e60prshbsznhj\0NousResearch.HermesBundled_e60prshbsznhj!HermesBundled\0C:\\P\\bin\\hermes.exe\x000\0"
    data = (3).to_bytes(4, "little") + words.encode("utf-16-le")
    link = (0x8000001B).to_bytes(4, "little") + len(data).to_bytes(2, "little") + b"\0\0" + data
    assert str(desktop.alias_program(link)) == "C:\\P\\bin\\hermes.exe"
    assert desktop.alias_program((0xA000000C).to_bytes(4, "little") + link[4:]) is None  # an ordinary link
    assert desktop.alias_program(link[:12]) is None


@pytest.mark.usefixtures("pretended_system_has_its_chip")
def test_install_orca_and_links_open_outside_fire(windows, tmp_path, monkeypatch):
    installer = tmp_path / "orca-windows-setup.exe"
    monkeypatch.setattr(connection_setup, "_fetch_orca", lambda: installer)
    asyncio.run(connection_setup.install_orca())
    asyncio.run(connection_setup.open_url("https://example.invalid/sign-in"))
    assert windows == [str(installer), "https://example.invalid/sign-in"]


def test_a_failed_open_is_the_same_error_the_buttons_already_handle(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")

    def fail(target):
        raise OSError("The system could not open it (2).")
    monkeypatch.setattr(connection_setup.desktop, "launch_outside", fail)
    with pytest.raises(OSError):
        asyncio.run(connection_setup.open_url("claude://code/new"))


# Fire keeps its own children: the job and the tree kill are unchanged, and nothing else may leave them.


def test_the_broker_job_still_kills_everything_fire_starts(monkeypatch):
    spec = importlib.util.spec_from_file_location("broker_under_test", BROKER)
    broker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(broker)
    seen = {}

    def function(result=1, record=None):
        def call(*args):
            if record:
                record(*args)
            return result
        return call
    kernel = SimpleNamespace(
        CreateJobObjectW=function(0x77), GetCurrentProcess=function(-1),
        SetInformationJobObject=function(1, lambda job, kind, limits, size: seen.update(
            kind=kind, flags=limits._obj.basic.flags)),
        AssignProcessToJobObject=function(1, lambda job, process: seen.update(assigned=(job, process))))
    monkeypatch.setattr(ctypes, "WinDLL", lambda name, use_last_error=False: kernel, raising=False)
    monkeypatch.setattr(ctypes, "get_last_error", lambda: 0, raising=False)
    broker.own_windows_job()
    assert seen == {"kind": 9, "flags": 0x2000, "assigned": (0x77, -1)}  # KILL_ON_JOB_CLOSE, no breakaway of any kind
    source = BROKER.read_text()
    assert '["taskkill.exe", "/F", "/T", "/PID", str(active.pid)]' in source


def test_only_the_user_facing_opens_leave_fire():
    """The parent attribute and the launcher stay in one place, and only setup's buttons call it."""
    callers, parents = set(), set()
    for path in (ENGINE / "fire_engine").rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        if "launch_outside(" in text or "launch_outside," in text:
            callers.add(path.name)
        if re.search(r"0x0*20000\b|PARENT_PROCESS|BREAKAWAY|0x0*1000000\b", text):
            parents.add(path.name)
    for path in (ENGINE / "connections").rglob("*.py"):
        assert not re.search(r"launch_outside|PARENT_PROCESS|BREAKAWAY", path.read_text(encoding="utf-8")), path
    assert callers == {"desktop_platform.py"}  # setup's buttons reach it through open_link and open_app
    assert parents == {"desktop_platform.py"}


def test_a_store_app_is_found_without_starting_powershell(tmp_path, monkeypatch):
    """One PowerShell for each app made every look at the apps take longer than the setup command waits."""
    here = tmp_path / "WindowsApps/OpenAI.Codex_1.2.0.0_x64__2p2nqsd0c76g0"
    here.mkdir(parents=True)
    packages = {"OpenAI.Codex.Helper_1.0.0.0_x64__2p2nqsd0c76g0": tmp_path, "Claude_1.0.0.0_x64__pzs8sxrjxfjjc": tmp_path / "gone",
                "OpenAI.Codex_1.1.0.0_x64__2p2nqsd0c76g0": None, here.name: here}

    class Key(str):
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

    class Registry:
        HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE = "HKCU", "HKLM"

        def OpenKey(self, parent, name):  # noqa: N802 (winreg's own names)
            if (parent, name) != ("HKCU", desktop.STORE_PACKAGES) and parent != desktop.STORE_PACKAGES:
                raise FileNotFoundError(name)
            return Key(name)

        def QueryInfoKey(self, key):  # noqa: N802
            return len(packages), 0, 0

        def EnumKey(self, key, index):  # noqa: N802
            return list(packages)[index]

        def QueryValueEx(self, key, name):  # noqa: N802
            if name != "PackageRootFolder" or packages[key] is None:
                raise FileNotFoundError(name)
            return str(packages[key]), 1

    def refuse(*args, **kwargs):
        raise AssertionError("a program was started")
    monkeypatch.setitem(sys.modules, "winreg", Registry())
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr(subprocess, "run", refuse)
    monkeypatch.setattr(subprocess, "Popen", refuse)
    hermes = tmp_path / "WindowsApps/NousResearch.HermesBundled_1.1.0.0_x64__e60prshbsznhj"
    (hermes / "app/resources").mkdir(parents=True)
    packages[hermes.name] = hermes
    assert desktop._registered_app("hermes", "win32", -2) == hermes
    monkeypatch.setattr(lib.desktop, "registered_app", lambda app: hermes)
    monkeypatch.setattr(lib.desktop, "for_system", lambda *, mac, windows, linux: windows)
    assert lib._resources("hermes") == hermes / "app/resources"  # a Store package has the app in a folder of its own
    assert desktop._registered_app("codex", "win32", -2) == here
    assert desktop._registered_app("claude", "win32", -2) is None


def _bridge(api, monkeypatch, **options):
    monkeypatch.setattr(sys, "platform", "win32")
    started = []
    monkeypatch.setattr(desktop.subprocess, "Popen", lambda *args, **kwargs: started.append((args, kwargs)) or "inside")
    return (*desktop.start_bridge(["C:\\py.exe", "-m", "bridge"], cwd="C:\\engine", env={"A": "1", "B": "ø"}, log=7,
                                  api=api, **options), started)


def test_a_shipped_bridge_starts_outside_fires_job_with_only_its_log(monkeypatch):
    api = Win32()
    proc, outlives, started = _bridge(api, monkeypatch, outlives=True)
    assert outlives and proc.pid == 4321 and not started
    created = api.created()
    assert created[1:3] == ("C:\\py.exe", "C:\\py.exe -m bridge") and created[8] == "C:\\engine"
    assert created[7][:] == "A=1\0B=ø\0\0\0" and created[5] is True  # its own environment; it inherits
    assert [call[2:4] for call in api.calls if call[0] == "UpdateProcThreadAttribute"] == [
        (0x00020000, SHELL_HANDLE), (0x00020002, 0x900)]  # the shell is its parent, the log is all it inherits
    assert [call[1:] for call in api.calls if call[0] == "DuplicateHandle"] == [
        (-1, 0x707, SHELL_HANDLE, True, 2), (SHELL_HANDLE, 0x900, None, False, 1)]  # and the shell doesn't keep it
    api.waited, api.exit_code = 0x102, 3
    assert proc.poll() is None and proc.returncode is None
    api.waited = 0
    assert proc.wait() == 3 == proc.returncode


@pytest.mark.parametrize("outlives, window", [(False, SHELL_WINDOW), (True, 0)])
def test_any_other_bridge_or_one_without_a_shell_ends_with_fire(monkeypatch, outlives, window):
    proc, stays, started = _bridge(Win32(window=window), monkeypatch, outlives=outlives)
    assert (proc, stays) == ("inside", False) and len(started) == 1


@pytest.mark.parametrize("found, path, line", [
    ("C:\\VS Code\\bin\\code.CMD", "C:\\R&D 100%\\a!b.md",
     '"C:\\Windows\\System32\\cmd.exe" /d /v:off /s /c ""C:\\VS Code\\bin\\code.CMD" "C:\\R&D 100%\\a!b.md""'),
    ("C:\\zed.exe", "C:\\a b", 'C:\\zed.exe "C:\\a b"'),
])
@pytest.mark.parametrize("waited, code, answer", [(0, 0, 0), (0, 2, 2), (0x102, 0, 0)])
def test_an_app_the_user_added_is_found_as_windows_does_and_opens_outside_fire(
        monkeypatch, found, path, line, waited, code, answer):
    monkeypatch.setenv("SystemRoot", "C:\\Windows")
    monkeypatch.setattr(desktop.shutil, "which", lambda name: found)
    monkeypatch.setattr(desktop.os.path, "join", lambda *parts: "\\".join(map(str, parts)))
    api = Win32(waited=waited, exit_code=code)
    assert desktop._open_command(["code", path], 0.05, api) == answer
    assert api.created()[2] == line


def test_an_app_that_is_not_there_does_not_open(monkeypatch):
    monkeypatch.setattr(desktop.shutil, "which", lambda name: None)
    with pytest.raises(FileNotFoundError):
        desktop._open_command(["code", "C:\\a"], 0.05, Win32())
