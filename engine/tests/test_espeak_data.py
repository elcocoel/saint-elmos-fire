"""espeak finds the wheel's data wherever the box's venv lives (tools/espeak_data.py): espeak-ng keeps a data path in a
160-byte buffer, and a longer one fell back to the CI folder compiled into espeakng-loader (Kokoro's self-check failed
on a fresh, deep folder)."""

from __future__ import annotations

import ntpath
import os
import subprocess
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools import espeak_data  # noqa: E402


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    monkeypatch.delenv("ESPEAK_DATA_PATH", raising=False)


def deep(tmp_path: Path, length: int) -> str:
    """A real data folder whose path is exactly ``length`` characters."""
    tail = "/espeak-ng-data"
    pad = length - len(str(tmp_path)) - len(tail) - 1
    folder = tmp_path / ("d" * pad) / "espeak-ng-data"
    folder.mkdir(parents=True)
    (folder / "phontab").write_bytes(b"x")
    assert len(str(folder)) == length
    return str(folder)


def test_a_path_that_fits_is_left_to_the_wheel(tmp_path):
    data = deep(tmp_path, espeak_data.LIMIT)
    assert espeak_data.fit(data, str(tmp_path / "t")) == data and "ESPEAK_DATA_PATH" not in os.environ


def test_a_path_too_long_for_espeak_gets_a_short_link_to_the_same_data(tmp_path):
    data = deep(tmp_path, espeak_data.LIMIT + 1)
    short = espeak_data.fit(data, str(tmp_path / "t"))
    assert len(short) <= espeak_data.LIMIT and os.environ["ESPEAK_DATA_PATH"] == short
    assert os.readlink(short) == data and (Path(short) / "phontab").read_bytes() == b"x"
    assert espeak_data.fit(data, str(tmp_path / "t")) == short  # the same link, kept


def test_a_link_leading_elsewhere_is_made_again(tmp_path):
    data = deep(tmp_path, 200)
    short = espeak_data.short_link(data, str(tmp_path / "t"))
    os.remove(short)
    os.symlink(str(tmp_path), short)
    assert espeak_data.short_link(data, str(tmp_path / "t")) == short and os.readlink(short) == data


def test_no_espeakng_loader_no_change(monkeypatch):
    monkeypatch.setitem(sys.modules, "espeakng_loader", None)
    assert espeak_data.fit() is None and "ESPEAK_DATA_PATH" not in os.environ


# ── Windows (fit_windows): a non-ASCII profile folder made espeak-ng exit the process ───────────────────────────────

LOCAL = "C:\\Users\\{user}\\AppData\\Local\\Fire"
VERSION = "0.1.80-" + "0a1b2c3d" * 5  # longer than any real payload folder name
TAIL = "Lib\\site-packages\\espeakng_loader\\espeak-ng-data"
#: Profile folders: Latin-1, Cyrillic, Chinese, a space, a 20-letter account with a domain suffix, a 64-letter folder.
USERS = ("Jo\u00e3o", "\u0410\u043d\u043d\u0430", "\u738b\u4f1f", "Ana Lima", "Ra\u00fal-Mu\u00f1oz-Garc\u00eda.CORP",
         "\u00e9" * 64)


def windows_layout(user: str, venv: str = ".venv-kitten") -> tuple[str, str]:
    """The app's data folder for ``venv`` and the working folder every espeak process starts in (the broker, the
    voice workers' ``cwd=SERVER`` and the box self-check's ``cwd=layout.engine``)."""
    local = LOCAL.format(user=user)
    return (f"{local}\\rt\\environments\\{VERSION}\\{venv}\\{TAIL}", f"{local}\\payload\\{VERSION}\\engine")


