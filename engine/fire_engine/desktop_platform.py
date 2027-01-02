"""Windows and Linux paths shared by bootstrap, recipe receipts and model workers."""
import contextlib
import functools
import locale
import os
import platform
import re
import shlex
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path


def build_chip(system=None, machine=None):
    """The chip the running Fire was built for: ``machine`` when given, else this machine's chip, except on Windows,
    where it is the chip the running Python was built for. Windows on ARM can also run Fire's x64 build, translated, and
    there platform.machine() names the machine's ARM64 chip, not the x64 build every lock, catalog and payload is
    keyed by."""
    if machine is not None:
        return machine
    if (system or sys.platform) == "win32" and sys.platform == "win32":
        import sysconfig
        built = sysconfig.get_platform()  # "win-amd64", "win-arm64" or "win32"
        if built.startswith("win"):
            return {"win-amd64": "AMD64", "win-arm64": "ARM64"}.get(built, "x86")
    return platform.machine()


def target(system=None, machine=None):
    os_name = {"win32": "win", "linux": "linux"}[system or sys.platform]
    arch = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64", "arm64": "arm64"}[
        build_chip(system, machine).lower()]
    value = f"{os_name}-{arch}"
    if value not in {"win-x64", "win-arm64", "linux-x64", "linux-arm64"}:
        raise RuntimeError(f"Unsupported desktop target {value}")
    return value


# Every platform Fire builds a payload for. Per-platform data (recipes, runtimes, installers) has an entry for each,
# or says why there is none.
PLATFORM_KEYS = ("mac-arm64", "win-x64", "win-arm64", "linux-x64", "linux-arm64")


class UnsupportedPlatform(RuntimeError):
    """A system or chip Fire has no build for."""


def machine_key(system=None, machine=None):
    """The system and chip as a name (``mac-x64``, ``win-arm64``), whether or not Fire builds for it: the key a catalog's
    source-run entry for a machine Fire doesn't ship for is filed under. None when either is not one Fire names."""
    os_name = {"darwin": "mac", "win32": "win", "linux": "linux"}.get(system or sys.platform)
    arch = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(
        (machine or platform.machine()).lower())
    return f"{os_name}-{arch}" if os_name and arch else None


def platform_key(system=None, machine=None):
    """The platform this machine is, as the catalogs name it: ``mac-arm64``, ``win-x64``, ``win-arm64``, ``linux-x64`` or
    ``linux-arm64``. A system or chip Fire has no build for raises. The chip is the running build's (build_chip): the
    x64 build on Windows on ARM is ``win-x64``."""
    chip = build_chip(system, machine)
    value = machine_key(system, chip)
    if value not in PLATFORM_KEYS:
        raise UnsupportedPlatform(f"Unsupported platform {value or f'{system or sys.platform}-{chip}'}")
    return value


def programs_folder(name):
    """The name in Fire's data folder of a folder that holds one build's own programs: ``payload`` (its releases) and
    ``environments`` (their Pythons). An ARM Fire and an x64 one on the same Windows machine share the chats, settings,
    voices and models, and never these: both name a release by its commit alone. So the ARM build's end in ``-arm64``."""
    return f"{name}-arm64" if sys.platform == "win32" and build_chip() == "ARM64" else name


# ── For feature code ─────────────────────────────────────────────────────────────────────────────────────────────────
# Feature code asks these and never which system this is (tools/release/check_platform_boundary.py). Each reads the
# system when called, so a test can stand in for another one.

def for_system(*, mac, windows, linux):
    """This system's entry in per-system data: every system has one, and None says it has none. A value that costs
    something to make is passed as a function and called by the caller."""
    if sys.platform == "darwin":
        return mac
    if sys.platform == "win32":
        return windows
    return linux


def unprotected(sealed):
    """What Windows sealed for this account (DPAPI), opened; None where it won't, and on the other systems."""
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    class Blob(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_char))]

    held, opened = ctypes.create_string_buffer(sealed, len(sealed)), Blob()
    given = Blob(len(sealed), ctypes.cast(held, ctypes.POINTER(ctypes.c_char)))
    quiet = 1  # CRYPTPROTECT_UI_FORBIDDEN
    if not ctypes.windll.crypt32.CryptUnprotectData(ctypes.byref(given), None, None, None, None, quiet, ctypes.byref(opened)):
        return None
    try:
        return ctypes.string_at(opened.data, opened.size)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.cast(opened.data, ctypes.c_void_p))


def keyring_word(asked):
    """The first secret in Linux's open login keyring (Secret Service) that fits one of these descriptions; None without one
    (blocking, and on a thread of its own)."""
    if not sys.platform.startswith("linux"):
        return None
    from fire_engine.desktop_portal import read_keyring
    return read_keyring(asked)


def chromium_sandbox():
    """The sandbox helper Fire's Linux package installs (packaging/linux/after-install.sh), as an environment for a Chromium
    Fire starts: Ubuntu refuses it a sandbox of its own. Empty where there is none to give, and on the other systems."""
    helper = Path("/opt/Fire/chrome-sandbox")
    if for_system(mac=False, windows=False, linux=True) and helper.is_file() and helper.stat().st_mode & 0o4000:
        return {"CHROME_DEVEL_SANDBOX": str(helper)}
    return {}


#: What Chromium needs of Linux for a sandbox of its own, tried for real: Ubuntu lets a program in and then refuses it all.
_OWN_SANDBOX = '''
import os
ids = (("setgroups", "deny"), ("uid_map", f"{os.getuid()} {os.getuid()} 1"), ("gid_map", f"{os.getgid()} {os.getgid()} 1"))
try:
    os.unshare(os.CLONE_NEWUSER)
    for name, words in ids:
        with open("/proc/self/" + name, "w") as out:
            out.write(words)
    os.unshare(os.CLONE_NEWPID | os.CLONE_NEWNET)
except OSError:
    print("refused")
'''


def chromium_runs():
    """Whether a Chromium of Fire's can start here: without a sandbox it ends at once. Always, but on a Linux that refuses it
    one where no package of Fire's brought the helper (``chromium_sandbox``): the AppImage on Ubuntu."""
    if not for_system(mac=False, windows=False, linux=True) or chromium_sandbox():
        return True
    return _query(sys.executable, "-I", "-c", _OWN_SANDBOX) != "refused"


def package_kind():
    """The package this Linux installs, ``deb`` or ``rpm``; None where it is neither, and on the other systems."""
    if for_system(mac=True, windows=True, linux=False):
        return None
    return next((kind for program, kind in (("dpkg", "deb"), ("rpm", "rpm")) if shutil.which(program)), None)


def git_program(path=None):
    """The git to run, by name. On a Mac without Apple's developer tools ``/usr/bin/git`` is a stub that opens their
    install window, so there git is missing, as on any system without it: ``FileNotFoundError``."""
    if sys.platform == "darwin" and shutil.which("git", path=path) == "/usr/bin/git" and not _apple_developer_tools():
        raise FileNotFoundError("git isn't on this machine")
    return "git"


_developer_tools_seen = False


def _apple_developer_tools():
    # Asked again until they are there: a person may install them while Fire runs. The question opens no window.
    global _developer_tools_seen
    if not _developer_tools_seen:
        try:
            _developer_tools_seen = subprocess.run(["/usr/bin/xcode-select", "-p"], stdin=subprocess.DEVNULL,
                                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                                   timeout=5).returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            return False
    return _developer_tools_seen


def executable_name(name):
    """A program's file name here: ``node.exe`` on Windows, ``node`` elsewhere."""
    return name + (".exe" if os.name == "nt" else "")


def windows_paths():
    """Whether paths here are Windows paths: a drive letter or a UNC share, either separator, any case
    (fire_engine/desktop_paths.py reads and writes them)."""
    return os.name == "nt"


def launcher_name(name):
    """A launcher script's file name here: ``name.cmd`` on Windows, ``name`` (a shell script) elsewhere."""
    return name + (".cmd" if os.name == "nt" else "")


#: A Windows launcher's own data folder, as cmd.exe finds it at run time from where the launcher is (launcher_script).
LAUNCHER_ROOT = "FIRE_LAUNCHER_ROOT"


def launcher_script(env, argv, comment, *, root=None, at=None):
    """A launcher script's text: set ``env`` (pairs), then run ``argv`` with the launcher's own arguments. Windows: a
    batch file with CRLF lines. Elsewhere: a /bin/sh script that execs, with ``comment`` on its second line.

    cmd.exe reads a batch file in the console's code page (OEM: 850 in Portugal; 65001 where a terminal ran chcp), so
    a path with "João" in it, written as text, names another folder. Given ``root``, a folder that holds the launcher
    (which will be ``at``), every value inside it is written from the launcher's own place instead, which cmd knows
    in full at run time (%~dp0), and the file is plain ASCII. Any other value is written as it is."""
    if os.name == "nt":
        lines = ["@echo off"]
        base = _batch_root(root, at)
        if base is not None:
            lines.append(f'for %%I in ("%~dp0{base}") do set "{LAUNCHER_ROOT}=%%~fI"')
        word = functools.partial(_batch_value, root=root if base is not None else None)
        lines += [f'set "{key}={word(value)}"' for key, value in env]
        lines.append(" ".join(f'"{word(arg)}"' for arg in argv) + " %*")
        return "\r\n".join(lines) + "\r\n"
    return (f"#!/bin/sh\n# {comment}\n" + "".join(f"{key}={shlex.quote(str(value))} " for key, value in env)
            + "exec " + " ".join(shlex.quote(str(arg)) for arg in argv) + " \"$@\"\n")


def _batch_root(root, at):
    """``root`` seen from the launcher's own folder (``..`` for root/bin/launcher.cmd), or None when there is no root
    or the launcher is not inside it."""
    from pathlib import PureWindowsPath
    if root is None or at is None:
        return None
    try:
        depth = len(PureWindowsPath(at).parent.relative_to(PureWindowsPath(root)).parts)
    except ValueError:
        return None
    return "\\".join([".."] * depth) or "."


def _batch_value(value, *, root):
    """One value as batch text: a path inside ``root`` from the launcher's root variable, anything else as it is,
    with its percent signs doubled so cmd reads them as written."""
    from pathlib import PureWindowsPath
    text = str(value)
    if root is not None and text:
        try:
            rest = PureWindowsPath(text).relative_to(PureWindowsPath(root))
        except ValueError:
            pass
        else:
            return "\\".join((f"%{LAUNCHER_ROOT}%", *rest.parts))
    return text.replace("%", "%%")


def make_executable(path):
    """Let the launcher run: mode 755 where files carry an executable bit; Windows runs a .cmd by its name."""
    if os.name != "nt":
        Path(path).chmod(0o755)


# ── Text across processes ────────────────────────────────────────────────────────────────────────────────────────────
# Text that crosses a process is bytes, and Fire says UTF-8 in its own code at both ends: an environment setting
# doesn't travel to a process another app starts (Codex and the MCP SDK pass an MCP server a short allowlist, without
# PYTHONUTF8), and a piped Python on Windows otherwise reads and writes the ANSI code page. Fire's own processes
# inherit PYTHONUTF8 from its shell; these are for the text that leaves that tree, the same on every system.

def python_argv(script, *args, python=None):
    """How Fire hands a Python script to another app (an agent's MCP settings, a command an agent runs): this engine's
    Python, or ``python``, in UTF-8 mode by flag (``-X utf8``), which travels where the environment doesn't."""
    return [os.path.abspath(sys.executable) if python is None else str(python), "-X", "utf8", str(script),
            *map(str, args)]


def _console_encoding():
    """The code page a console program writes in when nobody told it UTF-8: Windows' OEM code page (cmd, reg.exe,
    Windows PowerShell's redirected output); elsewhere the locale's, UTF-8 on nearly every system."""
    return "oem" if os.name == "nt" else locale.getencoding()


def tool_text(data):
    """A native program's output as text: UTF-8 when it is (Node's apps, Python in UTF-8 mode, PowerShell told so; its
    byte-order mark dropped), else the console's code page it wrote in; a byte that is neither shows as U+FFFD."""
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode(_console_encoding(), "replace")


#: How long a replace waits for a reader to let go of the file it replaces (Windows' sharing violation).
REPLACE_WAIT_S = 1.0


