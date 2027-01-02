"""Orca is the same in Fire on every system: made-up installs with each system's own layout, as Orca 1.4.328's packages
have it (its Mac bundle, Windows folder, deb and rpm, and AppImage), on any machine."""
from __future__ import annotations

import asyncio
import json
import os
import plistlib
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from fire_engine import desktop_platform as desktop
from fire_engine import machine_readings, orca_keeper, orca_live

FUSED = b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX\x01\t101100011"
SYSTEMS = {"mac": "darwin", "windows": "win32", "deb": "linux", "command": "linux", "appimage": "linux"}


def _write(path: Path, data: bytes = b"") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    path.chmod(0o755)
    return path


def _install(root: Path, kind: str, monkeypatch) -> tuple[Path, Path]:
    """An installed Orca of ``kind``: (what the system says it is, its program)."""
    if kind == "mac":
        app = root / "Orca.app"
        _write(app / "Contents/Info.plist", plistlib.dumps({"CFBundleShortVersionString": "1.4.328"}))
        _write(app / "Contents/Frameworks/Electron Framework.framework/Electron Framework", FUSED)
        _write(app / "Contents/Resources/app.asar.unpacked/out/shared/pairing.js")
        return app, _write(app / "Contents/MacOS/Orca")
    if kind == "appimage":
        monkeypatch.setenv("XDG_CACHE_HOME", str(root / "cache"))
        app = _write(root / "installers/orca-linux.AppImage", b"image")
        program = desktop.orca_parts(app).binary
    else:
        program = root / ("Programs/Orca/Orca.exe" if kind == "windows" else "opt/Orca/orca-ide")
        app = program
    _write(program, b"program" + FUSED + b"program")
    _write(program.parent / "resources/app.asar.unpacked/out/package.json", b'{"version": "1.4.328"}')
    _write(program.parent / "resources/app.asar.unpacked/out/shared/pairing.js")
    if kind == "command":
        command = _write(program.parent / "resources/bin/orca-ide", b"#!/bin/bash\n")
        app = root / "usr/bin/orca-ide"
        app.parent.mkdir(parents=True)
        app.symlink_to(command)
    return app, program


@pytest.mark.parametrize("kind", SYSTEMS)
def test_an_installed_orca_is_found_with_everything_fire_uses(tmp_path, monkeypatch, kind):
    app, program = _install(tmp_path, kind, monkeypatch)
    monkeypatch.setattr(desktop.sys, "platform", SYSTEMS[kind])
    monkeypatch.setattr(orca_live, "APP_PATHS", (app,))
    monkeypatch.setattr(orca_live, "registered_app", lambda name: app)
    monkeypatch.setattr(orca_live, "orca_installing", lambda: False)
    monkeypatch.delenv(orca_live.APP_ENV, raising=False)
    install = orca_live.find_orca()
    assert isinstance(install, orca_live.OrcaInstall), install
    assert (install.version, install.binary.resolve()) == ("1.4.328", program.resolve())
    assert (install.shared / "pairing.js").is_file()
    assert orca_live._orca_app() == app


def test_an_orca_whose_program_is_no_node_is_never_run(tmp_path, monkeypatch):
    app, program = _install(tmp_path, "deb", monkeypatch)
    assert orca_live.fuse_problem(app) is None
    program.write_bytes(FUSED.replace(b"\t1", b"\t0") + b"updated")  # read again: another file
    assert "RunAsNode" in orca_live.fuse_problem(app)


def test_an_appimage_that_never_ran_says_so_and_is_found_once_orca_unpacked_it(tmp_path, monkeypatch):
    app, program = _install(tmp_path, "appimage", monkeypatch)
    shutil.move(program.parent, tmp_path / "later")
    assert "missing package.json" in orca_live.supported_orca((app,))
    shutil.move(tmp_path / "later", program.parent)
    assert orca_live.supported_orca((app,)).binary == program
    app.write_bytes(b"an updated image")
    assert desktop.orca_parts(app).binary != program  # the old copy is not this file's


def test_the_unpacked_appimage_is_where_orca_puts_it(tmp_path, monkeypatch):
    """The names Orca's own code makes (src/shared/desktop-distribution/appimage/appimage-cache-identity.ts)."""
    if not (node := shutil.which("node")):
        pytest.skip("Orca's own way of naming runs in Node")
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    script = """
        const {createHash} = require('node:crypto'), fs = require('node:fs'), file = fs.realpathSync(process.argv[1]);
        const key = value => createHash('sha256').update(value).digest('hex').slice(0, 24), s = fs.lstatSync(file);
        console.log(key(`generation-lease-v1\\0${file}`) + '/' + key(`${s.dev}\\0${s.ino}\\0${s.size}\\0${s.mtimeMs}`));"""
    image = _write(tmp_path / "orca-linux.AppImage", b"image")
    for changed in (1798659384_000000000, 1798659384_620000000, 1798659384_620123456, 1798659384_000000001):
        os.utime(image, ns=(changed, changed))
        named = subprocess.run([node, "-e", script, str(image)], capture_output=True, text=True, check=True).stdout.strip()
        assert desktop.orca_parts(image).binary == tmp_path / "cache/orca/appimage" / named / "orca-ide", changed


