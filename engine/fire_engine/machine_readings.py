"""This machine's process, memory, swap and GPU figures, each read from the system's own source: libproc, sysctl, ps
and mactop on the Mac, /proc, NVML and the kernel's DRM figures on Linux, psutil, PDH and NVML on Windows
(models_on_machine.py shows them).

Every reading answers on every system: its figures, or why there are none here. One process that can't be read never
empties the process table. Which GPU readers a platform tries, and the words for a machine none of them reads, are data
(``gpuReading`` in platform_data.json). Each source is a module-level name a test replaces with a fake of that system's
(``_system``, ``_psutil``, ``PROC``, ``SYS``, ``_mac_swap``, a reader's own library), so every system's reading is
tested on any machine."""
from __future__ import annotations

import ctypes
import errno
import json
import logging
import os
import re
import shutil
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Callable

logger = logging.getLogger(__name__)

#: Linux's process and device trees (a test points them at a fake one).
PROC = Path("/proc")
SYS = Path("/sys")


def _system() -> str:
    """"mac", "windows" or "linux": whose sources the readings below use (a test stands in for another system)."""
    if sys.platform == "darwin":
        return "mac"
    return "windows" if sys.platform == "win32" else "linux"


def _psutil():
    """psutil, which the Windows and Linux builds ship (the Mac's engine has none); None without it."""
    try:
        import psutil  # type: ignore
    except ImportError:
        return None
    return psutil

#: The Mac's process table, read with one sysctl (CTL_KERN, KERN_PROC, KERN_PROC_UID): an array of ``struct kinfo_proc``,
#: 648 bytes each on 64-bit macOS, with p_starttime (a timeval) at 0, p_stat at 36, p_pid at 40 and p_comm (the
#: executable's name, at most MAXCOMLEN = 16 bytes and a NUL) at 243.
_KINFO_PROC, _K_START, _K_STAT, _K_PID, _K_COMM, _MAXCOMLEN = 648, 0, 36, 40, 243, 16
_SZOMB = 5  # p_stat of a process that ended and waits to be reaped
_libc = None
_argmax = 0


class _RusageV2(ctypes.Structure):
    _fields_ = [("ri_uuid", ctypes.c_uint8 * 16)] + [(name, ctypes.c_uint64) for name in (
        "ri_user_time", "ri_system_time", "ri_pkg_idle_wkups", "ri_interrupt_wkups", "ri_pageins", "ri_wired_size",
        "ri_resident_size", "ri_phys_footprint", "ri_proc_start_abstime", "ri_proc_exit_abstime",
        "ri_child_user_time", "ri_child_system_time", "ri_child_pkg_idle_wkups", "ri_child_interrupt_wkups",
        "ri_child_pageins", "ri_child_elapsed_abstime", "ri_diskio_bytesread", "ri_diskio_byteswritten")]


class _Timebase(ctypes.Structure):
    _fields_ = [("numer", ctypes.c_uint32), ("denom", ctypes.c_uint32)]


_libproc = None
_tick_ns = 1.0


def _darwin_init() -> bool:
    global _libproc, _tick_ns
    if _libproc is not None:
        return True
    try:
        _libproc = ctypes.CDLL("/usr/lib/libproc.dylib")
        libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
        tb = _Timebase()
        libc.mach_timebase_info(ctypes.byref(tb))
        _tick_ns = tb.numer / tb.denom if tb.denom else 1.0
        return True
    except OSError:
        return False


def usage_of(pid: int) -> tuple[int, float, str] | None:
    """(bytes, CPU seconds so far, "footprint"|"rss") for ``pid``, or None when it can't be read."""
    if sys.platform == "darwin" and _darwin_init():
        info = _RusageV2()
        if _libproc.proc_pid_rusage(int(pid), 2, ctypes.byref(info)) != 0:
            return None
        cpu = (info.ri_user_time + info.ri_system_time) * _tick_ns / 1e9
        return int(info.ri_phys_footprint), cpu, "footprint"
    if sys.platform.startswith("linux"):
        try:
            stat = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
            ticks = os.sysconf("SC_CLK_TCK")
            cpu = (int(stat[11]) + int(stat[12])) / ticks
            rss = int(stat[21]) * os.sysconf("SC_PAGE_SIZE")
            return rss, cpu, "rss"
        except (OSError, IndexError, ValueError):
            return None
    try:
        import psutil  # type: ignore

        proc = psutil.Process(pid)
        times = proc.cpu_times()
        return int(proc.memory_info().rss), float(times.user + times.system), "rss"
    except Exception:
        return None


def process_table() -> dict[int, tuple[int, str]]:
    """{pid: (parent pid, command line)} for this user's processes (on Windows every process psutil lists). A process
    that hides its command line is listed by its name; one that can't be read at all, or ends while the table is read,
    is left out. Neither empties the table: ps on the Mac, /proc on Linux, psutil on Windows."""
    system = _system()
    if system == "windows":
        return _psutil_table()
    if system == "linux":
        return _proc_table()
    return _ps_table()


def worked_by(pid: int, table: dict[int, tuple[int, str]]) -> int:
    """The process that does the work of a program started as ``pid``: itself, except on Windows, where a virtual
    environment's python.exe only starts the real Python with the same words and waits for it."""
    if _system() != "windows" or pid not in table:
        return pid
    words = _after_program(table[pid][1])
    same = [child for child, (parent, command) in table.items() if parent == pid and _after_program(command) == words]
    return same[0] if words and len(same) == 1 else pid


def _after_program(command: str) -> str:
    return re.split(r"\.exe\"?(?:\s+|$)", command, maxsplit=1, flags=re.IGNORECASE)[-1].strip()


def _psutil_table() -> dict[int, tuple[int, str]]:
    psutil = _psutil()
    table: dict[int, tuple[int, str]] = {}
    if psutil is None:
        return table
    try:
        # Asked by attribute with ad_value, psutil's own advice: a field the system refuses (another user's command
        # line, a protected process) comes back None instead of raising, and a process that ends is skipped.
        for proc in psutil.process_iter(["ppid", "cmdline", "name"], ad_value=None):
            info = getattr(proc, "info", None) or {}
            command = " ".join(str(word) for word in info.get("cmdline") or ()) or str(info.get("name") or "")
            table[int(proc.pid)] = (int(info.get("ppid") or 0), command)
    except Exception as exc:  # psutil itself failed partway: keep what was read
        logger.info("machine: the process table stopped after %d processes (%s)", len(table), exc)
    return table


