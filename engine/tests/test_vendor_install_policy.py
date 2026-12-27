"""Setup's Install button for a vendor CLI on Windows: the vendor's own install.ps1 runs as a file, and the
default policy of Windows clients (Restricted, every scope Undefined) refuses every script file. The fix lets this one
process run it under RemoteSigned only when no scope set a policy. These tests go through the real setup branch with an
inert script served in place of the vendor's and a fake powershell.exe that applies PowerShell's documented precedence
(about_Execution_Policies). No real installer is fetched or run."""

from __future__ import annotations

import asyncio
import base64
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

import pytest

from fire_engine import connection_setup
from fire_engine.connections import SHIPPED, Library, Shipped
from fire_engine.homes.supervisor import Homes

INERT = {"ps1": b"Write-Output 'inert fake installer'\r\nexit 0\r\n", "sh": b"echo inert fake installer\nexit 0\n"}
URLS = {"claude-code": "https://claude.ai/install.", "codex": "https://chatgpt.com/codex/install.",
        "cursor": "https://x.ai/cli/unified/install."}
# PowerShell 5.1's Get-ExecutionPolicy -List, in its order: Group Policy's two scopes first.
SCOPES = ("MachinePolicy", "UserPolicy", "Process", "CurrentUser", "LocalMachine")
UNSET = {scope: "Undefined" for scope in SCOPES}


@pytest.fixture
def root():
    # A short folder where unix sockets need one (/tmp); Windows' own temp folder there.
    path = Path(tempfile.mkdtemp(prefix="me-", dir=None if os.name == "nt" else "/tmp"))
    os.chmod(path, 0o700)
    yield path
    shutil.rmtree(path, ignore_errors=True)


class Machine:
    """A Windows client as PowerShell 5.1 sees it: one table of scopes, Restricted when none is set."""

    def __init__(self, scopes=None, probe=None):
        self.scopes = {**UNSET, **(scopes or {})}
        self.probe = probe  # None answers; "raise", "timeout", "exit", "garbage" break the probe
        self.calls, self.ran, self.urls = [], [], []

    def effective(self, cli_policy):
        for scope in SCOPES:
            value = cli_policy if scope == "Process" and cli_policy else self.scopes[scope]
            if value != "Undefined":
                return value
        return "Restricted"

    async def command(self, *args, timeout=12, env=None, detached=False):
        args = list(args)
        self.calls.append(args)
        assert args[0] == "powershell.exe" and "-NoProfile" in args
        assert not any("Set-ExecutionPolicy" in a or "Bypass" in a for a in args)
        if "-EncodedCommand" in args:
            assert not detached
            script = base64.b64decode(args[args.index("-EncodedCommand") + 1]).decode("utf-16le")
            assert script.startswith("Get-ExecutionPolicy -List ")  # read only: nothing is set
            if self.probe == "raise":
                raise OSError("powershell.exe is unavailable")
            if self.probe == "timeout":
                raise TimeoutError()
            if self.probe == "exit":
                return 1, "", "Get-ExecutionPolicy : not recognized"
            if self.probe == "garbage":
                return 0, "#< CLIXML\r\n", ""
            # PowerShell's own table, in its order, CRLF as on Windows.
            return 0, "".join(f"{scope}={value}\r\n" for scope, value in self.scopes.items()), ""
        assert args[-2] == "-Command" and len(args) in (4, 6)
        path = Path(re.fullmatch(r"\$ProgressPreference = 'SilentlyContinue'; & '([^']+)'; if .*; exit 0", args[-1])[1])
        assert detached and env == {"NON_INTERACTIVE": "1"}
        cli_policy = args[args.index("-ExecutionPolicy") + 1] if "-ExecutionPolicy" in args else None
        if self.effective(cli_policy) in ("Restricted", "AllSigned"):
            return 1, "", f"File {path} cannot be loaded because running scripts is disabled on this system."
        # The file the vendor served, unchanged: the command carries only its path, never its contents.
        assert path.name == "install.ps1" and path.read_bytes() == INERT["ps1"]
        self.ran.append(path.read_bytes())
        return 0, "inert fake installer\r\n", ""


def serve(machine, suffix):
    class Response:
        def __init__(self, url):
            machine.urls.append(url.full_url)
        def __enter__(self):
            return self
        def __exit__(self, *exc):
            return False
        def read(self, size=-1):
            return INERT[suffix]
    return lambda url, timeout=None, context=None: Response(url)


class _Sys:
    """This module's view of sys with another platform; the rest of the process keeps the real one."""

    def __init__(self, platform):
        self.platform = platform

    def __getattr__(self, name):
        return getattr(sys, name)


def as_platform(monkeypatch, name):
    from fire_engine import desktop_platform
    monkeypatch.setattr(connection_setup, "sys", _Sys(name))
    monkeypatch.setattr(desktop_platform, "sys", _Sys(name))  # the platform layer names the platform from it
    monkeypatch.setattr(desktop_platform.platform, "machine", lambda: "x86_64")


def press_install(root, key):
    """The person presses Install on the app's row: the real act → _act → vendor_install branch, as a job."""
    library = Library(root, shipped={key: Shipped(SHIPPED[key].id, SHIPPED[key].name, SHIPPED[key].agent,
                                                  SHIPPED[key].program_env, lambda: None, lambda: False,
                                                  SHIPPED[key].missing)})
    setup = connection_setup.ConnectionSetup(Homes(root, root / "engine-state", library=library))

    async def run():
        assert (await setup.connect(key))[0] == 200  # not on this machine: the row offers Install
        row = next(row for row in await setup.listing() if row["id"] == key)
        assert row["action"] == "install"
        assert (await setup.act(key, "install"))[0] == 200
        await setup.jobs[key]
        return setup.pending[key]

    return asyncio.run(asyncio.wait_for(run(), 10))