NODE = {"ELECTRON_RUN_AS_NODE": "1"}
WINDOWS = "C:\\Users\\u\\AppData\\Local\\Programs\\Orca\\Orca.exe"


@pytest.mark.parametrize("args, env, app", [
    (["/opt/Orca/orca-ide"], {}, True),
    (["/opt/Orca/orca-ide", "", "   "], {}, True),  # a running one: Chromium wrote its words anew
    (["/opt/Orca/orca-ide", "orca://share/x"], {}, True),
    (["/opt/Orca/orca-ide", "--updated"], {}, True),
    (["/opt/Orca/orca-ide", "/home/u/My notes.md"], {}, True),  # a document opened with it
    (["/opt/Orca/orca-ide", "--type=zygote", "--no-zygote-sandbox"], {}, False),
    (["/opt/Orca/orca-ide --type=renderer --lang=en"], {}, False),  # a helper's, in one string
    (["/opt/Orca/orca-ide", "--serve", "--serve-port", "35303", "--user-data-dir=/p/browser-sidecar-profile"], {}, False),
    (["/opt/Orca/orca-ide", "--max-semi-space-size=1", "/opt/Orca/worker.js"], {}, False),
    (["/opt/Orca/orca-ide", "/fire/orca_live_sidecar.cjs", "/x", "/y"], NODE, False),
    (["/opt/Orca/orca-ide"], NODE, False),
])
def test_only_the_app_the_user_opens_is_the_app(monkeypatch, args, env, app):
    monkeypatch.setattr(desktop.sys, "platform", "linux")
    assert desktop.orca_app_of(("/opt/Orca/orca-ide", args, env)) == (Path("/opt/Orca/orca-ide") if app else None)
    assert desktop.orca_app_of(("/usr/bin/bash", args, env)) is None  # Orca's command, a script of the same name


def test_an_appimages_app_is_the_file_not_the_mount_it_runs_from(monkeypatch):
    monkeypatch.setattr(desktop.sys, "platform", "linux")
    monkeypatch.setattr(desktop, "registered_app", lambda name: Path("/home/u/orca-linux.AppImage"))
    running = "/tmp/.mount_orca-lXyZ/orca-ide"
    assert desktop.orca_app_of((running, [running], {})) == Path("/home/u/orca-linux.AppImage")


@pytest.mark.skipif(sys.platform != "win32", reason="Windows paths")
def test_the_windows_app_is_told_from_its_terminal_daemon():
    assert desktop.orca_app_of((WINDOWS, [WINDOWS], {})) == Path(WINDOWS)
    assert desktop.orca_app_of((WINDOWS, [WINDOWS, "C:\\Users\\u\\My notes.md"], {})) == Path(WINDOWS)
    assert desktop.orca_app_of((WINDOWS, [WINDOWS, "--max-semi-space-size=4", "C:\\x\\daemon-entry.js"], {})) is None