def _proc_table() -> dict[int, tuple[int, str]]:
    table: dict[int, tuple[int, str]] = {}
    try:
        uid, entries = os.getuid(), list(PROC.iterdir())
    except OSError:
        return table
    for entry in entries:
        if not entry.name.isdigit():
            continue
        try:
            if entry.stat().st_uid != uid:
                continue
            stat = (entry / "stat").read_text(encoding="utf-8", errors="replace")  # a name can hold any bytes
            name, fields = stat[stat.index("(") + 1:stat.rindex(")")], stat[stat.rindex(")") + 1:].split()
            words = [word.decode(errors="replace") for word in (entry / "cmdline").read_bytes().split(b"\0") if word]
            table[int(entry.name)] = (int(fields[1]), " ".join(words) or f"[{name}]")
        except (OSError, ValueError, IndexError):
            continue  # ended, or not ours to read
    return table


def _ps_output() -> str:
    return subprocess.run(["ps", "-x", "-o", "pid=,ppid=,command="], capture_output=True, text=True, timeout=5).stdout


def _ps_table() -> dict[int, tuple[int, str]]:
    try:
        out = _ps_output()
    except (OSError, subprocess.SubprocessError):
        return {}
    table = {}
    for line in out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
            table[int(parts[0])] = (int(parts[1]), parts[2] if len(parts) > 2 else "")
    return table


def working_folders() -> list[str]:
    """The folders this user's processes work in: lsof on the Mac, psutil elsewhere. A process that can't be read is
    left out; empty when none can."""
    if _system() != "mac":
        psutil = _psutil()
        if psutil is None:
            return []
        found = (proc.info.get("cwd") for proc in psutil.process_iter(["cwd"], ad_value=None))
        return [folder for folder in found if folder]
    try:
        out = subprocess.run(["lsof", "-a", "-u", str(os.getuid()), "-d", "cwd", "-n", "-P", "-w", "-Fn"],
                             capture_output=True, text=True, errors="replace", timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    return [line[1:] for line in out.splitlines() if line.startswith("n")]


def _darwin_sysctl(mib: tuple[int, ...], size: int | None = None) -> bytes | None:
    """One sysctl read on the Mac; ``size`` None asks the system for it first."""
    global _libc
    if _libc is None:
        _libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
    names = (ctypes.c_int * len(mib))(*mib)
    if size is None:
        length = ctypes.c_size_t(0)
        if _libc.sysctl(names, len(mib), None, ctypes.byref(length), None, 0) != 0:
            return None
        size = length.value + 32 * _KINFO_PROC  # room for processes started meanwhile
    for _ in range(3):
        buffer = ctypes.create_string_buffer(size)
        length = ctypes.c_size_t(size)
        if _libc.sysctl(names, len(mib), buffer, ctypes.byref(length), None, 0) == 0:
            return buffer.raw[:length.value]
        if ctypes.get_errno() != errno.ENOMEM:
            return None
        size *= 2
    return None


def processes_named(name: str) -> dict[int, float]:
    """{pid: start time in seconds since the epoch} of this user's running processes whose system name is ``name`` (its
    executable's name; the Mac keeps 16 characters of it, Linux 15). On the Mac one sysctl answers in a fraction of a
    millisecond and starts nothing; /proc on Linux and psutil on Windows, where each process is asked once for its name
    (``_named``)."""
    if _system() != "mac":
        return _named(name)
    try:
        raw = _darwin_sysctl((1, 14, 5, os.getuid()))  # CTL_KERN, KERN_PROC, KERN_PROC_UID
    except (OSError, AttributeError):
        return {}
    if raw is None:
        return {}
    want = name.encode()[:_MAXCOMLEN] + b"\0"
    found = {}
    for at in range(0, len(raw) - _KINFO_PROC + 1, _KINFO_PROC):
        if raw[at + _K_COMM:at + _K_COMM + len(want)] == want and raw[at + _K_STAT] != _SZOMB:
            seconds, micro = struct.unpack_from("qi", raw, at + _K_START)
            found[struct.unpack_from("i", raw, at + _K_PID)[0]] = seconds + micro / 1e6
    return found


#: Linux: how long after its start a process may still become another program in the same process (a script that ends in
#: ``exec``, an AppImage's), so its name is asked again.
_SETTLED_S = 30.0
#: For each name asked: when, and the processes that have another. Kept only from one look to the next: a system gives an
#: ended process's number to a new one.
_others: dict[str, tuple[float, set[int]]] = {}
_KEPT_S = 5.0


def _named(name: str) -> dict[int, float]:
    """The keeper asks four times a second, and Linux and Windows answer one process at a time: only the numbers are
    listed each time, and a process is asked for its name while it is new."""
    linux = _system() == "linux"
    try:
        pids = {int(entry) for entry in os.listdir(PROC) if entry.isdigit()} if linux else set(_psutil().pids())
    except (OSError, AttributeError):
        return {}
    looked, others = _others.get(name, (0.0, set()))
    others = others & pids if time.monotonic() - looked < _KEPT_S else set()
    settled, found = set(others), {}
    for pid in pids - others:
        named = _proc_name(pid) if linux else _psutil_name(pid)
        if named is None:
            continue  # ended meanwhile
        its, started = named
        if its == (name[:15] if linux else name):
            found[pid] = started
        elif not linux or time.time() - started > _SETTLED_S:
            settled.add(pid)
    _others[name] = time.monotonic(), settled
    return found


_booted = 0.0


def _boot_time() -> float:
    """Linux: when the machine started, in seconds since the epoch; processes count from it. The same number until the
    clock is put right, so a process keeps its start."""
    global _booted
    now = time.time() - time.clock_gettime(time.CLOCK_BOOTTIME)
    if abs(now - _booted) > 0.5:
        _booted = now
    return _booted


def _proc_name(pid: int) -> tuple[str, float] | None:
    """A Linux process's name and start; no name for another user's or one that ended and waits to be reaped."""
    base = PROC / str(pid)
    try:
        if base.stat().st_uid != os.getuid():
            return "", 0.0
        stat = (base / "stat").read_text(encoding="utf-8", errors="replace")
        name, fields = stat[stat.index("(") + 1:stat.rindex(")")], stat[stat.rindex(")") + 1:].split()
        return "" if fields[0] == "Z" else name, _boot_time() + int(fields[19]) / os.sysconf("SC_CLK_TCK")
    except (OSError, ValueError, IndexError):
        return None


def _psutil_name(pid: int) -> tuple[str, float] | None:
    psutil = _psutil()
    try:
        proc = psutil.Process(pid)
        return proc.name(), float(proc.create_time())
    except psutil.NoSuchProcess:
        return None
    except (psutil.Error, OSError):
        return "", 0.0  # the system's own


def process_command(pid: int) -> tuple[str, list[str], dict[str, str]] | None:
    """(executable, arguments, environment) of one of this user's processes, or None when it can't be read: on the Mac
    one sysctl (KERN_PROCARGS2), /proc on Linux, psutil elsewhere."""
    global _argmax
    if sys.platform == "darwin":
        try:
            if not _argmax:
                raw = _darwin_sysctl((1, 8), 4)  # CTL_KERN, KERN_ARGMAX
                _argmax = struct.unpack("i", raw)[0] if raw and len(raw) == 4 else 1 << 20
            raw = _darwin_sysctl((1, 49, int(pid)), _argmax)  # CTL_KERN, KERN_PROCARGS2
        except (OSError, AttributeError):
            return None
        if raw is None or len(raw) < 4:
            return None
        count = struct.unpack_from("i", raw)[0]
        executable, _, rest = raw[4:].partition(b"\0")
        words = rest.lstrip(b"\0").split(b"\0")
        args = [word.decode(errors="replace") for word in words[:count]]
        env: dict[str, str] = {}
        for word in words[count:]:
            if not word:
                break  # the environment ends with an empty string
            key, sep, value = word.decode(errors="replace").partition("=")
            if sep:
                env.setdefault(key, value)
        return executable.decode(errors="replace"), args, env
    if sys.platform.startswith("linux"):
        base = Path(f"/proc/{int(pid)}")
        try:
            args = [arg.decode(errors="replace") for arg in (base / "cmdline").read_bytes().split(b"\0")[:-1]]
            env = dict(item.decode(errors="replace").split("=", 1)
                       for item in (base / "environ").read_bytes().split(b"\0") if b"=" in item)
            return os.readlink(base / "exe"), args, env
        except (OSError, ValueError):
            return None
    try:
        import psutil  # type: ignore

        proc = psutil.Process(pid)
        return proc.exe(), proc.cmdline(), dict(proc.environ())
    except Exception:
        return None


def machine() -> dict:
    """This machine's memory: total, in use, and the share free as the OS reckons it (its pressure)."""
    total = 0
    free_pct: float | None = None
    if sys.platform == "darwin":
        try:
            total = int(subprocess.run(["sysctl", "-n", "hw.memsize"], capture_output=True, text=True, timeout=2).stdout)
            free_pct = float(subprocess.run(["sysctl", "-n", "kern.memorystatus_level"], capture_output=True,
                                            text=True, timeout=2).stdout)
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    elif sys.platform.startswith("linux"):
        try:
            info = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines() if ":" in line)
            total = int(info["MemTotal"].split()[0]) * 1024
            free_pct = 100.0 * int(info["MemAvailable"].split()[0]) * 1024 / total
        except (OSError, KeyError, ValueError, ZeroDivisionError):
            pass
    else:
        try:
            import psutil  # type: ignore

            vm = psutil.virtual_memory()
            total, free_pct = int(vm.total), 100.0 - float(vm.percent)
        except Exception:
            pass
    used = int(total * (1 - free_pct / 100)) if total and free_pct is not None else None
    pressure = None if free_pct is None else ("high" if free_pct < 15 else "medium" if free_pct < 30 else "low")
    return {"totalBytes": total or None, "usedBytes": used, "freePercent": free_pct, "pressure": pressure,
            "swap": swap()}


