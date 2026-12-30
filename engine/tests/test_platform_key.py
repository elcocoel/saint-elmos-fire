"""The platform layer's name for this machine, the key every per-platform catalog is read with."""
import platform
import sys

import pytest

from fire_engine import desktop_platform
from fire_engine.desktop_platform import PLATFORM_KEYS, UnsupportedPlatform, platform_key


@pytest.mark.parametrize(("system", "machine", "key"), [
    ("darwin", "arm64", "mac-arm64"),
    ("win32", "AMD64", "win-x64"),
    ("win32", "ARM64", "win-arm64"),
    ("linux", "x86_64", "linux-x64"),
    ("linux", "aarch64", "linux-arm64"),
])
def test_each_built_platform_has_its_key(system, machine, key):
    assert platform_key(system, machine) == key


def test_the_keys_are_the_five_payloads():
    assert PLATFORM_KEYS == ("mac-arm64", "win-x64", "win-arm64", "linux-x64", "linux-arm64")


@pytest.mark.parametrize(("system", "machine"), [("darwin", "x86_64"), ("win32", "x86"), ("freebsd", "amd64"),
                                                 ("linux", "riscv64")])
def test_a_platform_without_a_build_raises(system, machine):
    with pytest.raises(UnsupportedPlatform):
        platform_key(system, machine)
    assert issubclass(UnsupportedPlatform, RuntimeError)  # callers that catch RuntimeError keep working


def test_this_machine_reads_itself(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(platform, "machine", lambda: "aarch64")
    assert platform_key() == "linux-arm64"


def test_target_stays_desktop_only():
    assert desktop_platform.target("win32", "AMD64") == "win-x64"
    with pytest.raises(KeyError):
        desktop_platform.target("darwin", "arm64")


# Windows on ARM runs Fire's ARM build, or its x64 build under emulation. The machine reports ARM64 to both
# (platform.machine()); what the Python running Fire was built for is what every catalog, lock and payload key must name.

def _emulated_x64_on_windows_arm(monkeypatch):
    import sysconfig
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(platform, "machine", lambda: "ARM64")
    monkeypatch.setattr(sysconfig, "get_platform", lambda: "win-amd64")


def test_windows_arm_running_the_x64_build_is_win_x64(monkeypatch):
    _emulated_x64_on_windows_arm(monkeypatch)
    assert desktop_platform.target() == "win-x64"
    assert platform_key() == "win-x64"


def test_windows_arm_data_reads_the_x64_cells(monkeypatch):
    from fire_engine import platform_data
    _emulated_x64_on_windows_arm(monkeypatch)
    assert platform_data.here() == "win-x64"


def test_windows_arm_keeps_naming_the_machine_where_the_machine_counts(monkeypatch):
    # The machine's own chip still names the machine: the diagnostics report, and native tools found on it.
    _emulated_x64_on_windows_arm(monkeypatch)
    assert desktop_platform.machine_key() == "win-arm64"
    assert desktop_platform.machine_arch() == "arm64"


def test_windows_arm_running_the_arm_build_is_win_arm64(monkeypatch):
    import sysconfig
    from fire_engine import platform_data
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(platform, "machine", lambda: "ARM64")
    monkeypatch.setattr(sysconfig, "get_platform", lambda: "win-arm64")
    assert platform_key() == desktop_platform.target() == platform_data.here() == "win-arm64"


@pytest.mark.parametrize(("system", "chip", "payload", "environments"), [
    ("win32", "win-arm64", "payload-arm64", "environments-arm64"), ("win32", "win-amd64", "payload", "environments"),
    ("linux", "linux-aarch64", "payload", "environments"), ("darwin", "macosx-11.0-arm64", "payload", "environments")])
def test_only_the_arm_build_on_windows_has_folders_of_its_own(monkeypatch, system, chip, payload, environments):
    """The x64 Fire a machine had before keeps its own beside them; what is the user's is shared."""
    import sysconfig
    monkeypatch.setattr(sys, "platform", system)
    monkeypatch.setattr(platform, "machine", lambda: "ARM64" if system == "win32" else "aarch64")
    monkeypatch.setattr(sysconfig, "get_platform", lambda: chip)
    assert desktop_platform.programs_folder("payload") == payload
    assert desktop_platform.programs_folder("environments") == environments


def test_linux_arm_keeps_its_own_key_whatever_the_interpreter_says(monkeypatch):
    import sysconfig
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(platform, "machine", lambda: "aarch64")
    monkeypatch.setattr(sysconfig, "get_platform", lambda: "linux-x86_64")
    assert platform_key() == "linux-arm64" and desktop_platform.target() == "linux-arm64"
