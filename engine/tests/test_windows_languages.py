"""Windows' preferred languages (fire_engine/desktop_platform.windows_languages): Windows' own ordered language tags
(GetUserPreferredUILanguages, MUI_LANGUAGE_NAME), else the regional format's (GetUserDefaultLocaleName), never Python's
reading of the C runtime's locale name ("Portuguese_Portugal.1252" is no tag). Runs on any machine: kernel32 is a stand-in
that answers as Windows does, and nothing on this machine is asked."""

from __future__ import annotations

import ctypes
import locale
import sys
from types import SimpleNamespace

import pytest

from fire_engine import desktop_platform as desktop
from fire_engine import first_run as fr

MUI_LANGUAGE_NAME = 0x8
REAL_PLATFORM = sys.platform


class Kernel32:
    """GetUserPreferredUILanguages and GetUserDefaultLocaleName as Windows answers them: a NULL buffer asks the size
    (characters, both nulls counted), then the ordered list, null-delimited and ending with two nulls."""

    def __init__(self, ui=(), locale_name="", ui_fails=False, locale_fails=False):
        self.ui, self.locale_name = list(ui), locale_name
        self.ui_fails, self.locale_fails = ui_fails, locale_fails
        self.calls = []

    def GetUserPreferredUILanguages(self, flags, count, buffer, size):
        self.calls.append(("GetUserPreferredUILanguages", flags, buffer is None))
        if self.ui_fails:
            return 0
        text = "".join(tag + "\0" for tag in self.ui) + "\0"
        count._obj.value = len(self.ui)
        if buffer is None:
            size._obj.value = len(text)
            return 1
        if size._obj.value < len(text):
            return 0  # ERROR_INSUFFICIENT_BUFFER
        buffer[:len(text)] = text
        size._obj.value = len(text)
        return 1

    def GetUserDefaultLocaleName(self, buffer, length):
        self.calls.append(("GetUserDefaultLocaleName", length))
        if self.locale_fails or not self.locale_name:
            return 0
        buffer.value = self.locale_name
        return len(self.locale_name) + 1


@pytest.fixture
def windows(monkeypatch):
    """This engine on Windows, with ``kernel32`` answering, Python's locale reading the C runtime's name, no override."""
    state = SimpleNamespace(kernel32=Kernel32(), windll=[])

    def windll(name, use_last_error=False):
        state.windll.append(name)
        return state.kernel32

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "WinDLL", windll, raising=False)
    monkeypatch.setattr(locale, "getlocale", lambda *a: ("Portuguese_Portugal", "1252"))
    monkeypatch.setitem(sys.modules, "psutil", SimpleNamespace(virtual_memory=lambda: SimpleNamespace(total=16 * 1024**3)))
    monkeypatch.delenv("LANGUAGE", raising=False)
    monkeypatch.delenv("FIRE_SYSTEM_LANGUAGES", raising=False)
    monkeypatch.setattr(fr, "remembered", lambda: None)
    fr.system_language_tags.cache_clear()
    yield state
    fr.system_language_tags.cache_clear()


def languages():
    return desktop.machine_settings()["languages"]


# ── the tags, in Windows' order ─────────────────────────────────────────────


def test_portugal_is_pt_pt_in_the_users_order(windows):
    windows.kernel32 = Kernel32(ui=["pt-PT", "en-US"])
    assert languages() == ["pt-PT", "en-US"]
    assert windows.windll == ["kernel32"]
    assert windows.kernel32.calls == [("GetUserPreferredUILanguages", MUI_LANGUAGE_NAME, True),
                                      ("GetUserPreferredUILanguages", MUI_LANGUAGE_NAME, False)]


def test_brazil_stays_pt_br_and_the_order_is_the_users(windows):
    windows.kernel32 = Kernel32(ui=["en-GB", "pt-BR"])
    assert languages() == ["en-GB", "pt-BR"]


def test_a_non_ascii_locale_name_never_reaches_the_tags(windows, monkeypatch):
    """Windows names Norway's locale "Norwegian Bokmål_Norway.1252"; its tag is nb-NO."""
    monkeypatch.setattr(locale, "getlocale", lambda *a: ("Norwegian Bokmål_Norway", "1252"))
    windows.kernel32 = Kernel32(ui=["nb-NO"])
    assert languages() == ["nb-NO"]
    assert fr.system_language() == "no"


