"""Receipts, and whether a voice box is available on this Mac.

A receipt (``models/voice-boxes/<id>.json``) is written only after a box's self-check passed. It holds the recipe's own
sha256, every file the box needs with its size, the venv and its lock, the check's result, and which files the runner
placed (so removal deletes only those).

A box is:
* ``ready``: its receipt holds today's recipe, and every file the recipe needs is here at its size (a stat, Orca's
  ``validateModelFiles``);
* ``adoptable``: no receipt (or one for an older recipe), but every file is here at its size and its venv exists. It
  keeps working on today's check, and the engine adopts it once in the background (verify, self-check, receipt), so a
  restart can never take a working voice away;
* ``missing``: a file isn't here, or its venv isn't, or the libraries it brings into the window's venv aren't
  (``libraries.py``: an update that re-synced that venv takes them away; the engine brings them back by itself), or
  its own venv in a new release's environment folder isn't proven yet: a restore mark (``<id>.restore.json``) names
  that venv until the box's self-check passes on it and its receipt is written again (``runner.Downloads.restore_venvs``;
  the mark only counts where it names this layout's venv, so the release before, with its own venvs, is unaffected).
  Never available: a missing model never shows as available.

Stdlib only.
"""

from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass
from pathlib import Path

from fire_engine import editions
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.layout import Layout
from fire_engine.platform_data import PlatformGap

ADOPT_FAILED = "{}.adopt-failed.json"
MENDED = "{}.mended.json"
RESYNC_FAILED = "{}.resync-failed.json"
RESTORE = "{}.restore.json"
UNPROVEN = "{}.unproven.json"


@dataclass(frozen=True)
class Status:
    state: str  # "ready" | "adoptable" | "missing"
    reason: str | None = None

    @property
    def available(self) -> bool:
        return self.state in ("ready", "adoptable")


def receipt_path(layout: Layout, box_id: str) -> Path:
    return layout.receipts / f"{box_id}.json"


def read(layout: Layout, box_id: str) -> dict | None:
    try:
        return json.loads(receipt_path(layout, box_id).read_text())
    except (OSError, ValueError):
        return None


def _write_json(path: Path, body: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(body, indent=2) + "\n")
    os.replace(tmp, path)


def write(layout: Layout, recipe: rc.Recipe, *, check: dict, venv: str, placed: list[str], adopted: bool) -> dict:
    body = {
        "id": recipe.id,
        "recipe": recipe.digest,
        "files": [{"path": str(path), "size": size} for path, size in recipe.required(layout)],
        "venv": {"name": recipe.venv, "path": str(layout.venvs[recipe.venv]), "how": venv,
                 "lock": rc.lock_digest(recipe.venv)},
        "check": check,
        "placed": placed,
        "adopted": adopted,
        "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
    }
    _write_json(receipt_path(layout, recipe.id), body)
    adopt_failed_path(layout, recipe.id).unlink(missing_ok=True)
    unproven_path(layout, recipe.id).unlink(missing_ok=True)
    if restoring(layout, recipe) is not None:  # proven on this venv now (another release's mark stays its own)
        restore_path(layout, recipe.id).unlink(missing_ok=True)
    return body


def adopt_failed_path(layout: Layout, box_id: str) -> Path:
    return layout.receipts / ADOPT_FAILED.format(box_id)


