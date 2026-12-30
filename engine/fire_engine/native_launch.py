"""A native executable of the payload (``engine/native``), launched as Fire launches it: the voices' own workers run it
through ``tools/desktop_speech.command``, from the engine folder, with the engine's environment less its session secret.

``refused`` asks Windows' loader whether one starts on this machine at all, before a box that needs it downloads. The
Fish voice's ``speech.exe`` (speech.cpp v0.11.1, ``windows-x64-vulkan``) imports ``vulkan-1.dll``, which comes with a GPU
driver, not with Windows: on a PC with none Windows refuses to start it (``STATUS_DLL_NOT_FOUND``), and its box would
download 20.8 GB first. The question is the executable's real outcome, never a look for the DLL: a loader that is there
says nothing about a GPU, and one Windows finds elsewhere (the folder, PATH) still starts it.

The executable is started by a launcher of its own (``LAUNCHER``, the engine's Python, isolated), never by the engine:
the launcher sets Windows' process error mode to fail critical errors instead of showing them, and the executable
inherits it ("A child process inherits the error mode of its parent process", SetErrorMode), so a missing DLL comes back
as the status and never as Windows' "System Error" dialog. Setting it in the engine would change the engine's own error
handling for its whole run. The launcher stops the executable at ``INNER_TIMEOUT_S``; the engine stops the launcher's
whole tree at ``OUTER_TIMEOUT_S`` (and the launcher itself, if that didn't), and waits for it at most ``REAP_TIMEOUT_S``:
every wait is bounded, so the question never holds its lock for good. A blocking call: async routes ask through ``voice_boxes.asked`` (a worker thread).

``unloadable`` asks the same of a native library of the payload, on Linux: Nemotron Unified's ``libparakeet.so`` is
built against a newer glibc and C++ runtime than some Linux machines have (Ubuntu 22.04, Debian 12), and its box would
download 1 GB and never hear. The question is the system loader's own answer for the very file, in a child of the
engine's Python (isolated, bounded like the executables'), never a reading of version numbers; its error becomes one
plain line.
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading
from pathlib import Path

from fire_engine.worker_process import group_options, kill_tree

ENGINE = Path(__file__).resolve().parents[1]
#: Windows' loader couldn't find a DLL the executable imports: it never ran.
STATUS_DLL_NOT_FOUND = 0xC0000135
#: The executable's own limit (a first launch an antivirus scans; the check itself prints one line), and the launcher's.
INNER_TIMEOUT_S = 10.0
OUTER_TIMEOUT_S = 15.0
#: How long the engine waits for a launcher it stopped to go, before it leaves it and returns without an answer.
REAP_TIMEOUT_S = 5.0

#: Run as ``python -I -S -c LAUNCHER <exe> <seconds> <args...>``. Prints ``exit <status>``, ``timeout`` or ``unrun``.
LAUNCHER = r"""
import subprocess, sys
if sys.platform == "win32":
    import ctypes
    kernel32 = ctypes.WinDLL("kernel32")
    # SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX, added to what the process has.
    quiet = 0x0001 | 0x0002 | 0x8000
    kernel32.SetErrorMode(kernel32.SetErrorMode(quiet) | quiet)
exe, seconds, args = sys.argv[1], float(sys.argv[2]), sys.argv[3:]
try:
    done = subprocess.run([exe, *args], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=seconds)
except subprocess.TimeoutExpired:
    print("timeout")
except OSError:
    print("unrun")
else:
    print("exit", done.returncode & 0xFFFFFFFF)
"""


#: Run as ``python -I -S -c LOADER <library>``. Prints ``ok``, or ``error <the loader's message on one line>``.
LOADER = r"""
import ctypes, sys
try:
    ctypes.CDLL(sys.argv[1])
except OSError as error:
    print("error", " ".join(str(error).split()))
else:
    print("ok")
