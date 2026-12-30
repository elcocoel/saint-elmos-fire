"""The readings contract (fire_engine/machine_readings.py; AGENTS.md, "Platforms"): the Models pane's process table, swap
and GPU on every platform Fire builds for, each read from a fake of that system's own sources, on any machine.

Every platform answers each reading with its figures or the reason there are none, never a blank or an error, and a
reason never names another system. One process that can't be read never empties the process table (psutil's
AccessDenied on Windows, a process that ends mid-read). A model's GPU memory comes with the GPU reading, since off the Mac
RSS leaves it out. The fakes stand in for psutil, PDH (pywin32), NVML, mactop, /proc and /sys; nothing here starts a
program, reads a GPU or touches the machine, except the last test, which reads this Mac's own swap."""
from __future__ import annotations

import io
import os
import re
import subprocess
import sys
import time
from collections import namedtuple
from pathlib import Path

import pytest

from fire_engine import machine_readings as mr, platform_data
from fire_engine.desktop_platform import PLATFORM_KEYS

GB = 1024**3
MB = 1024**2
SYSTEM_OF = {"mac-arm64": "mac", "win-x64": "windows", "win-arm64": "windows", "linux-x64": "linux", "linux-arm64": "linux"}
ANOTHER_SYSTEM = {"mac": r"\bWindows\b|\bLinux\b", "windows": r"\bMac\b|\bmacOS\b|mactop|\bLinux\b",
                  "linux": r"\bMac\b|\bmacOS\b|mactop|\bWindows\b"}


# ── fakes of each system's sources ─────────────────────────────────────────────────────────────────────────────────


class FakePsutil:
    """psutil as it behaves on Windows: another user's or a protected process refuses its command line (AccessDenied),
    one ends while the table is read (NoSuchProcess). process_iter with attrs and ad_value turns a refusal into the
    ad_value and skips a process that ended, as psutil does; without attrs it hands out the processes themselves."""

    class Error(Exception):
        pass

    class AccessDenied(Error):
        pass

    class NoSuchProcess(Error):
        pass

    class ZombieProcess(NoSuchProcess):
        pass

    class Process:
        def __init__(self, owner, pid, ppid, cmdline, name, *, deny=False, gone=False):
            self._owner, self.pid, self._ppid, self._cmdline, self._name = owner, pid, ppid, cmdline, name
            self.deny, self.gone = deny, gone

        def _check(self):
            if self.gone:
                raise self._owner.NoSuchProcess(self.pid)

        def ppid(self):
            self._check()
            return self._ppid

        def name(self):
            self._check()
            return self._name

        def cmdline(self):
            self._check()
            if self.deny:
                raise self._owner.AccessDenied(self.pid)
            return list(self._cmdline)

    def __init__(self, processes, swap=(3 * GB, 16 * GB)):
        self.processes = [self.Process(self, *p[:4], **(p[4] if len(p) > 4 else {})) for p in processes]
        self.swap = swap

    def process_iter(self, attrs=None, ad_value=None):
        for proc in self.processes:
            if attrs is None:
                yield proc
                continue
            info = {}
            try:
                for attr in attrs:
                    try:
                        info[attr] = getattr(proc, attr)()
                    except (self.AccessDenied, self.ZombieProcess):
                        info[attr] = ad_value
            except self.NoSuchProcess:
                continue
            proc.info = info
            yield proc

    def swap_memory(self):
        used, total = self.swap
        return namedtuple("sswap", "total used free percent sin sout")(total, used, total - used, 100 * used / total, 0, 0)


WINDOWS_PROCESSES = [
    (4, 0, [], "System", {"deny": True}),
    (612, 4, [], "csrss.exe", {"deny": True}),  # protected: refuses its command line
    (1888, 612, [], "dwm.exe", {"deny": True}),
    (5100, 1, [r"C:\Users\someone\AppData\Local\Programs\Fire\fire.exe"], "fire.exe"),
    (4321, 5100, [r"C:\venv\python.exe", "serve.py", "--model", "llama-3-8b.gguf"], "python.exe"),
    (7777, 5100, ["notepad.exe"], "notepad.exe", {"gone": True}),  # ended while the table was read
]


