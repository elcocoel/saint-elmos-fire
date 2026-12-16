"""Numbered replies on Windows: System32's icu.dll spells the number, and without it the voice reads the digit."""
import ctypes
import ctypes.util
from types import SimpleNamespace

import pytest

from fire_engine import speech_text

I32 = ctypes.c_int32
PTR = ctypes.c_void_p
# The ICU C headers (unum.h, utypes.h): UNumberFormatStyle and UErrorCode are 32-bit enums, UChar is 16-bit.
OPEN = [I32, PTR, I32, ctypes.c_char_p, PTR, ctypes.POINTER(I32)]
FORMAT = [PTR, ctypes.c_int64, ctypes.POINTER(ctypes.c_uint16), I32, PTR, ctypes.POINTER(I32)]
U_MISSING_RESOURCE_ERROR = 2


class Fn:
    def __init__(self, body):
        self.body, self.argtypes, self.restype = body, None, "unset"

    def __call__(self, *args):
        return self.body(*args)


class FakeICU:
    """Stands in for icu.dll: records which symbols are taken and the calls they get."""

    def __init__(self, words=None, open_status=0, missing=()):
        self.words, self.open_status, self.missing = words or {}, open_status, set(missing)
        self.taken, self.calls = [], []
        self.fns = {"unum_open": Fn(self._open), "unum_formatInt64": Fn(self._format),
                    "unum_close": Fn(lambda fmt: self.calls.append(("close", fmt)))}

    def __getattr__(self, name):  # like ctypes: an export that is not there is an AttributeError
        if name not in self.fns or name in self.missing:
            raise AttributeError(f"function '{name}' not found")
        self.taken.append(name)
        return self.fns[name]

    def _open(self, style, pattern, length, locale, parse, status):
        self.calls.append(("open", style, pattern, length, locale, parse))
        status._obj.value = self.open_status
        return None if self.open_status > 0 else 0x1234

    def _format(self, fmt, value, buf, size, pos, status):
        self.calls.append(("format", fmt, value, size, pos))
        word = self.words[value].encode("utf-16-le")
        ctypes.memmove(buf, word, len(word))
        status._obj.value = 0
        return len(word) // 2


@pytest.fixture
def windows(monkeypatch):
    """The Windows branch of speech_text on any machine: os.name is "nt" and loads go through a fake CDLL."""
    loads = []

    def no_find_library(name):
        raise AssertionError("Windows must not search PATH for ICU")

    def install(lib=None, error=None):
        def cdll(name, *args, **kwargs):
            loads.append((name, args, kwargs))
            if error:
                raise error
            return lib
        monkeypatch.setattr(speech_text.ctypes, "CDLL", cdll)
        return loads

    from fire_engine import desktop_platform
    monkeypatch.setattr(desktop_platform, "os", SimpleNamespace(name="nt"))  # the layer loads ICU and answers for it
    monkeypatch.setattr(speech_text.ctypes.util, "find_library", no_find_library)
    speech_text._icu.cache_clear()
    speech_text._number.cache_clear()
    yield install
    speech_text._icu.cache_clear()
    speech_text._number.cache_clear()


def test_a_numbered_reply_uses_system32_icu_with_icus_exact_signatures(windows):
    lib = FakeICU(words={1: "one", 2: "two"})
    loads = windows(lib)

    assert speech_text.prepare("1. Open the folder.\n2. Send the report.", "en") == (
        "One: Open the folder.\nTwo: Send the report.")

    # icu.dll by name, from System32 only (LOAD_LIBRARY_SEARCH_SYSTEM32), loaded once; CDLL is cdecl (U_EXPORT2).
    assert loads == [("icu.dll", (), {"winmode": 0x800})]
    assert set(lib.taken) == {"unum_open", "unum_formatInt64", "unum_close"}
    fns = lib.fns
    assert fns["unum_open"].argtypes == OPEN and fns["unum_open"].restype is PTR
    assert fns["unum_formatInt64"].argtypes == FORMAT and fns["unum_formatInt64"].restype is I32
    assert fns["unum_close"].argtypes == [PTR] and fns["unum_close"].restype is None
    # UNUM_SPELLOUT, no pattern, the reply's language as an ASCII locale; each format closed after use.
    assert lib.calls == [
        ("open", 5, None, 0, b"en", None), ("format", 0x1234, 1, 1024, None), ("close", 0x1234),
        ("open", 5, None, 0, b"en", None), ("format", 0x1234, 2, 1024, None), ("close", 0x1234),
    ]


@pytest.mark.parametrize("error", [
    FileNotFoundError("Could not find module 'icu.dll' (or one of its dependencies)."),  # 3.12 ERROR_MOD_NOT_FOUND
    OSError("[WinError 193] %1 is not a valid Win32 application"),
])
def test_without_icu_dll_the_voice_reads_the_digit(windows, error):
    loads = windows(error=error)
    assert speech_text.prepare("1. Open the folder.\n21. Send it.", "en") == "1: Open the folder.\n21: Send it."
    assert speech_text.prepare("3. 文件", "zh") == "3: 文件"
    assert len(loads) == 1  # a failed load is remembered, not retried for every number


def test_an_icu_dll_missing_a_symbol_reads_the_digit(windows):
    lib = FakeICU(missing={"unum_formatInt64"})
    windows(lib)
    assert speech_text.prepare("2. Abra a pasta.", "pt") == "2: Abra a pasta."
    assert lib.calls == []


def test_missing_spellout_rules_read_the_digit(windows):
    lib = FakeICU(open_status=U_MISSING_RESOURCE_ERROR)
    windows(lib)
    assert speech_text.prepare("21. Läs rapporten.", "sv") == "21: Läs rapporten."
    assert lib.calls == [("open", 5, None, 0, b"sv", None)]


def test_on_the_mac_a_formatter_failure_still_raises(monkeypatch):
    lib = FakeICU(open_status=U_MISSING_RESOURCE_ERROR)
    from fire_engine import desktop_platform
    monkeypatch.setattr(desktop_platform, "os", SimpleNamespace(name="posix"))
    monkeypatch.setattr(desktop_platform.sys, "platform", "darwin")
    monkeypatch.setattr(speech_text.ctypes.util, "find_library", lambda name: f"/usr/lib/lib{name}.dylib")
    monkeypatch.setattr(speech_text.ctypes, "CDLL", lambda name, *a, **k: lib if name == "/usr/lib/libicucore.dylib" else None)
    speech_text._icu.cache_clear()
    speech_text._number.cache_clear()
    try:
        with pytest.raises(ValueError):
            speech_text.prepare("1. Open the folder.", "en")
    finally:
        speech_text._icu.cache_clear()
        speech_text._number.cache_clear()
