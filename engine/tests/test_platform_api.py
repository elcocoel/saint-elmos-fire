"""The platform layer's questions for feature code (fire_engine/desktop_platform.py): per-system data, program names,
file URIs, paths inside a folder and opening things, each answered for the Mac, Windows and Linux."""
import asyncio
import json
import os
import re
import sys
from pathlib import Path

import pytest

from fire_engine import desktop_platform as dp


@pytest.fixture(params=["darwin", "win32", "linux"])
def system(request, monkeypatch):
    monkeypatch.setattr(sys, "platform", request.param)
    return request.param


def test_for_system_answers_with_this_systems_entry(system):
    assert dp.for_system(mac="m", windows="w", linux="l") == {"darwin": "m", "win32": "w", "linux": "l"}[system]


def test_for_system_needs_every_system():
    with pytest.raises(TypeError):
        dp.for_system(mac="m", linux="l")


@pytest.mark.parametrize(("name", "windows", "posix"), [("node", "node.exe", "node"), ("claude", "claude.exe", "claude")])
def test_executable_name(monkeypatch, name, windows, posix):
    monkeypatch.setattr(os, "name", "nt")
    assert dp.executable_name(name) == windows
    monkeypatch.setattr(os, "name", "posix")
    assert dp.executable_name(name) == posix


def test_file_uri(monkeypatch):
    assert dp.file_uri("/srv/work/a b.txt") == "file:///srv/work/a%20b.txt"
    monkeypatch.setattr(os, "name", "nt")
    assert dp.file_uri("C:/srv/work/a b.txt") == "file:///C:/srv/work/a%20b.txt"
    assert dp.file_uri("//server/share/x") == "file://server/share/x"


def test_path_inside(monkeypatch):
    assert dp.path_inside("/a/b", "/a/b") and dp.path_inside("/a/b/", "/a/b/c")
    assert not dp.path_inside("/a/b", "/a/bc") and not dp.path_inside("", "/a") and not dp.path_inside(None, "/a")
    assert not dp.path_inside("/a/b", "/A/B/c")  # POSIX paths keep their case
    monkeypatch.setattr(os, "name", "nt")
    assert dp.path_inside("C:/Work/Shared", "c:\\work\\shared\\x.txt")
    assert not dp.path_inside("C:/Work/Shared", "D:/Work/Shared/x.txt") and not dp.path_inside(None, "C:/x")


def test_open_command(system, monkeypatch):
    monkeypatch.setattr(os, "name", "nt" if system == "win32" else "posix")
    monkeypatch.setattr(dp.shutil, "which", lambda name: None)
    native = str(dp.Path("/tmp/x"))  # with os.name "nt", a Windows path
    assert dp.open_command("/tmp/x") == {"darwin": ["open", "/tmp/x"], "win32": ["explorer.exe", native],
                                         "linux": ["xdg-open", "/tmp/x"]}[system]
    assert dp.open_command("-R", "/tmp/x") == {"darwin": ["open", "-R", "/tmp/x"],
                                               "win32": ["explorer.exe", "/select,", native],
                                               "linux": ["xdg-open", "/tmp"]}[system]


class _Process:
    def __init__(self, status=0, hang=False):
        self.status, self.hang, self.killed = status, hang, False

    async def wait(self):
        if self.hang and not self.killed:
            await asyncio.sleep(10)
        return self.status

    def kill(self):
        self.killed = True


def test_open_with_system_runs_the_command_quietly_and_bounded(monkeypatch):
    monkeypatch.setattr(sys, "platform", "darwin")
    calls, process = [], _Process(hang=True)

    async def spawn(*argv, **kwargs):
        calls.append((argv, kwargs))
        return process

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    assert asyncio.run(dp.open_with_system("-R", "/tmp/x", timeout=0.01)) == -1 and process.killed
    assert calls[0][0] == ("open", "-R", "/tmp/x")
    assert calls[0][1] == {"stdin": asyncio.subprocess.DEVNULL, "stdout": asyncio.subprocess.DEVNULL,
                           "stderr": asyncio.subprocess.DEVNULL}
    calls.clear()
    process.hang = False
    assert asyncio.run(dp.open_with_system("-a", "Orca", quiet=False)) == 0
    assert calls == [(("open", "-a", "Orca"), {"stdin": None, "stdout": None, "stderr": None})]