class FakePdh:
    """pywin32's win32pdh: one query, English counter paths, arrays of {instance: value} per counter."""

    PDH_FMT_DOUBLE = 0x200
    PDH_FMT_NOCAP100 = 0x8000

    class error(Exception):
        pass

    def __init__(self, arrays, *, missing=()):
        self.arrays, self.missing = arrays, set(missing)
        self.open, self.made, self.collected = set(), 0, 0

    def OpenQuery(self):
        self.made += 1
        query = object()
        self.open.add(query)
        return query

    def AddEnglishCounter(self, query, path):
        assert query in self.open
        if path in self.missing:
            raise self.error(f"no such counter: {path}")
        return query, path

    def CollectQueryData(self, query):
        assert query in self.open
        self.collected += 1

    def GetFormattedCounterArray(self, counter, form):
        assert form & self.PDH_FMT_DOUBLE and counter[0] in self.open
        return dict(self.arrays.get(counter[1], {}))

    def CloseQuery(self, query):
        self.open.discard(query)


ENGINE, PROCESS_MEMORY, ADAPTER_MEMORY = (path for _key, path in mr._Pdh.COUNTERS)
LUID = "luid_0x00000000_0x0000D1B5_phys_0"
PDH_ARRAYS = {
    ENGINE: {f"pid_4321_{LUID}_eng_0_engtype_3D": 30.0, f"pid_4321_{LUID}_eng_3_engtype_Compute_0": 62.0,
             f"pid_1888_{LUID}_eng_0_engtype_3D": 8.0, f"pid_1888_{LUID}_eng_3_engtype_Compute_0": 0.0,
             "something else": 99.0},
    PROCESS_MEMORY: {f"pid_4321_{LUID}": 9 * GB, f"pid_1888_{LUID}": 300 * MB},
    ADAPTER_MEMORY: {LUID: 10 * GB},
}


class FakeNvml:
    def __init__(self, cards):
        self.cards, self.shut = cards, False

    def devices(self):
        return self.cards

    def shutdown(self):
        self.shut = True


NVML_CARDS = [{"busyPercent": 71.0, "memoryUsedBytes": 18 * GB, "memoryTotalBytes": 24 * GB, "tempC": 66.0,
               "powerW": 280.5, "processes": {4321: {"percent": 70.0, "bytes": 17 * GB}, 990: {"percent": None, "bytes": None}}}]


class FakeMactop:
    def __init__(self, lines):
        self.stdout = io.StringIO("".join(lines))
        self.terminated = False

    def poll(self):
        return 0 if self.terminated else None

    def terminate(self):
        self.terminated = True

    def wait(self, timeout=None):
        assert self.terminated
        return 0


MACTOP_LINE = ('{"soc_metrics": {"gpu_freq_mhz": 1611, "gpu_power": 34.5, "dram_bw_combined_gbs": 272.1, "gpu_temp": 78.3},'
               ' "gpu_metrics": {"active_percent": 99.0}, "thermal_state": "Nominal",'
               ' "memory": {"swap_used": 1, "swap_total": 2},'
               ' "processes": [{"pid": 700, "command": "python3.12", "gpu_ms_per_sec": 951.0}]}\n')


