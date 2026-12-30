"""The one reading of this machine's processors: its cores, fast and slow, the chip's maker and instructions, and what this
program may use of them. ``this()`` reads once and keeps it; what follows from it (how many threads, which library) is in
the rules, never here.

Each source of a fact is a module-level name a test
replaces with that system's (``_system``, ``ROOT``, ``_run``, ``_sysctl``, ``_allowed``, ``_windows``), so every kind of
machine is tested on any machine (tests/test_this_machine.py). A fact the system doesn't tell is None or empty, never a guess.
Only the standard library: the speech workers read it in Pythons of their own."""
from __future__ import annotations

import ctypes
import functools
import math
import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from fire_engine import desktop_platform

#: Linux's file system (a test points it at a made-up one).
ROOT = Path("/")
#: The instruction sets that decide how fast speech runs, as they are named here, and Linux's word for each.
INSTRUCTIONS = {
    "sse4_2": "sse4_2", "avx": "avx", "f16c": "f16c", "fma": "fma", "avx2": "avx2", "bmi2": "bmi2", "avx_vnni": "avx_vnni",
    "avx_vnni_int8": "avx_vnni_int8", "avx512f": "avx512f", "avx512_vnni": "avx512_vnni", "avx512_bf16": "avx512_bf16",
    "amx_int8": "amx_int8", "neon": "asimd", "dotprod": "asimddp", "i8mm": "i8mm", "fp16": "asimdhp", "bf16": "bf16",
    "sve": "sve", "sve2": "sve2", "sme": "sme"}
_MAC_INSTRUCTIONS = {"dotprod": "FEAT_DotProd", "i8mm": "FEAT_I8MM", "fp16": "FEAT_FP16", "bf16": "FEAT_BF16",
                     "sme": "FEAT_SME"}
#: Windows' numbers for them (IsProcessorFeaturePresent, winnt.h).
_WINDOWS_INSTRUCTIONS = {"sse4_2": 38, "avx": 39, "avx2": 40, "avx512f": 41, "dotprod": 43, "neon": 19, "sve": 46,
                         "sve2": 47, "bf16": 68, "i8mm": 66}
#: What each level of the payload's libraries is built with (apps/desktop/scripts/build-parakeet.sh). Windows tells of AVX2
#: and of dotprod alone, which came with the rest.
_LEVELS = {"avx2": {"avx2", "fma", "f16c", "bmi2"}, "dotprod": {"dotprod", "fp16"}}
_KIND = {"avx2": "x64", "dotprod": "arm64"}
LEVELS = (*_LEVELS, "baseline")
#: AMD's ranking of its cores differs a little between equal ones; a compact core stands far below. The line between them is
#: not AMD's and not measured here.
_AMD_COMPACT = 0.8


@dataclass(frozen=True)
class Core:
    """One core: its processors by number (two where it runs two threads), and whether it is of the fastest kind here."""
    processors: tuple[int, ...]
    fast: bool = True


@dataclass(frozen=True)
class Machine:
    system: str
    #: The kind of chip this program is built for: "x64", "arm64", or the system's own word. The machine's own is another where
    #: the program is ``translated``.
    architecture: str
    #: "intel", "amd", "apple", "qualcomm", "arm", or None.
    maker: str | None
    chip: str | None
    instructions: tuple[str, ...]
    #: The machine's processors, a thread counted each.
    processors: int
    #: Every core, or nothing where the system doesn't say.
    cores: tuple[Core, ...]
    #: The kinds of core with the maker's own names and their numbers, the fastest first (the Mac).
    kinds: tuple[tuple[str | None, int | None], ...] = ()
    #: The processors this program may run on, by number; None: any.
    allowed: tuple[int, ...] | None = None
    #: The share of time it may use, in processors (a container's or a Windows job's limit); None: no limit.
    share: float | None = None
    #: The system translates this program from another kind of chip (an x64 program on an ARM one).
    translated: bool = False

    @property
    def level(self) -> str:
        """The level of the payload's libraries this processor runs: ``avx2``, ``dotprod`` on ARM, else ``baseline``, which all run."""
        return self.level_for(self.architecture)

    def level_for(self, architecture: str) -> str:
        """The level for a program of that kind."""
        has = set(self.instructions)
        if self.system == "windows":  # it tells a translated program of both kinds
            has = set().union(*(needs for level, needs in _LEVELS.items() if level in has and _KIND[level] == architecture))
        return next((level for level, needs in _LEVELS.items() if needs <= has), "baseline")

    @property
    def mixed(self) -> bool:
        return any(not core.fast for core in self.cores)

    @property
    def usable(self) -> tuple[Core, ...]:
        """The cores this program may run on, each with the processors of it that are allowed."""
        if self.allowed is None:
            return self.cores
        held = ((core, tuple(p for p in core.processors if p in self.allowed)) for core in self.cores)
        return tuple(Core(processors, core.fast) for core, processors in held if processors)

    @property
    def usable_processors(self) -> int:
        """How many processors can work for this program at one moment."""
        allowed = self.processors if self.allowed is None else len(self.allowed)
        return max(1, min(allowed, math.floor(self.share)) if self.share is not None else allowed)

    def cores_to_use(self, fast_only: bool = False) -> int | None:
        """How many cores can work for this program at one moment; None where the system doesn't tell its cores."""
        if not self.usable:
            return None
        some = [core for core in self.usable if core.fast] if fast_only else self.usable
        return max(1, min(len(some or self.usable), self.usable_processors))