@pytest.mark.parametrize("venv", [".venv", ".venv-kitten"])
@pytest.mark.parametrize("user", USERS)
def test_windows_any_profile_name_gets_one_short_ascii_path_from_the_engine_folder(user, venv):
    data, cwd = windows_layout(user, venv)
    path = espeak_data.windows_path(data, cwd, flavor=ntpath)
    if data.isascii() and espeak_data.fits_windows(data):
        assert path == data  # an ASCII profile keeps the wheel's own path, as before
        return
    assert path == f"..\\..\\..\\rt\\environments\\{VERSION}\\{venv}\\{TAIL}" and path.isascii()
    assert ntpath.normpath(ntpath.join(cwd, path)) == data  # the same folder, so the same phontab
    assert len(path) + len("/espeak-ng-data") + 1 <= 230  # with check_data_path's suffix and the NUL


def test_windows_buffer_edge_counts_the_suffix_and_the_nul():
    fits = "C:\\" + "a" * (230 - len("/espeak-ng-data") - 1 - 3)
    assert espeak_data.fits_windows(fits) and not espeak_data.fits_windows(fits + "a")
    assert not espeak_data.fits_windows("C:\\Users\\Jo\u00e3o")  # UTF-8 bytes the ANSI APIs read as other letters
    assert espeak_data.fits_windows("C:\\Users\\Jo\u00e3o", "utf-8")  # the system code page is UTF-8


def test_windows_a_long_ascii_path_gets_the_short_one():
    data, cwd = windows_layout("a" * 120)
    assert not espeak_data.fits_windows(data) and espeak_data.windows_path(data, cwd, flavor=ntpath).startswith("..\\")


@pytest.mark.parametrize("cwd", ["D:\\Fire\\engine", "\\\\server\\share\\engine", "C:\\Windows\\System32", None])
def test_windows_no_safe_relative_path_from_another_drive_share_or_folder(cwd):
    data, _ = windows_layout("\u0410\u043d\u043d\u0430")
    assert espeak_data.windows_path(data, cwd, flavor=ntpath) is None


def test_windows_the_utf8_code_page_keeps_the_wheel_path():
    data, cwd = windows_layout("\u738b\u4f1f")
    assert espeak_data.windows_path(data, cwd, utf8=True, flavor=ntpath) == data


def test_off_windows_nothing_changes(monkeypatch, tmp_path):
    data = deep(tmp_path, 200)
    assert espeak_data.fit_windows(data) is None and "ESPEAK_DATA_PATH" not in os.environ


def fake_phonemizer_wrapper():
    """phonemizer 3.6.0's EspeakWrapper, its data-path lookup copied (backend/espeak/wrapper.py: __init__, _load,
    set_data_path, _fetch_version_and_path, data_path). ``espeak_Initialize`` records what phonemizer would pass."""

    class EspeakWrapper:
        _ESPEAK_LIBRARY = None
        _ESPEAK_DATA_PATH = None

        def __init__(self):
            self._version = None
            self._data_path = None
            self._load(self._ESPEAK_LIBRARY, self._ESPEAK_DATA_PATH)

        def _load(self, library, data_path):
            self._library_override = library
            self._data_path_override = data_path
            self._espeak = types.SimpleNamespace(espeak_Initialize=self.data_path)  # EspeakAPI(library, data_path)

        @classmethod
        def set_data_path(cls, data_path):
            cls._ESPEAK_DATA_PATH = data_path

        def _fetch_version_and_path(self):  # espeak_Info(): the path_home espeak settled on
            self._data_path = Path(os.environ["ESPEAK_DATA_PATH"])

        @property
        def data_path(self):
            if self._data_path_override:
                data_path = Path(self._data_path_override)
                if not (data_path.is_dir() and os.access(data_path, os.R_OK)):
                    raise RuntimeError(f"{self._data_path_override} is not a readable directory")
                self._data_path = data_path.resolve()
            elif "PHONEMIZER_ESPEAK_DATA_PATH" in os.environ:
                data_path = Path(os.environ["PHONEMIZER_ESPEAK_DATA_PATH"])
                if not (data_path.is_dir() and os.access(data_path, os.R_OK)):
                    raise RuntimeError(f"PHONEMIZER_ESPEAK_DATA_PATH={data_path} is not a readable directory")
                self._data_path = data_path.resolve()
            if self._data_path is None and hasattr(self, "_espeak"):
                self._fetch_version_and_path()
            return self._data_path

    return EspeakWrapper