def proc_tree(root: Path, processes, *, swap=(2 * GB, 8 * GB), fds=None) -> Path:
    """A fake /proc: each process's stat and cmdline, meminfo, and DRM files (fds: {pid: {fd: fdinfo text}})."""
    proc = root / "proc"
    proc.mkdir(parents=True)
    for pid, ppid, cmdline, name in processes:
        entry = proc / str(pid)
        entry.mkdir()
        if cmdline is None:
            continue  # ended between the listing and the read: no files left
        (entry / "stat").write_text(f"{pid} ({name}) S {ppid} {pid} {pid} 0 -1 4194560 0 0 0 0 1 2 0 0 20 0 1 0 100 0 0")
        (entry / "cmdline").write_bytes(b"".join(word.encode() + b"\0" for word in cmdline))
    used, total = swap
    (proc / "meminfo").write_text(f"MemTotal:       65536000 kB\nMemAvailable:   32768000 kB\n"
                                  f"SwapTotal:      {total // 1024} kB\nSwapFree:       {(total - used) // 1024} kB\n")
    for pid, files in (fds or {}).items():
        write_fds(proc, pid, files)
    return proc


def write_fds(proc: Path, pid: int, files: dict[int, str]) -> None:
    (proc / str(pid) / "fd").mkdir(exist_ok=True)
    (proc / str(pid) / "fdinfo").mkdir(exist_ok=True)
    for fd, text in files.items():
        link = proc / str(pid) / "fd" / str(fd)
        if not link.is_symlink():
            link.symlink_to("/dev/dri/renderD128" if text is not None else "/dev/null")
        (proc / str(pid) / "fdinfo" / str(fd)).write_text(text or "pos: 0\nflags: 02\n")


def sys_tree(root: Path, driver: str, **files: int) -> Path:
    """A fake /sys with one card (``driver``'s) and its sysfs files (gpu_busy_percent=..., mem_info_vram_used=...)."""
    sysfs = root / "sys"
    device = sysfs / "class" / "drm" / "card0" / "device"
    device.mkdir(parents=True)
    (sysfs / "class" / "drm" / "card0-DP-1").mkdir()  # a connector, not a card
    (device / "driver").symlink_to(f"../../../bus/pci/drivers/{driver}")
    for name, value in files.items():
        (device / name).write_text(f"{value}\n")
    return sysfs


LINUX_PROCESSES = [
    (1, 0, ["/sbin/init"], "systemd"),
    (2100, 1, ["/usr/bin/gnome-shell"], "gnome-shell"),
    (5100, 2100, ["/opt/fire/rt/.venv/bin/python", "-m", "fire_engine"], "python3"),
    (4321, 5100, ["/home/someone/venv/bin/python", "serve.py", "--model", "llama-3-8b.gguf"], "python3"),
    (6000, 2100, [], "zombie"),
    (7777, 2100, None, "gone"),
]

DRM = "drm-driver:\tamdgpu\ndrm-pdev:\t0000:03:00.0\ndrm-client-id:\t{client}\ndrm-engine-gfx:\t{gfx} ns\n" \
      "drm-engine-compute:\t{compute} ns\ndrm-memory-vram:\t{vram} KiB\ndrm-memory-gtt:\t2048 KiB\n"


def fails(*_args, **_kwargs):
    raise OSError("not on this system")