def replace(source, target, *, wait=None):
    """``os.replace``, waiting out another process that holds ``target`` open. Windows refuses to replace a file that a
    reader opened without FILE_SHARE_DELETE (Python's own open, an antivirus or the search indexer looking at a new
    file) until it closes it, usually within milliseconds: a sharing violation (32) or access denied (5). A new folder
    of thousands of files takes an antivirus longer (``wait``, seconds). Elsewhere a reader never stops a replace, and any
    other error is raised at once."""
    deadline, pause = time.monotonic() + (REPLACE_WAIT_S if wait is None else wait), 0.01
    while True:
        try:
            return os.replace(source, target)
        except PermissionError as exc:
            if getattr(exc, "winerror", None) not in (5, 32) or time.monotonic() >= deadline:
                raise
        time.sleep(pause)
        pause = min(pause * 2, 0.2)


@contextlib.contextmanager
def locked_file(path, *, wait=2.0):
    """The operating system's own lock on ``path`` (flock; on Windows a locked first byte), as an app that keeps its lock
    in a file takes it. The file is made if it isn't there and stays, as the app leaves it. ``BlockingIOError`` when
    another program holds it for longer than ``wait`` seconds."""
    deadline = time.monotonic() + wait
    with open(path, "a+b") as file:
        while True:
            try:
                if platform.system() == "Windows":
                    import msvcrt

                    file.seek(0)
                    msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise BlockingIOError(f"{path} is locked.") from None
                time.sleep(0.05)
        try:
            yield
        finally:
            if platform.system() == "Windows":
                file.seek(0)
                msvcrt.locking(file.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(file, fcntl.LOCK_UN)


def mlx_runtimes():
    """Whether voices and ears run on Apple's MLX from this payload's own environments (the Mac). Elsewhere they run
    from the voice boxes Fire downloads (fire_engine/boxes)."""
    return sys.platform == "darwin"


_ICU_NAMES = ("unum_open", "unum_formatInt64", "unum_close")


def system_icu():
    """The system's ICU library (its number spellout), unconfigured: macOS's icucore; Windows 10 1903 and later ship
    System32\\icu.dll with unversioned C names and __cdecl, so CDLL; Linux distributions ship libicui18n.so.<major>,
    whose C names carry that major version (unum_open_74) unless built without renaming. None when Windows or Linux
    has no usable one; on the Mac a missing library raises OSError."""
    import ctypes
    import ctypes.util
    if os.name == "nt":
        try:
            lib = ctypes.CDLL("icu.dll", winmode=0x00000800)  # LOAD_LIBRARY_SEARCH_SYSTEM32
            lib.unum_open, lib.unum_formatInt64, lib.unum_close
        except (OSError, AttributeError):
            return None
        return lib
    if sys.platform == "darwin":
        return ctypes.CDLL(ctypes.util.find_library("icucore"))
    name = ctypes.util.find_library("icui18n")  # the soname: libicui18n.so.74
    if not name:
        return None
    try:
        lib = ctypes.CDLL(name)
    except OSError:
        return None
    from types import SimpleNamespace
    major = re.search(r"\.so\.(\d+)", name)
    for suffix in dict.fromkeys(("", f"_{major[1]}" if major else "")):
        try:
            return SimpleNamespace(**{symbol: getattr(lib, symbol + suffix) for symbol in _ICU_NAMES})
        except AttributeError:
            continue
    return None


def icu_optional():
    """Whether this system may lack ICU or its spellout rules (Windows, Linux): numbers are then read as digits. On
    the Mac, which always has icucore, a failure is an error."""
    return os.name == "nt" or sys.platform != "darwin"


def node_platform():
    """This system as Node names it (process.platform: darwin, win32, linux), for a connected app's own code that
    asks for one."""
    return sys.platform


def posix_permissions():
    """Whether files here carry POSIX owners and mode bits; Windows guards them with access lists instead."""
    return os.name != "nt"


def watch_visits_folders():
    """Whether watching a folder with everything in it looks into each folder to start (Linux: one watch for each);
    the Mac and Windows watch the whole of it at once."""
    return sys.platform.startswith("linux")


def login_shells():
    """Whether a program may be on a PATH only the user's login shell sets (POSIX); Windows keeps PATH in the
    registry (windows_path)."""
    return sys.platform != "win32"


def machine_arch():
    """This machine's chip as installers name it, ``arm64`` or ``x64``; None for another."""
    return {"arm64": "arm64", "aarch64": "arm64", "amd64": "x64", "x86_64": "x64"}.get(platform.machine().lower())


def desktop_payload():
    """Whether this runs the Windows and Linux payload's layout: each release's own Python environments
    (desktop_bootstrap), a uv fetched for this target, and torch from PyTorch's own index. The Mac's payload has its
    own (engine/bootstrap)."""
    return sys.platform != "darwin"


def ansi_native_paths():
    """Whether native libraries here read file paths through the system's narrow (ANSI code page) calls, so a path
    with characters outside it may not open (Windows). Elsewhere paths are bytes, UTF-8 in practice."""
    return sys.platform == "win32"


def memory_gb():
    """This machine's memory, in GB; 0.0 when the system won't say."""
    if os.name == "nt":
        import psutil
        return psutil.virtual_memory().total / 1024**3
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 1024**3
    except (ValueError, OSError):
        return 0.0


def unix_sockets():
    """Whether a local server here listens on a socket file (POSIX); on Windows it listens on loopback TCP. The kit
    answers (saint_elmo_kit/kit_platform.py), so a bridge and the engine agree."""
    from saint_elmo_kit.kit_platform import unix_sockets as kit_answer
    return kit_answer()


_activation = None


def inherited_socket():
    """The listening socket the shell handed the engine: on Windows shared through stdin (after the engine says its
    pid, which the share is made for), elsewhere as file descriptor 0."""
    global _activation
    _activation = os.environ.pop("FIRE_ACTIVATION", None)
    import socket
    if os.name == "nt":
        import base64
        print(f"socket-pid: {os.getpid()}", flush=True)
        return socket.fromshare(base64.b64decode(sys.stdin.buffer.readline(2048), validate=False))
    return socket.fromfd(0, socket.AF_INET, socket.SOCK_STREAM)


def serve_http(server, sockets, *, inherited):
    if inherited and os.name == "nt":
        # The installed broker retains one Winsock listener across engine processes. A duplicate handle keeps the
        # first IO completion port association as long as that socket lives. Only accepted sockets use Proactor I/O.
        import asyncio
        from fire_engine.desktop_listener import serve_shared

        return serve_shared(server, sockets, asyncio.ProactorEventLoop)
    return server.run(sockets=sockets)

def prepare_listener(sock):
    """Set a server socket's address option before bind: exclusive use on Windows (no other process can bind the same
    port), address reuse elsewhere (a restart can bind a port still in TIME_WAIT)."""
    import socket
    if os.name == "nt":
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    else:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)


def interface_index(name):
    """The system's number for a network interface, by the name its list gives it (psutil's: on Windows the name in its
    settings, which ``socket.if_nametoindex`` doesn't know). OSError when it is gone."""
    if sys.platform != "win32":
        import socket
        return socket.if_nametoindex(name)
    import ctypes
    helper = ctypes.WinDLL("iphlpapi")
    luid, index = ctypes.c_uint64(), ctypes.c_ulong()
    error = (helper.ConvertInterfaceAliasToLuid(ctypes.c_wchar_p(name), ctypes.byref(luid))
             or helper.ConvertInterfaceLuidToIndex(ctypes.byref(luid), ctypes.byref(index)))
    if error:
        raise ctypes.WinError(error)
    return index.value


def others_can_change(path):
    """Why a file another account on this machine could change is not run from, or "" (the user's own precaution):
    Windows reads its access list, elsewhere its owner and mode."""
    import stat
    try:
        info = path.stat()
    except OSError:
        return ""
    if os.name == "nt":
        from saint_elmo_kit.windows_registry import problems
        return "; ".join(problems(path, write_only=True))
    if info.st_uid != os.getuid():
        return f"{path} belongs to another account on this machine"
    if info.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
        return f"{path} can be changed by other accounts on this machine (its mode is {oct(stat.S_IMODE(info.st_mode))})"
    return ""


def file_uri(path):
    """A local path as a file: URI (drive letters and UNC shares on Windows)."""
    if windows_paths():
        from fire_engine import desktop_paths
        return desktop_paths.to_uri(path)
    from urllib.parse import quote
    return "file://" + quote(str(path))


def path_from_uri(uri):
    """The local path a file: URI names; None for another scheme, another host or (Windows) no absolute path."""
    if windows_paths():
        from fire_engine import desktop_paths
        return desktop_paths.from_uri(uri or "")
    from urllib.parse import unquote, urlparse
    parsed = urlparse(uri or "")
    if parsed.scheme != "file" or parsed.netloc not in ("", "localhost"):
        return None
    return unquote(parsed.path)


def path_inside(folder, path):
    """Whether ``path`` is ``folder`` or inside it, with this system's path rules (Windows: case, drives, separators).
    Both are absolute paths as text."""
    if windows_paths():
        from fire_engine import desktop_paths
        return desktop_paths.contains(folder, path)
    return bool(folder) and (path == folder or path.startswith(folder.rstrip("/") + "/"))


def on_another_computer(path, *own):
    """Whether asking this system's disk about ``path`` would contact a computer the user's own work isn't on. Windows
    only: it signs in to the computer a network path names. ``own``: the user's own folders (a chat's project, the home
    folder); what shares them, by name or behind a drive letter, is theirs already. Never asks the disk about ``path``."""
    if not windows_paths():
        return False
    from fire_engine import desktop_paths
    asked = desktop_paths.share(path)
    return asked is not None and not any(
        asked in (desktop_paths.share(folder), desktop_paths.share(os.path.realpath(folder))) for folder in own if folder)


NO_OPEN_ENV = "FIRE_NO_OPEN"


class OpeningRefused(OSError):
    """This engine opens nothing on the machine's screen (a scratch world or a test: FIRE_NO_OPEN=1)."""


def opening_allowed() -> bool:
    """False when FIRE_NO_OPEN=1: no app, link, file, terminal, installer or picker is opened from this engine, so a
    scratch world or a test never brings the machine's real apps forward (every opening path checks this)."""
    return os.environ.get(NO_OPEN_ENV) != "1"


def refuse_opening(what: str) -> None:
    """Raises OpeningRefused (an OSError, which the callers already answer) when this engine may not open things."""
    if not opening_allowed():
        raise OpeningRefused(f"This Fire instance does not open {what}.")


def open_command(*args):
    """The command that opens a path, reveals it (``-R path``) or starts an app (``-a Name``), in macOS ``open``'s
    arguments."""
    return ["open", *args] if sys.platform == "darwin" else file_command(*args)


async def open_with_system(*args, timeout=None, quiet=True):
    """Open, reveal or start (``open_command``'s arguments) and return the exit status; -1 when it outlasts
    ``timeout``. Starting Orca on Windows and Linux goes through open_orca_window, which raises OrcaOpenError and
    returns 0. Linux opens outside Fire (``open_outside``), and what is still running at ``timeout`` (at most
    OUTSIDE_WAIT_S) counts as opened. ``quiet=False`` leaves the command's input and output on the engine's own. With
    FIRE_NO_OPEN nothing starts and the status is 1."""
    if not opening_allowed():
        return 1
    # A deep link must keep both slashes and use the registered app, even
    # when the caller can also open files. Path() would turn it into a path.
    if len(args) == 1 and isinstance(args[0], str) and re.match(r"^[A-Za-z][A-Za-z0-9+.-]+://", args[0]):
        return await open_in_front(args[0])
    if sys.platform != "darwin" and args == ("-a", "Orca"):
        await open_orca_window()  # returns after the launch, never waits for Orca
        return 0
    return await open_in_front(*open_command(*args), kind="system", timeout=timeout, quiet=quiet)


def _foreground():
    """Ask the shell that received the press. No target crosses this pipe. A missing
    or unfocused shell still allows an ordinary launch, subject to desktop policy."""
    import secrets
    ticket = secrets.token_hex(16)
    reply = Path(_activation) / ticket
    try:
        print(f"foreground: {ticket}", flush=True)
        end = time.monotonic() + 2.5
        while not reply.exists():
            if time.monotonic() >= end:
                return None
            time.sleep(0.01)
        return reply.read_text().strip() or None
    except (OSError, UnicodeError):
        return None
    finally:
        with contextlib.suppress(OSError):
            reply.unlink()


