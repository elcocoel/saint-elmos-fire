"""Which code a program really runs, and in which library: its running threads are looked at many times, and each time the
next instructions are read from its memory and named. ``look(pids, seconds)``. It says what ran, not what a file holds.

Linux: ``perf``'s clock, as the machine's own administrator. Windows: each thread is stopped for a moment and asked where
it is; one that waits in Windows itself doesn't count. Capstone reads the instructions (capstone.txt)."""
import contextlib
import ctypes
import glob
import os
import re
import struct
import subprocess
import sysconfig
import tempfile
import time
from collections import Counter, defaultdict

WIN = os.name == "nt"
ARM = "arm64" in sysconfig.get_platform() or "aarch64" in sysconfig.get_platform()  # this Python's own, also where it is emulated
BYTES, NEXT = 72, 12
#: From the newest to the oldest: a look is named after the newest kind among the instructions that come next.
KINDS = ["amx", "avx512 vnni", "avx512", "avx vnni", "avx2 or avx", "i8mm", "dotprod", "bf16", "sve", "waits by spinning", "avx, 128 bits", "sse", "neon", "plain"]


def reader():
    import capstone
    if ARM:
        return capstone.Cs(getattr(capstone, "CS_ARCH_AARCH64", None) or capstone.CS_ARCH_ARM64, 0)
    return capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)


def kind(name, operands, raw):
    if ARM:
        if re.match(r"(us|s|u)mmla$", name):
            return "i8mm"
        if re.match(r"(us|su|s|u)dot$", name):
            return "dotprod"
        if name.startswith("bf"):
            return "bf16" if name not in ("bfi", "bfm", "bfxil", "bfc") else "plain"
        if re.search(r"\bz\d", operands):
            return "sve"
        if name in ("yield", "wfe", "isb"):
            return "waits by spinning"
        return "neon" if re.search(r"\b[vq]\d", operands) else "plain"
    if name.startswith(("tdp", "tileload", "tilestore")):
        return "amx"
    evex = raw[:1] == b"\x62"
    if name.startswith("vpdp"):
        return "avx512 vnni" if evex else "avx vnni"
    if evex or "zmm" in operands:
        return "avx512"
    if "ymm" in operands:
        return "avx2 or avx"
    if name in ("pause", "tpause", "umwait"):
        return "waits by spinning"
    if "xmm" in operands:
        return "avx, 128 bits" if name.startswith("v") else "sse"
    return "plain"


def named(read, code):
    """What the instructions at a place are: their newest kind, and the names of the ones of that kind."""
    found, at = [], 0
    for i in read.disasm(code, 0, NEXT):
        found.append((kind(i.mnemonic, i.op_str, bytes(i.bytes)), i.mnemonic))
        at = i.address + i.size
    stop = code[at:at + 4]
    if not ARM and len(found) < NEXT and len(stop) == 4 and stop[0] == 0xC4 and stop[1] & 0x1F == 2 and 0x50 <= stop[3] <= 0x53:
        found.append(("avx vnni", "vpdpbusd"))  # its form without AVX-512, which Capstone doesn't read
    if not found:
        return "not read", []
    best = min((k for k, _ in found), key=KINDS.index)
    return best, [m for k, m in found if k == best]


# ── Linux ───────────────────────────────────────────────────────────────────


def perf():
    return next((p for p in ["/usr/bin/perf", *sorted(glob.glob("/usr/lib/linux-tools*/**/perf", recursive=True))]
                 if os.path.exists(p) and not subprocess.run([p, "--version"], capture_output=True).returncode), None)


def look_linux(pids, seconds):
    tool = perf()
    if tool is None:
        raise RuntimeError("perf isn't here")
    with tempfile.TemporaryDirectory() as folder:
        kept = f"{folder}/perf.data"
        got = subprocess.run(["sudo", "-n", tool, "record", "-q", "-e", "cpu-clock", "-F", "499", "-o", kept, "-p", ",".join(map(str, pids)), "--", "sleep", str(seconds)],
                             capture_output=True, text=True, timeout=seconds + 60)
        text = subprocess.run(["sudo", "-n", tool, "script", "-i", kept, "-F", "pid,ip"], capture_output=True, text=True, timeout=300).stdout
        subprocess.run(["sudo", "-n", "rm", "-f", kept])
    places = [(int(p), int(ip, 16)) for p, ip in re.findall(r"^\s*(\d+)\s+([0-9a-f]+)\s*$", text, re.M)]
    if not places:
        raise RuntimeError(f"perf saw nothing: {got.stderr[-200:]}")
    maps = {}
    for pid in {p for p, _ in places}:
        maps[pid] = rows = []
        with contextlib.suppress(OSError), open(f"/proc/{pid}/maps") as file:
            for line in file:
                where, rights, offset, _, _, *path = line.split(None, 5)
                if "x" in rights:
                    low, high = (int(v, 16) for v in where.split("-"))
                    rows.append((low, high, int(offset, 16), path[0].strip() if path else ""))

    def module(pid, ip):
        return next(((os.path.basename(p) or "made while it runs", p, ip - low + offset) for low, high, offset, p in maps[pid] if low <= ip < high),
                    ("the system", "", 0) if ip >> 47 else ("gone", "", 0))

    def code(pid, ip, path, offset):
        with contextlib.suppress(OSError), open(f"/proc/{pid}/mem", "rb", 0) as memory:
            memory.seek(ip)
            return memory.read(BYTES)
        with contextlib.suppress(OSError), open(path, "rb") as file:
            file.seek(offset)
            return file.read(BYTES)
        return b""
    return places, module, code