@pytest.fixture
def system(monkeypatch, tmp_path):
    """Make this machine look like one platform's system, sources and all; ``gpu=False`` takes its GPU away (a VM, a
    Mac without mactop, a Windows without GPU counters), ``broken=True`` makes its swap source fail."""

    def be(platform: str, *, gpu: bool = True, broken: bool = False):
        name = SYSTEM_OF[platform]
        monkeypatch.setattr(mr, "_system", lambda: name)
        monkeypatch.setattr(mr, "_psutil", lambda: None)
        monkeypatch.setattr(mr, "_win32pdh", lambda: None)
        monkeypatch.setattr(mr, "_nvml_library", lambda: None)
        monkeypatch.setattr(mr, "_mactop_binary", lambda: None)
        monkeypatch.setattr(mr, "PROC", tmp_path / "no-proc")
        monkeypatch.setattr(mr, "SYS", tmp_path / "no-sys")
        monkeypatch.setattr(mr, "_ps_output", fails)
        monkeypatch.setattr(mr, "_mac_swap", fails)
        if name == "mac":
            monkeypatch.setattr(mr, "_ps_output", lambda: "    1     0 /sbin/launchd\n  700     1 /venv/bin/python bench.py "
                                                         "mlx-community/model\n  701   700 \n")
            if not broken:
                monkeypatch.setattr(mr, "_mac_swap", lambda: (15 * GB, 16 * GB))
            if gpu:
                monkeypatch.setattr(mr, "_mactop_binary", lambda: "/fake/mactop")
                monkeypatch.setattr(mr._Mactop, "popen", staticmethod(lambda args, **kw: FakeMactop([MACTOP_LINE])))
        elif name == "windows":
            fake = FakePsutil(WINDOWS_PROCESSES)
            if broken:
                fake.swap_memory = fails
            monkeypatch.setattr(mr, "_psutil", lambda: fake)
            if gpu:
                monkeypatch.setattr(mr, "_win32pdh", lambda: FakePdh(PDH_ARRAYS))
        else:
            proc = proc_tree(tmp_path, LINUX_PROCESSES,
                             fds={4321: {5: DRM.format(client=7, gfx=10**9, compute=0, vram=8 * 1024**2), 6: None}})
            if broken:
                (proc / "meminfo").write_text("MemTotal: 1 kB\n")
            monkeypatch.setattr(mr, "PROC", proc)
            monkeypatch.setattr(mr, "SYS", sys_tree(tmp_path, "amdgpu" if gpu else "virtio_gpu", gpu_busy_percent=37,
                                                    mem_info_vram_used=9 * GB, mem_info_vram_total=16 * GB))
        return name

    return be


def settle(reader: mr.GpuReader, done, timeout: float = 5.0) -> dict:
    """Ask as the open panel does until ``done(answer)``; the answer."""
    end = time.monotonic() + timeout
    answer = reader.want()
    while not done(answer) and time.monotonic() < end:
        time.sleep(0.01)
        answer = reader.want()
    assert done(answer), answer
    return answer


@pytest.fixture
def readers():
    made: list[mr.GpuReader] = []

    def make(*args, **kwargs) -> mr.GpuReader:
        made.append(mr.GpuReader(*args, every=kwargs.pop("every", 0.005), **kwargs))
        return made[-1]

    yield make
    for reader in made:
        reader.stop()


# ── the contract, on every platform ────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("platform", PLATFORM_KEYS)
def test_every_platform_reads_its_process_table_swap_and_gpu(platform, system, readers):
    name = system(platform)
    table = mr.process_table()
    assert table and all(isinstance(pid, int) and isinstance(row, tuple) and len(row) == 2 for pid, row in table.items())
    found = mr.swap()
    assert set(found) == {"usedBytes", "totalBytes"} and 0 <= found["usedBytes"] <= found["totalBytes"]
    reading = settle(readers(platform), lambda a: not a.get("pending"))
    assert reading["available"] is True, reading
    assert {"busyPercent", "memoryUsedBytes", "memoryTotalBytes", "processes"} <= set(reading)
    assert 0 <= reading["busyPercent"] <= 100
    for pid, held in reading["processes"].items():
        assert isinstance(pid, int) and set(held) >= {"percent", "bytes"}
    if name != "mac":  # off the Mac the model's weights on the card are in the reading, since RSS leaves them out
        assert reading["processes"][4321]["bytes"] >= 8 * GB


@pytest.mark.parametrize("platform", PLATFORM_KEYS)
def test_every_platform_without_a_gpu_reading_says_so_in_its_own_words(platform, system, readers):
    name = system(platform, gpu=False)
    answer = readers(platform).want()
    assert answer["available"] is False and answer["reason"].strip()
    plan = platform_data.cell(("gpuReading",), platform)
    assert answer["reason"] == platform_data.reason(plan["none"])
    assert not re.search(ANOTHER_SYSTEM[name], answer["reason"]), answer["reason"]
    if name != "mac":
        assert "mactop" not in answer["reason"] and "Mac" not in answer["reason"]