"""


def executable(name: str) -> Path:
    """``engine/native/**/<name>[.exe]``; StopIteration when the payload has none."""
    from fire_engine.desktop_platform import executable_name
    basename = executable_name(name)
    return next(p for p in (ENGINE / "native").rglob(basename) if p.is_file())


def environment(exe: Path) -> dict[str, str]:
    env = dict(os.environ)
    env.pop("FIRE_SESSION_SECRET", None)
    env["LD_LIBRARY_PATH"] = os.pathsep.join([str(exe.parent), str(exe.parent.parent / "lib")])
    return env


def _launch(exe: Path, args: tuple[str, ...], more: float = 0) -> str | None:
    """The launcher's one line, or None when it said nothing in time (its tree is stopped and reaped). ``more``: seconds
    on top of both limits."""
    command = [sys.executable, "-I", "-S", "-c", LAUNCHER, str(exe), str(INNER_TIMEOUT_S + more), *args]
    try:
        proc = subprocess.Popen(command, env=environment(exe), cwd=str(ENGINE), stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, **group_options())
    except OSError:
        return None
    try:
        out, _ = proc.communicate(timeout=OUTER_TIMEOUT_S + more)
    except subprocess.TimeoutExpired:
        _stop(proc)
        return None
    return out.strip() if proc.returncode == 0 else None


def _stop(proc: subprocess.Popen) -> None:
    """The launcher's tree, then the launcher itself if it still runs (``taskkill`` can return without stopping it, and
    says so only in its exit code, which ``kill_tree`` doesn't read), then a bounded wait for it to go."""
    try:
        kill_tree(proc)
    except (OSError, subprocess.SubprocessError):
        pass
    if proc.poll() is None:
        try:
            proc.kill()
        except OSError:
            pass
    try:
        proc.communicate(timeout=REAP_TIMEOUT_S)
    except (subprocess.TimeoutExpired, OSError, ValueError):
        pass  # it stays unknown; the lock is released all the same


def _ask(name: str, args: tuple[str, ...]) -> bool:
    try:
        exe = executable(name)
    except StopIteration:
        return False
    words = (_launch(exe, args) or "").split()
    return len(words) == 2 and words[0] == "exit" and words[1].isdigit() and int(words[1]) == STATUS_DLL_NOT_FOUND


_answers: dict[tuple[str, ...], bool] = {}
_asking = threading.Lock()


def known(name: str, *args: str) -> bool:
    """Whether this engine run has its answer already (``refused`` returns at once)."""
    return (name, *args) in _answers


def refused(name: str, *args: str) -> bool:
    """True only when Windows refused to start ``<name> <args>`` because a DLL it imports isn't found. ``args`` is a
    flag of the executable's own that does no work (speech.cpp: ``--version`` prints its release and exits 0). Anything
    else is not this answer: it started, whatever it then said; it isn't in the payload; it timed out; the launcher
    couldn't say. Asked once per engine run (callers at the same time wait for the one answer). Blocking, up to
    ``OUTER_TIMEOUT_S`` the first time."""
    key = (name, *args)
    with _asking:
        if key not in _answers:
            _answers[key] = _ask(name, tuple(args))
        return _answers[key]


def forget() -> None:
    """Ask again next time (tests)."""
    with _asking:
        _answers.clear()
    with _library_lock:
        _library_answers.clear()
        _library_pending.clear()


def _glibc() -> str | None:
    """This machine's glibc, as it names itself ("glibc 2.35"); None where there is none."""
    try:
        return os.confstr("CS_GNU_LIBC_VERSION")
    except (AttributeError, ValueError, OSError):
        return None


def _plain(message: str, library: Path) -> str:
    """The loader's error, as the second half of "<box> can't start on this machine: ...": a glibc or a C++ runtime too
    old for the library, a library it needs that isn't installed, or, for anything else, that Linux couldn't load it."""
    import re
    glibc = re.search(r"`GLIBC_([0-9.]+)' not found", message)
    if glibc:
        mine = (_glibc() or "").removeprefix("glibc ").strip()
        return f"it needs a newer Linux (GNU C library {glibc[1]}" + (f"; this one has {mine})" if mine else ")")
    runtime = re.search(r"`((?:GLIBCXX|CXXABI)_[0-9.]+)' not found", message)
    if runtime:
        return f"it needs a newer C++ runtime than this Linux has ({runtime[1]})"
    missing = re.search(r"([\w.+-]+\.so[\w.]*): cannot open shared object file", message)
    if missing and missing[1] != library.name:
        return f"Linux doesn't find {missing[1]}, which it needs"
    return "Linux couldn't load its library"