# ── swap ────────────────────────────────────────────────────────────────────

#: What the page says when swap can't be read (every system has a source; this is that source failing).
SWAP_UNREAD = "Swap can't be read now."


def swap() -> dict:
    """Swap in use and in all (on Windows the page file): ``{"usedBytes", "totalBytes"}``, or ``{"reason"}`` when it
    can't be read. A total of 0 is no swap set up (the Mac makes it only when it needs it). sysctl on the Mac,
    /proc/meminfo on Linux, psutil on Windows."""
    try:
        used, total = {"mac": _mac_swap, "linux": _proc_swap, "windows": _psutil_swap}[_system()]()
        return {"usedBytes": max(0, int(used)), "totalBytes": max(0, int(total))}
    except Exception as exc:
        logger.info("machine: swap not read (%s)", exc)
        return {"reason": SWAP_UNREAD}


class _SwapUsage(ctypes.Structure):
    """The Mac's ``struct xsw_usage`` (sys/sysctl.h), what sysctl vm.swapusage answers."""
    _fields_ = [("total", ctypes.c_uint64), ("avail", ctypes.c_uint64), ("used", ctypes.c_uint64),
                ("pagesize", ctypes.c_uint32), ("encrypted", ctypes.c_int)]


def _mac_swap() -> tuple[int, int]:
    global _libc
    if _libc is None:
        _libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
    usage = _SwapUsage()
    size = ctypes.c_size_t(ctypes.sizeof(usage))
    if _libc.sysctlbyname(b"vm.swapusage", ctypes.byref(usage), ctypes.byref(size), None, 0) != 0:
        raise OSError(ctypes.get_errno(), "sysctl vm.swapusage")
    return int(usage.used), int(usage.total)


def _proc_swap() -> tuple[int, int]:
    lines = (PROC / "meminfo").read_text(encoding="utf-8").splitlines()
    info = dict(line.split(":", 1) for line in lines if ":" in line)
    total = int(info["SwapTotal"].split()[0]) * 1024
    return total - int(info["SwapFree"].split()[0]) * 1024, total