@pytest.mark.parametrize("platform", PLATFORM_KEYS)
def test_every_platform_whose_swap_cant_be_read_says_so(platform, system):
    system(platform, broken=True)
    assert mr.swap() == {"reason": mr.SWAP_UNREAD}


def test_every_platform_has_a_gpu_plan_with_readers_the_layer_has():
    for platform in PLATFORM_KEYS:
        names, words = mr.gpu_plan(platform)
        assert names and set(names) <= set(mr.GPU_READERS) and words.strip()
    assert mr.gpu_plan("mac-arm64")[0] == ["mactop"]
    assert mr.gpu_plan("win-x64")[0][0] == "pdh"  # Windows' own counters first: every vendor, what Task Manager shows


# ── the process table: one process never empties it ────────────────────────────────────────────────────────────────


def test_a_windows_process_that_refuses_its_command_line_never_empties_the_table(system):
    system("win-x64")
    table = mr.process_table()
    assert table[4321] == (5100, r"C:\venv\python.exe serve.py --model llama-3-8b.gguf")
    assert table[612] == (4, "csrss.exe") and table[4] == (0, "System")  # refused: listed by name
    assert 7777 not in table  # ended while the table was read
    # What the table was before: one comprehension over every process, which the first refusal emptied.
    fake = mr._psutil()
    try:
        old = {p.pid: (p.ppid(), " ".join(p.cmdline() or [p.name()])) for p in fake.process_iter()}
    except Exception:
        old = {}
    assert old == {}


def test_psutil_failing_partway_keeps_what_it_read(system, monkeypatch):
    system("win-x64")
    fake = mr._psutil()

    def breaks(attrs=None, ad_value=None):
        yield from FakePsutil.process_iter(fake, attrs, ad_value)
        raise OSError("the system's process list went away")

    monkeypatch.setattr(fake, "process_iter", breaks)
    assert 4321 in mr.process_table()


def test_the_linux_table_reads_proc_not_ps(system):
    system("linux-x64")
    table = mr.process_table()
    assert table[4321] == (5100, "/home/someone/venv/bin/python serve.py --model llama-3-8b.gguf")
    assert table[6000] == (2100, "[zombie]")  # no command line: its name, as ps shows it
    assert 7777 not in table and table[1] == (0, "/sbin/init")


def test_the_mac_table_reads_ps(system):
    system("mac-arm64")
    assert mr.process_table() == {1: (0, "/sbin/launchd"), 700: (1, "/venv/bin/python bench.py mlx-community/model"),
                                  701: (700, "")}


# ── each system's GPU reader ───────────────────────────────────────────────────────────────────────────────────────


def test_pdh_adds_up_as_task_manager_does():
    reading = mr.pdh_reading(PDH_ARRAYS[ENGINE], PDH_ARRAYS[PROCESS_MEMORY], PDH_ARRAYS[ADAPTER_MEMORY])
    assert reading["busyPercent"] == 62.0  # the busiest engine (compute), every program's use of it added
    assert reading["processes"][4321] == {"percent": 62.0, "bytes": 9 * GB}
    assert reading["processes"][1888] == {"percent": 8.0, "bytes": 300 * MB}
    assert reading["memoryUsedBytes"] == 10 * GB and reading["memoryTotalBytes"] is None
    two = {f"pid_10_{LUID}_eng_0_engtype_3D": 70.0, f"pid_11_{LUID}_eng_0_engtype_3D": 50.0}
    assert mr.pdh_reading(two, None, None)["busyPercent"] == 100.0  # one engine shared: capped, never over
    empty = mr.pdh_reading({}, {}, {})
    assert empty["busyPercent"] == 0.0 and empty["processes"] == {} and empty["memoryUsedBytes"] is None


