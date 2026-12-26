"""The processor's name on Windows (fire_engine/desktop_platform.windows_chip): the one Windows shows, never Python's
family and stepping numbers ("AMD64 Family 25 Model 17 Stepping 1, AuthenticAMD", seen in setup on 0.2.105)."""
from contextlib import nullcontext
from types import SimpleNamespace

from fire_engine import desktop_platform as desktop


def registry(value=None):
    def open_key(hive, path):
        assert (hive, path) == ("HKLM", r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
        if value is None:
            raise FileNotFoundError(path)
        return nullcontext("key")
    return SimpleNamespace(HKEY_LOCAL_MACHINE="HKLM", OpenKey=open_key, QueryValueEx=lambda key, name: (value, 1))


def test_the_name_windows_shows():
    assert desktop.windows_chip(registry("AMD EPYC 7763 64-Core Processor                ")) == "AMD EPYC 7763 64-Core Processor"


def test_no_name_leaves_what_python_knows():
    assert desktop.windows_chip(registry()) is None
    assert desktop.windows_chip(registry("  ")) is None


def test_setup_reads_it(monkeypatch):
    psutil = SimpleNamespace(virtual_memory=lambda: SimpleNamespace(total=16 * 1024**3))
    monkeypatch.setitem(desktop.sys.modules, "psutil", psutil)  # the desktop builds' own; a Mac checkout has none
    monkeypatch.setattr(desktop.sys, "platform", "win32")
    monkeypatch.setattr(desktop, "windows_chip", lambda: "AMD Ryzen 7 7840U")
    monkeypatch.setattr(desktop, "windows_languages", lambda: ["en-US"])
    assert desktop.machine_settings()["chip"] == "AMD Ryzen 7 7840U"
