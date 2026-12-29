"""Which instructions an ARM64 library holds, and which ones a running ARM64 program is at.
``held(file)`` counts them in the file's code. ``look(pid, seconds)`` stops each thread for a moment, many times, and reads
the next instructions where it is (Windows' own calls, from an ARM64 Python)."""
import contextlib
import ctypes
import struct
import time
from collections import Counter

#: (kind, bits that count, their value), from ARM's manual: the vector forms and those by element.
CODES = [("i8mm", 0xBFE0FC00, 0x0E80A400), ("i8mm", 0xBFE0FC00, 0x2E80A400), ("i8mm", 0xBFE0FC00, 0x0E80AC00),
         ("i8mm", 0xBFE0FC00, 0x0E809C00), ("i8mm", 0xBFC0F400, 0x0F00F000), ("i8mm", 0xBFC0F400, 0x0F80F000),
         ("dotprod", 0xBFE0FC00, 0x0E809400), ("dotprod", 0xBFE0FC00, 0x2E809400),
         ("dotprod", 0xBFC0F400, 0x0F80E000), ("dotprod", 0xBFC0F400, 0x2F80E000)]


def kind(word):
    return next((name for name, bits, value in CODES if word & bits == value), None)


def kinds(code):
    return Counter(filter(None, (kind(word) for word, in struct.iter_unpack("<I", code[:len(code) // 4 * 4]))))


def held(path):
    data = open(path, "rb").read()
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    machine, sections, optional = struct.unpack_from("<H", data, pe + 4)[0], struct.unpack_from("<H", data, pe + 6)[0], struct.unpack_from("<H", data, pe + 20)[0]
    found = {"machine": {0xAA64: "arm64", 0x8664: "x64"}.get(machine, hex(machine)), "bytes": len(data)}
    if machine == 0xAA64:
        total = Counter()
        for i in range(sections):
            at = pe + 24 + optional + 40 * i
            size, offset, flags = struct.unpack_from("<I", data, at + 16)[0], struct.unpack_from("<I", data, at + 20)[0], struct.unpack_from("<I", data, at + 36)[0]
            if flags & 0x20:
                total += kinds(data[offset:offset + size])
        found.update(total)
    return found


class Entry(ctypes.Structure):
    _fields_ = [(n, ctypes.c_ulong) for n in ("size", "usage", "thread", "process", "base", "delta", "flags")]


def threads_of(kernel, pid):
    shot, entry, found = kernel.CreateToolhelp32Snapshot(4, 0), Entry(), []
    entry.size = ctypes.sizeof(Entry)
    more = kernel.Thread32First(shot, ctypes.byref(entry))
    while more:
        if entry.process == pid:
            found.append(entry.thread)
        more = kernel.Thread32Next(shot, ctypes.byref(entry))
    kernel.CloseHandle(shot)
    return found


def look(pid, seconds, name):
    """Shares of the looks that found a thread in the library ``name``: what kind comes within the next 12 instructions; and the places seen most."""
    kernel, psapi = ctypes.WinDLL("kernel32", use_last_error=True), ctypes.WinDLL("psapi", use_last_error=True)
    handle, dword, size = ctypes.c_void_p, ctypes.c_ulong, ctypes.c_size_t
    kernel.CreateToolhelp32Snapshot.argtypes, kernel.CreateToolhelp32Snapshot.restype = [dword, dword], handle
    for f in (kernel.Thread32First, kernel.Thread32Next):
        f.argtypes = [handle, ctypes.c_void_p]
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
    process = kernel.OpenProcess(0x0410, 0, pid)
    modules, needed, low, high = (handle * 1024)(), dword(0), 0, 0
    psapi.EnumProcessModulesEx(process, modules, ctypes.sizeof(modules), ctypes.byref(needed), 3)
    for module in modules[:needed.value // ctypes.sizeof(handle)]:
        info, base = (ctypes.c_uint64 * 3)(), ctypes.create_unicode_buffer(260)
        psapi.GetModuleBaseNameW(process, module, base, 260)
        if base.value.lower() == name.lower() and psapi.GetModuleInformation(process, module, info, ctypes.sizeof(info)):
            low, high = info[0], info[0] + (info[1] & 0xFFFFFFFF)
    room = ctypes.create_string_buffer(912 + 16)  # CONTEXT for ARM64, on 16 bytes
    context = ctypes.addressof(room) + (-ctypes.addressof(room) % 16)
    flags, pc = ctypes.c_ulong.from_address(context), ctypes.c_uint64.from_address(context + 0x108)
    ours, places, elsewhere, end = [], Counter(), 0, time.monotonic() + seconds
    with contextlib.suppress(KeyboardInterrupt):
        ours = [kernel.OpenThread(0x004A, 0, t) for t in threads_of(kernel, pid)]
        while time.monotonic() < end:
            for thread in ours:
                if not thread or kernel.SuspendThread(thread) == 0xFFFFFFFF:
                    continue
                flags.value = 0x400001  # where it is
                ok, at = kernel.GetThreadContext(thread, context), pc.value
                kernel.ResumeThread(thread)
                if ok and low <= at < high:
                    places[at] += 1
                elif ok:
                    elsewhere += 1
            time.sleep(0.002)
    shares, total = Counter(), sum(places.values()) or 1
    for at, times in places.items():
        into, got = ctypes.create_string_buffer(48), size(0)
        kernel.ReadProcessMemory(process, at, into, 48, ctypes.byref(got))
        found = kinds(into.raw[:got.value])
        shares["i8mm" if found["i8mm"] else "dotprod" if found["dotprod"] else "neither"] += times
    for thread in ours:
        if thread:
            kernel.CloseHandle(thread)
    kernel.CloseHandle(process)
    return {"looks in the library": sum(places.values()), "elsewhere, mostly waiting": elsewhere,
            "next instructions": {k: round(v / total, 3) for k, v in shares.most_common()},
            "places": [[hex(at - low), times] for at, times in places.most_common(12)]}