def _psutil_swap() -> tuple[int, int]:
    psutil = _psutil()
    if psutil is None:
        raise OSError("psutil isn't installed")
    found = psutil.swap_memory()
    return int(found.used), int(found.total)


async def app_running(mac_name: str, names: set[str]) -> bool:
    """Whether an app is running for this user: on the Mac, a process named exactly ``mac_name`` (pgrep); elsewhere
    any process whose name, lowercased, is one of ``names`` (psutil)."""
    import asyncio
    if sys.platform != "darwin":
        import psutil
        return any((proc.info["name"] or "").lower() in names for proc in psutil.process_iter(["name"]))
    proc = await asyncio.create_subprocess_exec("/usr/bin/pgrep", "-x", mac_name, stdout=asyncio.subprocess.DEVNULL,
                                                stderr=asyncio.subprocess.DEVNULL)
    return (await asyncio.wait_for(proc.wait(), 5)) == 0


def runs_from(pid: int, names: set[str]) -> bool:
    """Whether a process's command line names one of ``names``, or it runs in one: ps and lsof on the Mac, psutil
    elsewhere. False when it can't be read."""
    if sys.platform != "darwin":
        import psutil
        try:
            process = psutil.Process(pid)
            return process.cwd() in names or any(any(name in arg for name in names) for arg in process.cmdline())
        except (psutil.Error, OSError):
            return False
    try:
        command = subprocess.run(["ps", "-o", "command=", "-p", str(pid)], capture_output=True, text=True,
                                 timeout=5).stdout
        if any(name in command for name in names):
            return True
        cwd = subprocess.run(["lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"], capture_output=True, text=True,
                             timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return False
    return any(line[1:] in names for line in cwd.splitlines() if line.startswith("n"))


# ── the GPU ─────────────────────────────────────────────────────────────────
#
# One reading on every system: ``{"available": True, "busyPercent", "memoryUsedBytes", "memoryTotalBytes",
# "processes": {pid: {"percent", "bytes"}}}`` and what a reader also knows (clock, power, temperature, memory traffic,
# the thermal state, a program's name); ``{"available": True, "pending": True}`` until the first figures; or
# ``{"available": False, "reason"}``. A figure a reader doesn't have is None, never a guess. A program's GPU memory is
# what RSS leaves out off the Mac (a model's weights on the card); the Mac's footprint already counts it.

GPU_EVERY_S = 1.0
#: Seconds the reader keeps sampling after the last ask (the open panel asks every few seconds).
GPU_LINGER_S = 15.0
#: Samples in a row a reader may come back empty: before its first figures that is no reading here; after them the
#: reading ends (no stale figures), and the next ask opens it again.
GPU_MISSES = 10
#: The words on a platform Fire doesn't build for, which the platform data can't name.
NO_GPU_READING = "No GPU reading on this machine."


def gpu() -> dict:
    """This machine's GPU, read only while someone asks (the open Models panel): the first ask opens the platform's
    reader, which samples every second and closes GPU_LINGER_S after the last ask."""
    global _GPU
    with _GPU_LOCK:
        if _GPU is None:
            _GPU = GpuReader()
        reader = _GPU
    return reader.want()


def gpu_plan(platform: str | None = None) -> tuple[list[str], str]:
    """The readers a platform tries, in order, and its words for a machine none of them reads (``gpuReading`` in
    platform_data.json; this machine's platform by default)."""
    from fire_engine import platform_data

    try:
        cell = platform_data.cell(("gpuReading",), platform)
    except platform_data.PlatformGap as gap:
        return [], str(gap)
    except (KeyError, RuntimeError):  # a platform Fire doesn't build for
        return [], NO_GPU_READING
    return list(cell["readers"]), platform_data.reason(cell["none"])


class GpuReader:
    """The GPU, read only while asked: the first ask opens the first of the platform's readers this machine has, a
    thread samples it every ``every`` seconds, and it closes ``linger`` seconds after the last ask. When none opens, or
    one opens but never reads, the answer is the platform's words for that, asked again only after ``linger``. A reader
    that stops reading after it has read closes, so no old figure stays on screen; the next ask opens it again."""

    def __init__(self, platform: str | None = None, *, readers: list[Callable[[], object]] | None = None,
                 none: str | None = None, now: Callable[[], float] = time.monotonic, every: float = GPU_EVERY_S,
                 linger: float = GPU_LINGER_S, misses: int = GPU_MISSES) -> None:
        self.platform, self._readers, self._words = platform, readers, none
        self.now, self.every, self.linger, self.misses = now, every, linger, misses
        self.asked = 0.0
        self.latest: dict | None = None
        self.reader = None
        self._none: tuple[str, float] | None = None
        self._thread: threading.Thread | None = None
        self._halt = threading.Event()
        self._lock = threading.Lock()

    def plan(self) -> tuple[list[Callable[[], object]], str]:
        if self._readers is not None:
            return list(self._readers), self._words or NO_GPU_READING
        names, words = gpu_plan(self.platform)
        return [GPU_READERS[name] for name in names if name in GPU_READERS], words

    def want(self) -> dict:
        """Ask for a reading: the latest, ``pending`` until the first one, or why there is none here."""
        now = self.asked = self.now()
        with self._lock:
            if self._thread is not None:
                return dict(self.latest) if self.latest else {"available": True, "pending": True}
            if self._none is not None and now - self._none[1] < self.linger:
                return {"available": False, "reason": self._none[0]}
            makers, words = self.plan()
            reader = None
            for make in makers:
                candidate = None
                try:
                    candidate = make()
                    if candidate.open():
                        reader = candidate
                        break
                except Exception as exc:
                    logger.info("gpu: %s didn't open (%s)", getattr(make, "name", make), exc)
                    _close_quietly(candidate)
            if reader is None:
                self._none = (words, now)
                return {"available": False, "reason": words}
            self._none, self.latest, self.reader = None, None, reader
            self._halt = threading.Event()
            self._thread = threading.Thread(target=self._run, args=(reader, words, self._halt), name="fire-gpu",
                                            daemon=True)
            self._thread.start()
            return {"available": True, "pending": True}

    def _run(self, reader, words: str, halt: threading.Event) -> None:
        misses, read = 0, False
        try:
            while not halt.is_set() and self.now() - self.asked <= self.linger:
                try:
                    reading = reader.sample()
                except Exception as exc:
                    logger.info("gpu: %s stopped (%s)", reader.name, exc)
                    if not read:
                        self._none = (words, self.now())
                    break
                if reading is None:
                    misses += 1
                    if misses >= self.misses:
                        logger.info("gpu: %s read nothing %d times in a row", reader.name, misses)
                        if not read:
                            self._none = (words, self.now())
                        break
                else:
                    read, misses = True, 0
                    self.latest = {"available": True, **reading}
                halt.wait(self.every)
        finally:
            _close_quietly(reader)
            with self._lock:
                if self._thread is threading.current_thread():
                    self._thread, self.latest, self.reader = None, None, None

    def stop(self) -> None:
        self._halt.set()
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=5)