# ── Windows ─────────────────────────────────────────────────────────────────


def look_windows(pids, seconds):
    import psutil
    kernel, psapi = ctypes.WinDLL("kernel32", use_last_error=True), ctypes.WinDLL("psapi", use_last_error=True)
    handle, dword, size = ctypes.c_void_p, ctypes.c_ulong, ctypes.c_size_t
    for f in (kernel.OpenThread, kernel.OpenProcess):
        f.argtypes, f.restype = [dword, ctypes.c_int, dword], handle
    for f in (kernel.SuspendThread, kernel.ResumeThread):
        f.argtypes, f.restype = [handle], dword
    kernel.CloseHandle.argtypes = [handle]
    kernel.GetThreadContext.argtypes = [handle, ctypes.c_void_p]
    kernel.ReadProcessMemory.argtypes = [handle, ctypes.c_void_p, ctypes.c_void_p, size, ctypes.POINTER(size)]
    psapi.EnumProcessModulesEx.argtypes = [handle, ctypes.c_void_p, dword, ctypes.POINTER(dword), dword]
    psapi.GetModuleInformation.argtypes = [handle, handle, ctypes.c_void_p, dword]
    psapi.GetModuleBaseNameW.argtypes = [handle, handle, ctypes.c_wchar_p, dword]
    room = ctypes.create_string_buffer(1232 + 16)  # CONTEXT for x64, on 16 bytes
    context = ctypes.addressof(room) + (-ctypes.addressof(room) % 16)
    flags, rip = ctypes.c_ulong.from_address(context + 0x30), ctypes.c_uint64.from_address(context + 0xF8)
    processes = {pid: kernel.OpenProcess(0x0410, 0, pid) for pid in pids}
    modules = {}
    for pid, process in processes.items():
        found, needed = (handle * 1024)(), dword(0)
        psapi.EnumProcessModulesEx(process, found, ctypes.sizeof(found), ctypes.byref(needed), 3)
        modules[pid] = rows = []
        for module in found[:needed.value // ctypes.sizeof(handle)]:
            info, name = (ctypes.c_uint64 * 3)(), ctypes.create_unicode_buffer(260)
            if psapi.GetModuleInformation(process, module, info, ctypes.sizeof(info)):
                psapi.GetModuleBaseNameW(process, module, name, 260)
                rows.append((info[0], info[0] + (info[1] & 0xFFFFFFFF), name.value))
    threads, places, end, again = {}, [], time.monotonic() + seconds, 0.0
    try:
        while time.monotonic() < end:
            if time.monotonic() > again:
                again = time.monotonic() + 0.5
                for pid in pids:
                    with contextlib.suppress(psutil.Error):
                        for t in psutil.Process(pid).threads():
                            if t.id not in threads:
                                threads[t.id] = (pid, kernel.OpenThread(0x004A, 0, t.id))
            for tid, (pid, thread) in list(threads.items()):
                if not thread or kernel.SuspendThread(thread) == 0xFFFFFFFF:
                    if thread:
                        kernel.CloseHandle(thread)
                    threads[tid] = (pid, None)
                    continue
                flags.value = 0x100001  # where it is
                ok = kernel.GetThreadContext(thread, context)
                at = rip.value
                kernel.ResumeThread(thread)
                if ok:
                    places.append((pid, at))
            time.sleep(0.002)
    finally:
        for _, thread in threads.values():
            if thread:
                kernel.CloseHandle(thread)
    if not places:
        raise RuntimeError(f"no thread could be asked, {ctypes.get_last_error()}")

    def module(pid, ip):
        name = next((n for low, high, n in modules[pid] if low <= ip < high), "made while it runs")
        return ("the system" if name.lower() in ("ntdll.dll", "win32u.dll", "kernelbase.dll", "kernel32.dll", "wow64cpu.dll", "xtajit64.dll") else name), "", 0

    def code(pid, ip, path, offset):
        into, got = ctypes.create_string_buffer(BYTES), size(0)
        kernel.ReadProcessMemory(processes[pid], ip, into, BYTES, ctypes.byref(got))
        return into.raw[:got.value]
    return places, module, code


def look(pids, seconds=8):
    """Shares of the looks, those in the system itself left out: by library, by kind of instruction, and both; and the
    names of the instructions seen most in the libraries' newest kinds."""
    places, module, code = (look_windows if WIN else look_linux)(pids, seconds)
    read, where, kinds, both, names, seen, system = reader(), Counter(), Counter(), defaultdict(Counter), Counter(), {}, 0
    for (pid, ip), times in Counter(places).items():
        name, path, offset = module(pid, ip)
        if name == "the system":
            system += times
            continue
        if (pid, ip) not in seen:
            seen[pid, ip] = named(read, code(pid, ip, path, offset))
        what, which = seen[pid, ip]
        where[name] += times
        kinds[what] += times
        both[name][what] += times
        for one in set(which) if what not in ("plain", "not read") else ():
            names[one] += times
    total = sum(where.values()) or 1

    def share(counter, least=0.01):
        return {k: round(v / total, 3) for k, v in counter.most_common() if v / total >= least}
    return {"looks": total, "in the system": system, "libraries": share(where), "kinds": share(kinds, 0.002),
            "by library": {n: share(c) for n, c in both.items() if where[n] / total >= 0.05}, "instructions": share(names, 0.03)}
