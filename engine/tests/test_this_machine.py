"""The one reading of this machine's processors (fire_engine/this_machine.py), on a made-up machine of every kind."""
import ctypes
import os
from types import SimpleNamespace

import pytest

from fire_engine import this_machine
import made_up_machines as made

# maker, cores, fast ones, processors that can work for this program, cores to use, fast cores to use, the library's level
SAID = {
    "intel, two cores": ("intel", 2, 2, 4, 2, 2, "avx2"),
    "intel, mixed, linux": ("intel", 12, 4, 16, 12, 4, "avx2"),
    "intel, three kinds, linux": ("intel", 16, 6, 22, 16, 6, "avx2"),
    "intel, mixed, windows": ("intel", 8, 4, 8, 8, 4, "avx2"),
    "intel, old": ("intel", 2, 2, 2, 2, 2, "baseline"),
    "amd": ("amd", 8, 8, 16, 8, 8, "avx2"),
    "amd, compact cores": ("amd", 6, 2, 12, 6, 2, "avx2"),
    "intel, two fast, windows": ("intel", 10, 2, 12, 10, 2, "avx2"),
    "intel, two fast and four, linux": ("intel", 6, 2, 8, 6, 2, "avx2"),
    "intel, two fast, three kinds": ("intel", 12, 2, 14, 12, 2, "avx2"),
    "amd, two cores, windows": ("amd", 2, 2, 4, 2, 2, "avx2"),
    "amd, more than 64": ("amd", 96, 96, 192, 96, 96, "avx2"),
    "apple": ("apple", 8, 4, 8, 8, 4, "baseline"),
    "apple, m5": ("apple", 18, 18, 18, 18, 18, "baseline"),
    "apple, intel": ("intel", 6, 6, 6, 6, 6, "avx2"),
    "qualcomm, translated": ("qualcomm", 12, 12, 12, 12, 12, "avx2"),
    "qualcomm, no dotprod": ("qualcomm", 8, 4, 8, 8, 4, "baseline"),
    "qualcomm, two kinds": ("qualcomm", 8, 4, 8, 8, 4, "avx2"),
    "arm, linux": ("arm", 4, 4, 4, 4, 4, "dotprod"),
    "arm, mixed": ("arm", 8, 4, 8, 8, 4, "dotprod"),
    "container, some processors": ("intel", 16, 16, 4, 2, 2, "avx2"),
    "container, a share of time": ("intel", 16, 16, 2, 2, 2, "avx2"),
    "container, the older way": ("intel", 16, 16, 1, 1, 1, "avx2"),
    "windows, some processors": ("intel", 12, 4, 4, 4, 4, "avx2"),
    "windows, a job's limit": ("amd", 8, 8, 4, 4, 4, "avx2"),
}


@pytest.mark.parametrize("name", made.KINDS)
def test_every_kind_of_machine(monkeypatch, tmp_path, name):
    machine = made.lay(monkeypatch, tmp_path, name)
    assert (machine.maker, len(machine.cores), sum(core.fast for core in machine.cores), machine.usable_processors, machine.cores_to_use(),
            machine.cores_to_use(fast_only=True), machine.level) == SAID[name]
    assert machine.translated is made.KINDS[name].get("translated", False)
    assert machine.architecture == ("arm64" if name.startswith("arm") or name in ("apple", "apple, m5") else "x64")


def test_a_machine_that_tells_nothing(monkeypatch, tmp_path):
    monkeypatch.setattr(this_machine, "ROOT", tmp_path)
    monkeypatch.setattr(this_machine, "_run", lambda *argv: "")
    monkeypatch.setattr(this_machine.desktop_platform, "linux_chip", lambda: None)
    monkeypatch.setattr(this_machine.desktop_platform, "windows_chip", lambda: None)

    def fails():
        raise OSError("no such call")
    monkeypatch.setattr(this_machine, "_windows", fails)
    monkeypatch.setattr(this_machine, "_allowed", fails)
    monkeypatch.setattr(this_machine, "_processors", lambda: 6)
    for system in ("mac", "windows", "linux"):
        monkeypatch.setattr(this_machine, "_system", lambda system=system: system)
        machine = this_machine.read()
        assert (machine.cores, machine.maker, machine.chip, machine.allowed, machine.share, machine.level) == ((), None, None, None, None, "baseline"), system
        assert (machine.usable_processors, machine.cores_to_use(), machine.mixed) == (6, None, False), system


@pytest.mark.parametrize("rate, share", [
    (None, None), ((0, 5000), None), ((0x1 | 0x4, 5000), 4.0), ((0x1 | 0x2, 5), None),  # none, off, half the machine, a weight
    ((0x1, 5000), None),  # it may take more while the others rest
    ((0x1 | 0x10, 7500 << 16 | 1000), 6.0)])  # from a lowest to a highest
def test_a_windows_jobs_limit(rate, share):
    assert this_machine.job_share(rate, 8) == share


@pytest.mark.parametrize("mine, whole, allowed", [(0b1100, 0b1111, (2, 3)), (0b1111, 0b1111, None), (0, 0, None)])
def test_windows_mask_of_this_program(monkeypatch, mine, whole, allowed):
    def ask(_process, one, other):
        ctypes.cast(one, ctypes.POINTER(ctypes.c_size_t))[0], ctypes.cast(other, ctypes.POINTER(ctypes.c_size_t))[0] = mine, whole
        return 1
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(kernel32=SimpleNamespace(GetProcessAffinityMask=ask)), raising=False)
    assert this_machine._Windows().allowed() == allowed


def test_this_very_machine():
    machine = this_machine.read()
    assert 1 <= machine.cores_to_use() <= len(machine.cores) <= machine.processors == os.cpu_count()
    assert machine.chip and machine.instructions
    assert this_machine.this() is this_machine.this()