@pytest.fixture
def on_windows(monkeypatch, tmp_path):
    """This machine as Windows for fit_windows: a non-ASCII profile folder holding the data and the engine folder,
    the process in the engine folder, phonemizer's wrapper the copy above."""
    local = tmp_path / "Jo\u00e3o" / "Fire"
    data = local / "rt" / "environments" / "v1" / ".venv" / "Lib" / "site-packages" / "espeakng_loader"
    data = data / "espeak-ng-data"
    data.mkdir(parents=True)
    (data / "phontab").write_bytes(b"x")
    engine = local / "payload" / "v1" / "engine"
    engine.mkdir(parents=True)
    monkeypatch.chdir(engine)
    monkeypatch.delenv("PHONEMIZER_ESPEAK_DATA_PATH", raising=False)
    monkeypatch.setattr(sys, "platform", "win32")  # the platform layer answers (desktop_platform.ansi_native_paths)
    monkeypatch.setattr(espeak_data, "_utf8_code_page", lambda: False)
    wrapper = fake_phonemizer_wrapper()
    module = types.ModuleType("phonemizer.backend.espeak.wrapper")
    module.EspeakWrapper = wrapper
    for name in ("phonemizer", "phonemizer.backend", "phonemizer.backend.espeak"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    monkeypatch.setitem(sys.modules, "phonemizer.backend.espeak.wrapper", module)
    return types.SimpleNamespace(data=str(data), local=local, engine=engine, wrapper=wrapper, tmp=tmp_path)


RELATIVE = os.path.join("..", "..", "..", "rt", "environments", "v1", ".venv", "Lib", "site-packages",
                        "espeakng_loader", "espeak-ng-data")


def test_windows_espeak_gets_null_and_reads_the_relative_path(on_windows):
    w = on_windows.wrapper
    w.set_data_path(on_windows.data)  # Kitten's vendored espeak.py ran before
    assert espeak_data.fit_windows(on_windows.data) == RELATIVE
    assert os.environ["ESPEAK_DATA_PATH"] == RELATIVE and (Path(RELATIVE) / "phontab").is_file()
    assert w()._espeak.espeak_Initialize is None
    w.set_data_path(Path(on_windows.data))  # Kokoro's Tokenizer, after, as a str or a Path
    wrapper = w()
    assert wrapper._espeak.espeak_Initialize is None
    assert wrapper.data_path == Path(RELATIVE)  # once espeak is up: the path it reports, as phonemizer reads it
    os.environ.setdefault("ESPEAK_DATA_PATH", on_windows.data)  # Kitten's setdefault keeps ours
    assert os.environ["ESPEAK_DATA_PATH"] == RELATIVE


def test_windows_the_wheel_still_outranks_an_inherited_phonemizer_data_path(on_windows, monkeypatch):
    """Before: the wheel's folder set by Kokoro or Kitten won over PHONEMIZER_ESPEAK_DATA_PATH. It still does, so an
    inherited variable can't hand espeak an absolute path past the relative one."""
    other = on_windows.tmp / "other-espeak-ng-data"
    other.mkdir()
    monkeypatch.setenv("PHONEMIZER_ESPEAK_DATA_PATH", str(other))
    w = on_windows.wrapper
    espeak_data.fit_windows(on_windows.data)
    w.set_data_path(on_windows.data)
    assert w()._espeak.espeak_Initialize is None
    w.set_data_path(None)  # nobody set one: phonemizer's own order, the variable
    assert w()._espeak.espeak_Initialize == other.resolve()
    w.set_data_path(str(other))  # someone else's folder: phonemizer's own lookup
    assert w()._espeak.espeak_Initialize == other.resolve()


def test_windows_fit_is_idempotent(on_windows):
    w = on_windows.wrapper
    first = espeak_data.fit_windows(on_windows.data)
    original = w.data_path.fget.fire_original
    assert espeak_data.fit_windows(on_windows.data) == first and w.data_path.fget.fire_original is original
    w.set_data_path(on_windows.data)
    assert w()._espeak.espeak_Initialize is None


def test_windows_an_ascii_profile_changes_nothing(on_windows, tmp_path):
    data = deep(tmp_path, 150)
    assert espeak_data.fit_windows(data) == data and "ESPEAK_DATA_PATH" not in os.environ
    assert not hasattr(on_windows.wrapper.data_path.fget, "fire_original")


def test_windows_the_direct_path_needs_phontab_too(on_windows, tmp_path):
    data = deep(tmp_path, 150)
    os.remove(os.path.join(data, "phontab"))
    with pytest.raises(RuntimeError, match="no phontab"):
        espeak_data.fit_windows(data)


def test_windows_the_relative_path_needs_phontab(on_windows):
    os.remove(os.path.join(on_windows.data, "phontab"))
    with pytest.raises(RuntimeError, match="no phontab"):
        espeak_data.fit_windows(on_windows.data)
    assert "ESPEAK_DATA_PATH" not in os.environ


def test_windows_an_overlong_ascii_path_takes_the_relative_one_or_refuses(on_windows, monkeypatch, tmp_path):
    data = tmp_path / ("d" * 120) / ("d" * 120) / "espeak-ng-data"  # 240 letters even relative to its neighbours
    data.mkdir(parents=True)
    (data / "phontab").write_bytes(b"x")
    engine = data.parent / "engine"
    engine.mkdir()
    monkeypatch.chdir(engine)
    assert espeak_data.fit_windows(str(data)) == os.path.join("..", "espeak-ng-data")
    monkeypatch.delenv("ESPEAK_DATA_PATH")
    monkeypatch.chdir(on_windows.engine)  # nothing short leads there from this folder
    with pytest.raises(RuntimeError, match="no ASCII path"):
        espeak_data.fit_windows(str(data))
    assert "ESPEAK_DATA_PATH" not in os.environ


@pytest.mark.parametrize("name", ["Jo\u00e3o", "\u0410\u043d\u043d\u0430", "\u00a3"])
def test_windows_no_relative_path_is_refused_before_espeak_even_when_the_code_page_spells_it(on_windows, monkeypatch,
                                                                                             name):
    """No absolute ANSI path, not even João on cp1252: espeak would open it, but phonemizer reads espeak_Info's
    path_home back as UTF-8 (_fetch_version_and_path, at every backend's start) and those bytes aren't."""
    data = on_windows.local / name / "espeak-ng-data"
    data.mkdir(parents=True)
    (data / "phontab").write_bytes(b"x")
    monkeypatch.chdir(on_windows.tmp)  # outside the app's folders: the relative path would carry the user's name
    assert not os.path.relpath(data).isascii()
    with pytest.raises(RuntimeError, match="no ASCII path"):
        espeak_data.fit_windows(str(data))  # a Python error before anything native loads
    assert "ESPEAK_DATA_PATH" not in os.environ
    assert not hasattr(on_windows.wrapper.data_path.fget, "fire_original")


def test_windows_a_phonemizer_without_the_data_path_lookup_is_refused(on_windows, monkeypatch):
    module = types.ModuleType("phonemizer.backend.espeak.wrapper")
    module.EspeakWrapper = type("EspeakWrapper", (), {"set_data_path": classmethod(lambda cls, p: None)})
    monkeypatch.setitem(sys.modules, "phonemizer.backend.espeak.wrapper", module)
    with pytest.raises(RuntimeError, match="no data_path"):
        espeak_data.fit_windows(on_windows.data)
    assert "ESPEAK_DATA_PATH" not in os.environ


def test_kitten_worker_fits_espeak_before_kittenml(monkeypatch):
    """tools/tts_worker.py's Kitten load: espeak's path is set before kittenml (and kitten_np_g2p) is imported."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
    import tts_worker

    order = []
    monkeypatch.setitem(sys.modules, "espeak_data", types.SimpleNamespace(
        fit_windows=lambda: order.append("fit"), own_temp=lambda: order.append("temp")))
    monkeypatch.setitem(sys.modules, "kitten_np_g2p", types.SimpleNamespace(install=lambda: order.append("g2p")))

    class KittenML(types.ModuleType):
        def __getattr__(self, name):
            if name != "KittenTTS":
                raise AttributeError(name)
            order.append("kittenml")
            return lambda model: types.SimpleNamespace(sample_rate=24_000)

    monkeypatch.setitem(sys.modules, "kittenml", KittenML("kittenml"))
    assert isinstance(tts_worker.load("kitten", "/models/kitten"), tts_worker.KittenVoice)
    assert order[:2] == ["temp", "fit"] and order[-1] == "kittenml"


def test_the_workers_temporary_files_stay_in_fires_folder_and_old_ones_go(tmp_path, monkeypatch):
    import tempfile
    import time

    monkeypatch.setattr(tempfile, "tempdir", None)
    others, fire = tmp_path / "other", tmp_path / "Fire"
    home = fire / "cache" / "speech"
    for folder in (others / "tmpother", home / "tmpold", home / "tmpnew", home / "kept"):
        folder.mkdir(parents=True)
        (folder / "espeak-ng.dll").write_bytes(b"copy")
    (home / "tmplink").symlink_to(others / "tmpother")
    ago = time.time() - 2 * espeak_data.LEFT_S
    for folder in (others / "tmpother", home / "tmpold", home / "kept"):
        os.utime(folder, (ago, ago))
    monkeypatch.setenv("FIRE_DIR", str(fire))
    assert espeak_data.own_temp() == home and Path(tempfile.mkdtemp()).parent == home
    assert not (home / "tmpold").exists()
    for folder in (others / "tmpother", home / "tmpnew", home / "kept"):  # not Fire's, too new, not phonemizer's
        assert (folder / "espeak-ng.dll").is_file(), folder


def test_a_temporary_folder_that_leads_out_of_fire_is_not_used(tmp_path, monkeypatch):
    import tempfile

    monkeypatch.setattr(tempfile, "tempdir", None)
    (tmp_path / "elsewhere" / "tmpold").mkdir(parents=True)
    os.utime(tmp_path / "elsewhere" / "tmpold", (0, 0))
    (tmp_path / "Fire" / "cache").mkdir(parents=True)
    (tmp_path / "Fire" / "cache" / "speech").symlink_to(tmp_path / "elsewhere")
    assert espeak_data.own_temp(str(tmp_path / "Fire")) is None and tempfile.tempdir is None
    assert (tmp_path / "elsewhere" / "tmpold").is_dir()
    monkeypatch.delenv("FIRE_DIR", raising=False)
    assert espeak_data.own_temp() is None  # a checkout, with no data folder of its own


def test_kokoro_fits_espeak_before_kokoro_onnx(monkeypatch, tmp_path):
    """tools/desktop_speech.py's Kokoro (voice/speaker.py's model off the Mac, so speech, pvad and the box
    self-check): espeak's path is set before kokoro_onnx builds its Tokenizer."""
    from tools import desktop_speech

    order = []
    monkeypatch.setattr(espeak_data, "fit_windows", lambda: order.append("fit"))

    class Kokoro(types.ModuleType):
        def __getattr__(self, name):
            if name != "Kokoro":
                raise AttributeError(name)
            order.append("kokoro_onnx")
            return types.SimpleNamespace(from_session=lambda *made: order.append("model"))

    monkeypatch.setitem(sys.modules, "kokoro_onnx", Kokoro("kokoro_onnx"))
    monkeypatch.setitem(sys.modules, "onnxruntime", types.SimpleNamespace(InferenceSession=lambda *a, **k: None))
    monkeypatch.setattr(desktop_speech.speech_engines, "onnxruntime", lambda given: None)
    monkeypatch.setenv("FIRE_MODELS", str(tmp_path))
    desktop_speech.Kokoro()
    assert order == ["fit", "kokoro_onnx", "model"]


