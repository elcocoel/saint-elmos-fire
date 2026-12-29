"""Which programs hold the processors, every quarter second: ``usage.py <file>``. It runs beside Fire until it is ended. A line:
the machine's own clock, then for each program that worked its number, its name and the seconds of a processor it used since the line before."""
import json
import os
import sys
import time

out = open(sys.argv[1], "w", encoding="utf-8", buffering=1)
if os.name == "nt":
    import ctypes
    from ctypes import wintypes as w
    k, ps = ctypes.WinDLL("kernel32"), ctypes.WinDLL("psapi")
    k.OpenProcess.restype, k.OpenProcess.argtypes = w.HANDLE, [w.DWORD, w.BOOL, w.DWORD]
    k.GetProcessTimes.argtypes = [w.HANDLE] + [ctypes.POINTER(ctypes.c_ulonglong)] * 4
    k.QueryFullProcessImageNameW.argtypes = [w.HANDLE, w.DWORD, w.LPWSTR, ctypes.POINTER(w.DWORD)]
    k.CloseHandle.argtypes = [w.HANDLE]
    handles = {}

    def refresh():
        pids, got = (w.DWORD * 4096)(), w.DWORD()
        ps.EnumProcesses(pids, ctypes.sizeof(pids), ctypes.byref(got))
        now = set(pids[:got.value // 4])
        for pid in now - handles.keys():
            handle = k.OpenProcess(0x1000, False, pid)
            name, size = ctypes.create_unicode_buffer(600), w.DWORD(600)
            if handle:
                k.QueryFullProcessImageNameW(handle, 0, name, ctypes.byref(size))
            handles[pid] = (handle, name.value.rsplit("\\", 1)[-1] or "?")
        for pid in handles.keys() - now:
            if handles[pid][0]:
                k.CloseHandle(handles[pid][0])
            del handles[pid]

    def used():
        a, b, c, d = (ctypes.c_ulonglong() for _ in range(4))
        for pid, (handle, name) in handles.items():
            if handle and k.GetProcessTimes(handle, *map(ctypes.byref, (a, b, c, d))):
                yield pid, name, (c.value + d.value) / 1e7
else:
    tick, names = os.sysconf("SC_CLK_TCK"), {}

    def refresh():
        pass

    def used():
        for pid in filter(str.isdigit, os.listdir("/proc")):
            try:
                with open(f"/proc/{pid}/stat") as file:
                    fields = file.read()
                fields, name = fields[fields.rindex(")") + 2:].split(), fields[fields.index("(") + 1:fields.rindex(")")]
            except (OSError, ValueError):
                continue
            yield int(pid), name, (int(fields[11]) + int(fields[12])) / tick
print(json.dumps({"at": time.perf_counter(), "wall": time.time()}), file=out)
before, turn = {}, 0
while True:
    if turn % 4 == 0:
        refresh()
    turn += 1
    now, at = {pid: (name, s) for pid, name, s in used()}, time.perf_counter()
    if before:
        print(json.dumps([round(at, 3), [[pid, name, round(s - before[pid][1], 3)] for pid, (name, s) in now.items() if pid in before and s - before[pid][1] > 0.004]]), file=out)
    before = now
    time.sleep(0.25)