def _close_quietly(reader) -> None:
    if reader is None:
        return
    try:
        reader.close()
    except Exception as exc:
        logger.debug("gpu: %s didn't close cleanly (%s)", getattr(reader, "name", reader), exc)


# The Mac: mactop.

def _mactop_binary() -> str | None:
    return os.environ.get("FIRE_MACTOP") or shutil.which("mactop") or (
        "/opt/homebrew/bin/mactop" if Path("/opt/homebrew/bin/mactop").exists() else None)


class _Mactop:
    """Apple silicon's GPU through mactop (github.com/metaspartan/mactop, MIT; no admin rights): how busy, its clock,
    power and temperature, memory traffic, the thermal state, and each program's GPU time. One mactop runs while the
    reading is open."""

    name = "mactop"
    popen = staticmethod(subprocess.Popen)

    def __init__(self) -> None:
        self._process = None
        self.latest: dict | None = None

    def open(self) -> bool:
        binary = _mactop_binary()
        if not binary:
            return False
        try:
            self._process = self.popen([binary, "--headless", "--count", "0", "-i", "1000"], stdout=subprocess.PIPE,
                                       stderr=subprocess.DEVNULL, text=True)
        except OSError as exc:
            logger.info("gpu: mactop didn't start (%s)", exc)
            return False
        threading.Thread(target=self._read, args=(self._process,), name="fire-mactop", daemon=True).start()
        return True

    def _read(self, process) -> None:
        for line in process.stdout:
            line = line.strip().lstrip("[").rstrip(",]")
            if line:
                try:
                    self.latest = parse_mactop(json.loads(line))
                except (ValueError, KeyError, TypeError):
                    pass

    def sample(self) -> dict | None:
        if self._process is None or self._process.poll() is not None:
            raise OSError("mactop stopped")
        return self.latest

    def close(self) -> None:
        process, self._process = self._process, None
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=2)  # reaped, so no mactop outlives the reading
            except subprocess.TimeoutExpired:
                process.kill()
        self.latest = None


def parse_mactop(sample: dict) -> dict:
    """One line of mactop's JSON as a GPU reading. A program's share is macOS's own GPU time, an estimate (programs on
    the same build can be counted together). No GPU memory: it is the Mac's unified memory, in each footprint."""
    soc, gpu_metrics = sample.get("soc_metrics") or {}, sample.get("gpu_metrics") or {}
    processes = {int(p["pid"]): {"percent": float(p.get("gpu_ms_per_sec") or 0) / 10.0, "bytes": None,
                                 "name": str(p.get("command") or "")}
                 for p in sample.get("processes") or [] if p.get("pid") is not None}
    return {
        "busyPercent": float(gpu_metrics.get("active_percent", sample.get("gpu_usage", 0)) or 0),
        "memoryUsedBytes": None,
        "memoryTotalBytes": None,
        "freqMhz": soc.get("gpu_freq_mhz") or gpu_metrics.get("freq_mhz"),
        "powerW": soc.get("gpu_power"),
        "memoryTrafficGBs": soc.get("dram_bw_combined_gbs"),
        "tempC": soc.get("gpu_temp"),
        "thermal": sample.get("thermal_state"),
        "processes": processes,
    }


# Windows: PDH, the counters Task Manager shows.

def _win32pdh():
    """pywin32's PDH module, which the Windows build ships; None elsewhere or without it."""
    try:
        import win32pdh  # type: ignore
    except ImportError:
        return None
    return win32pdh


_PDH_ENGINE = re.compile(r"^pid_(\d+)_luid_(0x[0-9a-fA-F]+_0x[0-9a-fA-F]+)_phys_(\d+)_eng_(\d+)_engtype_(.*)$")
_PDH_PROCESS = re.compile(r"^pid_(\d+)_luid_(0x[0-9a-fA-F]+_0x[0-9a-fA-F]+)_phys_(\d+)$")
_PDH_ADAPTER = re.compile(r"^luid_(0x[0-9a-fA-F]+_0x[0-9a-fA-F]+)_phys_(\d+)$")


class _Pdh:
    """Windows' own GPU figures, any vendor's, through PDH (pywin32's win32pdh): each engine's use per program, each
    program's dedicated GPU memory, each adapter's. English counter names, so a Portuguese or German Windows reads the
    same counters."""

    name = "pdh"
    COUNTERS = (("engine", r"\GPU Engine(*)\Utilization Percentage"),
                ("process", r"\GPU Process Memory(*)\Dedicated Usage"),
                ("adapter", r"\GPU Adapter Memory(*)\Dedicated Usage"))
    #: Samples per query: a wildcard lists the instances there are when the query is made, so a program that starts
    #: using the GPU later joins at the next one.
    REOPEN = 10

    def __init__(self) -> None:
        self.pdh = None
        self._query = None
        self._counters: dict = {}
        self._samples = 0

    def open(self) -> bool:
        self.pdh = _win32pdh()
        if self.pdh is None:
            return False
        self._make()
        return True

    def _make(self) -> None:
        pdh = self.pdh
        self.close()
        query = pdh.OpenQuery()
        counters = {}
        for key, path in self.COUNTERS:
            try:
                counters[key] = pdh.AddEnglishCounter(query, path)
            except Exception as exc:  # not on this build of Windows: that figure stays None
                logger.info("gpu: no %s counter (%s)", path, exc)
        if "engine" not in counters and "process" not in counters:
            pdh.CloseQuery(query)
            raise OSError("this Windows has no GPU counters")
        pdh.CollectQueryData(query)  # a rate needs two collections; the next sample is the second
        self._query, self._counters, self._samples = query, counters, 0

    def sample(self) -> dict | None:
        pdh = self.pdh
        if self._samples >= self.REOPEN:
            self._make()
            return None  # the new query's rates come at the next sample; the last reading stands meanwhile
        pdh.CollectQueryData(self._query)
        self._samples += 1
        form = getattr(pdh, "PDH_FMT_DOUBLE", 0x200) | getattr(pdh, "PDH_FMT_NOCAP100", 0x8000)
        arrays = {}
        for key, counter in self._counters.items():
            try:
                arrays[key] = pdh.GetFormattedCounterArray(counter, form)
            except Exception as exc:  # an instance ended between collections, say: this sample is skipped
                logger.debug("gpu: %s counter not read (%s)", key, exc)
                if key != "adapter":
                    return None
        return pdh_reading(arrays.get("engine"), arrays.get("process"), arrays.get("adapter"))

    def close(self) -> None:
        query, self._query = self._query, None
        if query is not None and self.pdh is not None:
            self.pdh.CloseQuery(query)