def test_pdh_opens_with_english_counters_reopens_for_new_programs_and_closes(monkeypatch):
    fake = FakePdh(PDH_ARRAYS, missing={ADAPTER_MEMORY})
    monkeypatch.setattr(mr, "_win32pdh", lambda: fake)
    reader = mr._Pdh()
    assert reader.open() and fake.collected == 1  # the first collection; a rate needs the next one
    first = reader.sample()
    assert first["busyPercent"] == 62.0 and first["memoryUsedBytes"] is None  # no adapter counter on this build
    for _ in range(mr._Pdh.REOPEN - 1):
        reader.sample()
    assert reader.sample() is None and fake.made == 2 and len(fake.open) == 1  # a fresh query lists new programs
    reader.close()
    assert not fake.open
    monkeypatch.setattr(mr, "_win32pdh", lambda: None)
    assert not mr._Pdh().open()  # no pywin32: the next reader is tried
    bare = FakePdh({}, missing={ENGINE, PROCESS_MEMORY})
    monkeypatch.setattr(mr, "_win32pdh", lambda: bare)
    with pytest.raises(OSError):
        mr._Pdh().open()  # no GPU counters at all: the reader doesn't open, the next one is tried
    assert not bare.open


def test_nvml_adds_the_cards_up():
    two = NVML_CARDS + [{"busyPercent": 12.0, "memoryUsedBytes": 2 * GB, "memoryTotalBytes": 24 * GB, "tempC": None,
                         "powerW": 60.0, "processes": {4321: {"percent": 5.0, "bytes": GB}}}]
    reading = mr.nvml_reading(two)
    assert reading["busyPercent"] == 71.0 and reading["memoryUsedBytes"] == 20 * GB
    assert reading["memoryTotalBytes"] == 48 * GB and reading["tempC"] == 66.0 and reading["powerW"] == 340.5
    assert reading["processes"][4321] == {"percent": 70.0, "bytes": 18 * GB}
    assert reading["processes"][990] == {"percent": None, "bytes": None}  # listed, figures the driver didn't give
    assert mr.nvml_reading([]) is None


def test_nvml_comes_first_on_linux_and_is_shut_down_after(system, monkeypatch, readers):
    system("linux-x64")
    library = FakeNvml(NVML_CARDS)
    monkeypatch.setattr(mr, "_nvml_library", lambda: library)
    reader = readers("linux-x64")
    reading = settle(reader, lambda a: not a.get("pending"))
    assert reading["busyPercent"] == 71.0 and reading["memoryTotalBytes"] == 24 * GB and reading["powerW"] == 280.5
    assert reader.reader.name == "nvml"
    reader.stop()
    assert library.shut


def test_windows_without_gpu_counters_falls_back_to_nvml(system, monkeypatch, readers):
    system("win-x64", gpu=False)
    monkeypatch.setattr(mr, "_nvml_library", lambda: FakeNvml(NVML_CARDS))
    reading = settle(readers("win-x64"), lambda a: not a.get("pending"))
    assert reading["processes"][4321]["bytes"] == 17 * GB


def test_drm_client_figures():
    client = mr.drm_client(DRM.format(client=7, gfx=5 * 10**8, compute=10**8, vram=1024))
    assert client["key"] == ("0000:03:00.0", "7") and client["bytes"] == 1024 * 1024
    assert client["engines"] == {"gfx": (5 * 10**8, None, 1), "compute": (10**8, None, 1)}
    xe = mr.drm_client("drm-driver: xe\ndrm-client-id: 3\ndrm-cycles-rcs: 500\ndrm-total-cycles-rcs: 1000\n"
                       "drm-engine-capacity-vcs: 2\ndrm-cycles-vcs: 10\ndrm-total-cycles-vcs: 1000\n"
                       "drm-resident-local0: 4 MiB\ndrm-total-local0: 6 MiB\ndrm-resident-system0: 99 MiB\n")
    assert xe["engines"] == {"rcs": (500, 1000, 1), "vcs": (10, 1000, 2)} and xe["bytes"] == 4 * MB
    resident = mr.drm_client("drm-client-id: 9\ndrm-memory-vram: 8 MiB\ndrm-resident-vram: 6 MiB\n")
    assert resident["bytes"] == 6 * MB  # resident when the kernel says it, the older figure otherwise
    assert mr.drm_client("pos: 0\nflags: 02\n") is None  # not a DRM client