def windows(monkeypatch, machine):
    as_platform(monkeypatch, "win32")
    monkeypatch.setattr(connection_setup, "command", machine.command)
    monkeypatch.setattr(connection_setup.needed, "here", lambda need: {})  # test_needed.py has it
    monkeypatch.setattr(connection_setup.urllib.request, "urlopen", serve(machine, "ps1"))


BLOCKED = "This computer blocks Claude Code’s installer"


@pytest.mark.parametrize("key", ["claude-code", "codex", "cursor"])
def test_default_windows_policy_runs_the_vendor_script_in_this_process_only(root, monkeypatch, key):
    machine = Machine()
    windows(monkeypatch, machine)
    assert press_install(root, key)[0] == "installing"  # no failure: the job finished and setup waits for the app
    assert machine.urls == [URLS[key] + "ps1"]
    probe, run = machine.calls
    assert probe[:4] == ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand"]
    assert run[:5] == ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "RemoteSigned", "-Command"]
    assert machine.ran == [INERT["ps1"]]


def test_without_the_fix_the_default_policy_refuses_the_script(root, monkeypatch):
    """The bug as the fake models it: the old argv, no policy named, on a client where no scope is set."""
    machine = Machine()
    code, _, error = asyncio.run(machine.command("powershell.exe", "-NoProfile", "-Command",
                                                 connection_setup.quiet_script(root / "install.ps1", []),
                                                 env={"NON_INTERACTIVE": "1"}, detached=True))
    assert code == 1 and "running scripts is disabled" in error


@pytest.mark.parametrize("scopes", [
    {"CurrentUser": "Restricted"},              # chosen by the user, even if it equals the default
    {"LocalMachine": "AllSigned"},              # chosen by an administrator
    {"MachinePolicy": "AllSigned"},             # Group Policy
    {"UserPolicy": "Restricted"},               # Group Policy, per user
    {"Process": "AllSigned"},                   # PSExecutionPolicyPreference inherited by Fire
])
def test_a_configured_restriction_is_kept(root, monkeypatch, scopes):
    machine = Machine(scopes)
    windows(monkeypatch, machine)
    assert press_install(root, "claude-code") == ("retry-install", BLOCKED)
    run = machine.calls[-1]
    assert run == ["powershell.exe", "-NoProfile", "-Command", run[-1]]
    assert machine.ran == []


@pytest.mark.parametrize("scopes", [{"CurrentUser": "RemoteSigned"}, {"LocalMachine": "Unrestricted"},
                                    {"MachinePolicy": "RemoteSigned"}])
def test_a_configured_permission_runs_under_that_policy_unchanged(root, monkeypatch, scopes):
    machine = Machine(scopes)
    windows(monkeypatch, machine)
    assert press_install(root, "codex")[0] == "installing"
    run = machine.calls[-1]
    assert run == ["powershell.exe", "-NoProfile", "-Command", run[-1]]
    assert machine.ran == [INERT["ps1"]]


@pytest.mark.parametrize("failure", ["raise", "timeout", "exit", "garbage"])
def test_a_failed_probe_adds_nothing(root, monkeypatch, failure):
    machine = Machine(probe=failure)
    windows(monkeypatch, machine)
    assert press_install(root, "claude-code") == ("retry-install", BLOCKED)
    run = machine.calls[-1]
    assert run == ["powershell.exe", "-NoProfile", "-Command", run[-1]]
    assert machine.ran == []


@pytest.mark.skipif(not Path("/bin/bash").is_file(), reason="these controls run the real /bin/bash")
@pytest.mark.parametrize("system", ["darwin", "linux"])
def test_mac_and_linux_run_the_inert_shell_script_with_bash_and_no_probe(root, monkeypatch, system):
    as_platform(monkeypatch, system)
    machine = Machine()
    monkeypatch.setattr(connection_setup.urllib.request, "urlopen", serve(machine, "sh"))
    real = connection_setup.command
    calls = []

    async def command(*args, **kwargs):
        calls.append(list(args))
        return await real(*args, **kwargs)  # the real launcher: bash runs the inert script

    monkeypatch.setattr(connection_setup, "command", command)
    assert press_install(root, "claude-code")[0] == "installing"
    assert machine.urls == ["https://claude.ai/install.sh"]
    (run,) = calls
    assert run[0] == "/bin/bash" and run[1].endswith("install.sh") and len(run) == 2


def test_a_failed_update_says_so_as_a_failed_install_does(monkeypatch, caplog):
    """An app that is already here is updated by its owner's command; when that fails the log says why."""
    ran = []

    async def command(*args, timeout=12, env=None, detached=False):
        ran.append(args)
        return 1, "", "no space left on device"
    monkeypatch.setattr(connection_setup, "command", command)
    monkeypatch.setattr(connection_setup.desktop, "registered_app", lambda name: None)
    with pytest.raises(RuntimeError, match="Disk full. Free up space"):
        asyncio.run(connection_setup.vendor_install("claude-code", str(Path("/nowhere/.local/bin/claude"))))
    assert ran == [(str(Path("/nowhere/.local/bin/claude")), "update")]
    assert "claude-code: its installer ended with 1: no space left on device" in caplog.text
