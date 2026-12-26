"""A voice box's voices, shipped with its download. One pack per cloning box, ``recipes/voices/<id>.json``:

* ``archive``: one tar (a pinned URL, its size and sha256), hosted beside the payloads on the releases repo;
* ``folder``: the folder it fills, read where the engine reads it (``Layout.voice_folder``): ``chatterbox-voices``
  (Chatterbox), ``voice-library`` (VoxCPM2) or ``fish-voices`` (Fish);
* ``files``: every file in it, each with its size and sha256;
* ``aside``: the sibling folder a file moves to when the pack takes its place (never deleted); a recording the pack
  doesn't name whose sound is one of the pack's (the same ``fmt`` and ``data`` chunks: a copy under another name, or with
  other metadata) moves there as well. Any other recording already in the folder stays where it is. A pack without
  ``aside`` (Chatterbox's) moves nothing at all: a file already in the folder is the user's, and stays even under a name
  the pack has too.

A pack is **installed** when its receipt (``models/voice-boxes/<id>.voices.json``) holds today's pack, or when every file
is in its folder at its size and hash (the receipt is then written, and nothing downloads). The runner fetches the
archive with the box's own files on a Download (``runner.plan``); a box whose model is already here and whose voices
aren't (an install from before the packs) gets the archive alone, in the engine's queue (``top_up``): its model is never
fetched or checked again. A file is placed only after the archive and that file have passed their hashes.

Stdlib only.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import struct
import tarfile
import time
from collections.abc import Callable
from pathlib import Path, PurePosixPath

from fire_engine.boxes import recipes as rc
from fire_engine.boxes.download import Abort, IntegrityError, Opener, download_file_with_retry, sha256_of
from fire_engine.boxes.layout import Layout

RECEIPT = "{}.voices.json"


class PackError(Exception):
    pass


def receipt_path(layout: Layout, box_id: str) -> Path:
    return layout.receipts / RECEIPT.format(box_id)


def folder(layout: Layout, pack: dict) -> Path:
    return layout.voice_folder(pack["folder"])


def aside(layout: Layout, pack: dict) -> Path:
    return folder(layout, pack).parent / pack["aside"]


def archive_file(pack: dict) -> dict:
    """The pack's archive as a recipe file (``role: voices``): staged with the box's files, never placed as it is."""
    archive = pack["archive"]
    name = PurePosixPath(archive["url"]).name
    return {"source": "url", "url": archive["url"], "size": int(archive["size"]), "sha256": archive["sha256"],
            "dest": f"voices/{name}", "role": "voices"}


def _safe(path: str) -> PurePosixPath:
    rel = PurePosixPath(path)
    if rel.is_absolute() or ".." in rel.parts or not rel.parts:
        raise PackError(f"the voice pack names a file outside its folder: {path!r}")
    return rel


def _at(path: Path, size: int) -> bool:
    try:
        return path.is_file() and path.stat().st_size == size
    except OSError:
        return False


def receipt(layout: Layout, box_id: str) -> dict | None:
    try:
        return json.loads(receipt_path(layout, box_id).read_text())
    except (OSError, ValueError):
        return None


def installed(layout: Layout, recipe: rc.Recipe) -> bool:
    """Its receipt holds today's pack (a box with no pack: always)."""
    pack = recipe.voices
    if pack is None:
        return True
    found = receipt(layout, recipe.id)
    return found is not None and found.get("pack") == pack["digest"]


def missing(layout: Layout, pack: dict) -> list[dict]:
    """The pack's files not in its folder at their size (a stat each; the hash is checked before a receipt)."""
    home = folder(layout, pack)
    return [f for f in pack["files"] if not _at(home / _safe(f["path"]), int(f["size"]))]


def recordings_here(layout: Layout, pack: dict) -> bool:
    """Every recording of the pack (its ``.wav`` files) is in its folder at its size: the box speaks them already."""
    return not any(f["path"].lower().endswith(".wav") for f in missing(layout, pack))