async def activation_for_bridge(home):
    """For an opener running in a bridge, pass permission before its RPC. On
    Windows use only a child we own, never a PID supplied by a message."""
    if not _activation or not opening_allowed():
        return {}
    import asyncio
    token = await asyncio.to_thread(_foreground)
    if sys.platform == "win32":
        from fire_engine.homes import handoff
        if home.proc is not None and home.proc.poll() is None:
            _Win32().user32.AllowSetForegroundWindow(home.proc.pid)
        elif (record := home.adopted) and await asyncio.to_thread(handoff.proven, record):
            _Win32().user32.AllowSetForegroundWindow(record["pid"])
    return {"activationToken": token} if token else {}


async def open_in_front(*args, kind="link", timeout=None, quiet=True, env=None, cwd=None, run=None, token=None):
    """One handoff for a user request. A command can be the app itself, a system opener
    is short-lived. Keep the existing wait and process group of each."""
    import asyncio
    refuse_opening("an app")
    if _activation:
        token = await asyncio.to_thread(_foreground)
    options = {}
    if sys.platform == "linux" and isinstance(token, str) and token and "\0" not in token:
        from fire_engine import platform_data
        variable = platform_data.cell(("activation",))["method"]
        options["env"] = {**(os.environ if env is None else env), variable: token}
    if kind == "manager":
        return await run(*args, timeout=timeout, **options)
    if kind == "administrator":
        return await asyncio.to_thread(_elevate, *args)
    if kind == "command" and sys.platform == "win32":
        return await asyncio.to_thread(_open_command, args, timeout)
    if kind == "command":
        from fire_engine.worker_process import group_options
        options.update(group_options(session=True))
    elif kind == "terminal" and sys.platform == "win32":
        subprocess.Popen(args, env=env, cwd=cwd, creationflags=subprocess.CREATE_NEW_CONSOLE)
        return 0
    elif kind == "terminal" and sys.platform == "darwin":
        code, _, _ = await run("/usr/bin/open", "-a", "Terminal", *args)
        return code
    elif sys.platform == "linux":
        if kind == "link":
            args = ("xdg-open", *args)
        if kind == "terminal":
            options.update(wait=0, env=options.get("env", env), cwd=cwd)
        if kind == "system":
            options["wait"] = min(timeout or OUTSIDE_WAIT_S, OUTSIDE_WAIT_S)
        return await open_outside(*args, **options)
    elif kind != "system":
        if sys.platform == "win32":
            await asyncio.to_thread(launch_outside, *args)
            return 0
        return await _open_on_mac(*args)
    null = asyncio.subprocess.DEVNULL if quiet else None
    process = await asyncio.create_subprocess_exec(*args, stdin=null, stdout=null, stderr=null, **options)
    try:
        return await asyncio.wait_for(process.wait(), timeout)
    except asyncio.TimeoutError:
        if kind == "command":
            return 0  # Long-lived GUI processes keep running outside the request.
        process.kill()
        return -1


#: Linux: how long a launcher (gio launch, xdg-open, an AppImage run directly) has to fail before what it started counts
#: as opened. A launcher that hands over exits well within it; one still running is the app itself.
OUTSIDE_WAIT_S = 3.0
#: The Mac's ``open``, bounded like setup's other commands.
OPEN_WAIT_S = 12.0


async def open_outside(*argv, wait=OUTSIDE_WAIT_S, env=None, cwd=None):
    """Linux: start what the user opens (an app, a link's browser, a terminal) so it outlives Fire. The broker ends the
    engine's whole process group on every quit, update and restart (apps/desktop/broker.py), so this starts in a session
    of its own; with no pipe to Fire, nothing waits for the app to close its output either. The launcher's exit status,
    or 0 when it is still running after ``wait`` seconds (the app itself, or a launcher that keeps it in front)."""
    import asyncio
    null = asyncio.subprocess.DEVNULL
    process = await asyncio.create_subprocess_exec(*map(str, argv), stdin=null, stdout=null, stderr=null, env=env,
                                                   cwd=str(cwd or Path.home()), start_new_session=True)
    try:
        return await asyncio.wait_for(process.wait(), wait)
    except asyncio.TimeoutError:
        return 0


async def _open_on_mac(*args):
    import asyncio
    null = asyncio.subprocess.DEVNULL
    process = await asyncio.create_subprocess_exec("/usr/bin/open", *map(str, args), stdin=null, stdout=null, stderr=null)
    try:
        return await asyncio.wait_for(process.wait(), OPEN_WAIT_S)
    except asyncio.TimeoutError:
        process.kill()
        raise


async def open_link(url, *, token=None, bundle=None):
    """Open a link (a sign-in page, an app's own scheme) the way this system does, outside Fire. OSError when the
    system can't."""
    if sys.platform == "darwin" and bundle:
        code = await open_in_front("-b", bundle, kind="app")
    else:
        code = await open_in_front(url, token=token)
    if code:
        raise OSError("The link didn’t open")


async def open_app(name, app, *, by_path=False, page=None):
    """Start the user's app ``name`` so it outlives Fire's quit, update and restart. ``app``: registered_app's answer;
    ``by_path``: the Mac opens this one by its bundle's path, not its id; ``page``: the app's own link to one of its pages,
    left out where the app doesn't take it. RuntimeError when it can't."""
    refuse_opening("an app")
    if sys.platform == "darwin":
        code = await open_in_front("-a", app, page) if app and page else 1
        if code:
            code = await (open_in_front(app) if by_path and app else open_in_front("-b", APP_IDS[name]))
    elif sys.platform == "win32":
        if app and page:
            try:
                await open_in_front(page)
                return
            except OSError:
                pass  # no program is registered for the link
        if app and app.is_file():
            await open_in_front(app)
            return
        if not app:
            raise RuntimeError("The app isn’t available")
        import xml.etree.ElementTree as ET
        manifest = ET.parse(app / "AppxManifest.xml")
        executable = manifest.find(".//{*}Applications/{*}Application")
        if executable is None:
            raise RuntimeError("The app isn’t available")
        await open_in_front(app / executable.attrib["Executable"])
        return
    elif (entry := desktop_entry(name)) and shutil.which("gio"):
        code = await open_in_front("gio", "launch", entry, *([page] if page else []), kind="app")
    elif app and app.is_file():
        code = await open_in_front(app, *([page] if page and not entry else []), kind="app")  # an entry's command may be another program
    else:
        raise RuntimeError("The app isn’t available")
    if code:
        raise RuntimeError("The app didn’t open")


def interpreter(folder, windows=None):
    if windows is None:
        windows = os.name == "nt"
    if windows:
        return folder / "Scripts" / "python.exe"
    return folder / "bin" / "python"


def command_line(argv, windows=None):
    """``argv`` as one line a person can type in a terminal here (command_arguments' other way): Windows quotes with
    double quotes, which cmd and PowerShell both read; elsewhere as the shell does."""
    argv = [str(arg) for arg in argv]
    return subprocess.list2cmdline(argv) if (os.name == "nt" if windows is None else windows) else shlex.join(argv)


def command_arguments(command):
    """A command line the user typed, split as this system's own shell would: Windows' CommandLineToArgvW, elsewhere
    POSIX shell words."""
    if os.name != "nt":
        return shlex.split(command)
    from ctypes import POINTER, byref, c_int, c_void_p, c_wchar_p, cast, windll

    split = windll.shell32.CommandLineToArgvW
    split.argtypes = [c_wchar_p, POINTER(c_int)]
    split.restype = POINTER(c_wchar_p)
    count = c_int()
    result = split(command, byref(count))
    if not result:
        raise ValueError("Couldn’t read the command.")
    try:
        return list(result[:count.value])
    finally:
        windll.kernel32.LocalFree(cast(result, c_void_p))


def link_opener():
    """Linux: the program that opens a link for whoever calls it, where a browser that is already open stays behind the
    window in front. None on the Mac and Windows: they bring the browser forward whoever opens the link."""
    return shutil.which("xdg-open") if sys.platform.startswith("linux") else None


def opens_files():
    """Whether this machine can open a file with its default app and reveal it in its file manager (open_command):
    the Mac and Windows always, Linux when xdg-open is installed."""
    return sys.platform in ("darwin", "win32") or shutil.which("xdg-open") is not None


def download_tls_context():
    """The TLS context for every address outside this machine that Fire's Python asks. Windows: its store plus
    certifi's roots. A fresh Windows store holds about 16 roots and gains the rest only when Windows' own TLS first meets
    them; Python reads only what is there, so a new machine refused huggingface.co and raw.githubusercontent.com.
    The store stays in (a proxy's own root). Elsewhere: the system's, as before."""
    import ssl
    context = ssl.create_default_context()
    if sys.platform == "win32":
        try:
            import certifi
        except ImportError:  # outside Fire's environments: the store alone, as before
            return context
        context.load_verify_locations(cafile=certifi.where())
    return context


def system_report():
    """This system's name, release and chip, as a diagnostics file records them."""
    return {"platform": platform.system(), "osRelease": platform.release(), "architecture": platform.machine()}


def native_library(name, own_chip=False, level=None):
    """The payload's own native library ``name`` (engine/native), as packaged: ``lib<name>.dll`` on Windows,
    ``lib<name>.so`` on Linux. The payload also carries it as ``lib<name>-<level>``, much faster, for a processor
    with those ``instructions``. The Mac's payload carries none of these. Windows' carries both once more as
    ``lib<name>-arm64``, for a program built for ARM (boxes/own_chip.py): this one, or with ``own_chip`` the one asked about.
    ``level``: that one alone, here or not (``vulkan``, for a graphics card: boxes/graphics.py)."""
    folder, kind = Path(__file__).resolve().parents[1] / "native", "dll" if os.name == "nt" else "so"
    if level:
        return folder / f"lib{name}-{level}.{kind}"
    level = instructions()
    if own_chip or sys.platform == "win32" and build_chip() == "ARM64":
        from fire_engine.this_machine import this
        name, level = f"{name}-arm64", this().level_for("arm64")
    fast = folder / f"lib{name}-{level}.{kind}"
    return fast if fast.is_file() else folder / f"lib{name}.{kind}"


def tell_library(name, value):
    """Set an environment variable that a library already loaded reads. Windows keeps two of them for a program: the payload's
    libraries read msvcrt's, and Python writes its own C library's."""
    os.environ[name] = value
    if sys.platform == "win32":
        import ctypes
        ctypes.cdll.msvcrt._putenv(f"{name}={value}".encode())


def instructions():
    """The level of the payload's libraries this processor can run (this_machine.py): ``avx2`` (with what came with it:
    FMA, F16C, BMI2), ``dotprod`` on ARM (with half-precision numbers), else ``baseline``, which every processor runs."""
    from fire_engine.this_machine import this
    return this().level


def parse_languages(text):
    """``defaults read -g AppleLanguages``' list, e.g. ``("en-US", "pt-PT")``."""
    inner = text.strip().removeprefix("(").removesuffix(")")
    return [item.strip().strip('"').strip() for item in re.split(r"[,\n]", inner) if item.strip().strip('"').strip()]


