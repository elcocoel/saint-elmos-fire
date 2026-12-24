"""Offer to convert a file the agents can't see into one they can.

"Files that agents cannot see, we offer to convert them to formats that the agents can see, but we give a little
prompt to the user." Orca passes a HEIC photo (and the other formats below) to every agent as an ``@path`` file, so
the agent never sees the picture. On the user's yes, the engine converts the stored original locally with macOS's
``sips`` and puts the copy into Orca's store through Orca's own upload calls (A1/A2); the original stays as it was.

* Photos (HEIC/HEIF, AVIF, camera RAW) become JPEG; TIFF and BMP become PNG (lossless: scans and screenshots).
* The copy keeps the original's name with the new extension (``IMG_4512.HEIC`` → ``IMG_4512.jpg``).
* The original is read in place from Orca's store (a committed store path only, its real path still inside the
  store); nothing is written there except through Orca. The conversion runs in its own temporary folder, bounded.
* In another app's chat the original is one this chat's upload put into that app's store, read and written through the
  app (``homes/layers.py``: ``read_stored``, ``store``).
"""

from __future__ import annotations

import asyncio
import os
import shutil
import tempfile
from pathlib import Path

from fire_engine import attachments as att

SIPS = "/usr/bin/sips"
CONVERT_TIMEOUT_S = 60.0

_RAW = (".cr2", ".cr3", ".crw", ".nef", ".nrw", ".arw", ".srf", ".sr2", ".dng", ".raf", ".orf", ".rw2", ".pef", ".srw",
        ".x3f", ".3fr", ".iiq", ".erf", ".mos", ".mrw", ".kdc", ".dcr")
#: The extension a file has → the format ``sips`` writes and the copy's extension.
CONVERTIBLE: dict[str, tuple[str, str]] = {
    ".heic": ("jpeg", ".jpg"), ".heif": ("jpeg", ".jpg"), ".avif": ("jpeg", ".jpg"),
    ".tif": ("png", ".png"), ".tiff": ("png", ".png"), ".bmp": ("png", ".png"),
    **{ext: ("jpeg", ".jpg") for ext in _RAW},
}

NOT_CONVERTIBLE = "That file is already one the agent can see."
GONE = "That file is no longer in this chat's attachments. Attach it again."


class ConvertFailed(Exception):
    """The conversion didn't give a file: the words say why, for the floor's notice."""


def _extension(name: str) -> str:
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    dot = base.rfind(".")
    return base[dot:].lower() if dot > 0 else ""


def convertible(name: str) -> bool:
    return _extension(name) in CONVERTIBLE


def converted_name(name: str) -> str:
    """``IMG_4512.HEIC`` → ``IMG_4512.jpg``; a name without a stem is called ``image``."""
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    ext = _extension(base)
    stem = base[: -len(ext)] if ext else base
    return f"{stem or 'image'}{CONVERTIBLE.get(ext, ('jpeg', '.jpg'))[1]}"


def stored_original(path: str) -> Path | None:
    """The committed store file a conversion reads, or None (not a store path, gone, or leading out of the store)."""
    if not att.is_store_path(path):
        return None
    try:
        real = Path(os.path.realpath(path))
        root = Path(os.path.realpath(att.store_root()))
    except OSError:
        return None
    if root not in real.parents or not real.is_file():
        return None
    return real


async def convert_file(source: Path, name: str, *, timeout_s: float = CONVERT_TIMEOUT_S, sips: str = SIPS) -> bytes:
    """The converted copy's bytes. Raises ConvertFailed, in words the reader can act on."""
    ext = _extension(name) or _extension(source.name)
    if ext not in CONVERTIBLE:
        raise ConvertFailed(NOT_CONVERTIBLE)
    fmt, _ = CONVERTIBLE[ext]
    folder = tempfile.mkdtemp(prefix="fire-convert-")
    out = Path(folder) / converted_name(name)
    try:
        import sys
        from fire_engine.desktop_platform import for_system
        # The Mac converts with its own sips; elsewhere Fire's own converter does.
        python = [sys.executable, "-m", "fire_engine.image_convert", str(source), str(out), fmt]
        cmd = for_system(mac=[sips, "-s", "format", fmt, str(source), "--out", str(out)], windows=python, linux=python)
        process = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
        try:
            await asyncio.wait_for(process.communicate(), timeout_s)
        except asyncio.TimeoutError:
            process.kill()
            await process.wait()
            raise ConvertFailed(f"{name} took too long to convert.") from None
        if process.returncode != 0 or not out.is_file() or out.stat().st_size == 0:
            raise ConvertFailed(f"{name} couldn't be converted.")
        data = out.read_bytes()
        if len(data) > att.MAX_BYTES:
            raise ConvertFailed(att.COPY["overLimit"].format(name=out.name))
        return data
    finally:
        shutil.rmtree(folder, ignore_errors=True)


async def convert_bytes(data: bytes, name: str, **options) -> bytes:
    """``convert_file`` for a file that is in another app's store: its bytes, read through the app, in a folder of their own."""
    with tempfile.TemporaryDirectory(prefix="fire-convert-") as folder:
        source = Path(folder) / f"original{_extension(name)}"
        await asyncio.to_thread(source.write_bytes, data)
        return await convert_file(source, name, **options)