# ── where the facts come from ───────────────────────────────────────────────────────

def _system() -> str:
    """"mac", "windows" or "linux"."""
    return desktop_platform.for_system(mac="mac", windows="windows", linux="linux")


def _run(*argv: str) -> str:
    """What a program of the system's prints; "" when it isn't there, fails or takes longer than five seconds."""
    try:
        done = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, timeout=5, env={**os.environ, "LC_ALL": "C"})
    except (OSError, subprocess.SubprocessError):
        return ""
    return desktop_platform.tool_text(done.stdout) if done.returncode == 0 else ""


def _read(path: str) -> str:
    try:
        return (ROOT / path).read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return ""


def _sysctl(name: str) -> str:
    return _run("/usr/sbin/sysctl", "-n", name).strip()


def _number(text) -> int | None:
    try:
        return int(text)
    except (TypeError, ValueError):
        return None


def _listed(text: str) -> set[int]:
    """The processors a Linux list names: "0-3,8"."""
    out: set[int] = set()
    for part in filter(None, text.split(",")):
        first, _, last = part.partition("-")
        if first.isdigit() and (not last or last.isdigit()):
            out.update(range(int(first), int(last or first) + 1))
    return out


# ── cores ───────────────────────────────────────────────────────────────────────────

def _linux_cores() -> tuple[Core, ...]:
    """Which are fast: Intel's own lists; else ARM's capacity for each core; else AMD's ranking."""
    at: dict[tuple, list[int]] = {}
    for one in sorted((ROOT / "sys/devices/system/cpu").glob("cpu[0-9]*")):
        number, topology = _number(one.name[3:]), f"sys/devices/system/cpu/{one.name}/topology"
        core = _read(f"{topology}/core_id")
        if number is not None and core:  # one that is switched off has none
            at.setdefault((_read(f"{topology}/physical_package_id"), core), []).append(number)
    each = [number for processors in at.values() for number in processors]
    fast, low = _listed(_read("sys/devices/cpu_core/cpus")), _listed(_read("sys/devices/cpu_atom/cpus")) | _listed(_read("sys/devices/cpu_lowpower/cpus"))
    slow = low or (set(each) - fast if fast else set())
    if not slow:
        for name, line in (("cpu_capacity", 1.0), ("cpufreq/amd_pstate_prefcore_ranking", _AMD_COMPACT)):
            says = {number: _number(_read(f"sys/devices/system/cpu/cpu{number}/{name}")) for number in each}
            most = max((size for size in says.values() if size), default=0)
            slow = {number for number, size in says.items() if size and size < most * line}
            if most:
                break
    return tuple(sorted((Core(tuple(sorted(processors)), processors[0] not in slow) for processors in at.values()), key=lambda core: core.processors))


def core_records(raw: bytes) -> tuple[Core, ...]:
    """Windows' record for each core: relationship (4 bytes), length (4), flags (1), efficiency class (1: more is faster),
    20 unused, the number of groups (2), then for each group its processors' mask (8), the group (2) and 6 unused."""
    found, at = [], 0
    while at + 10 <= len(raw):
        length = int.from_bytes(raw[at + 4:at + 8], "little")
        if length < 10:
            break
        record, processors = raw[at:at + length], []
        for group in range(int.from_bytes(record[30:32], "little")):
            mask, number = int.from_bytes(record[32 + 16 * group:40 + 16 * group], "little"), int.from_bytes(record[40 + 16 * group:42 + 16 * group], "little")
            processors += [64 * number + bit for bit in range(64) if mask >> bit & 1]
        found.append((record[9], tuple(processors)))
        at += length
    most = max((kind for kind, _ in found), default=0)
    return tuple(Core(processors, kind == most) for kind, processors in found)