def pdh_reading(engines: dict | None, process_memory: dict | None, adapter_memory: dict | None) -> dict:
    """PDH's counter arrays ({instance: value}) as a GPU reading, the way Task Manager adds them up: the GPU is as busy
    as its busiest engine (every program's use of it added), a program as busy as its busiest engine; memory is the
    dedicated memory in use. PDH has no total."""
    per_engine: dict[tuple, float] = {}
    busiest: dict[int, float] = {}
    for instance, value in (engines or {}).items():
        found = _PDH_ENGINE.match(str(instance))
        if not found:
            continue
        pid, engine, value = int(found[1]), (found[2], found[3], found[4]), max(0.0, float(value))
        per_engine[engine] = per_engine.get(engine, 0.0) + value
        busiest[pid] = max(busiest.get(pid, 0.0), value)
    held: dict[int, int] = {}
    for instance, value in (process_memory or {}).items():
        found = _PDH_PROCESS.match(str(instance))
        if found:
            held[int(found[1])] = held.get(int(found[1]), 0) + int(value)
    used = [int(value) for instance, value in (adapter_memory or {}).items() if _PDH_ADAPTER.match(str(instance))]
    processes = {pid: {"percent": round(min(100.0, busiest[pid]), 1) if pid in busiest else None,
                       "bytes": held.get(pid)}
                 for pid in set(busiest) | set(held) if pid}
    return {
        "busyPercent": round(min(100.0, max(per_engine.values(), default=0.0)), 1) if engines is not None else None,
        "memoryUsedBytes": sum(used) if adapter_memory is not None and used else None,
        "memoryTotalBytes": None,
        "processes": processes,
    }


# NVIDIA, on Windows and Linux: NVML, which the driver installs.

class _NvmlUtilization(ctypes.Structure):
    _fields_ = [("gpu", ctypes.c_uint), ("memory", ctypes.c_uint)]


class _NvmlMemory(ctypes.Structure):
    _fields_ = [("total", ctypes.c_ulonglong), ("free", ctypes.c_ulonglong), ("used", ctypes.c_ulonglong)]


class _NvmlProcess(ctypes.Structure):  # nvmlProcessInfo_t, the _v2 and _v3 calls'
    _fields_ = [("pid", ctypes.c_uint), ("usedGpuMemory", ctypes.c_ulonglong), ("gpuInstanceId", ctypes.c_uint),
                ("computeInstanceId", ctypes.c_uint)]


class _NvmlProcessV1(ctypes.Structure):
    _fields_ = [("pid", ctypes.c_uint), ("usedGpuMemory", ctypes.c_ulonglong)]


class _NvmlProcessSample(ctypes.Structure):  # nvmlProcessUtilizationSample_t
    _fields_ = [("pid", ctypes.c_uint), ("timeStamp", ctypes.c_ulonglong), ("smUtil", ctypes.c_uint),
                ("memUtil", ctypes.c_uint), ("encUtil", ctypes.c_uint), ("decUtil", ctypes.c_uint)]


