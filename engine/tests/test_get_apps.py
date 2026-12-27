"""Setup's Get for goose, Hermes and Pi: the maker's own release or script, checked, for this user only; and Pi's own
setup: its next step in words, and that nobody is signed in."""
import asyncio
import contextlib
import hashlib
import io
import json
import os
import sys
import tarfile
import zipfile
from pathlib import Path

import pytest

from connections.pi import pi_schema
from fire_engine import connection_setup, platform_data, release_app, setup_command
from fire_engine import connections as lib
from fire_engine.connection_setup import ConnectionSetup
from fire_engine.homes.supervisor import Homes
from fire_engine.orca_home import OrcaHome

CELL = {"kind": "release", "repo": "maker/app", "asset": r"app-arm64\.tar\.gz", "program": "app"}


def tarball(*files):
    held = io.BytesIO()
    with tarfile.open(fileobj=held, mode="w:gz") as archive:
        for name, body in files:
            item = tarfile.TarInfo(name)
            item.size = len(body)
            archive.addfile(item, io.BytesIO(body))
    return held.getvalue()


def zipped(*files):
    held = io.BytesIO()
    with zipfile.ZipFile(held, "w") as archive:
        for name, body in files:
            archive.writestr(name, body)
    return held.getvalue()


def release(monkeypatch, name, body, digest=None, url=None):
    """GitHub's answer for the newest release, and the file."""
    asset = {"name": name, "size": len(body), "digest": digest or "sha256:" + hashlib.sha256(body).hexdigest(),
             "browser_download_url": url or f"https://github.com/maker/app/releases/download/v2/{name}"}
    asked = []

    def urlopen(request, timeout, context):
        address = request if isinstance(request, str) else request.full_url
        asked.append(address)
        return contextlib.closing(io.BytesIO(json.dumps({"assets": [asset]}).encode() if "api.github" in address else body))
    monkeypatch.setattr(release_app.urllib.request, "urlopen", urlopen)
    return asked


def test_a_release_program_is_checked_and_placed_alone(tmp_path, monkeypatch):
    asked = release(monkeypatch, "app-arm64.tar.gz", tarball(("./README", b"x"), ("./app", b"#!/bin/sh\nexit 0\n")))
    target = release_app.install(CELL, tmp_path)
    assert target == tmp_path / ".local/bin/app" and target.read_bytes() == b"#!/bin/sh\nexit 0\n"
    assert os.access(target, os.X_OK) and [p.name for p in target.parent.iterdir()] == ["app"]
    assert asked == ["https://api.github.com/repos/maker/app/releases/latest",
                     "https://github.com/maker/app/releases/download/v2/app-arm64.tar.gz"]


def test_a_windows_release_is_a_zip_with_a_folder(tmp_path, monkeypatch):
    release(monkeypatch, "app-x64.zip", zipped(("app-package/app.exe", b"MZ")))
    target = release_app.install({**CELL, "asset": r"app-x64\.zip", "program": "app.exe"}, tmp_path)
    assert target.name == "app.exe" and target.read_bytes() == b"MZ"


@pytest.mark.parametrize("why, given", [
    ("another file came", {"digest": "sha256:" + "0" * 64}),
    ("no checksum", {"digest": "md5:1"}),
    ("another address", {"url": "https://example.invalid/app-arm64.tar.gz"})])
def test_nothing_is_placed_that_was_not_checked(tmp_path, monkeypatch, why, given):
    release(monkeypatch, "app-arm64.tar.gz", tarball(("app", b"x")), **given)
    with pytest.raises(RuntimeError):
        release_app.install(CELL, tmp_path)
    assert not (tmp_path / ".local/bin/app").exists(), why


def test_another_program_of_that_name_stays(tmp_path, monkeypatch):
    asked = release(monkeypatch, "app-arm64.tar.gz", tarball(("app", b"new")))
    other = tmp_path / ".local/bin/app"
    other.parent.mkdir(parents=True)
    other.write_bytes(b"another maker's")
    with pytest.raises(RuntimeError, match="Another program is already at"):
        release_app.install(CELL, tmp_path)
    assert other.read_bytes() == b"another maker's" and not asked