def test_open_with_system_starts_orca_on_windows_through_its_launcher(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    opened = []

    async def open_orca_window():
        opened.append(True)

    async def spawn(*argv, **kwargs):
        raise AssertionError("no command for Orca on Windows")

    monkeypatch.setattr(dp, "open_orca_window", open_orca_window)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    assert asyncio.run(dp.open_with_system("-a", "Orca")) == 0 and opened == [True]


def test_open_with_system_opens_outside_fire_on_linux(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(os, "name", "posix")
    monkeypatch.setattr(dp.shutil, "which", lambda name: None)
    calls, orca = [], []

    async def outside(*argv, **kwargs):
        calls.append((argv, kwargs))
        return 0

    async def open_orca_window():
        orca.append(True)

    monkeypatch.setattr(dp, "open_outside", outside)
    monkeypatch.setattr(dp, "open_orca_window", open_orca_window)
    assert asyncio.run(dp.open_with_system("/tmp/x", timeout=10)) == 0
    assert calls == [(("xdg-open", "/tmp/x"), {"wait": dp.OUTSIDE_WAIT_S})]
    assert asyncio.run(dp.open_with_system("-a", "Orca", quiet=False)) == 0 and orca == [True] and len(calls) == 1


def test_linux_links_and_apps_open_outside_fire(monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "platform", "linux")
    calls = []

    async def outside(*argv, **kwargs):
        calls.append(tuple(map(str, argv)))
        return 0

    monkeypatch.setattr(dp, "open_outside", outside)
    asyncio.run(dp.open_link("https://example.invalid/sign-in"))
    entry, appimage = tmp_path / "orca-ide.desktop", tmp_path / "orca-linux-x86_64.AppImage"
    entry.write_text("[Desktop Entry]\n")
    appimage.write_bytes(b"\x7fELF")
    monkeypatch.setattr(dp, "desktop_entry", lambda name: entry)
    monkeypatch.setattr(dp.shutil, "which", lambda name: "/usr/bin/gio" if name == "gio" else None)
    asyncio.run(dp.open_app("orca", appimage))
    monkeypatch.setattr(dp.shutil, "which", lambda name: None)  # no gio: the app itself
    asyncio.run(dp.open_app("orca", appimage))
    monkeypatch.setattr(dp, "desktop_entry", lambda name: None)
    asyncio.run(dp.open_app("orca", appimage))
    assert calls == [("xdg-open", "https://example.invalid/sign-in"), ("gio", "launch", str(entry)),
                     (str(appimage),), (str(appimage),)]
    with pytest.raises(RuntimeError, match="isn’t available"):
        asyncio.run(dp.open_app("orca", None))


def test_hermes_appimage_is_found_where_it_wrote_it_down_and_opens_at_its_page(monkeypatch, tmp_path):
    calls = []

    async def outside(*argv, **kwargs):
        calls.append(tuple(map(str, argv)))
        return 0

    image = tmp_path / "Downloads/Hermes.AppImage"
    image.parent.mkdir()
    image.write_bytes(b"\x7fELF")
    image.chmod(0o755)
    for age, (name, record) in enumerate({"1.1.1": json.dumps({"appImagePath": str(image)}), "1.1.0": "{", "1.0.0": "{}"}.items()):
        kept = tmp_path / "share/hermes/bundles" / name / "complete.json"
        kept.parent.mkdir(parents=True)
        kept.write_text(record)
        os.utime(kept, (1000 + age, 1000 + age))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "share"))
    monkeypatch.setattr(dp, "desktop_entry", lambda name: None)
    dp._registered_app.cache_clear()
    assert dp._registered_app("hermes", "linux", -9) == image
    dp._registered_app.cache_clear()
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(dp, "open_outside", outside)
    asyncio.run(dp.open_app("hermes", image, page="hermes://open/x"))
    assert calls == [(str(image), "hermes://open/x")]


