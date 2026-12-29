"""What this computer is, for a report the person chooses to send (support_facts.py): each fact from one function that reads
the system's own source on the Mac, Windows and Linux, and answers None where the system doesn't say.

``computer()`` runs only when a report or an agent asks; nothing here is read before. Each source is a module-level name a
test replaces with that system's (``_system``, ``ROOT``, ``_run``, ``_registry``, ``_user_registry``, ``_sysctl``), so every system is tested on any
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


def _registry(key: str, value: str, hive: str = "HKEY_LOCAL_MACHINE") -> str:
    """A value under HKEY_LOCAL_MACHINE."""
    try:
        import winreg
        with winreg.OpenKey(getattr(winreg, hive), key) as opened:
            return str(winreg.QueryValueEx(opened, value)[0]).strip()
    except (ImportError, OSError):
        return ""


def _user_registry(key: str, value: str) -> str:
    """A value under HKEY_CURRENT_USER."""
    return _registry(key, value, "HKEY_CURRENT_USER")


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
        name = desktop_platform.windows_chip() or ""
    else:
        found = re.search(r"(?m)^model name\s*:\s*(.+)$", _read("proc/cpuinfo"))
        name = found[1] if found else desktop_platform.linux_chip() or ""
    return _name(name.replace(" w/ ", " with "))  # AMD's own writing; a slash is never let into the report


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
        # Apple names its kinds itself ("Performance", "Efficiency", since the M5 "Super"): its word, never Fire's.
        levels = range(_number(_sysctl("hw.nperflevels")) or 0)
        kinds = [{"kind": _sysctl(f"hw.perflevel{level}.name") or None,
                  "cores": _number(_sysctl(f"hw.perflevel{level}.physicalcpu"))} for level in levels]
        return {"cores": _number(_sysctl("hw.physicalcpu")), **({"coreKinds": kinds} if kinds else {})}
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


# ── its power ───────────────────────────────────────────────────────────────────────

BATTERY, PLUGGED_IN = "battery", "plugged in"


class _PowerStatus(ctypes.Structure):
    """SYSTEM_POWER_STATUS (winbase.h)."""
    _fields_ = [("line", ctypes.c_ubyte), ("battery", ctypes.c_ubyte), ("percent", ctypes.c_ubyte), ("saver", ctypes.c_ubyte),
                ("left", ctypes.c_ulong), ("full", ctypes.c_ulong)]


def _windows_power() -> tuple[int, int] | None:
    """GetSystemPowerStatus: ACLineStatus (0 battery, 1 plugged in, 255 unknown) and SystemStatusFlag (1: battery saver on)."""
    status = _PowerStatus()
    return (status.line, status.saver) if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(status)) else None


def power() -> dict:
    """On battery or plugged in, and whether the system saves power."""
    system = _system()
    if system == "mac":
        source = re.search(r"drawing from '(AC|Battery|UPS) Power'", _run("/usr/bin/pmset", "-g", "batt"))
        # "lowpowermode 1" where a Mac has only that one, "powermode 1" (0 automatic, 2 high) where it has three.
        saves = re.search(r"(?m)^\s*(?:lowpowermode|powermode)\s+(\d)", _run("/usr/bin/pmset", "-g"))
        return {"power": (PLUGGED_IN if source[1] == "AC" else BATTERY) if source else None,
                "powerSaving": saves[1] == "1" if saves else None}
    if system == "windows":
        line, saver = _windows_power() or (255, None)
        return {"power": {0: BATTERY, 1: PLUGGED_IN}.get(line), "powerSaving": None if saver is None else saver == 1}
    # The kernel's sysfs-class-power: a mouse's battery has the scope "Device"; a computer without a battery is plugged in.
    supplies = [f"sys/class/power_supply/{one.name}" for one in sorted((ROOT / "sys/class/power_supply").glob("*"))]
    supplies = [one for one in supplies if _read(f"{one}/scope") != "Device"]
    lines = [_read(f"{one}/online") for one in supplies if _read(f"{one}/type") in ("Mains", "USB")]
    batteries = [_read(f"{one}/status") for one in supplies if _read(f"{one}/type") == "Battery"]
    source = BATTERY if "Discharging" in batteries else PLUGGED_IN if any(line not in ("", "0") for line in lines) else \
        (None if batteries else PLUGGED_IN) if (ROOT / "sys/class/power_supply").is_dir() else None
    profile = _run("powerprofilesctl", "get").strip() or _read("sys/firmware/acpi/platform_profile")
    return {"power": source, "powerSaving": True if profile in ("power-saver", "low-power") else
            False if profile in ("balanced", "performance", "balanced-performance", "cool", "quiet") else None}


# ── its microphone and speaker ───────────────────────────────────────────────────────

BUILT_IN, USB, BLUETOOTH, OTHER, NONE = "built in", "USB", "Bluetooth", "another kind", "none"
ALLOWED, REFUSED, NOT_ASKED = "allowed", "not allowed", "not asked yet"
_CONSENT = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone"
_DEVICES = r"SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio"
_ENUMERATOR = "{a45c254e-df1c-4efd-8020-67d146a850e0},24"  # PKEY_Device_EnumeratorName (functiondiscoverykeys_devpkey.h)


def _windows_device(way: str) -> str | None:
    """The id of the device Windows gives an app that names none ("{0.0.1.00000000}.{…}"), "" when there is none. ``way`` is
    "waveIn" or "waveOut": their own messages, which open nothing ("Device Roles for Legacy Windows Multimedia
    Applications", Microsoft)."""
    winmm = ctypes.windll.winmm
    if not getattr(winmm, f"{way}GetNumDevs")():
        return ""
    send = getattr(winmm, f"{way}Message")
    send.argtypes, send.restype = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p], ctypes.c_uint
    device, status, size = ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_ulong()
    # DRVM_MAPPER_PREFERRED_GET (0x2015) to WAVE_MAPPER, then DRV_QUERYFUNCTIONINSTANCEIDSIZE (0x812) and …ID (0x811).
    if send(ctypes.c_void_p(-1), 0x2015, ctypes.byref(device), ctypes.byref(status)) or device.value == 0xFFFFFFFF:
        return None
    if send(device.value, 0x812, ctypes.byref(size), None) or not 2 < size.value < 2048:
        return None
    text = ctypes.create_unicode_buffer(size.value // ctypes.sizeof(ctypes.c_wchar) + 1)
    return None if send(device.value, 0x811, text, size.value) else text.value


def _mac_kind(rows: list, way: str) -> str:
    used = [one for one in rows if one.get(f"coreaudio_default_audio_{way}_device") == "spaudio_yes"]
    return {"builtin": BUILT_IN, "usb": USB, "bluetooth": BLUETOOTH, "bluetoothle": BLUETOOTH}.get(
        str(used[0].get("coreaudio_device_transport")).removeprefix("coreaudio_device_type_"), OTHER) if used else NONE


def _windows_kind(way: str, folder: str) -> str | None:
    found = _windows_device(way)
    if not found:
        return None if found is None else NONE
    bus = _registry(f"{_DEVICES}\\{folder}\\{found.rpartition('.')[2]}\\Properties", _ENUMERATOR).upper()
    return None if not bus else BLUETOOTH if bus.startswith("BTH") else USB if bus == "USB" else \
        BUILT_IN if bus in ("HDAUDIO", "INTELAUDIO", "SOUNDWIRE", "ACPI", "PCI") else OTHER


def _linux_kind(way: str) -> str | None:
    """The sound server's name for it begins with its bus: "alsa_input.usb-…", "bluez_output.…", "alsa_output.pci-…"."""
    found = _run("pactl", f"get-default-{way}").strip()
    if not found:
        said = re.search(r'node\.name = "([^"]+)"', _run("wpctl", "inspect", f"@DEFAULT_AUDIO_{way.upper()}@"))
        found = said[1] if said else ""
    if not found:
        return None
    return NONE if found.endswith(".monitor") or found == "auto_null" else BLUETOOTH if found.startswith("bluez") else \
        USB if ".usb-" in found else OTHER if "hdmi" in found.lower() else \
        BUILT_IN if re.search(r"\.(?:pci|platform)-", found) else OTHER


def sound_devices() -> dict:
    """How the microphone and the speaker the system uses now are attached. Their names are never read into an answer:
    they can hold a person's."""
    system = _system()
    if system == "mac":
        try:
            rows = json.loads(_run("/usr/sbin/system_profiler", "SPAudioDataType", "-json"))["SPAudioDataType"]
        except (ValueError, KeyError, TypeError):
            return {"microphone": None, "speaker": None}
        rows = [one for row in rows for one in row.get("_items", [])]
        return {"microphone": _mac_kind(rows, "input"), "speaker": _mac_kind(rows, "output")}
    if system == "windows":
        return {"microphone": _windows_kind("waveIn", "Capture"), "speaker": _windows_kind("waveOut", "Render")}
    return {"microphone": _linux_kind("source"), "speaker": _linux_kind("sink")}


def microphone_allowed() -> str | None:
    """Whether the system lets the desktop app hear, for an engine that app started. Asking never makes the system ask."""
    system = _system()
    if system == "mac":  # AVCaptureDevice.authorizationStatus: the system answers for the app that started this
        status = _run("/usr/bin/osascript", "-l", "JavaScript", "-e", "ObjC.import('AVFoundation');"
                      "String($.NSClassFromString('AVCaptureDevice').authorizationStatusForMediaType('soun'))").strip()
        return {"0": NOT_ASKED, "1": REFUSED, "2": REFUSED, "3": ALLOWED}.get(status)
    if system == "windows":  # Settings, Privacy, Microphone: for this computer, this person, and their desktop apps
        said = [_registry(_CONSENT, "Value"), _user_registry(_CONSENT, "Value"), _user_registry(f"{_CONSENT}\\NonPackaged", "Value")]
        return REFUSED if "Deny" in said else ALLOWED if "Allow" in said else None
    return ALLOWED  # Linux asks nobody, and the desktop app lets its own page (apps/desktop/main.cjs)


def computer() -> dict:
    """Every fact, by name. One that can't be read is None and never costs the others."""
    out: dict = {"architecture": platform.machine().lower() or None, "threads": os.cpu_count(), "busyPercent": busy()}
    for names, read in ((("maker",), maker), (("model",), model), (("processor",), processor),
                        (("cores",), cores), (("instructions",), instructions),
                        (("memoryGb", "memoryFreeGb"), memory), (("graphics",), graphics), (("system", "systemVersion"), system),
                        ((), desktop), (("power", "powerSaving"), power)):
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
