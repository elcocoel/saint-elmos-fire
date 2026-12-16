"""espeak-ng's data, found wherever the box's venv lives (Kokoro's G2P: misaki -> phonemizer -> espeak-ng).

The cause (Kokoro's self-check failed on a fresh folder): espeakng-loader ships libespeak-ng built on CI,
with the CI runner's own data folder compiled in as the default (a path in the build machine's checkout, on no
other machine). misaki hands espeak the wheel's own data folder instead,
but espeak-ng copies a given path into a 160-byte buffer (``path_home``, N_PATH_HOME) before it checks the folder: a
path of 160 characters or more is cut short, the check fails, and espeak falls back to ``ESPEAK_DATA_PATH``, then to
the compiled-in CI folder, which exists on no machine: "Error processing file '.../phontab'" and the process exits.
In the app the path is about 134 characters plus the user name's length (``~/Library/Application Support/Fire/
rt/environments/<version>/.venv/lib/python3.12/site-packages/espeakng_loader/espeak-ng-data``), so a long user name, or a
deeper data folder, is enough.

The fix, at that cause: when the wheel's data path doesn't fit, a short link to it in the user's own temporary folder
(``$TMPDIR``, per user, 0700 on macOS) is given to espeak as ``ESPEAK_DATA_PATH``, the next place espeak looks. The link
is checked (or made again) at every load, so a cleaned temporary folder never matters. Stdlib only.

Windows (``fit_windows``): the pinned ``espeak-ng.dll``
(espeakng-loader 0.2.4, espeak-ng 1.52.0) opens its data only through ANSI APIs (``fopen``, ``_stat64i32``,
``FindFirstFileA``) and keeps the path in a 230-byte ``path_home``, while phonemizer 3.6.0 passes it as UTF-8. Under a
non-ASCII profile folder those bytes name no folder, and ``espeak_Initialize`` calls ``exit(1)``. espeak tries the given
path, then ``ESPEAK_DATA_PATH`` (its ``getenv``, in the Universal CRT that ``os.environ`` writes), then the registry.
So that variable gets the data folder relative to the working folder (``payload\\<version>\\engine`` in every process
that speaks; ASCII and about 127 bytes for any name), and phonemizer, which resolves any data path to an absolute one,
passes NULL for the wheel's own folder. An absolute path in the ANSI code page isn't offered: espeak would open it,
but phonemizer reads ``espeak_Info``'s ``path_home`` back as UTF-8 (``_fetch_version_and_path``, at every backend's
start), and those bytes aren't.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

#: espeak-ng's path buffer is 160 bytes: a data path keeps at most 159 (measured: 159 loads, 160 falls back).
LIMIT = 159

#: A copied library older than this was left by a worker that has ended, or is loaded and needs its file no more.
LEFT_S = 600

#: ``sizeof(path_home)`` in the pinned Windows ``espeak-ng.dll``: 230 (``EDX=0xE6`` at each ``snprintf`` of
#: ``"%s/espeak-ng-data"``, espeak-ng 1.52.0 ``speech.h``).
WINDOWS_PATH_HOME = 230
#: What espeak's ``check_data_path`` appends to the given path before it tries the path alone.
SUFFIX = "/espeak-ng-data"


def short_link(data: str, base: str | None = None) -> str:
    """A short path that leads to ``data``: a link named for it in the user's temporary folder, made if missing or
    leading elsewhere."""
    folder = Path(base or tempfile.gettempdir())
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    if hasattr(os, "getuid") and folder.stat().st_uid != os.getuid():
        raise PermissionError(f"{folder} isn't this user's")  # never follow a link someone else could have made
    link = folder / f"fire-espeak-{hashlib.sha256(data.encode()).hexdigest()[:12]}"
    try:
        if os.readlink(link) == data:
            return str(link)
    except OSError:
        pass
    spare = folder / f"{link.name}.{os.getpid()}"
    spare.unlink(missing_ok=True)
    os.symlink(data, spare)
    os.replace(spare, link)  # atomic: a second process making the same link at once ends with one that leads to data
    return str(link)


def fit(data: str | None = None, base: str | None = None) -> str | None:
    """Make espeak find the wheel's data, wherever the venv is. The data path espeak will read, or None when this venv
    has no espeakng-loader."""
    if data is None:
        try:
            import espeakng_loader
        except ImportError:
            return None
        data = espeakng_loader.get_data_path()
    if len(data) <= LIMIT:
        return data
    short = short_link(data, base)
    if len(short) > LIMIT:  # a temporary folder this deep: /tmp, still per user and per data folder
        short = short_link(data, f"/tmp/fire-{os.getuid()}" if hasattr(os, "getuid") else None)
    os.environ["ESPEAK_DATA_PATH"] = short
    return short


def own_temp(root: str | None = None) -> Path | None:
    """phonemizer copies the espeak library into a new temporary folder for every language, and a worker that is ended
    rather than finished leaves them all. So this process's temporary folder becomes one inside Fire's own data folder
    (``root``, else ``$FIRE_DIR``; without either nothing changes), and what earlier workers left there is removed. Only
    phonemizer's folders, only there, and none from the last minutes: another worker may be loading from it."""
    root = root or os.environ.get("FIRE_DIR")
    if not root:
        return None
    home = Path(root) / "cache" / "speech"
    try:
        home.mkdir(mode=0o700, parents=True, exist_ok=True)
        if home.resolve() != Path(root).resolve() / "cache" / "speech":
            return None  # leads out of Fire's folder
        for old in home.glob("tmp*"):
            if not old.is_symlink() and time.time() - old.stat().st_mtime > LEFT_S:
                shutil.rmtree(old, ignore_errors=True)  # Windows keeps one a running worker has loaded
    except OSError:
        if not home.is_dir():
            return None
    tempfile.tempdir = str(home)
    return home