def mark_adopt_failed(layout: Layout, recipe: rc.Recipe, error: str) -> None:
    """An adoption that failed isn't tried again at every start (only when the recipe changes, or on a Download)."""
    _write_json(adopt_failed_path(layout, recipe.id), {"recipe": recipe.digest, "error": error,
                                                       "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})


def adopt_failed(layout: Layout, recipe: rc.Recipe) -> bool:
    try:
        return json.loads(adopt_failed_path(layout, recipe.id).read_text()).get("recipe") == recipe.digest
    except (OSError, ValueError):
        return False


def _mended_path(layout: Layout, box_id: str) -> Path:
    return layout.receipts / MENDED.format(box_id)


def mended(layout: Layout, recipe: rc.Recipe) -> set[str]:
    """The box's files that were found damaged and fetched again by themselves before, over every start of Fire. Each
    one only once for a recipe: a disk or a source that keeps damaging it never downloads in a circle."""
    try:
        body = json.loads(_mended_path(layout, recipe.id).read_text())
        return set(body["files"]) if body["recipe"] == recipe.digest else set()
    except FileNotFoundError:
        return set()
    except (OSError, ValueError, KeyError, TypeError):  # the mark itself is damaged: what it held isn't known
        return {rc.name(f) for f in recipe.files}


def mark_mended(layout: Layout, recipe: rc.Recipe, files: list[str]) -> None:
    _write_json(_mended_path(layout, recipe.id), {
        "recipe": recipe.digest, "files": sorted({*mended(layout, recipe), *files}),
        "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})


def resync_failed_path(layout: Layout, venv: str) -> Path:
    return layout.receipts / RESYNC_FAILED.format(venv)


def mark_resync_failed(layout: Layout, venv: str, error: str) -> None:
    """A stale venv whose re-sync failed isn't tried again at every start (only when its lock changes again)."""
    _write_json(resync_failed_path(layout, venv), {"lock": rc.lock_digest(venv), "error": error,
                                                   "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})


def resync_failed(layout: Layout, venv: str) -> bool:
    try:
        return json.loads(resync_failed_path(layout, venv).read_text()).get("lock") == rc.lock_digest(venv)
    except (OSError, ValueError):
        return False


def restore_path(layout: Layout, box_id: str) -> Path:
    return layout.receipts / RESTORE.format(box_id)


def restoring(layout: Layout, recipe: rc.Recipe) -> dict | None:
    """The box's restore mark, when it names this layout's venv: that venv isn't proven for the box yet."""
    try:
        body = json.loads(restore_path(layout, recipe.id).read_text())
    except (OSError, ValueError):
        return None
    return body if isinstance(body, dict) and body.get("venv") == str(layout.venvs[recipe.venv]) else None


_KEEP = object()


def mark_restoring(layout: Layout, recipe: rc.Recipe, *, made=_KEEP, error: str | None = None) -> None:
    """The box's venv in this release's folder is being (or failed to be) rebuilt and checked. ``made``: the identity
    (``{"dev", "ino"}``, from ``lstat`` right after its ``mkdir``) of the folder a restore made there, or None when it
    couldn't be read; kept from an earlier mark when not given. Only a folder with that very identity is ever a
    restore's to replace or remove."""
    old = restoring(layout, recipe) or {}
    _write_json(restore_path(layout, recipe.id), {
        "venv": str(layout.venvs[recipe.venv]), "recipe": recipe.digest,
        "made": old.get("made") if made is _KEEP else made, "error": error,
        "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})


def restore_made(layout: Layout, venv: str) -> list[dict]:
    """The identities of the folders restores made at this layout's ``venv`` (any box's mark that names it)."""
    where, out = str(layout.venvs[venv]), []
    for path in layout.receipts.glob(RESTORE.format("*")):
        try:
            body = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        if isinstance(body, dict) and body.get("venv") == where and isinstance(body.get("made"), dict):
            out.append(body["made"])
    return out


def missing_files(layout: Layout, recipe: rc.Recipe) -> list[Path]:
    out = []
    for path, size in recipe.required(layout):
        try:
            if path.stat().st_size != size:
                out.append(path)
        except OSError:
            out.append(path)
    return out


def unproven_path(layout: Layout, box_id: str) -> Path:
    return layout.receipts / UNPROVEN.format(box_id)


def mark_unproven(layout: Layout, box_id: str, *, goes_on: bool = True,
                  failed: tuple[rc.Recipe, str] | None = None) -> None:
    """A press began bringing this box here, and its self-check hasn't passed: until its receipt is written it is never
    available, however whole its files look (Fire quit before the check, the check failed, the person stopped it).
    ``goes_on``: the next start of Fire carries it on. ``failed``: its self-check failed, and once more by itself, on
    this recipe: the next start says so and leaves the next try to the person (``check_failed``)."""
    said = {"recipe": failed[0].digest, "checkFailed": failed[1]} if failed else {}
    _write_json(unproven_path(layout, box_id), {"goesOn": goes_on, **said, "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})


def check_failed(layout: Layout, recipe: rc.Recipe) -> str | None:
    """Why the box's self-check failed when it was last tried, for today's recipe; None when it didn't."""
    try:
        body = json.loads(unproven_path(layout, recipe.id).read_text())
        return str(body["checkFailed"]) if body["recipe"] == recipe.digest else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def is_unproven(layout: Layout, box_id: str) -> bool:
    return unproven_path(layout, box_id).is_file()


def begun(layout: Layout) -> list[str]:
    """The boxes a press began that aren't here yet, for the next start to carry on."""
    out = []
    for path in sorted(layout.receipts.glob(UNPROVEN.format("*"))):
        try:
            if json.loads(path.read_text()).get("goesOn"):
                out.append(path.name.removesuffix(UNPROVEN.format("")))
        except (OSError, ValueError, AttributeError):
            continue
    return out


#: The boxes this engine is bringing here now, from the press until its self-check passed (runner.Downloads): what a line
#: says of a box that isn't here yet. The mark above is what outlives a quit.
_coming: set[tuple[str, str]] = set()


def coming(layout: Layout, box_id: str, now: bool) -> None:
    (_coming.add if now else _coming.discard)((str(layout.receipts), box_id))


def is_coming(layout: Layout, box_id: str) -> bool:
    return (str(layout.receipts), box_id) in _coming


def name(recipe: rc.Recipe) -> str:
    return editions.box_name(recipe.id, recipe.label)


def not_downloaded(layout: Layout, recipe: rc.Recipe) -> str:
    if is_coming(layout, recipe.id):
        return "The voice is still downloading."
    what = "The voice models every box needs aren't" if recipe.kind == "core" else f"{name(recipe)} isn't"
    return f"{what} on this computer yet: Download · {rc.gb(recipe.bytes_total)}."


def status(layout: Layout, recipe: rc.Recipe) -> Status:
    if missing_files(layout, recipe):
        return Status("missing", not_downloaded(layout, recipe))
    mark = restoring(layout, recipe)
    if mark is not None:  # its venv here is new and not proven yet: never ready on the old receipt alone
        return Status("missing", f"{name(recipe)} isn't set up again after the update: Download · "
                                 f"{rc.gb(recipe.bytes_total)}." if mark.get("error") else
                                 f"{name(recipe)} is setting up again after the update.")
    if not layout.python(recipe.venv).exists():
        return Status("missing", not_downloaded(layout, recipe))
    from fire_engine.boxes import libraries

    if libraries.missing_for(layout, recipe):
        return Status("missing", not_downloaded(layout, recipe))
    receipt = read(layout, recipe.id)
    if receipt is not None and receipt.get("recipe") == recipe.digest:
        return Status("ready")
    if is_coming(layout, recipe.id):  # every file is in place, and its self-check hasn't passed yet
        return Status("missing", "The voice is still being set up.")
    if is_unproven(layout, recipe.id):
        return Status("missing", not_downloaded(layout, recipe))
    return Status("adoptable")


def box_status(box_id: str, layout: Layout | None = None) -> Status:
    try:
        recipe = rc.load(box_id)
    except PlatformGap as gap:  # this platform has no such box: not here, and the reason says why
        return Status("missing", str(gap))
    return status(layout or Layout.for_engine(), recipe)


def boxes_ready(box_ids, layout: Layout | None = None) -> tuple[bool, str | None]:
    """(True, None) when every box is available here; else (False, the first missing box's line)."""
    layout = layout or Layout.for_engine()
    for box_id in box_ids:
        found = box_status(box_id, layout)
        if not found.available:
            return False, found.reason
    return True, None


def stack_ready(ears_box: str | None, voice_engine: str | None) -> tuple[bool, str | None]:
    """A served pipeline's boxes: the core, its ears (None: a recogniser that is no box, the 30B) and its voice."""
    return boxes_ready(["core", *([ears_box] if ears_box else []), *([voice_engine] if voice_engine else [])])
