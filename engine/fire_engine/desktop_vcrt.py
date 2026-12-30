"""Microsoft's C++ runtime for the extension modules in Fire's own venvs on Windows.

A fresh Windows PC has no ``msvcp140.dll``, and since Python 3.8 extension modules ignore PATH, so onnxruntime (the
engine's start), torch, ctranslate2, spaCy and the rest fail to load. Windows' payloads carry the runtime
app-locally in ``engine/native/vcrt`` (``apps/desktop/scripts/native-pins.json``), for the processor they are built for;
the ARM one also carries the x64 runtime, in ``engine/native/vcrt-x64``, for the one environment that is x64 there. Each venv Fire makes gets two files in its
site-packages:

* ``_fire_vcrt.py`` adds that folder with ``os.add_dll_directory``. The folder is this payload version's own, written as
  an absolute path in an ASCII-only literal, so neither the working folder nor the locale a ``.pth`` is read in matters,
  and an older release's venvs keep pointing at that release's payload.
* ``00-fire-vcrt.pth`` imports it when the interpreter starts, before the other ``.pth`` files and any extension.

``ensure`` writes them after every sync, and where a warm venv lost them, then runs the venv's Python once to see that
the ``.pth`` ran and the runtime loads; a warm venv runs nothing, but a payload missing a DLL is said there too. Only the
callers' own venvs get them (the splash's, the runner's), and only in the packaged Windows app. Stdlib only: the splash
runs this before any venv exists.
"""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path

MODULE = "_fire_vcrt"
PTH = "00-fire-vcrt.pth"
#: What the payload's folder holds (apps/desktop/scripts/native-pins.json); the wheels import the first three.
DLLS = ("msvcp140.dll", "msvcp140_1.dll", "vcomp140.dll", "msvcp140_2.dll", "msvcp140_atomic_wait.dll",
        "msvcp140_codecvt_ids.dll", "concrt140.dll")
LOADED = DLLS[:3]

#: What the check runs in the venv's own Python: the module must already be there (the .pth ran), with its folder added.
CHECK = ("import sys\n"
         f"m = sys.modules.get({MODULE!r})\n"
         "if m is None or m.handle is None:\n"
         "    sys.exit('the C++ runtime folder was not added at start')\n"
         "print('vcrt:', *map(ascii, m.check()))\n")


class VcrtError(Exception):
    pass


def windows() -> bool:
    return os.name == "nt"


def packaged(env: dict | None = None) -> bool:
    """Fire's packaged Windows app: Windows, and the shell started this engine from a payload version
    (``FIRE_PAYLOAD_VERSION``, set by apps/desktop/broker.py). A Windows source or dev run has no app-local
    runtime and gets nothing."""
    env = os.environ if env is None else env
    return windows() and bool(env.get("FIRE_PAYLOAD_VERSION", "").strip())


def folder(engine: Path | str, name: str = "vcrt") -> Path:
    """The payload's runtime folder, absolute (``engine`` is this payload version's ``engine``). ``name``: another one than
    this build's own, for an environment of another kind (``vcrt`` in its platform_data.json cell)."""
    return Path(os.path.abspath(Path(engine) / "native" / name))


def site_packages(venv: Path) -> Path:
    return Path(venv) / "Lib" / "site-packages"


def module_source(runtime: Path) -> str:
    return (f'"""Fire\'s Microsoft C++ runtime for this venv\'s extension modules (fire_engine/desktop_vcrt.py)."""\n'
            "import os\n\n"
            f"FOLDER = {ascii(str(runtime))}\n"
            "handle = None\n"
            "if os.name == 'nt':\n"
            "    try:\n"
            "        handle = os.add_dll_directory(FOLDER)\n"
            "    except OSError:\n"
            "        pass\n\n\n"
            "def check():\n"
            "    \"\"\"Where each DLL the wheels import loads from, as an extension module would find it.\"\"\"\n"
            "    import ctypes\n"
            "    from ctypes import wintypes\n"
            "    kernel32 = ctypes.WinDLL('kernel32')\n"
            "    kernel32.GetModuleFileNameW.argtypes = (wintypes.HMODULE, wintypes.LPWSTR, wintypes.DWORD)\n"
            "    out = []\n"
            f"    for name in {LOADED!r}:\n"
            "        buf = ctypes.create_unicode_buffer(32768)\n"
            "        kernel32.GetModuleFileNameW(ctypes.WinDLL(name)._handle, buf, len(buf))\n"
            "        out.append(buf.value)\n"
            "    return out\n")


def current(venv: Path, runtime: Path) -> bool:
    site = site_packages(venv)
    try:
        return ((site / PTH).read_text(encoding="ascii") == f"import {MODULE}\n"
                and (site / f"{MODULE}.py").read_text(encoding="ascii") == module_source(runtime))
    except (OSError, ValueError):
        return False


def write(venv: Path, runtime: Path) -> None:
    site = site_packages(venv)
    if not site.is_dir():
        raise VcrtError(f"{venv} has no site-packages")
    for name, text in ((f"{MODULE}.py", module_source(runtime)), (PTH, f"import {MODULE}\n")):
        temp = site / (name + ".new")
        temp.write_bytes(text.encode("ascii"))
        temp.replace(site / name)


def ensure(venv: Path, engine: Path | str, python: Path, run: Callable[[list[str]], None], *, fresh: bool = False,
           on_windows: bool | None = None, name: str = "vcrt") -> str:
    """The venv's registration of the payload's runtime: ``""`` off Windows, ``"present"`` (a warm venv that has it),
    or ``"written"``: written and checked by ``run([python, "-c", CHECK])``, which raises when the venv's Python fails
    it. ``fresh`` (a venv just synced) always writes and checks. A failed check leaves no ``.pth``, so the next start
    tries again instead of taking the venv as registered."""
    if not (windows() if on_windows is None else on_windows):
        return ""
    runtime = folder(engine, name)
    missing = [name for name in DLLS if not (runtime / name).is_file()]  # checked on the warm path too: no subprocess
    if missing:
        raise VcrtError(f"the payload's C++ runtime is incomplete ({runtime}): {', '.join(missing)}")
    if not fresh and current(venv, runtime):
        return "present"
    write(venv, runtime)
    try:
        run([str(python), "-c", CHECK])
    except BaseException:
        (site_packages(venv) / PTH).unlink(missing_ok=True)
        raise
    return "written"


__all__ = ["CHECK", "DLLS", "MODULE", "PTH", "VcrtError", "ensure", "folder", "module_source", "packaged"]