def _write_receipt(layout: Layout, recipe: rc.Recipe, *, downloaded: bool, aside_moved: list[str]) -> dict:
    pack = recipe.voices or {}
    body = {"id": recipe.id, "pack": pack.get("digest"), "archive": pack.get("archive", {}).get("sha256"),
            "folder": str(folder(layout, pack)), "files": len(pack.get("files", ())), "downloaded": downloaded,
            "movedAside": aside_moved, "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    path = receipt_path(layout, recipe.id)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(body, indent=2) + "\n")
    os.replace(tmp, path)
    return body


def _move_aside(layout: Layout, pack: dict, path: Path, rel: PurePosixPath) -> str:
    dest = aside(layout, pack) / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        stem, n = dest.stem, 2
        while dest.exists():
            dest = dest.with_name(f"{stem} ({n}){dest.suffix}")
            n += 1
    os.replace(path, dest)
    return str(dest)


def sound_of(path: Path) -> str | None:
    """A recording's sound, whatever its name or metadata: the sha256 of its ``fmt`` and ``data`` chunks (None: no WAVE)."""
    try:
        with path.open("rb") as f:
            head = f.read(12)
            if len(head) < 12 or head[:4] != b"RIFF" or head[8:12] != b"WAVE":
                return None
            digest = hashlib.sha256()
            while True:
                chunk = f.read(8)
                if len(chunk) < 8:
                    break
                cid, size = chunk[:4], struct.unpack("<I", chunk[4:])[0]
                if cid in (b"fmt ", b"data"):
                    digest.update(cid + f.read(size))
                    if size & 1:
                        f.read(1)
                else:
                    f.seek(size + (size & 1), os.SEEK_CUR)
            return digest.hexdigest()
    except OSError:
        return None


def _retire_copies(layout: Layout, pack: dict) -> list[str]:
    """Recordings in the folder the pack doesn't name, whose sound is one of the pack's: moved aside (none, for a pack that moves nothing)."""
    if "aside" not in pack:
        return []
    home = folder(layout, pack)
    named = {PurePosixPath(f["path"]).as_posix() for f in pack["files"]}
    wavs = [f for f in pack["files"] if f["path"].lower().endswith(".wav")]
    sizes = {int(f["size"]) for f in wavs}
    extra = [p for p in home.rglob("*.wav") if p.is_file() and p.relative_to(home).as_posix() not in named]
    if not extra:
        return []
    sounds = {sound_of(home / _safe(f["path"])) for f in wavs} - {None}
    moved = []
    for path in sorted(extra):
        if path.stat().st_size > max(sizes, default=0) + (1 << 20):
            continue
        if sound_of(path) in sounds:
            moved.append(_move_aside(layout, pack, path, PurePosixPath(path.relative_to(home).as_posix())))
    return moved


def settle_present(layout: Layout, recipe: rc.Recipe, *, abort: Abort | None = None,
                   log: Callable[[str], None] = lambda line: None) -> bool:
    """Every file of the pack already here with its bytes (a folder copied by hand): its receipt,
    nothing downloaded. False when one is missing or differs."""
    pack = recipe.voices
    if pack is None:
        return True
    if missing(layout, pack):
        return False
    home = folder(layout, pack)
    for f in pack["files"]:
        if sha256_of(home / _safe(f["path"]), abort) != f["sha256"]:
            return False
    moved = _retire_copies(layout, pack)
    _write_receipt(layout, recipe, downloaded=False, aside_moved=moved)
    log(f"its {len(pack['files'])} voice files were already here" + (f"; {len(moved)} moved aside" if moved else ""))
    return True


def place(layout: Layout, recipe: rc.Recipe, archive: Path, *, abort: Abort | None = None,
          log: Callable[[str], None] = lambda line: None) -> dict:
    """Unpack a verified archive into the pack's folder, file by file, each checked by its hash first. A file already
    there with the same bytes stays; one with other bytes moves aside, or stays too when the pack moves nothing. The
    receipt."""
    pack = recipe.voices
    if pack is None:
        raise PackError(f"{recipe.label} has no voice pack")
    work = layout.staging / f"{recipe.id}.voices-unpack"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    try:
        with tarfile.open(archive) as tar:
            tar.extractall(work, filter="data")
        home = folder(layout, pack)
        todo: list[tuple[PurePosixPath, Path]] = []
        for f in pack["files"]:
            rel = _safe(f["path"])
            got = work / rel
            if not _at(got, int(f["size"])) or sha256_of(got, abort) != f["sha256"]:
                raise PackError(f"{rel} in {archive.name} doesn't match its voice pack; nothing was placed")
            todo.append((rel, got))
        moved: list[str] = []
        placed = 0
        for (rel, got), f in zip(todo, pack["files"]):
            dest = home / rel
            if dest.is_file() and _at(dest, int(f["size"])) and sha256_of(dest, abort) == f["sha256"]:
                continue
            if dest.exists() or dest.is_symlink():
                if "aside" not in pack:
                    log(f"kept a file that was already here under a name of the pack: {rel}")
                    continue
                moved.append(_move_aside(layout, pack, dest, rel))
            dest.parent.mkdir(parents=True, exist_ok=True)
            os.replace(got, dest)
            placed += 1
        moved += _retire_copies(layout, pack)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    log(f"placed {placed} of its {len(pack['files'])} voice files in {home}"
        + (f"; {len(moved)} moved aside to {aside(layout, pack)}" if moved else ""))
    return _write_receipt(layout, recipe, downloaded=True, aside_moved=moved)


def fetch(layout: Layout, recipe: rc.Recipe, *, abort: Abort, opener: Opener,
          report: Callable[[str, int, int], None] = lambda state, done, total: None,
          log: Callable[[str], None] = lambda line: None) -> Path:
    """The archive, staged (resuming a part file) and checked by its sha256; fetched once more if it fails."""
    f = archive_file(recipe.voices)
    staging = layout.staging / f"{recipe.id}.partial"
    staging.mkdir(parents=True, exist_ok=True)
    part = staging / rc.stage_key(f)
    for attempt in (1, 2):
        report("downloading", 0, f["size"])
        download_file_with_retry(rc.url(f), part, f["size"], opener=opener, abort=abort,
                                 on_progress=lambda n: report("downloading", n, f["size"]))
        report("verifying", f["size"], f["size"])
        try:
            if sha256_of(part, abort) != f["sha256"]:
                raise IntegrityError("Downloaded voice pack failed integrity verification", url=rc.url(f))
            return part
        except IntegrityError as err:
            wrong = err
            part.unlink(missing_ok=True)
            log(f"{rc.name(f)} from {rc.source(f)} didn't match its hash (attempt {attempt}); deleted")
    raise PackError(f"{rc.name(f)} from {rc.source(f)} didn't match its voice pack's hash twice; nothing was placed") from wrong


def needs_top_up(layout: Layout, recipe: rc.Recipe) -> bool:
    """A box whose model is here (ready, or adoptable) and whose pack isn't installed."""
    from fire_engine.boxes import receipts

    return recipe.voices is not None and not installed(layout, recipe) and receipts.status(layout, recipe).available


def top_up(recipe: rc.Recipe, layout: Layout, *, abort: Abort | None = None, opener: Opener,
           report: Callable[[str, int, int], None] = lambda state, done, total: None,
           log: Callable[[str], None] = lambda line: None) -> dict:
    """The voices alone, for a box whose model is already here: the archive downloads, is checked and unpacked; the
    model's files are never fetched or checked. Its receipt."""
    abort = abort or Abort()
    pack = recipe.voices
    if pack is None:
        raise PackError(f"{recipe.label} has no voice pack")
    size = int(pack["archive"]["size"])
    if installed(layout, recipe) or settle_present(layout, recipe, abort=abort, log=log):
        report("ready", size, size)
        return receipt(layout, recipe.id) or {}
    part = fetch(layout, recipe, abort=abort, opener=opener, report=report, log=log)
    report("setting-up", size, size)
    body = place(layout, recipe, part, abort=abort, log=log)
    part.unlink(missing_ok=True)
    report("ready", size, size)
    return body
