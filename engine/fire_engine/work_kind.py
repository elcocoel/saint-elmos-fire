"""What Fire's work is, said to the system it runs on, which then places it: on which cores, how fast, before whom.

Three kinds and no more. Always on (voice detection, live Voice ID): small and steady, and the system is told nothing about it.
Someone is waiting (hearing, end of turn, speaking). Can wait (a voice box's libraries and conversion, a self-check nobody asked
for). ``KINDS`` gives the kind for each ``work`` in speech_parts.json. Of what can wait, the libraries and the conversion have a
person who watches them (``asked``): they only give way to others, and an idle machine runs them at full speed.

* Windows places a program by its window: hidden, it and what it started get the efficient cores on battery. A program someone
  waits for asks for HighQoS, one that can wait gets a lower priority, and EcoQoS where nobody asked for it.
  https://learn.microsoft.com/en-us/windows/win32/procthread/quality-of-service
* The Mac starts a program's main thread at the highest class and the threads of a library at the default one, which only the
  library could change: nothing to ask for. What nobody asked for runs in the utility class, and so does all it starts (taskpolicy(8)).
  With most cores free that class took 9.2 s for what took 3.7 without it and with nice (M5 Max, 6 programs at once): asked work gets nice.
  https://developer.apple.com/documentation/apple-silicon/tuning-your-code-s-performance-for-apple-silicon
* Linux lets a program without special rights only step back (setpriority(2)); its hint for more speed (sched-util-clamp) counts
  on few personal computers. What can wait gets a nice value, for its session too, by which desktops share (sched(7)).

Never real-time, never tied to a core, never before the user's own programs. A system that refuses, or has no such call, changes
nothing. What Fire downloads itself runs in the engine, whose threads share Python's one lock: slowed down while it holds that lock,
a download would hold up the line that hears. So it isn't slowed down."""
from __future__ import annotations

import contextlib
import ctypes
import os
import subprocess
import threading
from pathlib import Path

from fire_engine import desktop_platform

ALWAYS_ON, WAITED, CAN_WAIT = "always on", "someone is waiting", "can wait"
KINDS = {"steady": ALWAYS_ON, "ask": WAITED, "listen": WAITED, "answer": WAITED}
#: Tells a program, and all it starts, that nobody asked for its work.
MARK = "FIRE_CAN_WAIT"
_NICE = ("/usr/bin/nice", "-n", "10")
#: What starts a program whose work can wait: one somebody asked for, and one nobody did.
STARTERS = {True: {"mac": _NICE, "linux": _NICE, "windows": ()},
            False: {"mac": ("/usr/sbin/taskpolicy", "-c", "utility"), "linux": _NICE, "windows": ()}}
_BELOW_NORMAL = 0x4000  # BELOW_NORMAL_PRIORITY_CLASS
_PROC = Path("/proc")
_lock = threading.Lock()
_waiting = 0


def _system() -> str:
    return desktop_platform.for_system(mac="mac", windows="windows", linux="linux")


class _Throttling(ctypes.Structure):
    """PROCESS_POWER_THROTTLING_STATE."""
    _fields_ = [("version", ctypes.c_ulong), ("control", ctypes.c_ulong), ("state", ctypes.c_ulong)]


def _kernel():
    return ctypes.windll.kernel32


def _tell_windows(kind: str | None, process: int = -1) -> None:
    """``process``: a handle; -1 is this program. None: as Windows sees fit again."""
    control, state = {WAITED: (1, 0), CAN_WAIT: (1, 1), None: (0, 0)}[kind]
    said = _Throttling(1, control, state)
    with contextlib.suppress(Exception):  # a Windows without it
        _kernel().SetProcessInformation(ctypes.c_void_p(process), 4, ctypes.byref(said), ctypes.c_ulong(ctypes.sizeof(said)))


def can_wait_here() -> None:
    """At the start of a program ``start`` began. On Windows it says so itself: a venv's python.exe only starts the real one."""
    if os.environ.get(MARK) and _system() == "windows":
        _tell_windows(CAN_WAIT)


@contextlib.contextmanager
def during(work: str):
    """Around ``work`` (speech_parts.json) in this program. Speed is asked for only until the last of it ends."""
    global _waiting
    if KINDS[work] != WAITED or os.environ.get(MARK) or _system() != "windows":
        yield
        return
    with _lock:
        _waiting += 1
        if _waiting == 1:
            _tell_windows(WAITED)
    try:
        yield
    finally:
        with _lock:
            _waiting -= 1
            if not _waiting:
                _tell_windows(None)


def start(cmd: list[str], *, asked: bool = False, env: dict | None = None, **options) -> subprocess.Popen:
    """``subprocess.Popen`` for a program whose work can wait. ``asked``: a person watches its progress."""
    system = _system()
    starter = STARTERS[asked][system]
    if starter and os.path.exists(starter[0]):
        cmd = [*starter, *cmd]
    if system == "windows":
        options["creationflags"] = options.get("creationflags", 0) | _BELOW_NORMAL
    proc = subprocess.Popen(cmd, env=env if asked else {**(os.environ if env is None else env), MARK: "1"}, **options)
    if system == "windows" and not asked:
        _tell_windows(CAN_WAIT, int(proc._handle))
    if system == "linux" and options.get("start_new_session"):
        with contextlib.suppress(OSError):  # a kernel without it, or the program has ended
            (_PROC / str(proc.pid) / "autogroup").write_text("10")
    return proc