class _NvmlLibrary:
    """NVML through ctypes, only the calls a reading needs, each answering its nvml.h return code (0 is success)."""

    INSUFFICIENT_SIZE = 7
    NOT_AVAILABLE = (1 << 64) - 1

    def __init__(self, lib) -> None:
        self.lib = lib
        self._seen: dict[int, int] = {}  # a card's newest per-program sample, so each is counted once

    @classmethod
    def load(cls) -> "_NvmlLibrary | None":
        system = _system()
        if system == "windows":
            folder = os.environ.get("ProgramW6432") or os.environ.get("ProgramFiles") or "C:\\Program Files"
            names = ["nvml.dll", os.path.join(folder, "NVIDIA Corporation", "NVSMI", "nvml.dll")]
        elif system == "linux":
            names = ["libnvidia-ml.so.1"]
        else:
            return None
        for name in names:
            try:
                lib = ctypes.WinDLL(name) if system == "windows" else ctypes.CDLL(name)
                if lib.nvmlInit_v2() != 0:
                    continue
            except (OSError, AttributeError):
                continue
            found = cls(lib)
            if found.count():
                return found
            found.shutdown()
        return None

    def _call(self, name: str, *args) -> bool:
        fn = getattr(self.lib, name, None)
        return fn is not None and fn(*args) == 0

    def count(self) -> int:
        found = ctypes.c_uint(0)
        return found.value if self._call("nvmlDeviceGetCount_v2", ctypes.byref(found)) else 0

    def devices(self) -> list[dict]:
        cards = []
        for index in range(self.count()):
            handle = ctypes.c_void_p()
            if not self._call("nvmlDeviceGetHandleByIndex_v2", ctypes.c_uint(index), ctypes.byref(handle)):
                continue
            use, memory = _NvmlUtilization(), _NvmlMemory()
            temp, power = ctypes.c_uint(), ctypes.c_uint()
            has_memory = self._call("nvmlDeviceGetMemoryInfo", handle, ctypes.byref(memory))
            shares = self._shares(index, handle)
            held = self._held(handle)
            cards.append({
                "busyPercent": float(use.gpu) if self._call("nvmlDeviceGetUtilizationRates", handle,
                                                            ctypes.byref(use)) else None,
                "memoryUsedBytes": int(memory.used) if has_memory else None,
                "memoryTotalBytes": int(memory.total) if has_memory else None,
                "tempC": float(temp.value) if self._call("nvmlDeviceGetTemperature", handle, ctypes.c_uint(0),
                                                         ctypes.byref(temp)) else None,
                "powerW": power.value / 1000.0 if self._call("nvmlDeviceGetPowerUsage", handle,
                                                             ctypes.byref(power)) else None,
                "processes": {pid: {"percent": shares.get(pid), "bytes": held.get(pid)}
                              for pid in set(held) | set(shares) if pid},
            })
        return cards

    def _held(self, handle) -> dict[int, int | None]:
        """{pid: GPU memory} of the programs on a card (compute and graphics; None where the driver doesn't say, as
        Windows' display driver mode doesn't)."""
        held: dict[int, int | None] = {}
        for kind in ("Compute", "Graphics"):
            for suffix, entry_type in (("_v3", _NvmlProcess), ("_v2", _NvmlProcess), ("", _NvmlProcessV1)):
                fn = getattr(self.lib, f"nvmlDeviceGet{kind}RunningProcesses{suffix}", None)
                if fn is None:
                    continue
                count = ctypes.c_uint(0)
                entries = []
                if fn(handle, ctypes.byref(count), None) == self.INSUFFICIENT_SIZE:
                    room = count.value * 2 + 5
                    array = (entry_type * room)()
                    count = ctypes.c_uint(room)
                    if fn(handle, ctypes.byref(count), array) == 0:
                        entries = array[:count.value]
                for entry in entries:
                    used = None if entry.usedGpuMemory == self.NOT_AVAILABLE else int(entry.usedGpuMemory)
                    was = held.get(int(entry.pid))
                    held[int(entry.pid)] = used if was is None else max(was, used or 0)
                break
        return held

    def _shares(self, index: int, handle) -> dict[int, float]:
        """{pid: percent of the card's compute} since the last look."""
        fn = getattr(self.lib, "nvmlDeviceGetProcessUtilization", None)
        if fn is None:
            return {}
        last = self._seen.get(index, 0)
        count = ctypes.c_uint(0)
        if fn(handle, None, ctypes.byref(count), ctypes.c_ulonglong(last)) != self.INSUFFICIENT_SIZE or not count.value:
            return {}
        array = (_NvmlProcessSample * count.value)()
        if fn(handle, array, ctypes.byref(count), ctypes.c_ulonglong(last)) != 0:
            return {}
        shares: dict[int, float] = {}
        for entry in array[:count.value]:
            if entry.timeStamp > last:
                shares[int(entry.pid)] = max(shares.get(int(entry.pid), 0.0), float(min(entry.smUtil, 100)))
                self._seen[index] = max(self._seen.get(index, 0), int(entry.timeStamp))
        return shares

    def shutdown(self) -> None:
        self._call("nvmlShutdown")


def _nvml_library():
    """NVML on this machine, with at least one card; None without it."""
    return _NvmlLibrary.load()


class _Nvml:
    """NVIDIA's own figures through NVML: each card's use, memory, temperature and power; each program's memory and
    compute share."""

    name = "nvml"

    def __init__(self) -> None:
        self.library = None

    def open(self) -> bool:
        self.library = _nvml_library()
        return self.library is not None

    def sample(self) -> dict | None:
        return nvml_reading(self.library.devices())

    def close(self) -> None:
        library, self.library = self.library, None
        if library is not None:
            library.shutdown()


def nvml_reading(cards: list[dict]) -> dict | None:
    """The cards' figures as one reading: the busiest card, memory and power added up, a program's memory added up
    and its busiest share."""
    if not cards:
        return None
    processes: dict[int, dict] = {}
    for card in cards:
        for pid, figures in card.get("processes", {}).items():
            have = processes.setdefault(int(pid), {"percent": None, "bytes": None})
            if figures.get("bytes") is not None:
                have["bytes"] = (have["bytes"] or 0) + int(figures["bytes"])
            if figures.get("percent") is not None:
                have["percent"] = max(have["percent"] or 0.0, float(figures["percent"]))

    def known(key: str) -> list:
        return [card[key] for card in cards if card.get(key) is not None]

    return {
        "busyPercent": max(known("busyPercent"), default=None),
        "memoryUsedBytes": sum(known("memoryUsedBytes")) if known("memoryUsedBytes") else None,
        "memoryTotalBytes": sum(known("memoryTotalBytes")) if known("memoryTotalBytes") else None,
        "tempC": max(known("tempC"), default=None),
        "powerW": round(sum(known("powerW")), 1) if known("powerW") else None,
        "processes": processes,
    }


# Linux's other GPUs (AMD, Intel, ARM): the kernel's DRM client figures (what nvtop reads) and AMD's sysfs files.

#: Drivers whose cards give per-program figures in /proc/<pid>/fdinfo (the kernel's "DRM client usage stats"), or, for
#: amdgpu, how busy the card is in sysfs. A card with another driver (a VM's virtio_gpu, NVIDIA's own) has no reading
#: here; NVIDIA's comes from NVML.
DRM_DRIVERS = frozenset({"amdgpu", "i915", "xe", "msm", "panfrost", "panthor", "v3d"})
_DRM_SIZE = re.compile(r"^(\d+)\s*(B|KiB|MiB|GiB)?$")
_DRM_MEMORY = re.compile(r"^drm-(resident|memory)-((?:vram|local)\w*)$")


def _drm_size(text: str) -> int | None:
    found = _DRM_SIZE.match(text.strip())
    if not found:
        return None
    return int(found[1]) * {None: 1, "B": 1, "KiB": 1024, "MiB": 1024**2, "GiB": 1024**3}[found[2]]