def fits_windows(path: str, encoding: str = "ascii") -> bool:
    """Whether ``path``'s bytes in ``encoding`` (ASCII reads the same in every ANSI code page) leave room for espeak's
    ``/espeak-ng-data`` and the NUL in its 230-byte buffer, so no ``snprintf`` in ``check_data_path`` cuts it."""
    try:
        raw = path.encode(encoding)
    except UnicodeEncodeError:
        return False
    return len(raw) + len(SUFFIX) + 1 <= WINDOWS_PATH_HOME


def windows_path(data: str, cwd: str | None, utf8: bool = False, flavor=os.path) -> str | None:
    """The path to give espeak-ng on Windows for the data folder ``data`` (absolute): ``data`` itself when it fits
    (ASCII, or any text when the system code page is UTF-8), else the same folder relative to ``cwd`` (the process's
    working folder) when that is ASCII and fits, else None. ``flavor`` is ``ntpath`` on Windows."""
    if fits_windows(data, "utf-8" if utf8 else "ascii"):
        return data
    if not cwd:
        return None
    try:
        relative = flavor.relpath(data, cwd)
    except ValueError:  # another drive or share: no relative path
        return None
    return relative if fits_windows(relative) else None


def _utf8_code_page() -> bool:
    """Windows' "Use Unicode UTF-8 for worldwide language support": then the narrow APIs read UTF-8 as it is."""
    try:
        import ctypes

        return ctypes.windll.kernel32.GetACP() == 65001
    except (AttributeError, OSError):
        return False


def _route_wheel_path(data: str) -> None:
    """phonemizer 3.6.0's ``EspeakWrapper.data_path`` resolves the folder Kokoro and Kitten set (the wheel's) to an
    absolute path for ``espeak_Initialize``. For that folder it now gives None (or, once espeak is up, the folder espeak
    reports), so espeak reads ``ESPEAK_DATA_PATH``. The folder stays the override, so it still outranks an inherited
    ``PHONEMIZER_ESPEAK_DATA_PATH``, as before; any other folder goes through phonemizer's own lookup. Wrapped once."""
    import inspect

    try:
        from phonemizer.backend.espeak.wrapper import EspeakWrapper
    except ImportError:
        return
    prop = inspect.getattr_static(EspeakWrapper, "data_path", None)
    if not isinstance(prop, property) or not hasattr(EspeakWrapper, "_fetch_version_and_path"):
        raise RuntimeError("phonemizer's EspeakWrapper has no data_path to route espeak-ng's data through")
    original = getattr(prop.fget, "fire_original", prop.fget)
    wheel = os.path.normcase(os.path.abspath(data))

    def data_path(self):
        override = getattr(self, "_data_path_override", None)
        if not override or os.path.normcase(os.path.abspath(os.fspath(override))) != wheel:
            return original(self)
        if self._data_path is None and hasattr(self, "_espeak"):  # after espeak_Initialize: its own path_home
            self._fetch_version_and_path()
        return self._data_path

    data_path.fire_original = original
    EspeakWrapper.data_path = property(data_path)


def fit_windows(data: str | None = None) -> str | None:
    """Windows: make espeak-ng read the wheel's data under any profile folder. Call it in the process that speaks,
    before Kokoro or Kitten is imported or built. The path espeak will read, or None off Windows or without
    espeakng-loader.

    In order: the wheel's own path when it is ASCII (or the code page is UTF-8) and fits, unchanged; else the relative
    path from the working folder. The chosen path must hold ``phontab``. Otherwise RuntimeError, before anything native
    loads, instead of espeak's ``exit(1)`` or phonemizer failing to read back espeak's path."""
    try:
        from worker_platform import ansi_native_paths  # a worker: tools/ is its own folder
    except ImportError:  # imported as tools.espeak_data, with the engine on the path
        from tools.worker_platform import ansi_native_paths
    if not ansi_native_paths():
        return None
    if data is None:
        try:
            import espeakng_loader
        except ImportError:
            return None
        data = espeakng_loader.get_data_path()
    try:
        cwd = os.getcwd()  # what espeak resolves a relative path against, for as long as the process runs
    except OSError:  # the working folder is gone
        cwd = None
    path = windows_path(data, cwd, _utf8_code_page())
    if path is None:
        raise RuntimeError(f"espeak-ng can't read its data at {data!r}: no ASCII path to it that fits its 230-byte "
                           f"buffer, from {cwd!r}")
    if not os.path.isfile(os.path.join(path, "phontab")):  # the first file espeak opens
        raise RuntimeError(f"espeak-ng's data isn't at {path!r} (no phontab)")
    if path == data:
        return data  # as before: phonemizer hands espeak the wheel's own path
    _route_wheel_path(data)
    os.environ["ESPEAK_DATA_PATH"] = path
    return path