def test_fire_runs_nothing_of_orcas_while_windows_installs_it(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    app, _ = _install(tmp_path, "windows", monkeypatch)
    lock = tmp_path / "Orca/install.lock"
    monkeypatch.setattr(desktop.sys, "platform", "win32")
    assert not desktop.orca_installing()
    _write(lock, str(os.getpid()).encode())
    assert desktop.orca_installing() and orca_live.find_orca((app,)) == "Orca is being installed; polling only"
    _write(lock, b"4194000")  # its installer ended without removing it
    assert not desktop.orca_installing()
    _write(lock, str(os.getpid()).encode())
    os.utime(lock, (time.time() - 700,) * 2)
    assert not desktop.orca_installing()
    monkeypatch.setattr(desktop.sys, "platform", "linux")
    os.utime(lock)
    assert not desktop.orca_installing()


def test_windows_asks_the_server_to_stop_in_the_servers_own_folder(tmp_path, monkeypatch):
    monkeypatch.setattr(desktop.sys, "platform", "win32")
    slot = tmp_path / "win32-x64/0.1.0"
    slot.mkdir(parents=True)
    for entry in desktop.ORCA_SERVER_ENTRIES:
        desktop.stop_orca_server(4242, ["node.exe", str(slot / entry), "--bind", "127.0.0.1"])
        (slot / ".orcad-stop-request").unlink()
    with pytest.raises(OSError):
        desktop.stop_orca_server(4242, ["node.exe", "other.js"])


def test_an_offer_windows_does_not_let_fire_move_is_copied(tmp_path, monkeypatch):
    app, _ = _install(tmp_path, "deb", monkeypatch)
    offer = tmp_path / "pairing/serve.out"

    def started(argv, *, variables, without, out, log, env):
        assert [Path(word).name for word in argv] == ["orca-ide", "orca_node_serve.cjs", "app.asar.unpacked"]
        out.write_text('{"type":"orca_server_ready"}\n')
        return os.getpid()

    move = os.replace

    def held(source, target):
        if target == offer:
            raise PermissionError(13, "in use")
        move(source, target)
    monkeypatch.setattr(orca_keeper, "start_in_background", started)
    monkeypatch.setattr(orca_keeper.os, "replace", held)
    keeper = orca_keeper.OrcaKeeper(offer, app_for=lambda: app, runtime_json=tmp_path / "orca-runtime.json")
    assert asyncio.run(keeper._start()) is None
    assert "orca_server_ready" in offer.read_text()


def test_linux_gives_the_server_the_users_desktop_session_and_nothing_of_fires(monkeypatch):
    monkeypatch.setattr(desktop.sys, "platform", "linux")
    for key in ("DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "FIRE_DIR", "ORCA_SECRET"):
        monkeypatch.setenv(key, "x")
    env = desktop.login_environment()
    assert {"HOME", "USER", "PATH", "DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"} <= set(env)
    assert not {"FIRE_DIR", "ORCA_SECRET"} & set(env)
    monkeypatch.setattr(desktop.sys, "platform", "darwin")
    assert set(desktop.login_environment()) == {"HOME", "USER", "PATH"}


class _Processes:
    """Linux's /proc with made-up processes, and how often each was asked for its name."""

    def __init__(self, root: Path, monkeypatch) -> None:
        self.root = root
        monkeypatch.setattr(machine_readings, "PROC", root)
        monkeypatch.setattr(machine_readings, "_system", lambda: "linux")
        monkeypatch.setattr(machine_readings, "_boot_time", lambda: 1000.0)
        monkeypatch.setattr(machine_readings, "_others", {})
        self.asked: list[int] = []
        read = machine_readings._proc_name
        monkeypatch.setattr(machine_readings, "_proc_name", lambda pid: (self.asked.append(pid), read(pid))[1])

    def add(self, pid: int, name: str, started: float, state: str = "S") -> None:
        ticks = int((started - 1000.0) * os.sysconf("SC_CLK_TCK"))
        _write(self.root / str(pid) / "stat", f"{pid} ({name}) {state} 1 {'0 ' * 17}{ticks} 0".encode())

    def look(self) -> dict[int, float]:
        self.asked.clear()
        return machine_readings.processes_named("orca-ide")


@pytest.mark.skipif(sys.platform == "win32", reason="Linux's /proc, read on a POSIX machine")
def test_each_process_is_asked_for_its_name_once(tmp_path, monkeypatch):
    table, now = _Processes(tmp_path / "proc", monkeypatch), time.time()
    table.add(10, "gnome-shell", now - 900)
    table.add(11, "a (b) orca-ide", now - 900)
    table.add(20, "orca-ide", now - 900)
    table.add(21, "orca-ide", now - 900, state="Z")
    table.add(30, "AppRun", now - 1)
    assert table.look() == {20: pytest.approx(now - 900, abs=0.1)}
    assert sorted(table.asked) == [10, 11, 20, 21, 30]
    table.add(30, "orca-ide", now - 1)  # the script became the app, in the same process
    assert set(table.look()) == {20, 30} and sorted(table.asked) == [20, 30]
    shutil.rmtree(tmp_path / "proc/10")
    table.look()
    table.add(10, "orca-ide", now)  # another process with an ended one's number
    assert set(table.look()) == {10, 20, 30}
    table.add(11, "orca-ide", now)
    looked, others = machine_readings._others["orca-ide"]
    machine_readings._others["orca-ide"] = looked - 60, others  # nobody looked for a minute
    assert set(table.look()) == {10, 11, 20, 30}


def test_the_server_gets_nothing_of_fires_own_appimage(monkeypatch):
    """Its folder is gone once Fire quits, while Orca's server runs on."""
    monkeypatch.setattr(desktop.sys, "platform", "linux")
    monkeypatch.setenv("APPDIR", "/tmp/.mount_Fire.x")
    monkeypatch.setenv("PATH", "/tmp/.mount_Fire.x:/tmp/.mount_Fire.x/usr/sbin:/usr/local/bin:/usr/bin")
    monkeypatch.setenv("XDG_DATA_DIRS", "/tmp/.mount_Fire.x/usr/share/:/usr/share/")
    monkeypatch.setenv("DISPLAY", ":0")
    env = desktop.login_environment()
    assert env["PATH"] == "/usr/local/bin:/usr/bin" and env["XDG_DATA_DIRS"] == "/usr/share/"
    assert env["DISPLAY"] == ":0" and "APPDIR" not in env