def _load(path: Path) -> str | None:
    """The loader's one line for ``path``; ``timeout`` when it didn't finish in time (its tree is stopped and reaped);
    None when the child couldn't start at all."""
    env = dict(os.environ)
    env.pop("FIRE_SESSION_SECRET", None)
    command = [sys.executable, "-I", "-S", "-c", LOADER, str(path)]
    try:
        proc = subprocess.Popen(command, env=env, cwd=str(ENGINE), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True, **group_options())
    except OSError:
        return None
    try:
        out, _ = proc.communicate(timeout=OUTER_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        _stop(proc)
        return "timeout"
    if proc.returncode != 0:  # it crashed while loading (a library's own start-up): it can't run here either
        return f"error crashed ({proc.returncode})"
    return out.strip()


def _ask_library(name: str) -> str | None:
    from fire_engine.desktop_platform import native_library
    path = native_library(name)
    if not path.is_file():
        return "its library is missing from this copy of Fire"
    said = _load(path)
    if said == "timeout":  # a loader that never finishes would hang the box's worker the same way
        return f"its library didn't finish loading in {OUTER_TIMEOUT_S:g} seconds"
    if said is None or said == "ok" or not said.startswith("error"):
        return None  # loads, or the child couldn't start: nothing to say
    return _plain(said.removeprefix("error").strip(), path)


#: This run's answers, and the questions being asked now (an event each, set once its answer is in). ``_library_lock``
#: only guards these: it is never held while a child runs, so a caller that must not wait never does.
_library_answers: dict[str, str | None] = {}
_library_pending: dict[str, threading.Event] = {}
_library_lock = threading.Lock()


def library_state(name: str) -> tuple[str, str | None]:
    """Never waits: ``("known", answer)``, ``("pending", None)`` while a child is asking, or ``("unasked", None)``."""
    with _library_lock:
        if name in _library_answers:
            return "known", _library_answers[name]
        return ("pending" if name in _library_pending else "unasked"), None


def library_known(name: str) -> bool:
    """Whether this engine run has its answer already (``unloadable`` returns at once)."""
    return library_state(name)[0] == "known"


def _claim(name: str) -> tuple[threading.Event | None, bool]:
    """(the question's event, whether this caller asks it): None when the answer is in."""
    with _library_lock:
        if name in _library_answers:
            return None, False
        if name in _library_pending:
            return _library_pending[name], False
        event = _library_pending[name] = threading.Event()
        return event, True


def _answer(name: str, event: threading.Event) -> None:
    """Ask the loader (outside the lock), then publish the answer and wake whoever waits for it."""
    try:
        answer = _ask_library(name)
    except Exception:  # noqa: BLE001 - an unexpected failure is no answer, never a stuck question
        answer = None
    with _library_lock:
        _library_answers[name] = answer
        _library_pending.pop(name, None)
    event.set()


def unloadable(name: str) -> str | None:
    """Why this machine's loader can't load the payload's library ``name`` (``desktop_platform.native_library``), as
    one plain line (a load that doesn't finish in time included); None when it loads, or when the child that asks
    couldn't start. One child per engine run: a caller while it runs waits for that one answer. Blocking, up to
    ``OUTER_TIMEOUT_S`` the first time; ``library_state`` never blocks."""
    event, mine = _claim(name)
    if event is not None:
        if mine:
            _answer(name, event)
        else:
            event.wait()
    return library_state(name)[1]


def ask_later(name: str) -> None:
    """Start the question on a thread of its own, for a caller that must never wait (the voice path reads
    ``library_state``). Nothing when it is answered or already being asked."""
    event, mine = _claim(name)
    if not mine:
        return
    try:
        threading.Thread(target=_answer, args=(name, event), name=f"library-check-{name}", daemon=True).start()
    except RuntimeError:
        # A thread that could not start has no answer. Let the next caller retry.
        with _library_lock:
            _library_pending.pop(name, None)
        event.set()
