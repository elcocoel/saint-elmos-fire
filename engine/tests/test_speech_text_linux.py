"""Numbered replies on Linux: the distribution's libicui18n spells the number (its C names carry ICU's major version),
and without it the voice reads the digit. Before, Linux asked for the Mac's icucore and every numbered phrase raised."""
import ctypes
import ctypes.util
import sys
from types import SimpleNamespace

import pytest

from fire_engine import speech_text
from tests.test_speech_text_windows import FORMAT, I32, OPEN, PTR, FakeICU


class VersionedICU(FakeICU):
    """libicui18n.so.74 as Debian and Ubuntu build it: unum_open_74 and its siblings, no unversioned names."""

    def __init__(self, suffix="_74", **kwargs):
        super().__init__(**kwargs)
        self.fns = {name + suffix: fn for name, fn in self.fns.items()}


@pytest.fixture
def linux(monkeypatch):
    """The Linux branch on any machine: POSIX, no icucore, and loads go through a fake CDLL."""
    loads = []

    def install(lib=None, found="libicui18n.so.74", error=None):
        monkeypatch.setattr(speech_text.ctypes.util, "find_library",
                            lambda name: found if name == "icui18n" else None)

        def cdll(name, *args, **kwargs):
            loads.append(name)
            if error:
                raise error
            return lib
        monkeypatch.setattr(speech_text.ctypes, "CDLL", cdll)
        return loads

    from fire_engine import desktop_platform
    monkeypatch.setattr(desktop_platform, "os", SimpleNamespace(name="posix"))  # the layer loads ICU and answers for it
    monkeypatch.setattr(desktop_platform.sys, "platform", "linux")
    speech_text._icu.cache_clear()
    speech_text._number.cache_clear()
    yield install
    speech_text._icu.cache_clear()
    speech_text._number.cache_clear()


def test_a_numbered_reply_uses_the_distributions_versioned_icu(linux):
    lib = VersionedICU(words={1: "one", 2: "two"})
    loads = linux(lib)
    assert speech_text.prepare("1. Open the folder.\n2. Send the report.", "en") == (
        "One: Open the folder.\nTwo: Send the report.")
    assert loads == ["libicui18n.so.74"]
    assert set(lib.taken) == {"unum_open_74", "unum_formatInt64_74", "unum_close_74"}
    assert lib.fns["unum_open_74"].argtypes == OPEN and lib.fns["unum_open_74"].restype is PTR
    assert lib.fns["unum_formatInt64_74"].argtypes == FORMAT and lib.fns["unum_formatInt64_74"].restype is I32
    assert lib.calls[:3] == [("open", 5, None, 0, b"en", None), ("format", 0x1234, 1, 1024, None), ("close", 0x1234)]


def test_an_icu_built_without_renaming_is_used_too(linux):
    lib = FakeICU(words={3: "três"})
    linux(lib)
    assert speech_text.prepare("3. Abra a pasta.", "pt") == "Três: Abra a pasta."


@pytest.mark.parametrize("case", ["no library", "load fails", "missing symbol"])
def test_without_a_usable_icu_the_voice_reads_the_digit(linux, case):
    if case == "no library":
        loads = linux(found=None)
    elif case == "load fails":
        loads = linux(error=OSError("libicuuc.so.74: cannot open shared object file"))
    else:
        loads = linux(VersionedICU(missing={"unum_formatInt64_74"}))
    assert speech_text.prepare("1. Open the folder.\n21. Send it.", "en") == "1: Open the folder.\n21: Send it."
    assert speech_text.prepare("2. Abra.", "pt") == "2: Abra."
    assert len(loads) <= 1  # found once or not at all, never retried per number


@pytest.mark.skipif(sys.platform != "darwin", reason="a real ICU library through the Linux loader")
def test_the_linux_loader_spells_with_a_real_icu(monkeypatch):
    """The loader's real ctypes path (CDLL, symbol lookup, signatures, spellout) against a real ICU: the Mac's
    icucore, handed over as the library Linux would find."""
    from fire_engine import desktop_platform
    real = ctypes.util.find_library("icucore")
    monkeypatch.setattr(desktop_platform.sys, "platform", "linux")
    monkeypatch.setattr(speech_text.ctypes.util, "find_library", lambda name: real if name == "icui18n" else None)
    speech_text._icu.cache_clear()
    speech_text._number.cache_clear()
    try:
        assert speech_text.prepare("1. Open.\n2. Send.", "en") == "One: Open.\nTwo: Send."
        assert speech_text.prepare("21. Abra.", "pt") == "Vinte e um: Abra."
    finally:
        speech_text._icu.cache_clear()
        speech_text._number.cache_clear()