def test_drm_shares_between_two_looks(system, monkeypatch, tmp_path):
    system("linux-arm64")
    proc = mr.PROC
    ticks = iter(range(0, 10 * 10**9, 10**9))
    monkeypatch.setattr(mr._Drm, "clock", staticmethod(lambda: next(ticks)))
    reader = mr._Drm()
    assert reader.open()
    assert reader.sample() is None  # a share is time between two looks
    write_fds(proc, 4321, {5: DRM.format(client=7, gfx=10**9 + 4 * 10**8, compute=10**8, vram=8 * 1024**2),
                           8: DRM.format(client=7, gfx=10**9 + 4 * 10**8, compute=10**8, vram=8 * 1024**2)})
    reading = reader.sample()
    assert reading["processes"][4321] == {"percent": 40.0, "bytes": 8 * GB}  # one client behind two files: once
    assert reading["busyPercent"] == 37.0  # AMD's own figure, when the card gives it
    assert reading["memoryUsedBytes"] == 9 * GB and reading["memoryTotalBytes"] == 16 * GB
    (Path(mr.SYS) / "class/drm/card0/device/gpu_busy_percent").unlink()
    later = DRM.format(client=7, gfx=10**9 + 9 * 10**8, compute=10**8, vram=8 * 1024**2)
    write_fds(proc, 4321, {5: later, 8: later})
    assert reader.sample()["busyPercent"] == 50.0  # without it, the busiest engine


def test_a_linux_vm_has_no_gpu_reading(system, readers):
    system("linux-arm64", gpu=False)  # UTM's virtio_gpu: a card, but no figures
    assert not mr._Drm().open()
    assert readers("linux-arm64").want() == {"available": False, "reason": "No GPU reading on this machine."}


def test_mactop_on_the_mac(system, readers, monkeypatch):
    system("mac-arm64")
    started = []
    monkeypatch.setattr(mr._Mactop, "popen", staticmethod(lambda args, **kw: started.append(args) or FakeMactop([MACTOP_LINE])))
    reading = settle(readers("mac-arm64"), lambda a: not a.get("pending"))
    assert started == [["/fake/mactop", "--headless", "--count", "0", "-i", "1000"]]
    assert reading["busyPercent"] == 99.0 and reading["freqMhz"] == 1611 and reading["memoryTrafficGBs"] == 272.1
    assert reading["processes"][700] == {"percent": pytest.approx(95.1), "bytes": None, "name": "python3.12"}
    assert "swapUsedBytes" not in reading  # swap is its own reading now, on every system


# ── reading only while asked ───────────────────────────────────────────────────────────────────────────────────────


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class Probe:
    """A reader that counts what is done to it. ``steady`` is what it reads once its readings are used up, until the
    test takes it away."""
    name = "probe"

    def __init__(self, readings, opens=True, steady=None):
        self.readings, self.opens, self.closed, self.samples = list(readings), opens, 0, 0
        self.steady = steady

    def open(self):
        return self.opens

    def sample(self):
        self.samples += 1
        return self.readings.pop(0) if self.readings else self.steady

    def close(self):
        self.closed += 1


def closed(reader: mr.GpuReader, timeout: float = 5.0) -> None:
    """Wait, without asking, until the reading has ended: the probe is closed first, the figures go just after."""
    end = time.monotonic() + timeout
    while reader.reader is not None and time.monotonic() < end:
        time.sleep(0.01)