@pytest.mark.parametrize("body", [tarball(("other", b"x")), b"not an archive"])
def test_a_download_without_the_program_leaves_nothing(tmp_path, monkeypatch, body):
    release(monkeypatch, "app-arm64.tar.gz", body)
    with pytest.raises(RuntimeError, match="download"):
        release_app.install(CELL, tmp_path)
    assert list((tmp_path / ".local/bin").iterdir()) == []


# ── what Get runs ────────────────────────────────────────────────────────────


class Page(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def scripts(monkeypatch, node="v22.19.0"):
    """The makers' scripts, recorded; the only program that answers is Node.js."""
    seen, ran = [], []

    def urlopen(request, timeout, context):
        seen.append(request.full_url)
        return Page(b"exit 0\n")

    async def command(*args, **kwargs):
        if args[1:] == ("--version",):
            return 0, node + "\n", ""
        ran.append((args, kwargs))
        return 0, "", ""

    async def unset():
        return False
    monkeypatch.setattr(connection_setup.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(connection_setup, "command", command)
    monkeypatch.setattr(connection_setup, "policy_unset", unset)
    monkeypatch.setattr(connection_setup, "find_programs", lambda name: [f"/tools/{name}"] if node else [])
    monkeypatch.setattr(connection_setup.desktop, "download_tls_context", lambda: None)  # test_download_tls.py has it
    monkeypatch.setattr(connection_setup, "program_env", lambda program: {"PATH": "/tools:/usr/bin"})
    return seen, ran


@pytest.mark.usefixtures("pretended_system_has_its_chip")
@pytest.mark.parametrize("system, suffix, quiet", [("darwin", "sh", "--non-interactive"), ("win32", "ps1", "-NonInteractive")])
def test_hermes_and_pi_come_by_their_makers_scripts(monkeypatch, system, suffix, quiet):
    monkeypatch.setattr(sys, "platform", system)
    seen, ran = scripts(monkeypatch)
    asyncio.run(connection_setup.vendor_install("hermes"))
    asyncio.run(connection_setup.vendor_install("pi"))
    assert seen == [f"https://hermes-agent.nousresearch.com/install.{suffix}", f"https://pi.dev/install.{suffix}"]
    (hermes, how), (pi, needed) = ran
    assert hermes[-1] == quiet and how["timeout"] == 1800  # no question, and time to build its environment
    assert pi[-1].endswith(f"install.{suffix}") and needed["env"] == {"PATH": "/tools:/usr/bin", "NON_INTERACTIVE": "1"}
    assert how["detached"] and needed["detached"]


@pytest.mark.usefixtures("pretended_system_has_its_chip")
@pytest.mark.parametrize("node", [None, "v20.11.1", "v22.9.0"])
def test_pi_says_it_needs_node_and_fetches_nothing(monkeypatch, node):
    monkeypatch.setattr(sys, "platform", "darwin")
    seen, ran = scripts(monkeypatch, node)
    with pytest.raises(RuntimeError, match="Pi needs Node.js 22.19 or newer"):
        asyncio.run(connection_setup.vendor_install("pi"))
    assert not seen and not ran


def test_pi_takes_the_users_newer_node_when_the_systems_old_one_stands_first(monkeypatch, tmp_path):
    """Ubuntu's own Node.js 18 is on every program's PATH; the one nvm keeps is only on the shell's."""
    old, new = tmp_path / "usr/bin", tmp_path / ".nvm/versions/node/v26.15.1/bin"
    for folder, version in ((old, "18.19.1"), (new, "26.15.1")):
        folder.mkdir(parents=True)
        (folder / "node").write_text(f"#!/bin/sh\necho v{version}\n")
        (folder / "node").chmod(0o755)
    monkeypatch.setattr(lib, "PLACES", [])
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("PATH", f"{old}{os.pathsep}/bin")
    assert lib.find_programs("node")[:2] == [str(old / "node"), str(new / "node")]
    env = asyncio.run(connection_setup._needs(connection_setup._app_cell("pi", "darwin", "arm64")))
    assert env["PATH"].split(os.pathsep)[0] == str(new)


def test_pi_runs_on_the_path_of_the_users_shell(monkeypatch, tmp_path):
    """Its launcher takes the first Node.js on the PATH, and only the shell knows the version manager's."""
    node, program = tmp_path / "node/bin", tmp_path / ".local/bin/pi"
    program.parent.mkdir(parents=True)
    program.write_text("#!/bin/sh\n")
    program.chmod(0o755)
    shell = tmp_path / "shell"
    shell.write_text(f'#!/bin/sh\nexport PATH="{program.parent}:{node}:/usr/bin:/bin"\neval "$2"\n')
    shell.chmod(0o755)
    monkeypatch.setattr(lib, "PLACES", [])
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("SHELL", str(shell))
    monkeypatch.setenv("PATH", f"{program.parent}{os.pathsep}/usr/bin")
    lib.rescan()
    assert lib._which("pi") == str(program)
    assert str(node) in lib.program_env(str(program))["PATH"].split(os.pathsep)
    lib.rescan()


@pytest.mark.usefixtures("pretended_system_has_its_chip")
def test_goose_comes_from_its_release(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    seen, ran = scripts(monkeypatch)
    placed = []
    monkeypatch.setattr(release_app, "install", placed.append)
    asyncio.run(connection_setup.vendor_install("goose"))
    assert placed == [platform_data.data()["installers"]["apps"]["goose"]["platforms"]["win-x64"]] and not seen and not ran


def test_goose_on_an_intel_mac_is_the_intel_program():
    assert "x86_64-apple-darwin" in connection_setup._app_cell("goose", "darwin", "x86_64")["asset"]


# ── Pi's setup ───────────────────────────────────────────────────────────────

RPC = """#!{python}
import json, sys
for line in sys.stdin:
    ask = json.loads(line)
    print(json.dumps({{"id": ask["id"], "type": "response", "command": ask["type"], "success": True, "data": {{"models": {models}}}}}), flush=True)
"""


def fake_pi(folder, models):
    program = folder / "pi"
    program.write_text(RPC.format(python=sys.executable, models=models))
    program.chmod(0o755)
    return str(program)


@pytest.fixture
def setup(tmp_path, monkeypatch):
    real = lib.SHIPPED["pi"]
    shipped = {"pi": lib.Shipped(real.id, real.name, real.agent, real.program_env,
                                 lambda: str(tmp_path / "pi") if (tmp_path / "pi").exists() else None, real.here, real.missing)}
    orca = OrcaHome(None, apps=(), runtime_json=tmp_path / "none")
    monkeypatch.setattr(orca, "status", lambda: "closed")
    return ConnectionSetup(Homes(tmp_path, orca_home=orca, library=lib.Library(tmp_path, shipped=shipped)))


@pytest.mark.parametrize("models, needs", [([], "sign-in"), ([{"id": "one"}], None)])
def test_pi_with_no_model_has_nobody_signed_in(tmp_path, models, needs):
    assert asyncio.run(connection_setup.account("pi", fake_pi(tmp_path, models))) == (needs, None)


def test_an_installer_of_four_minutes_ends_without_asking_to_install_again(setup, monkeypatch):
    """Hermes takes that long; the app is looked for next, a few seconds later."""
    now = [1000.0]
    monkeypatch.setattr(connection_setup.time, "monotonic", lambda: now[0])

    async def installer(key, existing=None):
        now[0] += 240
    monkeypatch.setattr(connection_setup, "vendor_install", installer)
    monkeypatch.setattr(setup, "_schedule", lambda: None)
    monkeypatch.setattr(setup, "changed", lambda: None)

    async def check():
        setup._set("pi", "installing", "Installing.")
        setup._job("pi", setup._settled("pi", connection_setup.vendor_install("pi")), failure="retry-install")
        await setup.jobs["pi"]
        setup.tick()
        assert setup.pending["pi"][0] == "installing"
        assert setup.next_check["pi"] - now[0] <= 20
        now[0] += 121  # it never showed up
        setup.tick()
        assert setup.pending["pi"][0] == "install"
        await asyncio.gather(*setup.jobs.values())
    asyncio.run(check())


def test_pi_next_step_and_its_button(setup, tmp_path, monkeypatch):
    opened = []

    async def terminal(args, env, *, app=None):
        opened.append((args, app))
    monkeypatch.setattr(connection_setup, "open_vendor_terminal", terminal)

    async def app_opened(name):  # its desktop app keeps sign-ins of its own
        raise AssertionError("the desktop app was opened")
    monkeypatch.setattr(connection_setup, "open_app", app_opened)

    async def check():
        def row():
            return next(r for r in setup.rows([]) if r["id"] == "pi")
        await setup.connect("pi")  # not on this machine
        assert row()["action"] == "install" and row()["reason"] == "Install Pi to connect it here."
        program = fake_pi(tmp_path, [])
        monkeypatch.setattr(lib.desktop, "registered_app", lambda name: tmp_path)
        setup.pending.clear()
        await setup.connect("pi")
        assert row()["action"] == "sign-in" and row()["reason"] == "Type /login in Pi and choose a provider."
        monkeypatch.setattr(setup, "listing", lambda: asyncio.sleep(0, [row()]))
        status, _ = await setup.act("pi", "sign-in")
        assert status == 200 and opened == [([program], "pi")]
        assert row()["reason"] == "Type /login in Pi and choose a provider."  # still what to do, in the open terminal
        await setup.close()
    asyncio.run(check())


def test_the_setup_command_says_how_pi_signs_in(capsys):
    state = {"app": {"name": "Pi"}, "connection": {"state": "step", "action": "sign-in", "command": "pi",
                                                   "how": "Type /login in Pi and choose a provider."}}
    assert setup_command.step(state, "pi", "light") == setup_command.STOPPED
    said = capsys.readouterr().out
    assert "Run this in a terminal: pi\nType /login in Pi and choose a provider.\n" in said


@pytest.mark.parametrize("launcher", ["pi", "pi.cmd"])
def test_the_launcher_of_pis_own_installer_leads_to_its_package(tmp_path, launcher):
    package = tmp_path / "agent/install/releases/1.12.0/node_modules/@earendil-works/pi-coding-agent"
    package.mkdir(parents=True)
    (package / "package.json").write_text(json.dumps({"name": pi_schema.PACKAGE, "version": "1.12.0"}))
    (tmp_path / "agent/bin").mkdir()
    program = tmp_path / "agent/bin" / launcher
    program.write_text("")
    version = tmp_path / "agent/install/current-version"
    version.write_text("1.12.0\r\n")
    assert pi_schema.package_root(program) == package
    version.write_text("../../elsewhere\n")
    assert pi_schema.package_root(program) is None


def test_pi_is_found_where_its_own_installer_leaves_it(tmp_path, monkeypatch):
    program = tmp_path / "agent/bin/pi"
    program.parent.mkdir(parents=True)
    program.write_text("#!/bin/sh\n")
    program.chmod(0o755)
    monkeypatch.setattr(lib, "PLACES", [])
    monkeypatch.setattr(lib.Path, "home", staticmethod(lambda: tmp_path))
    monkeypatch.setenv("PATH", "/nowhere")
    monkeypatch.setenv("PI_CODING_AGENT_DIR", str(tmp_path / "agent"))
    assert lib._which("pi", login=False) == str(program)
    assert lib._which("rg", login=False) != str(program.with_name("rg"))


def test_pis_desktop_app_counts_as_found_and_get_still_brings_the_command(tmp_path, monkeypatch):
    """Pi Roam brings no pi command: with only the app here, setup shows Pi and offers Get."""
    monkeypatch.setattr(lib.desktop, "registered_app", lambda name: tmp_path if name == "pi" else None)
    monkeypatch.setattr(lib, "_which", lambda name: None)
    library = lib.Library(tmp_path, shipped={"pi": lib.SHIPPED["pi"]})
    homes = Homes(tmp_path, tmp_path / "state", library=library)
    row, = [row for row in asyncio.run(ConnectionSetup(homes).listing()) if row["id"] == "pi"]
    assert row["action"] == "install"


@pytest.mark.parametrize("system, found", [("darwin", True), ("win32", False), ("linux", False)])
def test_pis_desktop_app_is_looked_for_where_pi_makes_one(tmp_path, monkeypatch, system, found):
    """Only the Mac has one (platform_data.json desktopApps); elsewhere nothing is asked of the system."""
    monkeypatch.setenv("HOME", str(tmp_path))
    app = tmp_path / "Applications/Pi Roam.app"
    app.mkdir(parents=True)
    asked = []
    monkeypatch.setattr(lib.desktop, "_query", lambda *argv: asked.append(argv) or "")
    lib.desktop._registered_app.cache_clear()
    assert lib.desktop._registered_app("pi", system, -7) == (app if found else None)
    assert bool(asked) is found and (not found or "com.earendil.pi-roam" in asked[0][-1])
    lib.desktop._registered_app.cache_clear()
