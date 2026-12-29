"""What this computer is, for a report the person chooses to send (support_facts.py): each fact from one function that reads
the system's own source on the Mac, Windows and Linux, and answers None where the system doesn't say.

``computer()`` runs only when a report or an agent asks; nothing here is read before. Each source is a module-level name a
test replaces with that system's (``_system``, ``ROOT``, ``_run``, ``_registry``, ``_sysctl``), so every system is tested on any
machine. No serial number, name of the computer or name of a person is ever read."""
from __future__ import annotations

import ctypes
import json
import os
import platform
import re
import subprocess
import time
from pathlib import Path

from fire_engine import desktop_platform

#: Linux's file system (a test points it at a made-up one).
ROOT = Path("/")
#: What makers leave where a name should be.
_BLANK = re.compile(r"(?i)to be filled|default string|system (?:manufacturer|product|version)|not (?:applicable|specified|available)"
                    r"|^(?:none|n/a|invalid|unknown|o\.?e\.?m\.?|x+|0+|-+)$")
#: The instruction sets that decide how fast speech runs, as they are named here, and Linux's word for each.
INSTRUCTIONS = {
    "sse4_2": "sse4_2", "avx": "avx", "f16c": "f16c", "fma": "fma", "avx2": "avx2", "avx_vnni": "avx_vnni",
    "avx_vnni_int8": "avx_vnni_int8", "avx512f": "avx512f", "avx512_vnni": "avx512_vnni", "avx512_bf16": "avx512_bf16",
    "amx_int8": "amx_int8", "neon": "asimd", "dotprod": "asimddp", "i8mm": "i8mm", "fp16": "asimdhp", "bf16": "bf16",
    "sve": "sve", "sve2": "sve2", "sme": "sme"}
_MAC_INSTRUCTIONS = {"dotprod": "FEAT_DotProd", "i8mm": "FEAT_I8MM", "fp16": "FEAT_FP16", "bf16": "FEAT_BF16",
                     "sme": "FEAT_SME"}
#: Windows' numbers for them (IsProcessorFeaturePresent, winnt.h).
_WINDOWS_INSTRUCTIONS = {"sse4_2": 38, "avx": 39, "avx2": 40, "avx512f": 41, "dotprod": 43, "neon": 19, "sve": 46,
                         "sve2": 47, "bf16": 68, "i8mm": 66}
_BIOS = r"HARDWARE\DESCRIPTION\System\BIOS"
_DISPLAYS = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"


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


def _registry(key: str, value: str) -> str:
    """A value under HKEY_LOCAL_MACHINE."""
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, key) as opened:
            return str(winreg.QueryValueEx(opened, value)[0]).strip()
    except (ImportError, OSError):
        return ""


def _number(text) -> int | None:
    try:
        return int(text)
    except (TypeError, ValueError):
        return None


def _name(text: str) -> str | None:
    text = " ".join((text or "").split())
    return None if not text or _BLANK.search(text) else text


def maker() -> str | None:
    return _name({"mac": lambda: "Apple", "windows": lambda: _registry(_BIOS, "SystemManufacturer"),
                  "linux": lambda: _read("sys/class/dmi/id/sys_vendor")}[_system()]())


def model() -> str | None:
    """The model as people know it, then the maker's own number: "ThinkPad X1 Carbon Gen 13, 21NSCTO1WW"."""
    system = _system()
    if system == "mac":
        return _name(_sysctl("hw.model"))
    if system == "windows":
        found = [_registry(_BIOS, name) for name in ("SystemFamily", "SystemProductName")]
    else:
        # Lenovo keeps the name people know in the version, other makers in the product's name.
        found = [_read(f"sys/class/dmi/id/{name}") for name in ("product_family", "product_version", "product_name")]
        found.append(_read("proc/device-tree/model").rstrip("\0"))
    names = list(dict.fromkeys(name for name in map(_name, found) if name and not re.fullmatch(r"[\d.]+", name)))
    return ", ".join(names[:2]) or None


def processor() -> str | None:
    system = _system()
    if system == "mac":
        return _name(_sysctl("machdep.cpu.brand_string"))
    if system == "windows":
        return _name(desktop_platform.windows_chip() or "")
    found = re.search(r"(?m)^model name\s*:\s*(.+)$", _read("proc/cpuinfo"))
    return _name(found[1] if found else desktop_platform.linux_chip() or "")


def _listed(text: str) -> set[int]:
    """The processors a Linux list names: "0-3,8"."""
    out: set[int] = set()
    for part in filter(None, text.split(",")):
        first, _, last = part.partition("-")
        if first.isdigit() and (not last or last.isdigit()):
            out.update(range(int(first), int(last or first) + 1))
    return out