def test_the_gpu_is_read_only_while_asked(readers):
    clock = Clock()
    probe = Probe([{"busyPercent": 5.0, "processes": {}}] * 1000)
    reader = readers(readers=[lambda: probe], now=clock, linger=15.0)
    assert reader.want() == {"available": True, "pending": True}
    assert settle(reader, lambda a: not a.get("pending"))["busyPercent"] == 5.0
    clock.t += 16  # nobody asked for longer than the linger: the reader closes
    closed(reader)
    assert probe.closed == 1 and reader.reader is None and reader.latest is None


def test_a_reader_that_opens_but_never_reads_is_no_reading(readers):
    clock = Clock()
    reader = readers(readers=[lambda: Probe([])], none="No GPU reading on this machine.", now=clock, misses=3)
    answer = settle(reader, lambda a: a["available"] is False)
    assert answer == {"available": False, "reason": "No GPU reading on this machine."}
    probe = Probe([{"busyPercent": 1.0, "processes": {}}] * 1000)
    reader._readers = [lambda: probe]
    assert reader.want()["available"] is False  # not asked again before the linger
    clock.t += 16
    assert reader.want() == {"available": True, "pending": True}


def test_a_reader_that_stops_reading_closes_instead_of_showing_old_figures(readers):
    probe = Probe([], steady={"busyPercent": 7.0, "processes": {}})
    reader = readers(readers=[lambda: probe], misses=3)
    assert settle(reader, lambda a: a.get("busyPercent") == 7.0)
    probe.steady = None  # seen: from here it reads nothing
    closed(reader)
    assert probe.closed == 1 and reader.latest is None
    assert reader.want() == {"available": True, "pending": True}  # the next ask opens it again


def test_a_pdh_counter_that_fails_skips_the_sample_not_the_figure(monkeypatch):
    fake = FakePdh(PDH_ARRAYS)
    monkeypatch.setattr(mr, "_win32pdh", lambda: fake)
    reader = mr._Pdh()
    assert reader.open()
    assert reader.sample()["busyPercent"] == 62.0
    real = fake.GetFormattedCounterArray

    def flaky(counter, form):
        if counter[1] == ENGINE:
            raise fake.error("PDH_CALC_NEGATIVE_DENOMINATOR")
        return real(counter, form)

    monkeypatch.setattr(fake, "GetFormattedCounterArray", flaky)
    assert reader.sample() is None  # never "0% busy" for a counter that didn't answer
    monkeypatch.setattr(fake, "GetFormattedCounterArray",
                        lambda counter, form: (_ for _ in ()).throw(fake.error("x")) if counter[1] == ADAPTER_MEMORY
                        else real(counter, form))
    assert reader.sample()["memoryUsedBytes"] is None  # without the adapter's figure, the rest still reads
    reader.close()


def test_the_first_reader_this_machine_has_is_the_one(readers):
    absent, present = Probe([], opens=False), Probe([{"busyPercent": 3.0, "processes": {}}] * 1000)

    def broken():
        raise OSError("its library is missing a call")

    reader = readers(readers=[lambda: absent, broken, lambda: present])
    assert settle(reader, lambda a: not a.get("pending"))["busyPercent"] == 3.0
    assert reader.reader is present and absent.samples == 0


# ── this machine ───────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.skipif(sys.platform != "darwin", reason="reads this Mac's own swap")
def test_this_macs_swap_is_what_sysctl_says():
    said = subprocess.run(["sysctl", "-n", "vm.swapusage"], capture_output=True, text=True, timeout=5).stdout
    total, used = (float(re.search(rf"{key} = ([\d.]+)M", said)[1]) * MB for key in ("total", "used"))
    found = mr.swap()
    assert abs(found["totalBytes"] - total) < MB and abs(found["usedBytes"] - used) < 64 * MB
    assert os.getpid() in mr.process_table()
    assert mr.machine()["swap"]["totalBytes"] == found["totalBytes"]