def _mac_read(*command):
    try:
        return subprocess.run(list(command), capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def _mac_settings():
    """The Mac's chip (sysctl), memory and preferred languages (its global AppleLanguages, else the engine's LANG)."""
    chip = _mac_read("sysctl", "-n", "machdep.cpu.brand_string").strip() or "Apple silicon"
    languages = parse_languages(_mac_read("defaults", "read", "-g", "AppleLanguages"))
    if not languages:  # no settings to read: the locale the engine runs in
        lang = (os.environ.get("LANG") or "").split(".")[0].replace("_", "-")
        languages = [lang] if lang and lang not in ("C", "POSIX") else []
    return {"chip": chip, "memoryGb": round(memory_gb()), "languages": languages}


def windows_chip(winreg=None):
    """The processor's own name as Windows shows it in Settings ("AMD Ryzen 7 7840U"), or None: Python's
    ``platform.processor()`` there is its family and stepping numbers. ``winreg``: a stand-in (tests)."""
    try:
        if winreg is None:
            import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
            return " ".join(str(winreg.QueryValueEx(key, "ProcessorNameString")[0]).split()) or None
    except (ImportError, OSError):
        return None


def linux_chip():
    """The processor's name where /proc/cpuinfo has numbers instead of one (every ARM machine): lscpu's, which knows them
    ("Neoverse-N1"; each kind of core once where there are several: "Cortex-A55, Cortex-A76"). None where it has none
    either ("-"), as on a virtual machine on a Mac."""
    try:
        said = subprocess.run(["lscpu"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=5,
                              env={**os.environ, "LC_ALL": "C"}).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    rows = (line.partition(":") for line in said.splitlines())
    names = [value.strip() for field, _, value in rows if field.strip() == "Model name"]
    return ", ".join(dict.fromkeys(name for name in names if name not in ("", "-"))) or None


def machine_settings():
    """This machine's chip, memory (GB, rounded) and preferred languages, in the system's order."""
    if sys.platform == "darwin":
        return _mac_settings()
    import psutil
    chip = windows_chip() or platform.processor() or platform.machine()
    if sys.platform == "linux":
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            field, _, value = line.partition(":")
            if field.strip() == "model name":
                chip = value.strip()
                break
        else:
            chip = linux_chip() or chip
    locales = os.getenv("LANGUAGE", "").split(":")
    if sys.platform == "win32":  # Windows' locale names ("Portuguese_Portugal.1252") are no language tags
        locales += windows_languages()
    else:
        try:
            locales.append(locale.getlocale()[0] or "")
        except ValueError:  # a locale Python has no alias for
            pass
    languages = [lang.split(".")[0].replace("_", "-") for lang in locales if lang and lang not in ("C", "POSIX")]
    return {"chip": chip, "memoryGb": round(psutil.virtual_memory().total / 1024**3),
            "languages": list(dict.fromkeys(languages))}


_MUI_LANGUAGE_NAME = 0x8
_LOCALE_NAME_MAX_LENGTH = 85
_TAG = re.compile(r"[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*")


def windows_languages(kernel32=None):
    """The user's display languages as Windows orders them, as language tags ("pt-PT", "en-US"):
    GetUserPreferredUILanguages, else the regional format's GetUserDefaultLocaleName. None of them when Windows answers
    neither. ``kernel32``: a stand-in for Windows' (tests)."""
    import ctypes
    try:
        kernel32 = kernel32 or ctypes.WinDLL("kernel32", use_last_error=True)
    except (AttributeError, OSError):
        return []
    tags = []
    try:
        count, size = ctypes.c_ulong(0), ctypes.c_ulong(0)
        if kernel32.GetUserPreferredUILanguages(_MUI_LANGUAGE_NAME, ctypes.byref(count), None, ctypes.byref(size)) \
                and 0 < size.value <= 4096:
            names = ctypes.create_unicode_buffer(size.value)
            if kernel32.GetUserPreferredUILanguages(_MUI_LANGUAGE_NAME, ctypes.byref(count), names, ctypes.byref(size)):
                tags = names[:size.value].split("\0")
        if not any(tags):
            name = ctypes.create_unicode_buffer(_LOCALE_NAME_MAX_LENGTH)
            if kernel32.GetUserDefaultLocaleName(name, _LOCALE_NAME_MAX_LENGTH):
                tags = [name.value]
    except (AttributeError, OSError, ValueError):
        return []
    return [tag for tag in tags if _TAG.fullmatch(tag)]


def app_data(name):
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support" / name
    if sys.platform == "win32":
        return Path(os.environ["APPDATA"]) / name
    return Path(os.getenv("XDG_CONFIG_HOME") or Path.home() / ".config") / name


APP_IDS = {"hermes": "com.nousresearch.hermes", "cursor": "com.todesktop.230313mzl4w4u92",
           "opencode": "ai.opencode.desktop", "goose": "com.electron.goose", "claude": "com.anthropic.claudefordesktop", "codex": "com.openai.codex", "chatgpt": "com.openai.chat", "orca": "com.stablyai.orca",
           "pi": "com.earendil.pi-roam"}  # Pi Roam, Pi's desktop app


def _query(*argv):
    try:
        proc = subprocess.run(argv, capture_output=True, timeout=3)
        return tool_text(proc.stdout).strip() if proc.returncode == 0 else ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def app_format(helper, env=os.environ):
    """How the desktop app around this engine was installed, by its setup helper's path (FIRE_UV): ``nsis`` on Windows,
    ``appimage``, ``deb`` or ``rpm`` on Linux; None on the Mac, whose app updates itself, and for anything else."""
    if sys.platform == "win32":
        return "nsis"
    if sys.platform != "linux" or not helper:
        return None
    folder = env.get("APPDIR")
    if env.get("APPIMAGE") and folder and Path(helper).is_relative_to(folder):
        return "appimage"
    for kind, query in (("deb", ("dpkg-query", "-S")), ("rpm", ("rpm", "-qf"))):
        if _query(*query, str(helper)).startswith("fire-desktop"):
            return kind
    return None


def windows_path():
    import winreg
    paths = []
    for hive, name in ((winreg.HKEY_CURRENT_USER, "Environment"),
                       (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment")):
        try:
            with winreg.OpenKey(hive, name) as key:
                value = winreg.QueryValueEx(key, "Path")[0]
            paths.extend(os.path.expandvars(value).split(";"))
        except OSError:
            pass
    return paths


def user_programs():
    """Where this system keeps programs that are one person's own, each in a folder of its own."""
    if sys.platform == "win32":
        return Path(os.environ["LOCALAPPDATA"])
    return Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local/share")


def add_to_user_path(folder):
    """Programs in ``folder`` can be called by name in this person's new windows, after every other one of that name: what
    they have keeps its place. Windows only: elsewhere a program's own launcher finds what belongs to it."""
    if sys.platform != "win32":
        return
    import ctypes
    import winreg
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, "Environment", access=winreg.KEY_READ | winreg.KEY_WRITE) as key:
        try:
            value, kind = winreg.QueryValueEx(key, "Path")
        except FileNotFoundError:
            value, kind = "", winreg.REG_EXPAND_SZ
        listed = [part for part in value.split(";") if part]
        if any(os.path.normcase(os.path.expandvars(part).rstrip("\\")) == os.path.normcase(str(folder)) for part in listed):
            return
        winreg.SetValueEx(key, "Path", 0, kind, ";".join([*listed, str(folder)]))
    # The desktop reads its environment again (WM_SETTINGCHANGE to every window), so the next program has it.
    ctypes.windll.user32.SendMessageTimeoutW(0xFFFF, 0x001A, 0, ctypes.c_wchar_p("Environment"), 0x0002, 5000, None)


def unpack_itself(archive, folder, timeout):
    """A Windows archive that is a program (7-Zip's, as Git for Windows publishes its portable one): its files in
    ``folder``, without its window."""
    window = subprocess.STARTUPINFO(dwFlags=subprocess.STARTF_USESHOWWINDOW, wShowWindow=subprocess.SW_HIDE)
    done = subprocess.run(f'"{archive}" -y -o"{folder}"', stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, startupinfo=window, timeout=timeout)
    if done.returncode:
        raise RuntimeError(f"{Path(archive).name} ended with {done.returncode}")


def in_the_system(files):
    """Whether Windows has these files of its own or of another maker's (a program's libraries, in its system folder)."""
    folder = Path(os.environ.get("SystemRoot") or r"C:\Windows") / "System32"
    return all((folder / name).is_file() for name in files)


def signed_by(program, maker):
    """Whether Windows finds a program unchanged since ``maker`` (a company, as its certificate names it) signed it."""
    asks = ("$s = Get-AuthenticodeSignature -LiteralPath $env:FIRE_SIGNED_FILE; if ($s.Status -ne 'Valid' -or "
            "$s.SignerCertificate.Subject -notlike ('*O=' + $env:FIRE_SIGNED_BY + ',*')) { exit 1 }")
    done = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", asks], timeout=120,
                          env={**os.environ, "FIRE_SIGNED_FILE": str(program), "FIRE_SIGNED_BY": maker}, stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
    return done.returncode == 0


def run_as_administrator(program, arguments, timeout):
    """The installer runs in a worker thread. Its consent window gets the same handoff."""
    import asyncio
    return asyncio.run(open_in_front(program, arguments, timeout, kind="administrator"))


def _elevate(program, arguments, timeout):
    """A program that changes Windows for everyone on it: Windows asks the user first. Its exit code; None: they said no,
    or never answered. Over the window in front, so that the question opens there and not in the taskbar."""
    import ctypes

    class Asks(ctypes.Structure):
        _fields_ = [("cbSize", ctypes.c_uint32), ("fMask", ctypes.c_uint32), ("hwnd", ctypes.c_void_p), ("lpVerb", ctypes.c_wchar_p),
                    ("lpFile", ctypes.c_wchar_p), ("lpParameters", ctypes.c_wchar_p), ("lpDirectory", ctypes.c_wchar_p),
                    ("nShow", ctypes.c_int), ("hInstApp", ctypes.c_void_p), ("lpIDList", ctypes.c_void_p), ("lpClass", ctypes.c_wchar_p),
                    ("hkeyClass", ctypes.c_void_p), ("dwHotKey", ctypes.c_uint32), ("hIcon", ctypes.c_void_p), ("hProcess", ctypes.c_void_p)]

    shell, kernel, user = (ctypes.WinDLL(name, use_last_error=True) for name in ("shell32", "kernel32", "user32"))
    user.GetForegroundWindow.restype = ctypes.c_void_p
    asks = Asks(lpVerb="runas", lpFile=str(program), lpParameters=arguments, nShow=0,
                             fMask=0x00000040 | 0x00000100, hwnd=user.GetForegroundWindow())  # keep the process, wait for it to start
    asks.cbSize = ctypes.sizeof(asks)
    if not shell.ShellExecuteExW(ctypes.byref(asks)):
        if (error := ctypes.get_last_error()) == 1223:  # ERROR_CANCELLED
            return None
        raise OSError(f"{Path(program).name} did not start ({error})")
    handle, code = ctypes.c_void_p(asks.hProcess), ctypes.c_uint32()
    try:
        if kernel.WaitForSingleObject(handle, int(timeout * 1000)):
            raise TimeoutError(f"{Path(program).name} did not finish")
        kernel.GetExitCodeProcess(handle, ctypes.byref(code))
    finally:
        kernel.CloseHandle(handle)
    return code.value


# An app its maker ships as a Flatpak: its id, and its program inside it.
FLATPAKS = {"nod": ("io.n8n.Nod", "nod/nod"),
            "goose": ("io.github.block.Goose", "lib/io.github.block.Goose/Goose")}


def _flatpak_roots():
    """Where Flatpak keeps apps: the user's own, then the system's."""
    return Path.home() / ".local/share/flatpak", Path("/var/lib/flatpak")


def _flatpak(app):
    if app not in FLATPAKS:
        return None
    name, program = FLATPAKS[app]
    return next((path for root in _flatpak_roots()
                 if (path := root / "app" / name / "current/active/files" / program).is_file()), None)


def sandbox_folders(program):
    """The folders a Flatpak's window keeps its settings and chats in, for its program run outside it: else the user's
    settings and chats aren't there. {} for any other program."""
    for root in _flatpak_roots():
        apps = root / "app"
        if program and Path(program).is_relative_to(apps):
            own = Path.home() / ".var/app" / Path(program).relative_to(apps).parts[0]
            return {"XDG_CONFIG_HOME": str(own / "config"), "XDG_DATA_HOME": str(own / "data"),
                    "XDG_STATE_HOME": str(own / ".local/state"), "XDG_CACHE_HOME": str(own / "cache")}
    return {}


def desktop_entry(app):
    names = {"hermes": ("hermes.desktop", "com.nousresearch.hermes.desktop"),
             "cursor": ("cursor.desktop", "cursor-url-handler.desktop"),
             "opencode": ("opencode.desktop", "opencode-desktop.desktop", "ai.opencode.desktop.desktop"),
             "goose": ("Goose.desktop", "goose.desktop"),
             "orca": ("orca-ide.desktop", "com.stablyai.orca.desktop"),
             "claude": ("claude-desktop.desktop", "claude.desktop", "com.anthropic.Claude.desktop"),
             "codex": ("chatgpt.desktop", "codex.desktop", "com.openai.codex.desktop")}.get(app, ())
    bases = [os.getenv("XDG_DATA_HOME") or Path.home() / ".local/share",
             *(os.getenv("XDG_DATA_DIRS") or "/usr/local/share:/usr/share").split(":")]
    for base in bases:
        folder = Path(base) / "applications"
        for name in names:
            if (entry := folder / name).is_file():
                return entry
        if app == "orca":
            for entry in folder.glob("appimagekit-*.desktop"):
                try:
                    if "X-AppImage-Name=Orca" in entry.read_text().splitlines():
                        return entry
                except (OSError, UnicodeError):
                    continue
    if app in FLATPAKS:
        return next((entry for root in _flatpak_roots()
                     if (entry := root / "exports/share/applications" / f"{FLATPAKS[app][0]}.desktop").is_file()), None)
    return None


STORE_PACKAGES = (r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel"
                  r"\Repository\Packages")


def behind_alias(path):
    """The program a Windows app alias starts: ``...\\Microsoft\\WindowsApps\\hermes.exe`` is an empty file whose link only
    Windows follows. Any other file, and every other system's: ``path`` itself."""
    if sys.platform != "win32":
        return Path(path)
    import ctypes
    from ctypes import wintypes as w
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.restype = w.HANDLE
    kernel.CreateFileW.argtypes = (w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE)
    kernel.DeviceIoControl.argtypes = (w.HANDLE, w.DWORD, w.LPVOID, w.DWORD, w.LPVOID, w.DWORD, w.LPVOID, w.LPVOID)
    kernel.CloseHandle.argtypes = (w.HANDLE,)
    # Shared with everyone, an existing file, the link itself (FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS).
    handle = kernel.CreateFileW(str(path), 0, 7, None, 3, 0x02200000, None)
    if handle == w.HANDLE(-1).value:
        return Path(path)
    try:
        data, size = ctypes.create_string_buffer(16384), w.DWORD()
        if not kernel.DeviceIoControl(handle, 0x000900A8, None, 0, data, len(data), ctypes.byref(size), None):  # FSCTL_GET_REPARSE_POINT
            return Path(path)
    finally:
        kernel.CloseHandle(handle)
    return alias_program(data.raw[:size.value]) or Path(path)


def alias_program(link):
    """The program in an app alias's link (IO_REPARSE_TAG_APPEXECLINK): after the header and a version come the package, the
    app in it, the program and its kind, each ending in a zero. None: another kind of link."""
    if int.from_bytes(link[:4], "little") != 0x8000001B:
        return None
    words = link[12:].decode("utf-16-le", "replace").split("\0")
    return Path(words[2]) if len(words) > 2 and words[2] else None


def store_package(name):
    """The folder of the Store package ``name`` this user has, or None: the list Get-AppxPackage prints, read where
    Windows keeps it. One PowerShell for each app took seconds, at every look at the apps."""
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, STORE_PACKAGES) as packages:
            for index in range(winreg.QueryInfoKey(packages)[0]):
                full = winreg.EnumKey(packages, index)  # <name>_<version>_<chip>_<resource>_<publisher>
                if full.partition("_")[0].lower() != name.lower():
                    continue
                try:
                    with winreg.OpenKey(packages, full) as package:
                        folder = Path(winreg.QueryValueEx(package, "PackageRootFolder")[0])
                except OSError:
                    continue
                if folder.is_dir():
                    return folder
    except OSError:
        pass
    return None


def registered_app(app):
    # The desktop directory may change during installation. Bound expensive OS lookups across polling doors.
    return _registered_app(app, sys.platform, int(time.monotonic() // 5))


UNINSTALL = r"Software\Microsoft\Windows\CurrentVersion\Uninstall"


def _installed_at(exes):
    """A Windows app in a folder the user chose: its installer wrote it down for the system's own list of apps."""
    import winreg
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(hive, UNINSTALL) as apps:
                names = [winreg.EnumKey(apps, index) for index in range(winreg.QueryInfoKey(apps)[0])]
        except OSError:
            continue
        for name in names:
            try:
                with winreg.OpenKey(hive, UNINSTALL + "\\" + name) as key:
                    for field in ("InstallLocation", "DisplayIcon"):
                        try:
                            # "C:\Apps\Goose", or the app's own icon: "C:\Apps\Goose\Goose.exe,0"
                            place = Path(re.sub(r",-?\d+$", "", str(winreg.QueryValueEx(key, field)[0])).strip(' "'))
                        except OSError:
                            continue
                        folder = place.parent if field == "DisplayIcon" else place
                        if folder.is_absolute() and (path := next((folder / exe for exe in exes
                                                                   if (folder / exe).is_file()), None)):
                            return path
            except OSError:
                continue
    return None


def _not_made_for(app, system):
    """Whether the app's maker has no desktop app for this system (``desktopApps`` in platform_data.json)."""
    from fire_engine import platform_data
    cells = platform_data.data()["desktopApps"].get(app, {})
    prefix = {"darwin": "mac-", "win32": "win-"}.get(system, "linux-")
    return any("reason" in cell for key, cell in cells.items() if key.startswith(prefix))


@functools.lru_cache(maxsize=24)
def _registered_app(app, system, _period):
    if _not_made_for(app, system):
        return None
    if system == "darwin":
        bundle = APP_IDS[app]
        script = f'ObjC.import("AppKit"); var u=$.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier("{bundle}"); u.isNil() ? "" : ObjC.unwrap(u.path)'
        value = _query("/usr/bin/osascript", "-l", "JavaScript", "-e", script)
        if value and Path(value).is_dir():
            return Path(value)
        names = {"hermes": ("Hermes Agent.app", "Hermes.app", "Hermes Desktop.app"), "cursor": ("Grok Build.app", "Cursor.app"),
                 "opencode": ("OpenCode.app", "OpenCode Desktop.app"), "goose": ("Goose.app",), "pi": ("Pi Roam.app",)}
        return next((root / name for root in (Path("/Applications"), Path.home() / "Applications")
                     for name in names.get(app, ()) if (root / name).is_dir()), None)
    if app == "chatgpt" and system != "win32":
        return None
    if system == "win32":
        local = Path(os.environ["LOCALAPPDATA"])
        if app == "nod":
            # Nod's NSIS installer (desktop/scripts/windows-installer.nsi): InstallDir "$LOCALAPPDATA\Programs\nod",
            # remembered in HKCU\Software\nod; the user may choose another folder.
            folder = local / "Programs/nod"
            try:
                import winreg
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\nod") as key:
                    folder = Path(winreg.QueryValueEx(key, "InstallDir")[0])
            except OSError:
                pass
            return path if (path := folder / "nod.exe").is_file() else None
        if app == "orca":
            path = local / "Programs/Orca/Orca.exe"
            if path.is_file():
                return path
        extras = {"hermes": ("Hermes", "Hermes.exe"), "cursor": ("Cursor", "Cursor.exe"),
                  "opencode": ("ai.opencode.desktop", "opencode-desktop.exe", "OpenCode.exe"), "goose": ("Goose", "Goose.exe")}
        if app in extras:
            folder, *programs = extras[app]  # OpenCode's app changed its program's name
            roots = (local / "Programs", Path(os.getenv("ProgramFiles", r"C:\Program Files")))
            for root in roots:
                for exe in programs:
                    if (path := root / folder / exe).is_file():
                        return path
        # Hermes has two: from its maker's page and from the Microsoft Store (apps/desktop/product-identity.cjs in Hermes).
        names = {"hermes": ("NousResearch.HermesBundled", "NousResearchInc.HermesAgent"), "cursor": ("Cursor",),
                 "opencode": ("OpenCode",), "claude": ("Claude",), "orca": ("Orca",), "codex": ("OpenAI.Codex",),
                 "chatgpt": ("OpenAI.ChatGPT-Desktop",)}
        if package := next(filter(None, map(store_package, names.get(app, ()))), None):
            return package
        if app == "claude":
            classic = local / "AnthropicClaude"
            for path in (classic / "Claude.exe", *sorted(classic.glob("app-*/Claude.exe"), reverse=True)):
                if path.is_file():
                    return path
        import winreg
        exes = extras[app][1:] if app in extras else (
            {"claude": "Claude.exe", "orca": "Orca.exe", "codex": "ChatGPT.exe", "chatgpt": "ChatGPT.exe"}[app],)
        for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            try:
                exe = exes[0]
                with winreg.OpenKey(hive, r"Software\Microsoft\Windows\CurrentVersion\App Paths" + "\\" + exe) as key:
                    path = Path(winreg.QueryValue(key, None).strip('"'))
                    if path.is_file():
                        return path
            except OSError:
                pass
        return _installed_at(exes)
    entry = desktop_entry(app)
    if entry and entry.stem != FLATPAKS.get(app, ("",))[0]:  # a Flatpak's entry starts flatpak, not the app
        try:
            for line in entry.read_text().splitlines():
                if line.startswith("Exec="):
                    command = shlex.split(line[5:])[0]
                    path = shutil.which(command)
                    if path:
                        return Path(path).resolve()
        except (ValueError, IndexError, OSError):
            pass
    if path := _flatpak(app):
        return path
    if app == "nod":  # its RPM
        path = Path("/usr/lib/nod/nod")
        return path if path.is_file() else None
    if app == "orca":
        path = shutil.which("orca-ide")
        if path:
            return Path(path)
        folder = app_data("Fire") / "installers"
        return next((p for p in folder.glob("orca-linux*.AppImage") if p.is_file() and os.access(p, os.X_OK)), None)
    if app == "hermes":
        # Its AppImage adds no entry to the menu, and writes down where it is beside what it unpacks.
        import json
        def written(record):
            try:
                return Path(json.loads(record.read_text(encoding="utf-8"))["appImagePath"])
            except (OSError, ValueError, KeyError, TypeError):
                return Path()
        bundles = Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local/share") / "hermes/bundles"
        images = map(written, sorted(bundles.glob("*/complete.json"), key=lambda record: record.stat().st_mtime, reverse=True))
        return next((path for path in images if path.is_file() and os.access(path, os.X_OK)), None)
    if app == "codex":
        for command in (("dpkg-query", "-L", "chatgpt"), ("rpm", "-ql", "chatgpt")):
            for row in _query(*command).splitlines():
                if row.endswith("/resources/codex") and Path(row).is_file():
                    return Path(row)
    return None


async def open_orca_pipe(endpoint, limit):
    import asyncio
    if os.name != "nt":
        return await asyncio.open_unix_connection(endpoint, limit=limit)
    if not endpoint.lower().startswith("\\\\.\\pipe\\"):
        raise ValueError("Expected a local Orca pipe")
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=limit)
    protocol = asyncio.StreamReaderProtocol(reader)
    transport, _ = await loop.create_pipe_connection(lambda: protocol, endpoint)
    return reader, asyncio.StreamWriter(transport, protocol, reader, loop)


def orca_endpoint(meta):
    kinds = {"pipe", "named-pipe", "unix"} if os.name == "nt" else {"unix"}
    return next((t.get("endpoint") for t in meta.get("transports", []) if isinstance(t, dict)
                 and t.get("kind") in kinds), None)


def pipe_server_pid(stream):
    """The process that serves the pipe behind ``stream`` (``open_orca_pipe``'s writer), as the system knows it."""
    import struct
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes as w
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.GetNamedPipeServerProcessId.argtypes = [w.HANDLE, ctypes.POINTER(w.ULONG)]
        pid = w.ULONG()
        if not kernel.GetNamedPipeServerProcessId(stream.get_extra_info("pipe").handle, ctypes.byref(pid)):
            raise ctypes.WinError(ctypes.get_last_error())
        return pid.value
    socket_ = stream.get_extra_info("socket")
    if sys.platform == "darwin":
        return struct.unpack("i", socket_.getsockopt(0, 2, 4))[0]  # LOCAL_PEERPID at SOL_LOCAL
    return struct.unpack("3i", socket_.getsockopt(1, 17, 12))[0]  # SO_PEERCRED at SOL_SOCKET: pid, uid, gid


# ── Orca, as each system installs it ─────────────────────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class OrcaParts:
    """Where an installed Orca keeps what Fire uses: its program (also a Node, with ELECTRON_RUN_AS_NODE=1), its
    resources, the file that names its version and the file that holds Electron's fuses."""
    app: Path
    binary: Path
    resources: Path
    about: Path
    fuses: Path

    @property
    def unpacked(self):
        """Orca's own code outside its archive: ``out/{cli,main,shared}``."""
        return self.resources / "app.asar.unpacked"


def orca_parts(app):
    """The parts of the Orca at ``app``: a Mac bundle, the program itself (Windows, and Linux' deb and rpm), or an
    AppImage. Told from the path alone, so each layout is the same on any machine. Nothing here says they exist."""
    app = Path(app)
    if app.suffix == ".app" or app.is_dir():
        inside = app / "Contents"
        return OrcaParts(app, inside / "MacOS/Orca", inside / "Resources", inside / "Info.plist",
                         inside / "Frameworks/Electron Framework.framework/Electron Framework")
    if app.suffix.lower() == ".appimage":
        binary = _orca_unpacked(app) / "orca-ide"
    else:
        binary = app.resolve()  # /usr/bin/orca-ide is a link to its command, <folder>/resources/bin/orca-ide
        if binary.parent.name == "bin" and binary.parent.parent.name == "resources":
            binary = binary.parents[2] / binary.name
    resources = binary.parent / "resources"
    return OrcaParts(app, binary, resources, resources / "app.asar.unpacked/out/package.json", binary)


def _orca_unpacked(image):
    """Where Orca unpacks its AppImage as it first opens (its appimage-cache-identity.ts): a folder named after the
    file's path, and in it one named after the file itself, so an updated AppImage has a new one."""
    import hashlib

    def key(value):
        return hashlib.sha256(value.encode()).hexdigest()[:24]
    image = image.resolve()
    cache = Path(os.getenv("XDG_CACHE_HOME") or "")
    folder = (cache if cache.is_absolute() else Path.home() / ".cache") / "orca/appimage" / key(f"generation-lease-v1\0{image}")
    try:
        info = image.lstat()
    except OSError:
        return folder / "none"
    seconds, rest = divmod(info.st_mtime_ns, 10**9)
    changed = repr(seconds * 1e3 + rest / 1e6).removesuffix(".0")  # Node's mtimeMs, as JavaScript writes a number
    return folder / key(f"{info.st_dev}\0{info.st_ino}\0{info.st_size}\0{changed}")


def orca_program():
    """The name of Orca's app in the system's list of processes."""
    return for_system(mac="Orca", windows="Orca.exe", linux="orca-ide")


def orca_app_of(command):
    """The app when ``command`` (``machine_readings.process_command``'s answer) is Orca's app itself, as the user starts
    it, by its icon or by a document Windows opens with it (the document's path is then among its words); else None. Not
    Orca run as Node (Fire's sidecar, Orca's command, the keeper's launcher, its terminal daemon: a script), one of the
    app's own helpers, its server, or an app on a profile of its own."""
    if command is None:
        return None
    executable, args, env = command
    path = Path(executable)
    if env.get("ELECTRON_RUN_AS_NODE", "") not in ("", "0"):
        return None
    if sys.platform == "darwin":
        bundle = path.parent.parent.parent
        if (path.name != "Orca" or path.parent.name != "MacOS" or path.parent.parent.name != "Contents"
                or bundle.suffix != ".app" or any(not arg.startswith("-psn_") for arg in args[1:])):
            return None
        return bundle
    if path.name.lower() != orca_program().lower():
        return None
    # A running Chromium on Linux writes its words anew: a helper's in one string, the app's followed by blanks.
    first, *rest = args or [""]
    words = [f"--{word}" for word in first.split(" --")[1:]] + [word for word in rest if word.strip()]
    if any(Path(word).suffix.lower() in ("", ".js", ".cjs", ".mjs") if not word.startswith(("--", "orca:"))
           else word.split("=")[0] in ("--type", "--serve", "--user-data-dir") for word in words):
        return None
    # An AppImage's program runs off a mount that goes with it: the app is the file.
    return registered_app("orca") if "/.mount_" in str(path) else path


def orca_instance(profile):
    """(pid, since) of the Orca app that holds Electron's single-instance lock in ``profile``, else None: a link named
    after it (POSIX), or its hidden window's title and the lock's file (Windows)."""
    try:
        if sys.platform != "win32":
            link = profile / "SingletonLock"  # to "<host>-<pid>"
            return int(os.readlink(link).rpartition("-")[2]), os.lstat(link).st_mtime
        import ctypes
        from ctypes import wintypes as w
        user = ctypes.WinDLL("user32", use_last_error=True)
        user.FindWindowExW.restype = w.HWND
        user.FindWindowExW.argtypes = [w.HWND, w.HWND, w.LPCWSTR, w.LPCWSTR]
        user.GetWindowThreadProcessId.argtypes = [w.HWND, ctypes.POINTER(w.DWORD)]
        window = user.FindWindowExW(w.HWND(-3), None, "Chrome_MessageWindow", str(profile))  # HWND_MESSAGE
        pid = w.DWORD()
        if not window or not user.GetWindowThreadProcessId(window, ctypes.byref(pid)):
            return None
        return pid.value, (profile / "lockfile").stat().st_mtime
    except (OSError, ValueError):
        return None


def orca_installing():
    """Windows: whether Orca's installer or update is replacing its files now. It writes its process in
    ``install.lock`` and ends what runs from Orca's folder, so Fire runs nothing from there meanwhile (Orca's own rule,
    serve-bundle-coordination.ts: while that process lives, ten minutes at most). A Mac or Linux Orca is replaced
    beside what runs."""
    if sys.platform != "win32":
        return False
    from saint_elmo_kit.kit_platform import pid_alive
    lock = Path(os.environ["LOCALAPPDATA"]) / "Orca/install.lock"
    try:
        return time.time() - lock.stat().st_mtime < 600 and pid_alive(int(lock.read_text(encoding="ascii").split()[0]))
    except (OSError, ValueError, IndexError):
        return False


def stop_orca_server(pid, args):
    """Ask Orca's headless server to stop the bounded way it knows; ``args``: its own. A signal, or on Windows, where a
    signal would end it at once, the file it looks for in its folder (Orca's ORCAD_STOP_REQUEST_FILENAME)."""
    if sys.platform != "win32":
        import signal
        os.kill(pid, signal.SIGTERM)  # the server only, never its process group or the terminal daemon
        return
    entry = next((Path(arg) for arg in args if Path(arg).name in ORCA_SERVER_ENTRIES), None)
    if entry is None:
        raise OSError("Orca's server has no folder to ask in")
    (entry.parent / ".orcad-stop-request").touch()


#: The script Orca's headless server runs: ``orcad-server.js`` in 1.4.315, ``orcad.js`` in 1.4.327.
ORCA_SERVER_ENTRIES = ("orcad.js", "orcad-server.js")


def node_environment(path):
    """What a program run as Node needs around it: the user's folder and ``path``; on Windows the user's own
    environment, without which no program there finds the system's libraries."""
    if sys.platform == "win32":
        return login_environment()
    return {"HOME": str(Path.home()), "PATH": path}


def login_environment():
    """A clean start for a program that outlives Fire, never the engine's own environment: who the user is, and what
    their desktop session gave them where a login shell doesn't know it (Linux: its display, bus and folders)."""
    if sys.platform == "win32":
        return _windows_environment()
    import getpass
    env = {"HOME": str(Path.home()), "USER": os.environ.get("USER") or getpass.getuser(),
           "PATH": os.environ.get("PATH") or "/usr/bin:/bin:/usr/sbin:/sbin"}
    if sys.platform != "darwin":
        env |= {key: value for key, value in os.environ.items()
                if key.startswith(("XDG_", "LC_")) or key in ("LANG", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY",
                                                              "DBUS_SESSION_BUS_ADDRESS", "SSH_AUTH_SOCK")}
        if own := os.environ.get("APPDIR"):  # Fire's AppImage puts its own folder in lists of folders; it goes with Fire
            env = {key: ":".join(part for part in value.split(":") if part != own and not part.startswith(own + "/"))
                   for key, value in env.items()}
    return env


def _windows_environment():
    """What Windows gives this user's next program: read from where it keeps it, so nothing of Fire's own is in it."""
    import ctypes
    from ctypes import wintypes as w
    kernel, advapi, userenv = (ctypes.WinDLL(name, use_last_error=True) for name in ("kernel32", "advapi32", "userenv"))
    kernel.GetCurrentProcess.restype = w.HANDLE
    kernel.CloseHandle.argtypes = [w.HANDLE]
    advapi.OpenProcessToken.argtypes = [w.HANDLE, w.DWORD, ctypes.POINTER(w.HANDLE)]
    userenv.CreateEnvironmentBlock.argtypes = [ctypes.POINTER(ctypes.c_void_p), w.HANDLE, w.BOOL]
    userenv.DestroyEnvironmentBlock.argtypes = [ctypes.c_void_p]
    token, block, found = w.HANDLE(), ctypes.c_void_p(), {}
    if not advapi.OpenProcessToken(kernel.GetCurrentProcess(), 0x000A, ctypes.byref(token)):  # TOKEN_QUERY | _DUPLICATE
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        if not userenv.CreateEnvironmentBlock(ctypes.byref(block), token, False):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            at = block.value
            while line := ctypes.wstring_at(at):  # name=value, each ending in a zero; an empty one ends them
                name, _, value = line[1:].partition("=")  # "=C:=C:\\" is a drive's own folder
                found[line[0] + name] = value
                at += (len(line) + 1) * ctypes.sizeof(ctypes.c_wchar)
        finally:
            userenv.DestroyEnvironmentBlock(block)
    finally:
        kernel.CloseHandle(token)
    return found


# Puts the program in the background, in its own session and with only the user's files, and prints its pid.
_BACKGROUND = 'umask 077; out=$1; log=$2; shift 2; "$@" </dev/null >"$out" 2>"$log" & echo $!'
# The same on Windows, under the shell (_spawn_under_shell): it exits with the program's pid.
_BACKGROUND_WINDOWS = ("import json,subprocess as s,sys;j=json.loads(sys.argv[1]);"
                       "sys.exit(s.Popen(j['argv'],stdin=s.DEVNULL,stdout=open(j['out'],'wb'),stderr=open(j['log'],'wb'),"
                       "creationflags=s.CREATE_NO_WINDOW).pid)")


def _login_shell():
    try:
        import pwd
        shell = pwd.getpwuid(os.getuid()).pw_shell
    except (ImportError, KeyError):
        shell = ""
    if shell and Path(shell).is_absolute() and os.access(shell, os.X_OK):
        return shell
    return for_system(mac="/bin/zsh", windows=None, linux="/bin/sh")


def start_in_background(argv, *, variables, without, out, log, env):
    """Start ``argv`` so it outlives Fire, its output in ``out`` and ``log``, and return its pid. ``env`` is what it
    starts from; ``variables`` are set, and the names in ``without`` left out, after the user's login scripts ran
    (POSIX; Windows has none)."""
    if sys.platform != "win32":
        line = [*(word for name in without for word in ("-u", name)),
                *(f"{key}={value}" for key, value in variables.items()), *map(str, argv)]
        started = subprocess.run(["/bin/sh", "-c", _BACKGROUND, "sh", str(out), str(log),
                                  _login_shell(), "-lc", 'exec /usr/bin/env "$@"', "sh", *line],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                 env=env, cwd=Path.home(), start_new_session=True, text=True)
        return int(started.stdout.strip())
    import json
    env = {**{key: value for key, value in env.items() if key not in without}, **variables}
    words = [str(_relay_python()), "-I", "-c", _BACKGROUND_WINDOWS,
             json.dumps({"argv": [str(word) for word in argv], "out": str(out), "log": str(log)})]
    try:
        import ctypes
        from ctypes import wintypes as w
        api = _Win32()
        process, _ = _spawn_under_shell(words, Path.home(), api, env=env)
        try:
            code = w.DWORD()
            if (api.kernel32.WaitForSingleObject(process, 30_000) != _WAIT_OBJECT_0
                    or not api.kernel32.GetExitCodeProcess(process, ctypes.byref(code))):
                raise OSError("Windows did not say whether it started")
            pid = code.value
        finally:
            api.kernel32.CloseHandle(process)
    except ShellUnavailable as error:
        import logging
        logging.getLogger(__name__).warning("No shell to start this outside Fire, so it closes with Fire: %s", error)
        pid = subprocess.run(words, env=env, cwd=Path.home(), creationflags=_CREATE_NO_WINDOW).returncode
    if pid < 4:  # a process here is numbered from 4; 1 is the relay's own failure
        raise OSError("It did not start")
    return pid


def file_command(*args):
    """The file route has already classified the target for reveal or open."""
    import shutil
    path = Path(args[-1])  # Orca (-a) opens through open_orca_window
    if args[0] == "-R":
        if os.name == "nt":
            return ["explorer.exe", "/select,", str(path)]
        if shutil.which("gdbus"):
            return ["gdbus","call","--session","--dest","org.freedesktop.FileManager1","--object-path",
                    "/org/freedesktop/FileManager1","--method","org.freedesktop.FileManager1.ShowItems",
                    "['" + path.as_uri().replace("'", "%27") + "']", ""]
        return ["xdg-open", str(path.parent)]
    return ["explorer.exe", str(path)] if os.name == "nt" else ["xdg-open", str(path)]


# What the user opens from Fire on Windows (an app, its installer, a sign-in link) must outlive Fire. Fire's engine,
# bridges and workers stay in the broker's kill-on-close job and under the engine's process tree, which taskkill /T ends
# on every stop. A process created with PROC_THREAD_ATTRIBUTE_PARENT_PROCESS takes the job and token of the process
# named as its parent instead of the creator's (UpdateProcThreadAttribute), so a relay parented to the shell runs
# outside both; it hands the target to ShellExecuteEx (os.startfile) and exits. A bridge starts the same way
# (start_bridge), so a restart for an update leaves it running.
_RELAY = "import os,sys;os.startfile(sys.argv[1], show_cmd=9)"
_PROCESS_CREATE_PROCESS = 0x0080
_PARENT_PROCESS = 0x00020000  # PROC_THREAD_ATTRIBUTE_PARENT_PROCESS
_EXTENDED_STARTUPINFO_PRESENT, _CREATE_UNICODE_ENVIRONMENT, _CREATE_NO_WINDOW = 0x00080000, 0x00000400, 0x08000000
_ERROR_ACCESS_DENIED, _WAIT_OBJECT_0, _WAIT_TIMEOUT = 5, 0, 0x102
_PROCESS_DUP_HANDLE, _HANDLE_LIST, _STARTF_USESTDHANDLES = 0x0040, 0x00020002, 0x100
_DUPLICATE_CLOSE_SOURCE, _DUPLICATE_SAME_ACCESS, _INFINITE = 1, 2, 0xFFFFFFFF


def _win_error(code):
    import ctypes
    return ctypes.WinError(code) if hasattr(ctypes, "WinError") else OSError(0, f"Windows error {code}", None, code)


def _win32_structs():
    import ctypes
    from ctypes import wintypes as w

    class StartupInfo(ctypes.Structure):
        _fields_ = [("cb", w.DWORD), ("lpReserved", w.LPWSTR), ("lpDesktop", w.LPWSTR), ("lpTitle", w.LPWSTR),
                    ("dwX", w.DWORD), ("dwY", w.DWORD), ("dwXSize", w.DWORD), ("dwYSize", w.DWORD),
                    ("dwXCountChars", w.DWORD), ("dwYCountChars", w.DWORD), ("dwFillAttribute", w.DWORD),
                    ("dwFlags", w.DWORD), ("wShowWindow", w.WORD), ("cbReserved2", w.WORD),
                    ("lpReserved2", ctypes.c_void_p), ("hStdInput", w.HANDLE), ("hStdOutput", w.HANDLE),
                    ("hStdError", w.HANDLE)]

    class StartupInfoEx(ctypes.Structure):
        _fields_ = [("StartupInfo", StartupInfo), ("lpAttributeList", ctypes.c_void_p)]

    class ProcessInformation(ctypes.Structure):
        _fields_ = [("hProcess", w.HANDLE), ("hThread", w.HANDLE), ("dwProcessId", w.DWORD), ("dwThreadId", w.DWORD)]

    return StartupInfoEx, ProcessInformation


class _Win32:
    """The Win32 calls the launcher makes. Tests hand in a recorder with the same names."""

    def __init__(self):
        import ctypes
        from ctypes import wintypes as w
        self.kernel32 = kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        self.user32 = user = ctypes.WinDLL("user32", use_last_error=True)
        self.last_error = ctypes.get_last_error
        user.AllowSetForegroundWindow.argtypes = [w.DWORD]
        user.GetShellWindow.restype = w.HWND
        user.GetShellWindow.argtypes = []
        user.GetWindowThreadProcessId.argtypes = [w.HWND, ctypes.POINTER(w.DWORD)]
        kernel.OpenProcess.restype = w.HANDLE
        kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
        kernel.InitializeProcThreadAttributeList.argtypes = [ctypes.c_void_p, w.DWORD, w.DWORD,
                                                            ctypes.POINTER(ctypes.c_size_t)]
        kernel.UpdateProcThreadAttribute.argtypes = [ctypes.c_void_p, w.DWORD, ctypes.c_size_t, ctypes.c_void_p,
                                                     ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p]
        kernel.DeleteProcThreadAttributeList.restype = None
        kernel.DeleteProcThreadAttributeList.argtypes = [ctypes.c_void_p]
        kernel.CreateProcessW.argtypes = [w.LPCWSTR, w.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, w.BOOL, w.DWORD,
                                          ctypes.c_void_p, w.LPCWSTR, ctypes.c_void_p, ctypes.c_void_p]
        kernel.ResumeThread.argtypes = [w.HANDLE]
        kernel.ResumeThread.restype = w.DWORD
        kernel.TerminateProcess.argtypes = [w.HANDLE, w.UINT]
        kernel.WaitForSingleObject.restype = w.DWORD
        kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
        kernel.GetExitCodeProcess.argtypes = [w.HANDLE, ctypes.POINTER(w.DWORD)]
        kernel.CloseHandle.argtypes = [w.HANDLE]
        kernel.GetCurrentProcess.restype = w.HANDLE
        kernel.DuplicateHandle.argtypes = [w.HANDLE, w.HANDLE, w.HANDLE, ctypes.POINTER(w.HANDLE), w.DWORD, w.BOOL,
                                           w.DWORD]

    @staticmethod
    def os_handle(fd):
        import msvcrt
        return msvcrt.get_osfhandle(fd)


class ShellUnavailable(OSError):
    """No shell process this user can name as a parent: the launch can only happen inside Fire's job."""


def _relay_python():
    """pythonw.exe of the base interpreter, fully qualified: no console, and no venv launcher between the relay and the
    app."""
    for exe in (getattr(sys, "_base_executable", None), sys.executable):
        if exe and (path := Path(os.path.abspath(exe)).with_name("pythonw.exe")).is_file():
            return path
    return Path(os.path.abspath(sys.executable))


def _spawn_under_shell(argv, cwd, api, *, line=None, env=None, output=None):
    """CreateProcessW with the shell as parent. argv[0] is the fully qualified program, passed as lpApplicationName
    so CreateProcessW never searches for it, and kept as the command line's first word. ``line``: the whole
    command line, for a program with quoting rules of its own (cmd). ``env``: its environment (None: this process's own). ``output``: an open file for what it says. Returns the process handle and its pid; raises
    ShellUnavailable when the shell can't be the parent, and the Windows error otherwise."""
    import ctypes
    from ctypes import wintypes as w
    window = api.user32.GetShellWindow()
    if not window:
        raise ShellUnavailable("No shell window on this desktop")
    pid = w.DWORD()
    api.user32.GetWindowThreadProcessId(window, ctypes.byref(pid))
    if not pid.value:
        raise ShellUnavailable("The shell window has no process")
    rights = _PROCESS_CREATE_PROCESS | (_PROCESS_DUP_HANDLE if output is not None else 0)
    shell = api.kernel32.OpenProcess(rights, False, pid.value)
    if not shell:
        raise ShellUnavailable(api.last_error(), "The shell process refused PROCESS_CREATE_PROCESS")
    StartupInfoEx, ProcessInformation = _win32_structs()
    theirs = w.HANDLE()  # ``output`` in the shell: a process inherits from its parent, and only this one handle
    try:
        if output is not None and not api.kernel32.DuplicateHandle(
                api.kernel32.GetCurrentProcess(), api.os_handle(output), shell, ctypes.byref(theirs), 0, True,
                _DUPLICATE_SAME_ACCESS):
            raise _win_error(api.last_error())
        count = 1 if output is None else 2
        size = ctypes.c_size_t()
        api.kernel32.InitializeProcThreadAttributeList(None, count, 0, ctypes.byref(size))
        attributes = ctypes.create_string_buffer(size.value)
        if not api.kernel32.InitializeProcThreadAttributeList(attributes, count, 0, ctypes.byref(size)):
            raise _win_error(api.last_error())
        try:
            parent = w.HANDLE(shell)
            if not api.kernel32.UpdateProcThreadAttribute(attributes, 0, _PARENT_PROCESS, ctypes.byref(parent),
                                                          ctypes.sizeof(parent), None, None):
                raise _win_error(api.last_error())
            info = StartupInfoEx()
            info.StartupInfo.cb = ctypes.sizeof(info)
            if output is not None:
                if not api.kernel32.UpdateProcThreadAttribute(attributes, 0, _HANDLE_LIST, ctypes.byref(theirs),
                                                              ctypes.sizeof(theirs), None, None):
                    raise _win_error(api.last_error())
                info.StartupInfo.dwFlags = _STARTF_USESTDHANDLES
                info.StartupInfo.hStdOutput = info.StartupInfo.hStdError = theirs
            block = None if env is None else ctypes.create_unicode_buffer(
                "".join(f"{name}={value}\0" for name, value in sorted(env.items(), key=lambda item: item[0].upper())) + "\0")
            info.lpAttributeList = ctypes.addressof(attributes)
            process = ProcessInformation()
            # CREATE_SUSPENDED: even a fast relay must wait for the foreground grant.
            flags = _EXTENDED_STARTUPINFO_PRESENT | _CREATE_UNICODE_ENVIRONMENT | _CREATE_NO_WINDOW | 0x4
            words = ctypes.create_unicode_buffer(line or subprocess.list2cmdline([str(part) for part in argv]))
            if not api.kernel32.CreateProcessW(str(argv[0]), words, None, None, output is not None, flags, block,
                                               str(cwd), ctypes.byref(info), ctypes.byref(process)):
                code = api.last_error()
                if code == _ERROR_ACCESS_DENIED:
                    raise ShellUnavailable(code, "The shell can't be this process's parent")
                raise _win_error(code)
        finally:
            api.kernel32.DeleteProcThreadAttributeList(attributes)
    finally:
        if theirs.value:
            api.kernel32.DuplicateHandle(shell, theirs, None, None, 0, False, _DUPLICATE_CLOSE_SOURCE)
        api.kernel32.CloseHandle(shell)
    # Ask for foreground permission for this relay alone. Windows can decline (e.g. the
    # user switched windows). SW_RESTORE requests activation even for a minimised app.
    try:
        api.user32.AllowSetForegroundWindow(process.dwProcessId)
        if api.kernel32.ResumeThread(process.hThread) == 0xFFFFFFFF:
            error = _win_error(api.last_error())
            api.kernel32.TerminateProcess(process.hProcess, 1)
            api.kernel32.CloseHandle(process.hProcess)
            raise error
        return process.hProcess, process.dwProcessId
    finally:
        api.kernel32.CloseHandle(process.hThread)


def launch_outside(target, *, wait=30.0, api=None):
    """Open what the user asked for (an app, an installer, a link) on Windows so it outlives Fire's quit, update and
    restart. The relay exits once ShellExecuteEx returns, and its exit code is the launch's result; an installer still
    asking for consent after `wait` seconds counts as opened.

    Without a shell to parent the relay (no shell window, the shell refuses PROCESS_CREATE_PROCESS or the parent
    attribute), it opens as before: os.startfile from the engine, inside Fire's job and process tree, so that app still
    closes when Fire quits, updates or restarts. The log names only the shell failure, never the target: setup opens
    sign-in links whose query carries OAuth values."""
    import ctypes
    from ctypes import wintypes as w
    try:
        api = api or _Win32()
        process, _ = _spawn_under_shell([_relay_python(), "-I", "-c", _RELAY, str(target)], Path.home(), api)
    except ShellUnavailable as error:
        import logging
        logging.getLogger(__name__).warning("No shell to open this outside Fire, so it closes with Fire: %s", error)
        os.startfile(str(target), show_cmd=9)
        return
    try:
        waited = api.kernel32.WaitForSingleObject(process, int(wait * 1000))
        if waited == _WAIT_TIMEOUT:
            return
        if waited != _WAIT_OBJECT_0:
            raise _win_error(api.last_error())
        code = w.DWORD()
        if not api.kernel32.GetExitCodeProcess(process, ctypes.byref(code)):
            raise _win_error(api.last_error())
        if code.value:
            raise OSError(f"The system could not open it ({code.value}).")
    finally:
        api.kernel32.CloseHandle(process)


class _OutsideProcess:
    """A process started under the shell, with what the engine uses of a ``subprocess.Popen``."""

    def __init__(self, handle, pid, api):
        self._handle, self.pid, self._api, self.returncode = handle, pid, api, None

    def __del__(self):
        self._api.kernel32.CloseHandle(self._handle)

    def poll(self):
        return self._ended(0)

    def wait(self):
        return self._ended(_INFINITE)

    def _ended(self, wait):
        import ctypes
        from ctypes import wintypes as w
        if self.returncode is None and self._api.kernel32.WaitForSingleObject(self._handle, wait) == _WAIT_OBJECT_0:
            code = w.DWORD()
            self._api.kernel32.GetExitCodeProcess(self._handle, ctypes.byref(code))
            self.returncode = code.value
        return self.returncode


def start_bridge(command, *, cwd, env, log, outlives, api=None):
    """Start a bridge, its words to the open file ``log``. The second answer: whether it can outlive the engine.
    POSIX: every bridge leads its own session. Windows: one that ``outlives`` (it ends itself once Fire is gone) starts
    under the shell, outside Fire's job; any other, and all of them where no shell can be the parent, ends with Fire."""
    if sys.platform != "win32":
        return subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL, stdout=log, stderr=log, env=env,
                                start_new_session=True), True
    if outlives:
        try:
            api = api or _Win32()
            return _OutsideProcess(*_spawn_under_shell(command, cwd, api, env=env, output=log), api), True
        except ShellUnavailable as error:
            import logging
            logging.getLogger(__name__).warning("No shell to start a bridge outside Fire, so it ends with Fire: %s", error)
    return subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL, stdout=log, stderr=log, env=env), False


def _batch_line(cmd, words):
    """cmd's command line for a batch file and its arguments, each quoted as cmd reads it (Orca's own:
    @orca/process-host/windows-command-line): /v:off keeps an exclamation mark, /s takes only the outer quotes away."""
    if any('"' in word for word in words):
        raise ValueError("A batch file cannot be given a quotation mark.")
    quoted = " ".join(f'"{word}{chr(92) if word.endswith(chr(92)) else ""}"' for word in words)
    return f'"{cmd}" /d /v:off /s /c "{quoted}"'


def _open_command(args, timeout, api=None):
    """Windows: run the command line the user saved for an app, outside Fire's job, so the app stays when Fire quits. Its
    program is found as Windows finds it (``code`` is code.cmd). Its exit status, or 0 when it runs on."""
    program = shutil.which(args[0])
    if program is None:
        raise FileNotFoundError(args[0])
    argv, line = [program, *map(str, args[1:])], None
    if program.lower().endswith((".cmd", ".bat")):
        cmd = os.path.join(os.environ.get("SystemRoot") or r"C:\Windows", "System32", "cmd.exe")
        argv, line = [cmd], _batch_line(cmd, argv)
    try:
        api = api or _Win32()
        process = _OutsideProcess(*_spawn_under_shell(argv, Path.home(), api, line=line), api)
    except ShellUnavailable as error:
        import logging
        logging.getLogger(__name__).warning("No shell to open this outside Fire, so it closes with Fire: %s", error)
        process = subprocess.Popen(line or argv, executable=argv[0], creationflags=_CREATE_NO_WINDOW)
    deadline = time.monotonic() + timeout
    while process.poll() is None and time.monotonic() < deadline:
        time.sleep(0.02)
    return process.returncode or 0


class OrcaOpenError(Exception):
    """Orca could not be brought forward; the message is the one line the route shows."""


class OrcaNotInstalled(OrcaOpenError):
    """No Orca on this machine (registered_app found none)."""


class OrcaLaunchFailed(OrcaOpenError):
    """Orca is installed, and the system would not start it."""


async def open_orca_window():
    """Windows and Linux: bring Orca forward from a chat or a file action. Setup's own open (discovery and the launch
    outside Fire's job or process group), so it returns once the system has been handed Orca, never when Orca quits."""
    import asyncio
    from fire_engine import connection_setup
    if not await asyncio.to_thread(registered_app, "orca"):
        raise OrcaNotInstalled("Orca isn’t installed")
    try:
        await connection_setup.open_app("orca")
    except (OSError, RuntimeError) as exc:  # installed, so a refusal or an unreadable package is a failed launch
        raise OrcaLaunchFailed("Orca didn’t open") from exc


def computer_name():
    """The name the user gave this computer, or None where the system keeps none apart from the host name (the Mac's
    System Settings > General > About; Windows and Linux use the host name)."""
    if sys.platform != "darwin":
        return None
    try:
        name = subprocess.run(["scutil", "--get", "ComputerName"], capture_output=True, text=True,
                              timeout=2).stdout.strip()
        if name:
            return name
    except (OSError, subprocess.SubprocessError):
        pass
    return None


class PickerFailed(Exception):
    """The folder picker didn't open, and why (osascript's own words, or a plain line)."""


#: Said in the dialog, over its folder field.
NO_PICKER = "Type the folder’s path"
HOME_NOT_PICKED = "To use your home folder, type its path"


#: The Mac's folder picker. AppleScript's "choose folder" opens greyed since macOS 14, where its "activate" no longer
#: works from a background program: the first click on a folder only woke the window, and Choose then took the folder
#: around it. This asks for the same picker and may bring itself to the front. Nothing printed: the user cancelled.
MAC_PICKER = """
ObjC.import('AppKit');
function run([prompt, start]) {
  const app = $.NSApplication.sharedApplication, panel = $.NSOpenPanel.openPanel;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  panel.canChooseFiles = false; panel.canChooseDirectories = true; panel.canCreateDirectories = true;
  panel.message = prompt; panel.prompt = 'Choose';
  if (start) panel.directoryURL = $.NSURL.fileURLWithPath(start);
  app.activateIgnoringOtherApps(true);
  if (panel.runModal != $.NSModalResponseOK) return '';
  const path = ObjC.unwrap(panel.URL.path);
  return path.endsWith('/') ? path : path + '/';
}
"""


async def pick_folder(start, prompt, timeout):
    """The system's folder picker, in front of the page: the folder's path, or None when cancelled (or, on the Mac,
    when ``timeout`` seconds pass). PickerFailed says why no window opened."""
    refuse_opening("a folder picker")
    if sys.platform != "darwin":
        chosen = await folder_dialog(start, prompt)
        # These windows answer the folder they opened in when OK is pressed with nothing chosen.
        home = os.path.realpath(Path.home())
        if chosen and os.path.realpath(chosen) == home and os.path.realpath(start or home) == home:
            raise PickerFailed(HOME_NOT_PICKED)
        return chosen
    import asyncio
    process = await asyncio.create_subprocess_exec("osascript", "-l", "JavaScript", "-e", MAC_PICKER, prompt, start or "",
                                                   stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, err = await asyncio.wait_for(process.communicate(), timeout)
    except asyncio.TimeoutError:
        process.kill()
        return None  # as a cancel
    out, err = out.decode(errors="replace"), err.decode(errors="replace")
    if process.returncode:
        raise PickerFailed(err.strip() or "The folder window didn’t open")
    return out.strip() or None


async def open_terminal(argv, *, env, cwd, exports, run, token=None):
    """Open the system's terminal running ``argv`` in ``cwd``, for the user to answer. Windows: a new console. The Mac:
    Terminal with a script that exports ``exports`` again (Terminal starts a login shell), runs ``argv`` and removes
    itself; ``run(*command)`` runs ``open`` and answers (code, out, err). Linux: the first desktop terminal found, outside
    Fire. OSError when none opens."""
    refuse_opening("a terminal")
    import tempfile
    if sys.platform == "win32":
        await open_in_front(*argv, kind="terminal", env=env, cwd=cwd)
        return
    if sys.platform == "darwin":
        folder = Path(tempfile.mkdtemp(prefix="fire-vendor-"))
        script = folder / "Finish setup.command"
        settings = "\n".join(f"export {name}={shlex.quote(value)}" for name, value in exports.items()
                             if re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]*", name))
        script.touch(mode=0o700)
        cleanup = shlex.join(["/bin/rm", "-f", str(script)]) + "; " + shlex.join(["/bin/rmdir", str(folder)])
        script.write_text(f"#!/bin/sh\ntrap {shlex.quote(cleanup)} EXIT\n{settings}\n"
                          f"cd {shlex.quote(str(cwd))}\n{shlex.join(argv)}\n")
        try:
            code = await open_in_front(str(script), kind="terminal", run=run)
            if code:
                raise OSError("The terminal didn’t open")
        except BaseException:
            shutil.rmtree(folder)
            raise
        return
    terminals = {"xdg-terminal-exec": (), "x-terminal-emulator": ("-e",), "gnome-terminal": ("--",),
                 "konsole": ("-e",)}
    for name, flags in terminals.items():
        if terminal := shutil.which(name, path=env.get("PATH")):
            await open_in_front(terminal, *flags, *argv, kind="terminal", env=env, cwd=cwd, token=token)
            return
    raise OSError("No terminal app found")


#: What a Linux dialog program prints when it could not open its window at all (a cancel prints none of these).
_NO_WINDOW = re.compile(r"(?i)(cannot|can't|could not|unable to|failed to) (open|connect to|init\w*)[^\n]*(display|server|gtk)"
                        r"|error while loading shared libraries|symbol lookup error|no such schema|core dumped")


#: Fire's name to the desktop (desktop-integration.cjs APP_ID): a window that carries it has Fire's icon in the taskbar or dock.
APP_ID = "com.elementarycomplexity.fire"


def named(program):
    """The start of a command that runs a program under Fire's name. The engine's event loop (uvloop) starts every program
    under its own path, whatever name it is given."""
    return [sys.executable, "-I", "-S", "-c", "import os, sys; os.execv(sys.argv[1], sys.argv[2:])", program, APP_ID]


async def folder_dialog(start, title):
    """Windows and Linux: the folder chosen, or None when cancelled. PickerFailed, in plain words, when no window opened:
    Linux tries the desktop's dialog program, then its portal, and only then says so."""
    import asyncio
    import shutil
    refuse_opening("a folder picker")
    start = str(start or Path.home())
    where = {}
    if os.name == "nt":
        commands = [[sys.executable, "-m", "fire_engine.desktop_folder_window", start, title, APP_ID]]
    else:
        # zenity opens in the parent of a folder it is given, with that folder selected. Given a name that isn't there, it
        # opens in the folder itself with nothing selected.
        # GTK names a program's window after the name it is started by, and lists the folder the program stands in beside
        # the user's own: Fire's own name, never the engine's folder.
        where = {"cwd": start if os.path.isdir(start) else str(Path.home())}
        commands = [[*named(shutil.which(command[0])), *command[1:]] if command[0] == "zenity" else command for command in (
            ["zenity","--file-selection","--directory","--title",title,"--filename",os.path.join(start, f"new-{os.urandom(8).hex()}")],
            ["kdialog","--title",title,"--getexistingdirectory",start]) if shutil.which(command[0])]
    for command in commands:
        try:
            child = await asyncio.create_subprocess_exec(*command, **where, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        except OSError:
            continue
        try:
            out, err = await asyncio.wait_for(child.communicate(), 900)
        except TimeoutError:
            child.kill()
            await child.wait()
            return None
        if child.returncode == 0:
            return tool_text(out).strip() or None
        # Both programs answer 1 for a cancel; a missing display is 1 as well, and says so.
        if os.name != "nt" and child.returncode == 1 and not _NO_WINDOW.search(tool_text(err)):
            return None
    if os.name == "nt":
        raise PickerFailed(NO_PICKER)
    from fire_engine.desktop_portal import pick_folder
    return await pick_folder(start, title)