def test_a_downloaded_linux_orca_package_opens_outside_fire(monkeypatch, tmp_path):
    from fire_engine import connection_setup
    monkeypatch.setattr(sys, "platform", "linux")
    calls = []

    async def outside(*argv, **kwargs):
        calls.append(tuple(map(str, argv)))
        return calls[-1][1].endswith(".rpm")  # the rpm's handler refuses

    async def command(*args, **kwargs):
        raise AssertionError("inside Fire's process group")

    monkeypatch.setattr(dp, "open_outside", outside)
    monkeypatch.setattr(connection_setup, "command", command)
    for name in ("orca-ide_1.4_amd64.deb", "orca-linux-x86_64.AppImage", "orca-1.4.x86_64.rpm"):
        monkeypatch.setattr(connection_setup, "_fetch_orca", lambda name=name: tmp_path / name)
        if name.endswith(".rpm"):
            with pytest.raises(RuntimeError, match="installer"):
                asyncio.run(connection_setup.install_orca())
        else:
            asyncio.run(connection_setup.install_orca())
    # The AppImage is the user's launcher, downloaded only; the packages go to the system's installer.
    assert calls == [("xdg-open", str(tmp_path / "orca-ide_1.4_amd64.deb")),
                     ("xdg-open", str(tmp_path / "orca-1.4.x86_64.rpm"))]


