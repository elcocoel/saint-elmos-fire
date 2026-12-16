"""Fit image attachments to an agent's byte limits without modifying the originals.

Shared by Orca's chats in ``orca_chat.send``, the Claude Code bridge and ACP apps in ``acp_home``:

* Only an image over the agent's limit is touched: one over the per-image limit, or, when the images add up to more
  than the message's limit, the biggest ones, each brought down to one shared cap. Every other image goes byte for byte.
* The copy keeps the aspect ratio, its long edge at most 1568 px. A PNG, GIF or WebP (screenshots) stays PNG when that
  fits; otherwise, and for a JPEG, it is a high-quality JPEG, smaller step by step until it fits.
* The original is only read. The copy is made in its own temporary folder, by macOS's ``sips`` (in every Mac) or, on
  Windows and Linux, by Pillow (in the core runtime), in a separate, time-bounded process each step.
* When no copy fits, or the file doesn't read as an image, nothing changes and the path's own rule stands.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import shutil
import sys
import tempfile
import time
from collections.abc import Sequence
from pathlib import Path

SIPS = "/usr/bin/sips"
#: Maximum long edge for copies; images within the byte limits are never resized.
LONG_EDGE = 1568
#: The JPEG steps, in order: (long edge, quality). A PNG-like image tries PNG at LONG_EDGE first.
JPEG_STEPS = ((LONG_EDGE, 90), (1280, 85), (1024, 80), (768, 75), (512, 70))
#: What a copy is made of (the image types every agent here takes) → whether PNG is tried first.
SHRINKABLE = {".png": True, ".gif": True, ".webp": True, ".jpg": False, ".jpeg": False}
#: One image's copy, all its steps together, is bounded: past this the path's own rule stands.
SHRINK_TIMEOUT_S = 60.0
MIME = {".png": "image/png", ".jpg": "image/jpeg"}


def _water_level(values: Sequence[int], total: int) -> int:
    """The largest cap with ``sum(min(v, cap)) <= total``."""
    ordered = sorted(values, reverse=True)
    rest = sum(ordered)
    for k, value in enumerate(ordered, start=1):
        rest -= value
        below = ordered[k] if k < len(ordered) else 0
        cap = (total - rest) // k
        if cap >= below:
            return max(cap, 0)
    return 0


def budgets(sizes: Sequence[int | None], *, each: int | None = None, total: int | None = None) -> list[int | None]:
    """For each image, the most bytes its copy may have, or None when it goes as it is.

    An image over ``each`` gets that byte budget. When the images, with those copies, still add up to more than
    ``total``, the biggest are brought down to one shared cap, the largest that makes them fit; the smaller ones still go
    as they are. A size of None (unreadable) or 0 (empty) is never planned: the path's own rule decides those."""
    out: list[int | None] = [None] * len(sizes)
    planned: list[int] = []
    for index, size in enumerate(sizes):
        if not size or size < 0:
            planned.append(0)
            continue
        if each is not None and size > each:
            out[index] = each
        planned.append(out[index] if out[index] is not None else size)
    if total is not None and sum(planned) > total:
        cap = _water_level(planned, total)
        for index, size in enumerate(planned):
            if size > cap:
                out[index] = cap
    return out


def _extension(name: str) -> str:
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    dot = base.rfind(".")
    return base[dot:].lower() if dot > 0 else ""


def copy_name(name: str, *, png: bool) -> str:
    """The copy's name: the original's, with ``.png`` or ``.jpg`` (so a pasted image still reads "Pasted image")."""
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    ext = _extension(base)
    if png and ext == ".png":
        return base
    stem = base[: -len(ext)] if ext else base
    return f"{stem or 'image'}{'.png' if png else '.jpg'}"


def mime_of(name: str) -> str:
    return MIME.get(_extension(name), "image/png")


async def _run(cmd: list[str], timeout_s: float, env: dict | None = None) -> tuple[int, bytes]:
    try:
        process = await asyncio.create_subprocess_exec(
            *cmd, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            env=env)
    except OSError:
        return -1, b""
    try:
        out, _ = await asyncio.wait_for(process.communicate(), timeout_s)
    except asyncio.TimeoutError:
        return -1, b""
    finally:
        if process.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                process.kill()
            await process.wait()
    return process.returncode or 0, out


def _uses_sips() -> bool:
    from fire_engine.desktop_platform import for_system

    # The Mac shrinks with its own sips; elsewhere Pillow does.
    return for_system(mac=os.path.exists(SIPS), windows=False, linux=False)


