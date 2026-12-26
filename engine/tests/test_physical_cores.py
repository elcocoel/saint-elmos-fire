"""How many cores a machine has (fire_engine/desktop_platform.physical_cores), two threads on one core counted once: what
the listener's threads are measured by (tools/desktop_speech.hearing_threads)."""
import ctypes
import struct
import sys
from types import SimpleNamespace

import pytest

from fire_engine import desktop_platform as desktop


def test_linux_counts_a_core_with_two_threads_once(monkeypatch, tmp_path):
    monkeypatch.setattr(desktop.sys, "platform", "linux")
    for cpu, (package, core) in enumerate([(0, 0), (0, 1), (0, 0), (0, 1)]):
        folder = tmp_path / f"cpu{cpu}" / "topology"
        folder.mkdir(parents=True)
        (folder / "physical_package_id").write_text(f"{package}\n")
        (folder / "core_id").write_text(f"{core}\n")
    (tmp_path / "cpufreq").mkdir()
    assert desktop.physical_cores(tmp_path) == 2
    assert desktop.physical_cores(tmp_path / "none") is None


def test_windows_counts_the_cores_in_its_list(monkeypatch):
    # Two cores of two processors each, then a cache (2), a socket (3) and a node (1), as Windows lists them.
    rows = b"".join(struct.pack("QI20x", mask, kind) for mask, kind in [(3, 0), (12, 0), (3, 2), (15, 3), (15, 1)])

    def ask(buffer, size):
        size = ctypes.cast(size, ctypes.POINTER(ctypes.c_ulong)).contents
        if buffer is None:
            size.value = len(rows)
            return 0
        ctypes.memmove(buffer, rows, len(rows))
        return 1
    monkeypatch.setattr(desktop.sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(kernel32=SimpleNamespace(GetLogicalProcessorInformation=ask)), raising=False)
    assert desktop.physical_cores() == 2


@pytest.mark.skipif(sys.platform == "darwin", reason="the Mac listens through MLX")
def test_this_machine():
    assert 1 <= desktop.physical_cores() <= desktop.os.cpu_count()