def test_a_failing_linux_launcher_is_the_error_the_buttons_handle(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(dp, "desktop_entry", lambda name: None)

    async def outside(*argv, **kwargs):
        return 4

    monkeypatch.setattr(dp, "open_outside", outside)
    with pytest.raises(OSError):
        asyncio.run(dp.open_link("claude://code/new"))
    with pytest.raises(RuntimeError, match="didn’t open"):
        asyncio.run(dp.open_app("orca", dp.Path(__file__)))


@pytest.mark.skipif(os.name == "nt", reason="POSIX sessions")
def test_what_opens_outside_leaves_fires_session_and_pipes(tmp_path):
    """A real launcher that hands over to an app holding its output (as gio and xdg-open do): open_outside returns at
    once, and the app is in a session of its own, so the broker's killpg of the engine's group never reaches it."""
    record = tmp_path / "app.txt"
    launcher = tmp_path / "launcher"
    launcher.write_text("#!/bin/sh\n" + sys.executable + " -c 'import os,sys,time;open(sys.argv[1],\"w\").write("
                        "str(os.getpid())+\" \"+str(os.getsid(0)));time.sleep(30)' \"$1\" &\nexit 0\n")
    launcher.chmod(0o755)

    async def run():
        started = asyncio.get_running_loop().time()
        code = await dp.open_outside(launcher, record, wait=5)
        return code, asyncio.get_running_loop().time() - started

    code, took = asyncio.run(run())
    try:
        for _ in range(100):
            if record.exists() and record.read_text():
                break
            import time
            time.sleep(0.05)
        pid, session = map(int, record.read_text().split())
        assert code == 0 and took < 2
        assert session != os.getsid(0) and os.getpgid(pid) != os.getpgid(0)
    finally:
        if record.exists() and record.read_text():
            os.kill(int(record.read_text().split()[0]), 9)


def test_a_linux_app_still_running_counts_as_opened(tmp_path):
    if os.name == "nt":
        pytest.skip("POSIX")
    code = asyncio.run(dp.open_outside("/bin/sleep", "2", wait=0.2))
    assert code == 0
    assert asyncio.run(dp.open_outside("/bin/sh", "-c", "exit 3", wait=5)) == 3


def test_path_from_uri(monkeypatch):
    assert dp.path_from_uri("file:///srv/work/a%20b.txt") == "/srv/work/a b.txt"
    assert dp.path_from_uri("file://localhost/tmp/x") == "/tmp/x"
    assert dp.path_from_uri("file://server/share/x") is None and dp.path_from_uri("https://x/y") is None
    assert dp.path_from_uri(None) is None
    monkeypatch.setattr(os, "name", "nt")
    assert dp.windows_paths()
    assert dp.path_from_uri("file:///C:/srv/work/a%20b.txt") == "C:/srv/work/a b.txt"
    assert dp.path_from_uri("file://server/share/x") == "//server/share/x"
    assert dp.path_from_uri("") is None
    monkeypatch.setattr(os, "name", "posix")
    assert not dp.windows_paths()


def _old_window_launcher(windows, address, root, prefs, python, script):
    """window_tools' launcher text before it moved to the platform layer, kept to prove the move."""
    import shlex
    if windows:
        return ("@echo off\r\n"
                f"set \"FIRE_WINDOW_URL={address}\"\r\nset \"FIRE_WINDOW_DIR={root}\"\r\n"
                f"set \"FIRE_WINDOW_MCP_PREFS={prefs}\"\r\n"
                f"\"{python}\" \"{script}\" %*\r\n")
    return ("#!/bin/sh\n# Fire's window as MCP tools (Fire writes this file each time it starts).\n"
            f"FIRE_WINDOW_URL={shlex.quote(address)} FIRE_WINDOW_DIR={shlex.quote(str(root))} "
            f"FIRE_WINDOW_MCP_PREFS={shlex.quote(prefs)} "
            f"exec {shlex.quote(python)} {shlex.quote(str(script))} \"$@\"\n")


@pytest.mark.parametrize("windows", [True, False])
@pytest.mark.parametrize("prefs", ["", "/srv/work/it's here/prefs.json"])
def test_launcher_script_is_the_launcher_window_tools_wrote(monkeypatch, tmp_path, windows, prefs):
    monkeypatch.setattr(os, "name", "nt" if windows else "posix")
    root, script = tmp_path / "data dir", tmp_path / "data dir/bin/window_mcp.pyc"
    args = ("http://127.0.0.1:18850/x?a=1&b=2", root, prefs, "/usr/bin/python3", script)
    text = dp.launcher_script([("FIRE_WINDOW_URL", args[0]), ("FIRE_WINDOW_DIR", root), ("FIRE_WINDOW_MCP_PREFS", prefs)],
                              [args[3], script], "Fire's window as MCP tools (Fire writes this file each time it starts).")
    assert text == _old_window_launcher(windows, *args)
    assert dp.launcher_name("fire-window-mcp") == ("fire-window-mcp.cmd" if windows else "fire-window-mcp")


def test_make_executable(monkeypatch, tmp_path):
    path = tmp_path / "launcher"
    path.write_text("#!/bin/sh\n")
    path.chmod(0o644)
    monkeypatch.setattr(os, "name", "nt")
    dp.make_executable(path)
    assert path.stat().st_mode & 0o777 == 0o644
    monkeypatch.setattr(os, "name", "posix")
    dp.make_executable(path)
    assert path.stat().st_mode & 0o777 == 0o755


def test_memory_gb(monkeypatch):
    assert dp.memory_gb() > 0
    monkeypatch.setattr(os, "sysconf", lambda name: (_ for _ in ()).throw(ValueError(name)), raising=False)
    monkeypatch.setattr(os, "name", "posix")
    assert dp.memory_gb() == 0.0


def test_unix_sockets(monkeypatch):
    monkeypatch.setattr(os, "name", "nt")
    assert not dp.unix_sockets()
    monkeypatch.setattr(os, "name", "posix")
    assert dp.unix_sockets()


def test_prepare_listener_sets_this_systems_option(monkeypatch):
    import socket
    set_ = []

    class Sock:
        def setsockopt(self, *args):
            set_.append(args)

    monkeypatch.setattr(os, "name", "posix")
    dp.prepare_listener(Sock())
    assert set_ == [(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)]
    if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
        set_.clear()
        monkeypatch.setattr(os, "name", "nt")
        dp.prepare_listener(Sock())
        assert set_ == [(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)]


def test_inherited_socket_is_fd_0_outside_windows(monkeypatch):
    import socket
    seen = []
    monkeypatch.setattr(os, "name", "posix")
    monkeypatch.setattr(socket, "fromfd", lambda *args: seen.append(args) or "sock")
    assert dp.inherited_socket() == "sock" and seen == [(0, socket.AF_INET, socket.SOCK_STREAM)]


def test_others_can_change(tmp_path, monkeypatch):
    path = tmp_path / "bridge.py"
    path.write_text("")
    path.chmod(0o644)
    assert dp.others_can_change(path) == ""
    path.chmod(0o664)
    assert dp.others_can_change(path) == f"{path} can be changed by other accounts on this machine (its mode is 0o664)"
    assert dp.others_can_change(tmp_path / "missing") == ""
    monkeypatch.setattr(os, "getuid", lambda: -5)
    assert dp.others_can_change(path) == f"{path} belongs to another account on this machine"


def test_mlx_runtimes_on_the_mac_only(system):
    assert dp.mlx_runtimes() == (system == "darwin")


def test_computer_name_is_the_macs_own(monkeypatch):
    runs = []

    class Done:
        stdout = "Studio\n"

    monkeypatch.setattr(dp.subprocess, "run", lambda argv, **kw: runs.append(argv) or Done())
    monkeypatch.setattr(sys, "platform", "darwin")
    assert dp.computer_name() == "Studio" and runs == [["scutil", "--get", "ComputerName"]]
    for other in ("win32", "linux"):
        monkeypatch.setattr(sys, "platform", other)
        assert dp.computer_name() is None
    assert len(runs) == 1


class _Picker:
    def __init__(self, code, out=b"", err=b"", hang=False):
        self.returncode, self.out, self.err, self.hang = code, out, err, hang

    async def communicate(self):
        if self.hang:
            await asyncio.sleep(10)
        return self.out, self.err

    def kill(self):
        pass


@pytest.mark.parametrize(("picker", "want"), [
    (_Picker(0, b"/srv/work/Work/\n"), "/srv/work/Work/"),
    (_Picker(0, b"\n"), None),  # cancelled
    (_Picker(0, b"", hang=True), None),
])
def test_the_macs_picker(monkeypatch, picker, want):
    monkeypatch.setattr(sys, "platform", "darwin")
    seen = []

    async def spawn(*argv, **kwargs):
        seen.append(argv)
        return picker

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    assert asyncio.run(dp.pick_folder('/srv/work/"x"', "Choose a folder", 0.05)) == want
    assert seen[0] == ("osascript", "-l", "JavaScript", "-e", dp.MAC_PICKER, "Choose a folder", '/srv/work/"x"')
    assert "activateIgnoringOtherApps" in dp.MAC_PICKER  # else the first click only wakes the window (macOS 14 on)


def test_the_macs_picker_says_why_it_failed(monkeypatch):
    monkeypatch.setattr(sys, "platform", "darwin")

    async def spawn(*argv, **kwargs):
        return _Picker(1, err=b"syntax error\n")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    with pytest.raises(dp.PickerFailed, match="^syntax error$"):
        asyncio.run(dp.pick_folder(None, "Choose a folder", 1))


def test_other_systems_use_their_dialog(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")

    async def dialog(start, title):
        return f"{title}: picked from {start}"

    monkeypatch.setattr(dp, "folder_dialog", dialog)
    assert asyncio.run(dp.pick_folder("/home/me", "Choose a folder", 1)) == "Choose a folder: picked from /home/me"


@pytest.fixture
def linux_picker(monkeypatch):
    """Linux's folder window with stand-in programs and a stand-in portal: ``programs`` maps a dialog program to what it
    answers (exit status, output, errors); nothing opens."""
    from fire_engine import desktop_portal

    asked, programs, portal, started = [], {}, [], []

    async def spawn(*argv, **kwargs):
        under = dp.named("/usr/bin/zenity")
        zenity = list(argv[:len(under)]) == under
        program, *rest = ("zenity", *argv[len(under):]) if zenity else argv
        asked.append((program, *rest))
        started.append((under[-1] if zenity else program, kwargs.get("cwd")))
        code, out, err = programs[program]
        return _Picker(code, out.encode(), err.encode())

    async def ask(start, title):
        asked.append(("portal", start, title))
        if isinstance(portal[0], BaseException):
            raise portal[0]
        return portal[0]

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(dp, "refuse_opening", lambda what: None)
    monkeypatch.setattr(dp.shutil, "which", lambda name, **_: f"/usr/bin/{name}" if name in programs else None)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(desktop_portal, "_ask", ask)
    pick = lambda start="/home/me": asyncio.run(dp.pick_folder(start, "Choose a folder", 1))  # noqa: E731
    pick.started = started
    return pick, programs, portal, asked


def test_linux_opens_the_desktops_window_and_a_cancel_is_no_error(linux_picker):
    pick, programs, portal, asked = linux_picker
    programs["zenity"] = (0, "/home/me/my site\n", "Gtk-Message: mapped without a transient parent")
    assert pick() == "/home/me/my site"
    (*command, name), = asked
    assert command == ["zenity", "--file-selection", "--directory", "--title", "Choose a folder", "--filename"]
    # A name that isn't there: zenity opens in /home/me. Given the folder, it opens in /home with that folder selected.
    assert os.path.dirname(name) == "/home/me" and os.path.basename(name)
    programs["zenity"] = (1, "", "Gtk-WARNING **: Unknown key gtk-modules in settings.ini")
    assert pick() is None and len(asked) == 2


def test_linuxs_window_is_fires_own_and_never_stands_among_its_files(linux_picker, monkeypatch, tmp_path):
    """GTK's window lists the folder its program stands in: it was the engine's, under "engine", beside Home and Music.
    And the dock knows a window by its program's name: a zenity of its own has a grey cog there."""
    pick, programs, _portal, _asked = linux_picker
    monkeypatch.setattr(dp.Path, "home", lambda: tmp_path)
    (tmp_path / "code").mkdir()
    programs["zenity"] = (1, "", "")
    for start in (str(tmp_path / "code"), None, str(tmp_path / "gone")):
        pick(start)
    shell = Path(__file__).parents[2] / "apps/desktop/desktop-integration.cjs"
    name = re.search(r"APP_ID = '([^']+)'", shell.read_text(encoding="utf-8")).group(1)
    assert pick.started == [(name, str(tmp_path / "code")), (name, str(tmp_path)), (name, str(tmp_path))]


@pytest.mark.skipif(sys.platform == "win32", reason="Linux's folder window only")
def test_a_program_runs_under_fires_name_on_the_engines_own_loop():
    uvloop = pytest.importorskip("uvloop")

    async def said():
        child = await asyncio.create_subprocess_exec(*dp.named("/bin/sh"), "-c", "ps -o args= -p $$; :", stdout=asyncio.subprocess.PIPE)
        return (await child.communicate())[0].decode()

    with asyncio.Runner(loop_factory=uvloop.new_event_loop) as runner:
        assert runner.run(said()).startswith(dp.APP_ID + " ")


def test_windows_opens_its_own_folder_window_with_a_title(monkeypatch, tmp_path):
    """The window every app's folder question opens in, not the folder tree of .NET Framework's FolderBrowserDialog."""
    from types import SimpleNamespace

    asked, answers = [], [(0, "C:\\Users\\me\\code\r\n"), (0, "\r\n"), (1, ""), (0, str(tmp_path))]

    async def spawn(*argv, **kwargs):
        asked.append(argv)
        code, out = answers.pop(0)
        return _Picker(code, out.encode(), b"")

    monkeypatch.setattr(dp, "os", SimpleNamespace(**{**vars(os), "name": "nt"}))
    monkeypatch.setattr(dp, "refuse_opening", lambda what: None)
    monkeypatch.setattr(dp.Path, "home", lambda: tmp_path)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    pick = lambda start: asyncio.run(dp.pick_folder(start, "Choose a folder", 1))  # noqa: E731
    assert pick("C:\\work") == "C:\\Users\\me\\code"
    assert asked == [(sys.executable, "-m", "fire_engine.desktop_folder_window", "C:\\work", "Choose a folder", dp.APP_ID)]
    assert pick("C:\\work") is None, "cancelled"
    with pytest.raises(dp.PickerFailed, match="Type the folder’s path"):
        pick("C:\\work")
    with pytest.raises(dp.PickerFailed, match="type its path"):
        pick(None)


def test_linux_tries_the_next_window_when_one_cannot_open_and_says_so_when_none_can(linux_picker):
    pick, programs, portal, asked = linux_picker
    programs["zenity"] = (1, "", "(zenity:12): Gtk-WARNING **: cannot open display: ")
    programs["kdialog"] = (127, "", "kdialog: error while loading shared libraries: libQt6Core.so.6")
    portal[:] = ["/home/me/site"]
    assert pick() == "/home/me/site"
    assert [call[0] for call in asked] == ["zenity", "kdialog", "portal"]
    programs.clear()
    for trouble in (OSError("the portal refused: org.freedesktop.DBus.Error.ServiceUnknown"), TimeoutError(),
                    ModuleNotFoundError("dbus_next"), KeyError("uris")):
        portal[:] = [trouble]
        with pytest.raises(dp.PickerFailed, match="^Type the folder’s path$"):
            pick()
    portal[:] = [None]
    assert pick() is None


@pytest.mark.parametrize("way", ["zenity", "kdialog", "portal"])
def test_linux_never_takes_the_whole_home_folder_for_a_choice(linux_picker, monkeypatch, tmp_path, way):
    """OK with nothing chosen: every Linux window answers the folder it opened in."""
    _, programs, portal, asked = linux_picker
    monkeypatch.setattr(dp.Path, "home", lambda: tmp_path)
    pick = lambda start: asyncio.run(dp.pick_folder(start, "Choose a folder", 1))  # noqa: E731

    def answer(folder):
        programs.clear()
        portal[:] = [str(folder)]
        if way != "portal":
            programs[way] = (0, f"{folder}\n", "")

    answer(tmp_path)
    for start in (None, str(tmp_path)):
        with pytest.raises(dp.PickerFailed, match="^To use your home folder, type its path$"):
            pick(start)
    assert pick(str(tmp_path / "site")) == str(tmp_path)  # gone to from another folder: chosen
    answer(tmp_path / "site")
    assert pick(None) == str(tmp_path / "site")
    answer("/srv/work")
    assert pick("/srv/work") == "/srv/work"


def test_the_portal_is_asked_for_a_folder_and_each_way_it_ends_is_told_apart(monkeypatch):
    """The portal's own exchange, with a stand-in bus: OpenFile for a directory, then its Response signal."""
    from types import ModuleType, SimpleNamespace as Row

    from fire_engine import desktop_portal

    sent, ends = [], []

    class Bus:
        unique_name = ":1.42"

        async def connect(self):
            return self

        def add_message_handler(self, handler):
            self.handler = handler

        async def call(self, message):
            sent.append(message)
            if ends[0] == "refused":
                return Row(message_type="error", error_name="org.freedesktop.DBus.Error.ServiceUnknown", body=[])
            handle = f"/org/freedesktop/portal/desktop/request/1_42/{message.body[2]['handle_token'].value}"
            asyncio.get_running_loop().call_soon(self.handler, Row(
                message_type="signal", path=handle, interface="org.freedesktop.portal.Request", member="Response", body=ends[0]))
            return Row(message_type="return", body=[handle])

        def disconnect(self):
            sent.append("closed")

    module, aio = ModuleType("dbus_next"), ModuleType("dbus_next.aio")
    module.Message = lambda **fields: Row(**fields)
    module.MessageType = Row(SIGNAL="signal", ERROR="error")
    module.Variant = lambda kind, value: Row(kind=kind, value=value)
    aio.MessageBus = Bus
    monkeypatch.setitem(sys.modules, "dbus_next", module)
    monkeypatch.setitem(sys.modules, "dbus_next.aio", aio)

    def pick(end):
        ends[:] = [end]
        return asyncio.run(desktop_portal.pick_folder("/home/me", "Choose a folder"))

    chosen = lambda uri: [0, {"uris": Row(value=[uri])}]  # noqa: E731
    assert pick(chosen("file:///home/me/my%20site")) == "/home/me/my site"
    options = sent[0].body[2]
    assert sent[0].body[1] == "Choose a folder"
    assert sent[0].member == "OpenFile" and options["directory"].value is True and options["current_folder"].value == b"/home/me\0"
    assert pick([1, {}]) is None  # cancelled
    assert pick([2, {"uris": Row(value=[])}]) is None  # closed with Escape: Ubuntu 24.04's own answer
    assert pick([0, {"uris": Row(value=[])}]) is None  # Select in Recent with nothing chosen
    for end in ([3, {}], "refused"):
        with pytest.raises(dp.PickerFailed, match="Type the folder’s path"):
            pick(end)
    with pytest.raises(dp.PickerFailed, match="on this computer"):
        pick(chosen("mtp://phone/DCIM"))
    assert sent.count("closed") == 7


def test_desktop_payload_is_windows_and_linux(system):
    assert dp.desktop_payload() == (system != "darwin")


def test_the_macs_settings_come_from_its_own_tools(monkeypatch):
    class Done:
        def __init__(self, out):
            self.stdout = out

    answers = {"sysctl": "Apple M5 Max\n", "defaults": '(\n    "en-US",\n    "pt-PT"\n)\n'}
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(dp.subprocess, "run", lambda argv, **kw: Done(answers[argv[0]]))
    monkeypatch.setattr(dp, "memory_gb", lambda: 63.6)
    assert dp.machine_settings() == {"chip": "Apple M5 Max", "memoryGb": 64, "languages": ["en-US", "pt-PT"]}


def test_lower_priority():
    from fire_engine import worker_process
    import os as real_os
    if real_os.name == "nt":
        pytest.skip("POSIX nice")
    assert worker_process.lower_priority(["a"], True) == ["/usr/bin/nice", "-n", "10", "a"]
    assert worker_process.lower_priority(["a"], False) == ["a"]


@pytest.mark.parametrize("command, words", [("code", ["code"]), ('open -a "Visual Studio Code"', ["open", "-a", "Visual Studio Code"])])
def test_command_arguments_splits_like_a_posix_shell(monkeypatch, command, words):
    monkeypatch.setattr(dp.os, "name", "posix")
    assert dp.command_arguments(command) == words


@pytest.mark.parametrize("system, xdg, opens", [("darwin", None, True), ("win32", None, True), ("linux", "/usr/bin/xdg-open", True),
                                                ("linux", None, False)])
def test_opens_files(monkeypatch, system, xdg, opens):
    monkeypatch.setattr(dp.sys, "platform", system)
    monkeypatch.setattr(dp.shutil, "which", lambda name: xdg if name == "xdg-open" else None)
    assert dp.opens_files() is opens


def test_system_report_names_the_system_its_release_and_chip(monkeypatch):
    monkeypatch.setattr(dp.platform, "system", lambda: "Linux")
    monkeypatch.setattr(dp.platform, "release", lambda: "6.8.0")
    monkeypatch.setattr(dp.platform, "machine", lambda: "aarch64")
    assert dp.system_report() == {"platform": "Linux", "osRelease": "6.8.0", "architecture": "aarch64"}