def _mac_cores() -> tuple[tuple[Core, ...], tuple]:
    """Apple numbers its kinds from the fastest and names them itself ("Performance", "Efficiency", since the M5 "Super"):
    its word, never Fire's. It doesn't say which processor is which. Only its "Efficiency" cores are slow: on an M5 Max a voice
    on 8 threads, two of them beyond the "Super" cores, was as quick as on all 18, and on the 6 "Super" ones a quarter slower."""
    kinds = tuple((_sysctl(f"hw.perflevel{level}.name") or None, _number(_sysctl(f"hw.perflevel{level}.physicalcpu")))
                  for level in range(_number(_sysctl("hw.nperflevels")) or 0))
    cores = [level == 0 or name not in (None, "Efficiency") for level, (name, count) in enumerate(kinds) for _ in range(count or 0)] or [True] * (_number(_sysctl("hw.physicalcpu")) or 0)
    return tuple(Core((), fast) for fast in cores), kinds


# ── limits on this program ──────────────────────────────────────────────────────────

def _allowed() -> tuple[int, ...] | None:
    """The processors this program may run on: Linux's own list for it, which holds a container's too; Windows' mask (zero
    where a program spans several groups of 64: then any). The Mac has no such limit."""
    if _system() == "windows":
        return _windows().allowed()
    ask = getattr(os, "sched_getaffinity", None)
    return tuple(sorted(ask(0))) if ask else None


def _linux_share() -> float | None:
    """The smallest limit of time on this program's group or a group around it: the microseconds allowed in each period."""
    found = []
    for line in _read("proc/self/cgroup").splitlines():
        kinds, _, group = line.partition(":")[2].partition(":")
        if kinds and "cpu" not in kinds.split(","):
            continue
        folders = ["sys/fs/cgroup"] if not kinds else ["sys/fs/cgroup/cpu", "sys/fs/cgroup/cpu,cpuacct"]
        inside = PurePosixPath(group.lstrip("/"))
        for folder in folders:
            for one in (inside, *inside.parents):
                here = f"{folder}/{one}"
                allowed, period = (_read(f"{here}/cpu.max").split() + ["", ""])[:2] if not kinds else (_read(f"{here}/cpu.cfs_quota_us"), _read(f"{here}/cpu.cfs_period_us"))
                allowed, period = _number(allowed), _number(period)  # "max" and -1: no limit
                if allowed and allowed > 0 and period:
                    found.append(allowed / period)
    return min(found, default=None)


class _Windows:
    """What Windows' kernel32 says about this program and its processors."""
    @property
    def kernel(self):
        return ctypes.windll.kernel32

    def cores(self) -> bytes:
        """GetLogicalProcessorInformationEx(RelationProcessorCore)."""
        size = ctypes.c_ulong(0)
        self.kernel.GetLogicalProcessorInformationEx(0, None, ctypes.byref(size))
        rows = ctypes.create_string_buffer(size.value)
        return rows.raw[:size.value] if size.value and self.kernel.GetLogicalProcessorInformationEx(0, rows, ctypes.byref(size)) else b""

    def has(self, number: int) -> bool:
        return bool(self.kernel.IsProcessorFeaturePresent(number))

    def allowed(self) -> tuple[int, ...] | None:
        mine, whole = ctypes.c_size_t(), ctypes.c_size_t()
        me = ctypes.c_void_p(-1)  # GetCurrentProcess
        if not self.kernel.GetProcessAffinityMask(me, ctypes.byref(mine), ctypes.byref(whole)) or mine.value in (0, whole.value):
            return None
        return tuple(bit for bit in range(64) if mine.value >> bit & 1)

    def rate(self) -> tuple[int, int] | None:
        """This program's job's limit of processor time (JobObjectCpuRateControlInformation): its flags and its number."""
        said = (ctypes.c_ulong * 2)()
        return (said[0], said[1]) if self.kernel.QueryInformationJobObject(None, 15, ctypes.byref(said), ctypes.sizeof(said), None) else None

    def translated(self) -> bool:
        """IsWow64Process2: the machine itself is ARM64 (0xAA64) while this Python is not."""
        program, machine = ctypes.c_ushort(), ctypes.c_ushort()
        return bool(self.kernel.IsWow64Process2(ctypes.c_void_p(-1), ctypes.byref(program), ctypes.byref(machine))
                    and machine.value == 0xAA64 and _architecture() != "arm64")