def _linux_cores() -> dict:
    """Cores counted once however many threads each runs. Which are fast: Intel's own two lists, else ARM's capacities."""
    folder = ROOT / "sys/devices/system/cpu"
    core_of: dict[int, tuple] = {}
    for one in folder.glob("cpu[0-9]*"):
        number = _number(one.name[3:])
        at = f"sys/devices/system/cpu/{one.name}/topology"
        place = (_read(f"{at}/physical_package_id"), _read(f"{at}/core_id"))
        if number is not None and place[1]:
            core_of[number] = place
    total = len(set(core_of.values())) or None
    low = _listed(_read("sys/devices/cpu_atom/cpus")) | _listed(_read("sys/devices/cpu_lowpower/cpus"))
    if not low:
        room = {number: _number(_read(f"sys/devices/system/cpu/cpu{number}/cpu_capacity")) for number in core_of}
        most = max((size for size in room.values() if size), default=0)
        low = {number for number, size in room.items() if size and size < most}
    slow = len({core_of[number] for number in low if number in core_of})
    return {"cores": total, "fastCores": total - slow if total and slow else None, "lowPowerCores": slow or None}


def _windows_cores() -> dict:
    """GetLogicalProcessorInformationEx(RelationProcessorCore): one record a core, with its efficiency class (more is faster)."""
    ask, size = ctypes.windll.kernel32.GetLogicalProcessorInformationEx, ctypes.c_ulong(0)
    ask(0, None, ctypes.byref(size))
    rows = ctypes.create_string_buffer(size.value)
    if not size.value or not ask(0, rows, ctypes.byref(size)):
        return {}
    return core_records(rows.raw[:size.value])


def core_records(raw: bytes) -> dict:
    """The classes in Windows' records: relationship (4 bytes), length (4), flags (1), efficiency class (1), …"""
    classes, at = [], 0
    while at + 10 <= len(raw):
        length = int.from_bytes(raw[at + 4:at + 8], "little")
        if length < 10:
            break
        classes.append(raw[at + 9])
        at += length
    fast = sum(kind == max(classes) for kind in classes) if classes else 0
    slow = len(classes) - fast
    return {"cores": len(classes) or None, "fastCores": fast if slow else None, "lowPowerCores": slow or None}


def cores() -> dict:
    system = _system()
    if system == "mac":
        fast, slow = _number(_sysctl("hw.perflevel0.physicalcpu")), _number(_sysctl("hw.perflevel1.physicalcpu"))
        return {"cores": _number(_sysctl("hw.physicalcpu")), "fastCores": fast, "lowPowerCores": slow}
    return _windows_cores() if system == "windows" else _linux_cores()


def instructions() -> list[str] | None:
    system = _system()
    if system == "mac":
        if desktop_platform.machine_arch() == "arm64":
            return ["neon", *(name for name, key in _MAC_INSTRUCTIONS.items() if _sysctl(f"hw.optional.arm.{key}") == "1")]
        flags = f"{_sysctl('machdep.cpu.features')} {_sysctl('machdep.cpu.leaf7_features')}".lower().replace("avx1.0", "avx").replace("sse4.2", "sse4_2")
    elif system == "windows":
        present = ctypes.windll.kernel32.IsProcessorFeaturePresent
        return [name for name, number in _WINDOWS_INSTRUCTIONS.items() if present(number)]
    else:
        found = re.search(r"(?m)^(?:flags|Features)\s*:\s*(.+)$", _read("proc/cpuinfo"))
        flags = found[1] if found else ""
    has = set(flags.split())
    return [name for name, word in INSTRUCTIONS.items() if word in has] if has else None


def memory() -> dict:
    from fire_engine.machine_readings import machine
    seen = machine()
    total, used = seen["totalBytes"], seen["usedBytes"]
    return {"memoryGb": round(total / 1024**3, 1) if total else None,
            "memoryFreeGb": round((total - used) / 1024**3, 1) if total and used is not None else None}