def drm_client(text: str) -> dict | None:
    """One DRM file's fdinfo as ``{"key", "engines": {name: (time, total or None, capacity)}, "bytes"}``; None when it
    isn't a DRM client with figures. An engine's time is nanoseconds busy (total None), or busy cycles of total cycles
    (Intel's xe, Panthor)."""
    fields = {key.strip(): value.strip() for key, _, value in (line.partition(":") for line in text.splitlines())
              if key.startswith("drm-")}
    if "drm-client-id" not in fields:
        return None
    engines: dict[str, tuple[int, int | None, int]] = {}
    regions: dict[str, dict[str, int]] = {}
    for key, value in fields.items():
        if key.startswith("drm-engine-") and not key.startswith("drm-engine-capacity-"):
            name = key[len("drm-engine-"):]
            busy = value.split()[0] if value else ""
            if busy.isdigit():
                engines[name] = (int(busy), None, int(fields.get(f"drm-engine-capacity-{name}", "1") or 1))
        elif key.startswith("drm-cycles-"):
            name = key[len("drm-cycles-"):]
            total = fields.get(f"drm-total-cycles-{name}", "")
            if value.isdigit() and total.isdigit() and name not in engines:
                engines[name] = (int(value), int(total), int(fields.get(f"drm-engine-capacity-{name}", "1") or 1))
        else:
            memory = _DRM_MEMORY.match(key)
            size = _drm_size(value) if memory else None
            if memory and size is not None:
                regions.setdefault(memory[2], {})[memory[1]] = size
    held = sum(sizes.get("resident", sizes.get("memory", 0)) for sizes in regions.values())
    return {"key": (fields.get("drm-pdev", ""), fields["drm-client-id"]), "engines": engines,
            "bytes": held if regions else None}


def drm_clients() -> dict[int, list[dict]]:
    """{pid: its DRM clients} of this user's processes, each client once (a client can sit behind several files)."""
    found: dict[int, list[dict]] = {}
    try:
        uid, entries = os.getuid(), list(PROC.iterdir())
    except OSError:
        return found
    for entry in entries:
        if not entry.name.isdigit():
            continue
        try:
            if entry.stat().st_uid != uid:
                continue
            files = list((entry / "fd").iterdir())
        except OSError:
            continue
        clients: dict[tuple, dict] = {}
        for link in files:
            try:
                if not os.readlink(link).startswith("/dev/dri/"):
                    continue
                client = drm_client((entry / "fdinfo" / link.name).read_text(encoding="utf-8", errors="replace"))
            except (OSError, ValueError):
                continue
            if client is not None:
                clients.setdefault(client["key"], client)
        if clients:
            found[int(entry.name)] = list(clients.values())
    return found


def _drm_cards() -> list[Path]:
    cards = []
    try:
        candidates = sorted((SYS / "class" / "drm").iterdir())
    except OSError:
        return cards
    for card in candidates:
        if not re.fullmatch(r"card\d+", card.name):
            continue
        try:
            driver = Path(os.readlink(card / "device" / "driver")).name
        except OSError:
            continue
        if driver in DRM_DRIVERS:
            cards.append(card)
    return cards


def _sysfs_number(path: Path) -> int | None:
    try:
        return int(path.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None


class _Drm:
    """Linux's own figures for AMD, Intel and ARM graphics: each program's GPU time and memory from the kernel's DRM
    client figures (/proc/<pid>/fdinfo), and how busy and how full AMD's cards are (sysfs). This user's programs only:
    another user's figures aren't readable."""

    name = "drm"
    clock = staticmethod(time.monotonic_ns)

    def __init__(self) -> None:
        self.cards: list[Path] = []
        self._last: tuple[int, dict[int, list[dict]]] | None = None

    def open(self) -> bool:
        self.cards = _drm_cards()
        return bool(self.cards)

    def sample(self) -> dict | None:
        at, clients = self.clock(), drm_clients()
        last, self._last = self._last, (at, clients)
        busy_files = [value for card in self.cards
                      if (value := _sysfs_number(card / "device" / "gpu_busy_percent")) is not None]
        used = [value for card in self.cards
                if (value := _sysfs_number(card / "device" / "mem_info_vram_used")) is not None]
        total = [value for card in self.cards
                 if (value := _sysfs_number(card / "device" / "mem_info_vram_total")) is not None]
        if last is None:
            return None  # a share is time between two looks
        return drm_reading(last[1], clients, at - last[0], busy_files, used, total)

    def close(self) -> None:
        self._last = None


def drm_reading(before: dict[int, list[dict]], after: dict[int, list[dict]], interval_ns: int, busy_files: list[int],
                used: list[int], total: list[int]) -> dict:
    """Two looks at the DRM clients as a reading: a program as busy as its busiest engine, the GPU as busy as AMD's own
    figure says or else as its busiest engine (every client's use added)."""
    per_engine: dict[tuple, float] = {}
    processes: dict[int, dict] = {}
    for pid, clients in after.items():
        was = {client["key"]: client for client in before.get(pid, ())}
        share, held = None, None
        for client in clients:
            if client["bytes"] is not None:
                held = (held or 0) + client["bytes"]
            old = was.get(client["key"])
            if old is None:
                continue
            for engine, (busy, cycles, capacity) in client["engines"].items():
                if engine not in old["engines"]:
                    continue
                then_busy, then_cycles, _ = old["engines"][engine]
                if cycles is None and interval_ns > 0:
                    part = (busy - then_busy) / interval_ns
                elif cycles is not None and then_cycles is not None and cycles > then_cycles:
                    part = (busy - then_busy) / (cycles - then_cycles)
                else:
                    continue
                part = min(1.0, max(0.0, part / max(1, capacity)))
                key = (client["key"][0], engine)
                per_engine[key] = per_engine.get(key, 0.0) + part
                share = max(share or 0.0, part)
        if share is not None or held is not None:
            processes[pid] = {"percent": round(share * 100, 1) if share is not None else None, "bytes": held}
    busy = max(busy_files) if busy_files else min(100.0, max(per_engine.values(), default=0.0) * 100)
    return {
        "busyPercent": round(float(busy), 1),
        "memoryUsedBytes": sum(used) if used else None,
        "memoryTotalBytes": sum(total) if total else None,
        "processes": processes,
    }


#: The readers a platform's ``gpuReading`` may name (platform_data.json; check_platform_data.py holds it to these).
GPU_READERS: dict[str, Callable[[], object]] = {"mactop": _Mactop, "pdh": _Pdh, "nvml": _Nvml, "drm": _Drm}
_GPU: GpuReader | None = None
_GPU_LOCK = threading.Lock()