def _windows() -> _Windows:
    return _Windows()


def job_share(rate: tuple[int, int] | None, processors: int) -> float | None:
    """A job's limit in processors. Its number is hundredths of a percent of the whole machine; with a lowest and a highest
    rate (flag 0x10) the highest is the upper half. A weight (0x2), and a rate it may exceed when others rest, are no limit."""
    flags, number = rate or (0, 0)
    if not flags & 0x1 or flags & 0x2:
        return None
    if flags & 0x10:
        number >>= 16
    elif not flags & 0x4:
        return None
    return number / 10_000 * processors if number else None


# ── the chip ────────────────────────────────────────────────────────────────────────

def _chip(system: str) -> str | None:
    if system == "mac":
        return _sysctl("machdep.cpu.brand_string") or None
    if system == "windows":
        return desktop_platform.windows_chip()
    found = re.search(r"(?m)^model name\s*:\s*(.+)$", _read("proc/cpuinfo"))
    return found[1].strip() if found else desktop_platform.linux_chip()


#: ARM's own numbers for who made a core (Linux's "CPU implementer").
_IMPLEMENTERS = {"0x41": "arm", "0x51": "qualcomm", "0x61": "apple"}


def _maker(system: str, chip: str | None) -> str | None:
    said = f"{chip or ''} {_read('proc/cpuinfo')[:4000] if system == 'linux' else ''}".lower()
    for word, name in (("genuineintel", "intel"), ("authenticamd", "amd"), ("intel", "intel"), ("amd ", "amd"), ("apple", "apple"),
                       ("snapdragon", "qualcomm"), ("qualcomm", "qualcomm"), ("cobalt", "arm"), ("neoverse", "arm"), ("cortex", "arm")):
        if word in said:
            return name
    found = re.search(r"cpu implementer\s*:\s*(0x[0-9a-f]+)", said)
    return _IMPLEMENTERS.get(found[1]) if found else None


def _instructions(system: str, architecture: str) -> tuple[str, ...]:
    if system == "windows":
        windows = _windows()
        return tuple(name for name, number in _WINDOWS_INSTRUCTIONS.items() if windows.has(number))
    if system == "mac" and architecture == "arm64":
        return ("neon", *(name for name, key in _MAC_INSTRUCTIONS.items() if _sysctl(f"hw.optional.arm.{key}") == "1"))
    if system == "mac":
        flags = f"{_sysctl('machdep.cpu.features')} {_sysctl('machdep.cpu.leaf7_features')}".lower().replace("avx1.0", "avx").replace("sse4.2", "sse4_2")
        each = [set(flags.split())]
    else:
        # A line for each processor. A thread can land on any of them, so only what they all have counts.
        each = [set(line.split()) for line in re.findall(r"(?m)^(?:flags|Features)\s*:(.*)$", _read("proc/cpuinfo"))]
    has = set.intersection(*each) if each else set()
    return tuple(name for name, word in INSTRUCTIONS.items() if word in has)


def _processors() -> int:
    return os.cpu_count() or 1


def _tried(ask, instead):
    """A source of the system's that fails leaves its own fact unknown and costs no other."""
    try:
        return ask()
    except Exception:  # noqa: BLE001 - whatever a system's own call throws
        return instead


def _architecture() -> str:
    # Never platform.machine() itself: on Windows it names the machine's chip, also to a translated program.
    built = desktop_platform.build_chip().lower()
    return {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64"}.get(built, built)


def read() -> Machine:
    system, processors, architecture = _system(), _processors(), _architecture()
    chip, kinds = _tried(lambda: _chip(system), None), ()
    if system == "mac":
        cores, kinds = _tried(_mac_cores, ((), ()))
    else:
        cores = _tried((lambda: core_records(_windows().cores())) if system == "windows" else _linux_cores, ())
    translated = {"mac": lambda: _sysctl("sysctl.proc_translated") == "1", "windows": lambda: _windows().translated(), "linux": lambda: False}[system]
    share = {"mac": lambda: None, "windows": lambda: job_share(_windows().rate(), processors), "linux": _linux_share}[system]
    return Machine(system=system, architecture=architecture, maker=_tried(lambda: _maker(system, chip), None), chip=chip,
                   instructions=_tried(lambda: _instructions(system, architecture), ()), processors=processors, cores=cores, kinds=kinds,
                   allowed=_tried(_allowed, None), share=_tried(share, None), translated=_tried(translated, False))


@functools.cache
def this() -> Machine:
    """This machine, read the first time it is asked."""
    return read()