def graphics() -> list[str] | None:
    system = _system()
    if system == "mac":
        try:
            shown = json.loads(_run("/usr/sbin/system_profiler", "SPDisplaysDataType", "-json", "-detailLevel", "mini"))["SPDisplaysDataType"]
        except (ValueError, KeyError, TypeError):
            return None
        names = [row.get("sppci_model") for row in shown if isinstance(row, dict)]
    elif system == "windows":
        names = [_registry(f"{_DISPLAYS}\\{number:04d}", "DriverDesc") for number in range(8)]
    else:
        names = re.findall(r"(?m)^\S+ (?:VGA compatible controller|3D controller|Display controller): (.+?)(?: \(rev \w+\))?$", _run("lspci"))
        names = [name.replace("[AMD/ATI]", "AMD").replace(" / ", " or ") for name in names]
        if not names:  # no lspci: the chip's own two numbers
            cards = sorted((ROOT / "sys/class/drm").glob("card[0-9]"))
            at = [f"sys/class/drm/{card.name}/device" for card in cards]
            makers = {"0x8086": "Intel", "0x10de": "NVIDIA", "0x1002": "AMD"}
            names = [f"{makers.get(_read(f'{one}/vendor'), _read(f'{one}/vendor'))} {_read(f'{one}/device')}" for one in at]
    return list(dict.fromkeys(name for name in map(_name, map(str, filter(None, names))) if name))[:4] or None


def system() -> dict:
    which = _system()
    if which == "mac":
        return {"system": "macOS", "systemVersion": platform.mac_ver()[0]}
    if which == "windows":
        return {"system": f"Windows {platform.release()}", "systemVersion": platform.version()}
    said = dict(re.findall(r'(?m)^(NAME|VERSION_ID)="?([^"\n]*)"?$', _read("etc/os-release")))
    kernel = re.match(r"\d+(?:\.\d+)*(?:-\d+)?", platform.release())
    return {"system": _name(said.get("NAME", "")) or "Linux", "systemVersion": said.get("VERSION_ID"),
            "kernel": kernel[0] if kernel else None}


def desktop(env=os.environ) -> dict:
    """Linux: whose desktop, and which window system draws it. The Mac and Windows have one of each."""
    if _system() != "linux":
        return {}
    kind = env.get("XDG_SESSION_TYPE", "").lower()
    if kind not in ("wayland", "x11"):
        kind = "wayland" if env.get("WAYLAND_DISPLAY") else "x11" if env.get("DISPLAY") else None
    return {"desktop": env.get("XDG_CURRENT_DESKTOP") or None, "windowSystem": kind}


def computer() -> dict:
    """Every fact, by name. One that can't be read is None and never costs the others."""
    out: dict = {"architecture": platform.machine().lower() or None, "threads": os.cpu_count(), "busyPercent": busy()}
    for names, read in ((("maker",), maker), (("model",), model), (("processor",), processor),
                        (("cores", "fastCores", "lowPowerCores"), cores), (("instructions",), instructions),
                        (("memoryGb", "memoryFreeGb"), memory), (("graphics",), graphics), (("system", "systemVersion"), system),
                        ((), desktop)):
        try:
            found = read()
        except Exception:  # noqa: BLE001 - one source of the system's that fails leaves its own facts unknown
            found = None
        out.update(dict.fromkeys(names) | (found if isinstance(found, dict) else dict.fromkeys(names, found)))
    return out


# ── how busy the processor is ───────────────────────────────────────────────────────

def _mac_time() -> tuple[int, int] | None:
    """host_statistics(HOST_CPU_LOAD_INFO): ticks in user, system, idle and nice."""
    lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
    lib.mach_host_self.restype = ctypes.c_uint
    lib.host_statistics.argtypes = [ctypes.c_uint, ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p]
    ticks, count = (ctypes.c_uint * 4)(), ctypes.c_uint(4)
    if lib.host_statistics(lib.mach_host_self(), 3, ticks, ctypes.byref(count)) != 0:
        return None
    user, kernel, idle, nice = ticks
    return user + kernel + nice, user + kernel + nice + idle


def _windows_time() -> tuple[int, int] | None:
    """GetSystemTimes: idle, kernel (idle is in it) and user."""
    idle, kernel, user = ctypes.c_ulonglong(), ctypes.c_ulonglong(), ctypes.c_ulonglong()
    if not ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)):
        return None
    total = kernel.value + user.value
    return total - idle.value, total


def _linux_time() -> tuple[int, int] | None:
    with open(ROOT / "proc/stat", encoding="ascii", errors="replace") as handle:
        ticks = [int(word) for word in handle.readline().split()[1:9]]
    return sum(ticks) - ticks[3] - ticks[4], sum(ticks)  # all but idle and waiting for a disk


def busy() -> int | None:
    """How busy the whole processor is at the moment somebody asks, in percent: its counters twice, a quarter second apart."""
    try:
        read = {"mac": _mac_time, "windows": _windows_time, "linux": _linux_time}[_system()]
        before = read()
        time.sleep(0.25)
        after = read()
        worked, all_of_it = after[0] - before[0], after[1] - before[1]
        return max(0, min(100, round(100 * worked / all_of_it))) if all_of_it > 0 else None
    except Exception:  # noqa: BLE001 - unread is unknown
        return None
