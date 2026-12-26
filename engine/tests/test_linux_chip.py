"""The processor's name on Linux (fire_engine/desktop_platform.linux_chip): ARM's /proc/cpuinfo has no "model name", and
setup showed "aarch64". The words below are lscpu's own (util-linux 2.39)."""
from pathlib import Path
from types import SimpleNamespace

import pytest

from fire_engine import desktop_platform as desktop

ARM = "processor\t: 0\nCPU implementer\t: 0x41\nCPU part\t: 0xd0c\n"
INTEL = "processor\t: 0\nmodel name\t: AMD EPYC 7763 64-Core Processor\n"


def lscpu(*names, vendor="ARM"):
    return f"Architecture:  aarch64\nVendor ID:  {vendor}\n" + "".join(f"Model name:  {name}\nModel:  1\n" for name in names)


@pytest.fixture
def chip(monkeypatch):
    """What setup reads as the processor on Linux, with this /proc/cpuinfo and this answer of lscpu (None: no lscpu)."""
    def read(cpuinfo, answer):
        def run(argv, **kw):
            assert argv == ["lscpu"] and kw["env"]["LC_ALL"] == "C"  # its labels are translated otherwise
            if answer is None:
                raise FileNotFoundError("lscpu")
            return SimpleNamespace(stdout=answer)

        psutil = SimpleNamespace(virtual_memory=lambda: SimpleNamespace(total=16 * 1024**3))
        monkeypatch.setitem(desktop.sys.modules, "psutil", psutil)  # the desktop builds' own; a Mac checkout has none
        monkeypatch.setattr(desktop.sys, "platform", "linux")
        monkeypatch.setattr(desktop.platform, "processor", lambda: "aarch64")
        monkeypatch.setattr(desktop.subprocess, "run", run)
        real = Path.read_text
        monkeypatch.setattr(Path, "read_text", lambda self, *a, **kw: cpuinfo if self == Path("/proc/cpuinfo") else real(self, *a, **kw))
        return desktop.machine_settings()["chip"]
    return read


def test_arm_has_the_name_lscpu_knows(chip):
    assert chip(ARM, lscpu("Neoverse-N1")) == "Neoverse-N1"


def test_each_kind_of_core_is_named_once(chip):
    assert chip(ARM, lscpu("Cortex-A55", "Cortex-A76", "Cortex-A76")) == "Cortex-A55, Cortex-A76"


@pytest.mark.parametrize("answer", [lscpu("-", vendor="Apple"), lscpu(), None])
def test_no_name_anywhere_leaves_what_python_knows(chip, answer):
    assert chip(ARM, answer) == "aarch64"


def test_a_name_in_cpuinfo_needs_no_lscpu(chip):
    assert chip(INTEL, None) == "AMD EPYC 7763 64-Core Processor"