#: What a speaking process does, as Kokoro's Tokenizer and Kitten's espeak.py do it: the wheel's own data path to
#: phonemizer, then Portuguese through espeak-ng. "new" first runs fit_windows. No audio: phonemes only.
NATIVE_PROBE = """
import os, sys
sys.path.insert(0, sys.argv[2])  # the copied espeakng_loader, under the non-ASCII folder
if sys.argv[1] == "new":
    sys.path.insert(0, sys.argv[3])
    import espeak_data
    print("path", espeak_data.fit_windows(), flush=True)
import espeakng_loader
from phonemizer.backend.espeak.wrapper import EspeakWrapper
EspeakWrapper.set_library(espeakng_loader.get_library_path())
EspeakWrapper.set_data_path(espeakng_loader.get_data_path())
from phonemizer.backend import EspeakBackend
print("phonemes", EspeakBackend("pt").phonemize(["ol\\u00e1"])[0], flush=True)
"""


@pytest.mark.skipif(sys.platform != "win32", reason="the pinned espeak-ng.dll's ANSI file APIs: Windows only")
def test_windows_native_espeak_reads_its_data_under_a_non_ascii_folder(tmp_path):
    """On Windows, with the real espeak-ng.dll and phonemizer (``FIRE_ESPEAK_PYTHON``: a box venv's python.exe,
    for example ``.venv-kitten``; else this one): the data under a folder named with Latin and Cyrillic letters, the
    process in a sibling engine folder, as the app lays them out. OLD: espeak exits the process. NEW: phonemes."""
    import ctypes
    import shutil

    python = os.environ.get("FIRE_ESPEAK_PYTHON") or sys.executable
    find = subprocess.run([python, "-c", "import espeakng_loader, phonemizer; print(espeakng_loader.__file__)"],
                          capture_output=True, text=True, encoding="utf-8")
    if find.returncode:
        pytest.skip(f"{python} has no espeakng-loader and phonemizer")
    local = tmp_path / "João Анна" / "Fire"  # no single-byte code page has both
    site = local / "rt" / "environments" / "v1" / ".venv" / "Lib" / "site-packages"
    shutil.copytree(Path(find.stdout.strip()).parent, site / "espeakng_loader")
    engine = local / "payload" / "v1" / "engine"
    engine.mkdir(parents=True)
    env = {k: v for k, v in os.environ.items() if k not in ("ESPEAK_DATA_PATH", "PHONEMIZER_ESPEAK_DATA_PATH")}
    tools = str(Path(__file__).resolve().parents[1] / "tools")

    def run(mode, **extra):
        return subprocess.run([python, "-c", NATIVE_PROBE, mode, str(site), tools], cwd=engine, env={**env, **extra},
                              capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)

    data = str(site / "espeakng_loader" / "espeak-ng-data")
    for new in (run("new"), run("new", PHONEMIZER_ESPEAK_DATA_PATH=data)):  # an inherited variable can't bypass it
        assert new.returncode == 0, new.stderr
        path = new.stdout.split("path ", 1)[1].split("\n", 1)[0]
        assert path.isascii() and path.startswith("..") and "phonemes " in new.stdout
        assert new.stdout.split("phonemes ", 1)[1].strip()  # espeak read its data and spoke Portuguese, silently
    if ctypes.windll.kernel32.GetACP() != 65001:  # a UTF-8 system code page reads the absolute path fine
        old = run("old")
        assert old.returncode != 0 and "phonemes" not in old.stdout, (old.stdout, old.stderr)