async def _long_edge(source: Path, timeout_s: float) -> int | None:
    """The image's longer side in pixels (sips), or None when it doesn't read as an image."""
    code, out = await _run([SIPS, "-g", "pixelWidth", "-g", "pixelHeight", str(source)], timeout_s)
    if code != 0:
        return None
    sides = []
    for line in out.decode("utf-8", "replace").splitlines():
        key, _, value = line.strip().partition(":")
        if key in ("pixelWidth", "pixelHeight") and value.strip().isdigit():
            sides.append(int(value.strip()))
    return max(sides) if len(sides) == 2 and min(sides) > 0 else None


async def _encode(source: Path, out: Path, edge: int, quality: int | None, timeout_s: float,
                  long_edge: int | None) -> bool:
    """One step: ``source`` at most ``edge`` px on its long side (never enlarged), as PNG or JPEG at ``quality``."""
    if _uses_sips():
        cmd = [SIPS]
        if long_edge is not None and long_edge > edge:
            cmd += ["-Z", str(edge)]
        cmd += ["-s", "format", "png" if quality is None else "jpeg"]
        if quality is not None:
            cmd += ["-s", "formatOptions", str(quality)]
        cmd += [str(source), "--out", str(out)]
        env = None
    else:
        cmd = [sys.executable, "-m", "fire_engine.image_shrink", str(source), str(out), str(edge), str(quality or 0)]
        engine = str(Path(__file__).resolve().parents[1])
        env = {**os.environ, "PYTHONPATH": os.pathsep.join(p for p in (engine, os.environ.get("PYTHONPATH")) if p)}
    code, _ = await _run(cmd, timeout_s, env)
    return code == 0 and out.is_file()


async def shrink(source: Path, name: str, budget: int, *, timeout_s: float = SHRINK_TIMEOUT_S) -> tuple[bytes, str] | None:
    """A copy of the image at ``source`` in at most ``budget`` bytes: ``(bytes, name)``, or None when none fits, it
    doesn't read as an image, or ``timeout_s`` passes. ``name`` is the original's (its extension says the type)."""
    deadline = time.monotonic() + timeout_s
    png_first = SHRINKABLE.get(_extension(name) or _extension(source.name))
    if png_first is None or budget <= 0:
        return None
    try:
        folder = Path(tempfile.mkdtemp(prefix="fire-shrink-"))
    except OSError:
        return None
    try:
        long_edge = None
        if _uses_sips():
            long_edge = await _long_edge(source, timeout_s)
            if long_edge is None:
                return None
        steps = ([(LONG_EDGE, None)] if png_first else []) + list(JPEG_STEPS)
        for number, (edge, quality) in enumerate(steps):
            out = folder / f"{number}{'.png' if quality is None else '.jpg'}"
            left = deadline - time.monotonic()
            if left <= 0 or not await _encode(source, out, edge, quality, left, long_edge):
                return None
            size = out.stat().st_size
            if 0 < size <= budget:
                return out.read_bytes(), copy_name(name, png=quality is None)
        return None
    except OSError:
        return None
    finally:
        shutil.rmtree(folder, ignore_errors=True)


async def fit(images: Sequence[tuple[Path, str]], *, each: int | None = None,
              total: int | None = None) -> list[tuple[bytes, str] | None]:
    """For each ``(path, name)``: a smaller copy ``(bytes, name)`` when the image is over the limits and one fits,
    else None (it goes as it is, or nothing helped and the caller's own rule stands)."""
    sizes: list[int | None] = []
    for path, _ in images:
        try:
            sizes.append(path.stat().st_size)
        except OSError:
            sizes.append(None)
    plan = budgets(sizes, each=each, total=total)
    out: list[tuple[bytes, str] | None] = []
    for (path, name), budget in zip(images, plan):
        out.append(await shrink(path, name, budget) if budget is not None else None)
    return out


def _main(argv: list[str]) -> None:
    """Windows and Linux: one step with Pillow, in its own process (``_encode``)."""
    from PIL import Image, ImageOps

    source, out, edge, quality = argv[0], argv[1], int(argv[2]), int(argv[3])
    with Image.open(source) as image:
        result = ImageOps.exif_transpose(image)
        result.thumbnail((edge, edge), Image.Resampling.LANCZOS)  # keeps the aspect ratio, never enlarges
        if quality:
            if result.mode in ("RGBA", "LA", "PA") or (result.mode == "P" and "transparency" in result.info):
                rgba = result.convert("RGBA")
                flat = Image.new("RGB", rgba.size, (255, 255, 255))  # as sips does: transparency onto white
                flat.paste(rgba, mask=rgba.getchannel("A"))
                result = flat
            else:
                result = result.convert("RGB")
            result.save(out, format="JPEG", quality=quality)
        else:
            result.save(out, format="PNG")


if __name__ == "__main__":
    _main(sys.argv[1:])