def test_a_locale_python_has_no_alias_for_is_never_read_on_windows(windows, monkeypatch):
    def unknown(*a):
        raise ValueError("unknown locale: Hausa_Nigeria")

    monkeypatch.setattr(locale, "getlocale", unknown)
    windows.kernel32 = Kernel32(ui=["ha-Latn-NG", "en-US"])
    assert languages() == ["ha-Latn-NG", "en-US"]


def test_only_valid_tags_are_kept(windows):
    windows.kernel32 = Kernel32(ui=["zh-Hans-CN", "Portuguese_Portugal", "", "sr-Latn-RS"])
    assert languages() == ["zh-Hans-CN", "sr-Latn-RS"]


# ── soft failure ────────────────────────────────────────────────────────────


def test_no_display_languages_falls_back_to_the_regional_format(windows):
    windows.kernel32 = Kernel32(ui_fails=True, locale_name="pt-PT")
    assert languages() == ["pt-PT"]
    assert windows.kernel32.calls[-1] == ("GetUserDefaultLocaleName", 85)


def test_an_empty_list_falls_back_to_the_regional_format(windows):
    windows.kernel32 = Kernel32(ui=[], locale_name="pt-BR")
    assert languages() == ["pt-BR"]


def test_windows_answering_nothing_is_no_language_and_english(windows):
    windows.kernel32 = Kernel32(ui_fails=True, locale_fails=True)
    assert languages() == []
    assert fr.system_language() == "en"


def test_no_kernel32_is_no_language(windows, monkeypatch):
    def missing(name, use_last_error=False):
        raise OSError("kernel32 not found")

    monkeypatch.setattr(ctypes, "WinDLL", missing, raising=False)
    assert languages() == []


def test_a_kernel32_without_the_calls_is_no_language():
    assert desktop.windows_languages(kernel32=SimpleNamespace()) == []


def test_off_windows_there_is_no_kernel32(monkeypatch):
    monkeypatch.delattr(ctypes, "WinDLL", raising=False)
    assert desktop.windows_languages() == []


# ── overrides and the other systems ─────────────────────────────────────────


def test_language_set_by_the_user_still_comes_first(windows, monkeypatch):
    monkeypatch.setenv("LANGUAGE", "sv_SE:en")
    windows.kernel32 = Kernel32(ui=["pt-PT", "en"])
    assert languages() == ["sv-SE", "en", "pt-PT"]


def test_fire_system_languages_still_stands_in(windows, monkeypatch):
    monkeypatch.setenv("FIRE_SYSTEM_LANGUAGES", "de-DE")
    windows.kernel32 = Kernel32(ui=["pt-PT"])
    assert fr.system_language() == "de"


def test_linux_still_reads_its_locale_and_never_asks_windows(windows, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(desktop.Path, "read_text", lambda self, *a, **k: "")
    monkeypatch.setattr(locale, "getlocale", lambda *a: ("pt_PT", "UTF-8"))
    assert languages() == ["pt-PT"]
    assert windows.windll == []


def test_a_linux_locale_python_cant_name_is_no_crash(windows, monkeypatch):
    def unknown(*a):
        raise ValueError("unknown locale: xx")

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(desktop.Path, "read_text", lambda self, *a, **k: "")
    monkeypatch.setattr(locale, "getlocale", unknown)
    monkeypatch.setenv("LANGUAGE", "fr_FR")
    assert languages() == ["fr-FR"]


# ── what setup and the chooser are handed ───────────────────────────────────


@pytest.mark.parametrize("ui, group, code", [(["pt-PT", "en-US"], "PT", "pt"), (["pt-BR", "en-US"], "BR", "pt"),
                                             (["en-US", "pt-PT"], "EN", "en")])
def test_setup_and_the_chooser_start_in_the_users_language(windows, monkeypatch, ui, group, code):
    """Sensed as on Windows (the engine reads its system's languages once), then planned on this machine: the boxes'
    own Windows checks are other tests' (test_fish_windows_start.py)."""
    windows.kernel32 = Kernel32(ui=ui)
    mac = fr.sense_mac()
    assert mac["languages"] == ui and mac["memoryGb"] == 16
    assert fr.system_language() == code
    monkeypatch.setattr(sys, "platform", REAL_PLATFORM)
    # No voice set is Portugal's: the plan goes to the user's next language, and the chooser keeps theirs.
    assert fr.plan(mac, pipeline=None)["language"] == ("EN" if group == "PT" else group)
    answer = fr.chooser(mac, inventory=False)
    assert answer["need"] == [group]
    assert {row["id"] for row in answer["languages"] if row.get("mac")} == {"EN", "BR" if "pt-BR" in ui else "PT"}
