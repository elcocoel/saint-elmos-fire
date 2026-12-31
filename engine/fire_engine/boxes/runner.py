# The install flow is ported from Orca (https://github.com/stablyai/orca @ ccd4592), MIT License,
# Copyright (c) 2026 Lovecast Inc.: src/main/speech/model-manager.ts, speech-model-download-cleanup.ts and
# speech-model-deletion.ts, from one folder per model to a voice box's recipe.
"""A voice box from nothing to ready, the way Orca's ModelManager installs a speech model, one box at a time.

1. **Stage.** Every file the box still needs downloads into ``models/.staging/<id>.partial/``, resuming a part file left
   by a cancel or a restart (the one change from Orca, which wipes it: these files reach 2.7 GB, and the hash below
   still guards every byte). Each file's sha256 is checked as soon as it completes; a file that fails is deleted and
   fetched once more; failing twice, the box fails, naming the file and its source, and nothing half-made is used.
   Files already on this Mac are hash-checked where they are and never touched.
2. **Move.** Only when every file has passed: into the Hugging Face cache's ``snapshots/<rev>/`` (and ``refs/main``) or
   ``models/``, where the engine reads them offline.
3. **Set up.** The box's venv from its hashed lock, the libraries it brings into the window's venv (``libraries.py``:
   the core box's turn detection, Kokoro's stack), then its named steps (``steps.py``).
4. **Self-check**, in its own process on the core venv (``checks.py``): ears transcribe the bundled clip, a voice speaks
   one phrase; once more by itself when it fails, and never beside the box's own loaded worker (``one_copy.py``). Only
   then the **receipt** (``receipts.py``).

``Downloads`` is the engine's queue behind the routes: start (or join one in flight), cancel at once, list, in the order
``tiers.py`` gives (the first launch's boxes, then ears, small, medium, the rest, large). The person's first
press starts the first launch's boxes (``first_launch``), and nothing before it; every start after carries on with them
(``carry_on``). It brings back a box's libraries when an update took them from the
window's venv (``top_up_libraries``: from uv's cache, usually in seconds), and, on Windows and Linux, rebuilds the own
venv of a box installed under an earlier release, whose models and receipt are here (``restore_venvs``). It also adopts,
once and in the background, a box that is already installed but has no receipt: adopting never downloads, never builds
or syncs a venv and never runs a setup step; it verifies, self-checks and writes the receipt.

A box with a voice pack (``voice_packs.py``) stages its archive with its own files and places its voices before the
self-check. A box whose model is already here but whose pack isn't
(an install from before the packs) gets the pack alone, queued once after the engine starts (``top_up_voices``): only the
archive downloads. Stdlib only.
"""

from __future__ import annotations

from fire_engine import work_kind
from fire_engine.worker_process import group_options, kill_session

import json
import logging
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from fire_engine import speech_numbers
from fire_engine.boxes import graphics_files, libraries, one_copy, own_chip, parts, receipts, steps, tiers, voice_packs
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.said import DOWNLOAD, NO_ROOM, SETUP, InTheWay, Said, details, no_room, offline, said, short, sort
from fire_engine.boxes.said import CheckFailed as SelfCheck
from fire_engine.boxes.download import (
    CHUNK,
    Abort,
    Aborted,
    IntegrityError,
    Opener,
    download_file_with_retry,
    open_https,
    sha256_of,
)
from fire_engine.boxes.layout import Layout
from fire_engine.platform_data import PlatformGap

logger = logging.getLogger(__name__)

STATES = ("queued", "downloading", "verifying", "setting-up", "ready", "failed")
#: Room kept free beyond a box's own bytes: a venv being built, a conversion's output and its throwaway torch venv.
VENV_ROOM = 2_000_000_000
STEP_ROOM = {"convert-parakeet": 3_500_000_000}
CHECK_TIMEOUT_S = 900
#: How often a check that waits for its voice to be quiet looks whether it is.
QUIET_EVERY_S = 60.0


class BoxError(Exception):
    pass


class NoRoom(BoxError, Said):
    """Too little disk for the download: said before anything is fetched, or with its figures once the disk is full."""

    def __init__(self, name: str, need: int, free: int, folder: Path) -> None:
        super().__init__(no_room(name, rc.gb(need), rc.gb(free)))
        self.output = f"{need} bytes needed, {free} bytes free at {folder}"


class NotOurs(BoxError, InTheWay):
    pass


class CheckFailed(BoxError, SelfCheck):
    """Everything is in place and the self-check failed, twice: not tried again until the person asks, or the recipe
    changes."""


class BoxLocked(BoxError):
    """The box can't run on this machine (``voice_boxes.start_reason``): its download never starts, nothing is fetched."""


def _start_reason(box_id: str) -> str | None:
    from fire_engine import voice_boxes

    box = voice_boxes.BY_ID.get(box_id)
    return voice_boxes.start_reason(box) if box is not None else None


def per_release_venvs(env: dict | None = None) -> bool:
    """The packaged Windows and Linux app: each release builds its venvs in its own environment folder
    (``desktop_bootstrap.paths``, from ``FIRE_PAYLOAD_VERSION``), so a new release starts without the box venvs."""
    env = os.environ if env is None else env
    from fire_engine.desktop_platform import desktop_payload
    return desktop_payload() and bool(env.get("FIRE_PAYLOAD_VERSION", "").strip())


#: Windows' attribute for a symlink, a junction or any other reparse point.
REPARSE_POINT = 0x400


def linked(path: Path) -> bool:
    """A symlink, a junction or another reparse point: never written into or removed by a restore."""
    try:
        attrs = getattr(os.lstat(path), "st_file_attributes", 0)
    except OSError:
        return False
    return path.is_symlink() or os.path.isjunction(path) or bool(attrs & REPARSE_POINT)


def new_place(layout: Layout, venv: str) -> bool:
    """Where a restore may make ``venv``: nothing at all there yet, directly in this release's environment folder (the
    window's venv's own folder, ``FIRE_RUNTIME``), which is a plain folder."""
    target, home = layout.venvs[venv], layout.venvs["core"].parent
    return (not os.path.lexists(target) and target.parent == home and home.is_dir() and not linked(home))


def folder_identity(path: Path) -> dict | None:
    """A plain folder's identity (``lstat``'s device and inode, the volume serial and file id on Windows); None for a
    link, a junction, anything not a folder, or a file system that gives no id: then it can't be verified."""
    try:
        st = os.lstat(path)
    except OSError:
        return None
    if linked(path) or not stat.S_ISDIR(st.st_mode) or not st.st_ino:
        return None
    return {"dev": st.st_dev, "ino": st.st_ino}


def made_by_a_restore(layout: Layout, name: str) -> bool:
    """The folder now at ``name``'s place is the very one a restore made (its recorded identity, verified)."""
    found = folder_identity(layout.venvs[name])
    return found is not None and found in receipts.restore_made(layout, name)


def restore_venv(ctx: steps.Ctx, recipe: rc.Recipe) -> str:
    """A box's own venv in this release's folder, made by the restore itself: a new folder (never one that is there
    already, unless a restore made that very folder: its identity is recorded and checked), built from its lock; a
    build that fails or is cancelled removes the folder it made, if it is still that folder. Any other folder at that
    place, a link, a junction, or a folder whose identity can't be verified is left as it is."""
    layout, name = ctx.layout, recipe.venv
    target = layout.venvs[name]
    if os.path.lexists(target):
        if linked(target) or not target.is_dir():
            raise NotOurs(f"{target} isn't a folder Fire made; left as it is")
        if steps.venv_state(layout, name) != "ours":
            if not made_by_a_restore(layout, name):
                raise NotOurs(f"{target} is already on this machine; left as it is")
            shutil.rmtree(target)  # half made by an earlier start's restore: that very folder, its own
    made = None
    if not os.path.lexists(target):
        if not new_place(layout, name):
            raise NotOurs(f"{target} isn't in this version's own folder; left as it is")
        target.mkdir()  # never a folder that appeared meanwhile
        made = folder_identity(target)  # None: never removed by a restore (it can't tell it is still this one)
        receipts.mark_restoring(layout, recipe, made=made)
    try:
        return steps.ensure_venv(ctx, name)
    except BaseException:
        if made is not None and folder_identity(target) == made:
            shutil.rmtree(target, ignore_errors=True)  # half made: gone, so the box stays missing and is tried again
        raise


Report = Callable[[str, int, int], None]
CheckRunner = Callable[[Layout, rc.Recipe, Abort, bool], dict]


# ── the self-check, in its own process ──────────────────────────────────────────────


def run_check(layout: Layout, recipe: rc.Recipe, abort: Abort, background: bool = False) -> dict:
    """``python engine/fire_engine/boxes/__main__.py check <id>`` on the core venv, offline, on exactly this layout.
    Its own process, so the engine never holds the box's model, and nothing is left loaded after."""
    main = Path(__file__).resolve().parent / "__main__.py"
    cmd = [str(layout.python("core")), str(main), "check", recipe.id]
    start = work_kind.start if background else subprocess.Popen  # nobody asked for it: it can wait
    env = layout.check_env()
    with tempfile.TemporaryDirectory(prefix="fire-check-") as state:
        env["FIRE_STATE"] = state
        proc = start(cmd, cwd=layout.engine, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                     stdin=subprocess.DEVNULL, text=True, **group_options(session=True))
        detach = abort.on_abort(lambda: kill_session(proc))  # the model is in a worker of its own, one process further
        if abort.aborted:  # stopped while its process began
            kill_session(proc)
        try:
            out, err = proc.communicate(timeout=CHECK_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            kill_session(proc)
            proc.communicate()
            return {"ok": False, "error": f"the self-check took longer than {CHECK_TIMEOUT_S} s"}
        finally:
            detach()
    if abort.aborted:
        raise Aborted("Aborted")
    lines = [line for line in out.splitlines() if line.startswith("{")]
    if not lines:
        tail = " | ".join(err.strip().splitlines()[-3:])
        return {"ok": False, "error": f"the self-check stopped ({proc.returncode}): {tail}"}
    return json.loads(lines[-1])


def prove(layout: Layout, recipe: rc.Recipe, abort: Abort, background: bool, check: CheckRunner) -> dict:
    """The box's self-check, never beside a loaded worker of the box (``one_copy.py``). One that fails is run once more by
    itself, and no more than that: a voice that said nothing by chance is a voice that works.

    A box that is available speaks, or hears, meanwhile: then ``one_copy.InUse``, and its check waits for a quiet moment.
    One that isn't can't be in use: a worker still loaded holds what this install replaced, and is closed."""
    tries = 0
    while True:
        try:
            with one_copy.checking(recipe.id, abort) as own:
                result = check(layout, recipe, own, background)
        except one_copy.InUse:
            if receipts.status(layout, recipe).available:
                raise
            one_copy.rest(recipe.id)
            if abort.wait(0.2):
                raise Aborted("Aborted") from None
            continue
        tries += 1
        if result.get("ok") and recipe.kind != "core":
            speech_numbers.note_check(recipe.id, result.get("seconds_taken"))
        if result.get("ok") or tries == 2:
            return result
        logger.warning("voice box %s: its self-check failed (%s); once more", recipe.id, result.get("error") or result)


def proven(ctx: steps.Ctx, recipe: rc.Recipe, background: bool, check: CheckRunner) -> dict:
    """``prove``, first with the listener of this machine's own kind where there is one (own_chip.py), else as everywhere."""
    own = own_chip.prepare(ctx, recipe)
    result = prove(ctx.layout, recipe, ctx.abort, background, check)
    if own and result.get("ok"):
        own_chip.keep(ctx.layout, recipe.id, own_chip.HEARD)
    elif own:
        own_chip.off(recipe.id, result.get("error") or result)
        own_chip.keep(ctx.layout, recipe.id, None)  # the check is a process of its own: it reads there which one hears
        result = prove(ctx.layout, recipe, ctx.abort, background, check)
        if result.get("ok"):  # else the fault is another, and its own is tried again with the box
            own_chip.keep(ctx.layout, recipe.id, own_chip.REFUSED)
    return result


# ── one box ─────────────────────────────────────────────────────────────────────────


@dataclass
class Plan:
    present: list[dict] = field(default_factory=list)  # on this Mac already: hash-checked in place
    fetch: list[dict] = field(default_factory=list)  # to stage
    skip_steps: set[str] = field(default_factory=set)


def _staged(part: Path, size: int) -> int:
    """How much of a file its part file holds."""
    try:
        return min(part.stat().st_size, size)
    except OSError:
        return 0


def _at_size(path: Path, size: int) -> bool:
    try:
        return path.stat().st_size == size
    except OSError:
        return False


def plan(layout: Layout, recipe: rc.Recipe, *, adopt: bool) -> Plan:
    out = Plan()
    produced = all(_at_size(layout.models / p["dest"], p["size"]) for p in recipe.produces)
    if recipe.produces and produced:
        out.skip_steps.add("convert-parakeet")
    # A voice pack is the box's voices (voice_packs.py). VoxCPM2's recipe still names the starting voices and the step
    # from before the packs: neither is used, and its digest stays, so nobody's model is checked again.
    pack = recipe.voices
    out.skip_steps.add("chatterbox-roster")
    for f in recipe.files:
        role = f.get("role")
        if role == "input" and produced:
            continue
        if role == "seed":
            continue
        path = rc.target(layout, f)
        if _at_size(path, f["size"]):
            out.present.append(f)
        elif role == parts.ROLE and (adopt or path.exists() or path.is_symlink()):
            continue  # a part never stops the box: an adoption leaves it to ``top_up_parts``
        elif adopt:
            raise BoxError(f"{rc.name(f)} isn't on this computer")
        elif (path.exists() or path.is_symlink()) and not layout.owns(path):
            # Someone else's file at this place (other bytes): never replaced, and nothing is downloaded for nothing.
            raise NotOurs(f"{path} is already on this computer with other bytes; left as it is")
        else:
            out.fetch.append(f)
    if pack is not None and not adopt and not voice_packs.installed(layout, recipe) and voice_packs.missing(layout, pack):
        out.fetch.append(voice_packs.archive_file(pack))
    return out


def _free_bytes(path: Path) -> int:
    while not path.exists() and path != path.parent:
        path = path.parent
    return shutil.disk_usage(path).free


def _room_needed(layout: Layout, recipe: rc.Recipe, todo: Plan) -> int:
    need = sum(f["size"] for f in todo.fetch)
    if steps.venv_state(layout, recipe.venv) == "missing":
        need += VENV_ROOM
    need += sum(STEP_ROOM.get(s, 0) for s in recipe.steps if s not in todo.skip_steps)
    return need


def _check_refs(layout: Layout, recipe: rc.Recipe) -> None:
    """The cache's ``refs/main`` must name the pinned revision (or be absent): another revision there would hide these
    files from the loaders, and it isn't ours to change."""
    for repo, rev in rc.hf_refs(recipe).items():
        ref = rc.repo_dir(layout, repo) / "refs" / "main"
        try:
            found = ref.read_text().strip()
        except OSError:
            continue
        if found != rev and not layout.owns(ref):  # in Fire's own cache it is an older Fire's: moved on when placed
            raise NotOurs(f"this computer's Hugging Face cache points {repo} at another revision ({found[:10]}); "
                          "left as it is")


def _place(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.replace(src, dest)
    except OSError:
        shutil.move(str(src), str(dest))


def _verified(staging: Path) -> dict:
    try:
        return json.loads((staging / "verified.json").read_text())
    except (OSError, ValueError):
        return {}


def install(recipe: rc.Recipe, layout: Layout, *, adopt: bool = False, abort: Abort | None = None,
            opener: Opener = open_https, uv: Path | None = None, check: CheckRunner = run_check,
            report: Report = lambda state, done, total: None, log: Callable[[str], None] = logger.info,
            background: bool = False) -> dict:
    """Install (or, with ``adopt``, adopt) one box; its receipt. Raises Aborted, BoxError or the step's error."""
    abort = abort or Abort()
    found = receipts.status(layout, recipe)
    if found.state == "ready":
        if not adopt and voice_packs.needs_top_up(layout, recipe):  # the model is here; its voices come alone
            voice_packs.top_up(recipe, layout, abort=abort, opener=opener, report=report, log=log)
        if not adopt and parts.missing(layout, recipe):  # and its parts (Chatterbox's Portugal pack), alone
            parts.top_up(recipe, layout, abort=abort, opener=opener, report=report, log=log)
        report("ready", recipe.bytes_total, recipe.bytes_total)
        return receipts.read(layout, recipe.id) or {}
    if adopt and found.state != "adoptable":
        raise BoxError(found.reason or f"{recipe.label} isn't installed here")
    if found.available and one_copy.in_use(recipe.id):
        raise one_copy.InUse(recipe.id)  # before its files are read for nothing
    todo = plan(layout, recipe, adopt=adopt)
    _check_refs(layout, recipe)
    if not adopt:
        need, free = _room_needed(layout, recipe, todo), _free_bytes(layout.models)
        if need > free:
            raise NoRoom(recipe.label, need, free, layout.models)

    total = sum(f["size"] for f in todo.present + todo.fetch)
    done = sum(f["size"] for f in todo.present)  # here already: only the rest is still to come
    staging = layout.staging / f"{recipe.id}.partial"
    ctx = steps.Ctx(layout=layout, abort=abort, log=log, uv=uv, adopt=adopt)

    # 1. Stage what's missing, every file checked by its hash before anything moves.
    if todo.fetch:
        staging.mkdir(parents=True, exist_ok=True)
        verified = _verified(staging)
        for f in todo.fetch:
            name, key = rc.name(f), rc.stage_key(f)
            part = staging / key
            if verified.get(key) == f["sha256"] and _at_size(part, f["size"]):
                done += f["size"]
                ctx.staged[key] = part
                report("downloading", done, total)
                continue
            for attempt in (1, 2):
                base = done
                report("downloading", base + _staged(part, f["size"]), total)  # what an earlier start left counts at once
                download_file_with_retry(rc.url(f), part, f["size"], opener=opener, abort=abort,
                                         on_progress=lambda n, base=base: report("downloading", base + n, total))
                report("verifying", base + f["size"], total)
                try:
                    if sha256_of(part, abort) != f["sha256"]:
                        raise IntegrityError("Downloaded model file failed integrity verification", url=rc.url(f))
                    break
                except IntegrityError as err:
                    part.unlink(missing_ok=True)
                    log(f"{name} from {rc.source(f)} didn't match its hash (attempt {attempt}); deleted")
                    if attempt == 2:
                        raise BoxError(f"{name} from {rc.source(f)} didn't match its recipe's hash twice; "
                                       "nothing was installed") from err
            done += f["size"]
            verified[key] = f["sha256"]
            ctx.staged[key] = part
            ctx.downloaded.add(key)
            (staging / "verified.json").write_text(json.dumps(verified))

    # Files already here: checked where they are, never changed.
    for f in todo.present:
        report("verifying", total, total)
        path = rc.target(layout, f)
        if sha256_of(path, abort) != f["sha256"]:
            if not adopt and layout.owns(path):  # Fire's own copy, damaged: fetched again (what is staged stays)
                log(f"{rc.name(f)} is damaged; fetching it again")
                path.unlink()
                return install(recipe, layout, abort=abort, opener=opener, uv=uv, check=check, report=report, log=log,
                               background=background)
            raise NotOurs(f"{path} on this computer doesn't match the recipe's hash; left as it is")
    report("verifying", total, total)

    # 2. Move, all at once, only now that everything has passed.
    placed: list[str] = []
    for f in todo.fetch:
        if f.get("role") == "voices":
            continue  # unpacked below
        dest = rc.target(layout, f)
        _place(ctx.staged[rc.stage_key(f)], dest)
        placed.append(str(dest))
    for repo, rev in rc.hf_refs(recipe).items():
        ref = rc.repo_dir(layout, repo) / "refs" / "main"
        if not ref.exists() or layout.owns(ref):
            ref.parent.mkdir(parents=True, exist_ok=True)
            ref.write_text(rev)

    # 3. Set up: the venv, the libraries it brings into the window's venv, then the named steps.
    report("setting-up", done, total)
    how = steps.ensure_venv(ctx, recipe.venv)
    if not adopt:
        libraries.ensure_for(ctx, recipe)
        for step in recipe.steps:
            if step not in todo.skip_steps:
                steps.run_step(ctx, recipe, step)
                if step == "convert-parakeet":
                    placed += [str(layout.models / p["dest"]) for p in recipe.produces]
    missing = receipts.missing_files(layout, recipe)
    if missing:
        raise BoxError(f"{missing[0]} isn't on this computer after setup")
    # Its voices, checked file by file, before the self-check (an adoption leaves them to ``top_up_voices``).
    if recipe.voices is not None and not adopt and not voice_packs.installed(layout, recipe):
        archive = ctx.staged.get(rc.stage_key(voice_packs.archive_file(recipe.voices)))
        if archive is not None:
            voice_packs.place(layout, recipe, archive, abort=abort, log=log)
        elif not voice_packs.settle_present(layout, recipe, abort=abort, log=log):
            raise BoxError(f"{receipts.name(recipe)}'s voices aren't on this machine after setup")

    # 4. The self-check, then the receipt.
    report("verifying", total, total)
    result = proven(ctx, recipe, background, check)
    if not result.get("ok"):
        raise CheckFailed(f"{recipe.label}'s self-check failed: {result.get('error') or result}")
    abort.finish()
    receipt = receipts.write(layout, recipe, check=result, venv=how, placed=placed, adopted=adopt)
    shutil.rmtree(staging, ignore_errors=True)
    report("ready", total, total)
    return receipt


def _placed(layout: Layout, name: str) -> Path:
    """Where a file a receipt names is now. The Mac's receipts can name one through the version folder of that day
    (``payload/<version>/engine/models``, a link to the models every version shares), which Fire deletes once it is old
    (old_versions.py): the same file in today's models folder."""
    path = Path(name)
    if layout.own is not None:
        from fire_engine.desktop_platform import programs_folder
        from fire_engine.update_routes import VERSION

        payloads = layout.own.parent / programs_folder("payload")
        parts = path.relative_to(payloads).parts if path.is_relative_to(payloads) else ()
        if len(parts) > 3 and VERSION.match(parts[0]) and parts[1:3] == ("engine", "models"):
            return layout.models.joinpath(*parts[3:])
    return path


def remove(recipe: rc.Recipe, layout: Layout, log: Callable[[str], None] = logger.info) -> list[str]:
    """Orca's deletion for a box: the files the runner placed (never an adopted install's), its part files, its receipt,
    and its venv when the runner made it and no other installed box runs on it. What was removed."""
    gone: list[str] = []
    receipt = receipts.read(layout, recipe.id) or {}
    # Only under the folders Fire downloads into: the user's own files (Voice ID, recordings) never are.
    roots = [layout.models.resolve(), layout.hub.resolve()]
    for name in receipt.get("placed", []):
        path = _placed(layout, name)
        if not any(path.resolve().is_relative_to(root) for root in roots):
            log(f"kept {name}: outside the folders Fire downloads into")
            continue
        if path.is_dir():
            shutil.rmtree(path, ignore_errors=True)
        else:
            path.unlink(missing_ok=True)
        gone.append(name)
    shutil.rmtree(layout.staging / f"{recipe.id}.partial", ignore_errors=True)
    receipts.receipt_path(layout, recipe.id).unlink(missing_ok=True)
    receipts.adopt_failed_path(layout, recipe.id).unlink(missing_ok=True)
    receipts.restore_path(layout, recipe.id).unlink(missing_ok=True)
    graphics_files.remove(recipe.id, layout)
    others = [r for r in rc.all_recipes() if r.venv == recipe.venv and r.id != recipe.id
              and receipts.read(layout, r.id) is not None]
    if steps.venv_state(layout, recipe.venv) in ("ours", "stale") and not others:
        folder = layout.venvs[recipe.venv]
        if per_release_venvs() and (linked(folder) or linked(folder.parent)):
            log(f"kept {folder}: linked Python environment")
        else:
            folder = folder.resolve()
            shutil.rmtree(folder, ignore_errors=True)
            gone.append(str(folder))
    own = own_chip.environment(recipe.id)
    if own in layout.venvs and layout.venvs[own].is_dir() and not any(
            own_chip.environment(r.id) == own and receipts.read(layout, r.id) is not None for r in rc.all_recipes()):
        if linked(layout.venvs[own]):
            log(f"kept {layout.venvs[own]}: linked Python environment")
        else:
            shutil.rmtree(layout.venvs[own], ignore_errors=True)
            gone.append(str(layout.venvs[own]))
    for line in gone:
        log(f"removed {line}")
    return gone


# ── the engine's queue ──────────────────────────────────────────────────────────────


@dataclass
class Entry:
    id: str
    state: str = "queued"
    bytes_done: int = 0
    bytes_total: int = 0
    #: Why it failed, as a sentence, and the machine's text behind its Copy (said.py): always both.
    error: str | None = None
    details: str | None = None
    #: A background adoption nobody asked for: not listed until someone asks for that box.
    background: bool = False

    def view(self) -> dict:
        out = {"id": self.id, "state": self.state, "bytesDone": self.bytes_done, "bytesTotal": self.bytes_total}
        if self.error:
            out["error"] = self.error
            out["errorDetails"] = self.details or ""
            if brief := short(self.error):
                out["errorShort"] = brief
        return out


class Pace:
    """How fast the downloads arrive, for an honest time left: only bytes that came over the network, over the time they
    took, the last ``HALF_LIFE_S`` counting most. Nothing before ``ENOUGH_S`` of it, or once it has stood still."""

    HALF_LIFE_S = 20.0
    ENOUGH_S = 8.0
    STILL_S = 10.0

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._last: tuple[float, int] | None = None
        self._bytes = self._seconds = self._measured = 0.0

    def saw(self, state: str, done: int) -> None:
        now = self._clock()
        if state != "downloading":
            self._last = None  # a check or a setup is no download time
            return
        if self._last is not None:
            took, came = now - self._last[0], done - self._last[1]
            if 0 <= came <= CHUNK:  # more than one read at once is a part file taken up again
                fade = 0.5 ** (took / self.HALF_LIFE_S)
                self._bytes, self._seconds = self._bytes * fade + came, self._seconds * fade + took
                self._measured += took
        self._last = (now, done)

    def speed(self) -> float | None:
        still = self._last is not None and self._clock() - self._last[0] > self.STILL_S
        if still or self._measured < self.ENOUGH_S or self._bytes <= 0:
            return None
        return self._bytes / self._seconds


@dataclass
class Job:
    recipe: rc.Recipe
    entry: Entry
    adopt: bool
    abort: Abort = field(default_factory=Abort)
    #: Only the box's voice pack (its model is here already): ``voice_packs.top_up``.
    voices_only: bool = False
    #: Only the libraries it brings into the window's venv (its files are here; an update re-synced that venv).
    libraries_only: bool = False
    #: Only its missing parts (``parts.py``: Chatterbox's Portugal pack); the box speaks meanwhile.
    parts_only: bool = False
    #: Only its own venv, re-synced to today's lock (an update changed the lock; the box works meanwhile).
    venv_only: bool = False
    #: Only its own venv, built again in this release's environment folder (``restore_venv``; the box is down meanwhile).
    restore: bool = False


class Downloads:
    def __init__(self, *, layout: Layout | Callable[[], Layout] | None = None, opener: Opener = open_https,
                 uv: Path | None | Callable[[], Path | None] = steps.find_uv, check: CheckRunner = run_check,
                 rank: Callable[[str], tuple] | None = None,
                 start_reason: Callable[[str], str | None] = _start_reason) -> None:
        self._layout = layout if layout is not None else Layout.for_engine
        #: Why a box can't run on this machine, before anything of it downloads (None: it can, as far as is known).
        self._start_reason = start_reason
        self._opener = opener
        self._uv = uv
        self._check = check
        #: A box's place in the queue (tiers.py), smallest first.
        self._rank = rank or (lambda box_id: tiers.rank(box_id, self.layout()))
        self._lock = threading.RLock()
        self._entries: dict[str, Entry] = {}
        self._queue: deque[Job] = deque()
        self._current: Job | None = None
        #: The boxes in the order they ran (the one running last): the list's order, the order they arrive in.
        self._ran: list[str] = []
        self._thread: threading.Thread | None = None
        self._idle = threading.Event()
        self._idle.set()
        self.listeners: set[Callable[[bool], None]] = set()
        self._pace = Pace()
        #: Checks that wait until their box's own worker isn't loaded (``one_copy.py``).
        self._waiting: dict[str, Job] = {}
        self._again: threading.Timer | None = None
        #: Fire is closing: nothing starts any more (``close``).
        self._closed = False

    def _changed(self, settled: bool = False) -> None:
        for listener in self.listeners.copy():
            listener(settled)

    def speed(self) -> float | None:
        """Bytes a second, as measured on what is arriving now; None until it has been for some seconds."""
        with self._lock:
            return self._pace.speed()

    def layout(self) -> Layout:
        return self._layout() if callable(self._layout) else self._layout

    def _uv_path(self) -> Path | None:
        return self._uv() if callable(self._uv) else self._uv

    def _job(self, box_id: str) -> Job | None:
        if self._current is not None and self._current.recipe.id == box_id:
            return self._current
        return next((job for job in self._queue if job.recipe.id == box_id), None)

    def start(self, box_id: str) -> dict:
        """Start a box's download, queue it, or join the one in flight. KeyError for an unknown box; BoxLocked, with its
        one line, for a box this machine can't start (nothing is fetched)."""
        if box_id != tiers.data()["core"]:
            self._core_back()  # no voice starts without it, and no Download on screen is its own
        try:
            recipe = rc.load(box_id)
        except PlatformGap as gap:  # this platform has no such box: nothing downloads, and the row says why
            raise BoxLocked(str(gap)) from gap
        locked = self._start_reason(box_id)  # outside the lock: it may run the box's program once
        with self._lock:
            job = self._job(box_id)
            if job is not None:
                if job.entry.background:
                    job.entry.background = False  # asked for now: shown, and failures are the user's to see
                    job.adopt = job.adopt and job is self._current
                    self._changed()
                return job.entry.view()
            entry = Entry(box_id, "queued", 0, recipe.bytes_total)
            layout = self.layout()
            if receipts.status(layout, recipe).state == "ready":
                if voice_packs.needs_top_up(layout, recipe):  # the model is here: its voices alone
                    entry.bytes_total = int(recipe.voices["archive"]["size"])
                    self._entries[box_id] = entry
                    self._queue.insert(0, Job(recipe, entry, adopt=False, voices_only=True))
                    self._kick()
                    self._changed()
                    return entry.view()
                entry.state, entry.bytes_done = "ready", recipe.bytes_total
                self._entries[box_id] = entry
                self._changed()
                return entry.view()
            if locked:
                raise BoxLocked(locked)
            self._entries[box_id] = entry
            if not receipts.status(layout, recipe).available:  # one that speaks already keeps speaking meanwhile
                receipts.coming(layout, box_id, True)
                receipts.mark_unproven(layout, box_id)
            self._enqueue(Job(recipe, entry, adopt=False))
            return entry.view()

    def _enqueue(self, job: Job) -> None:
        """Where its rank puts it among the downloads waiting (the one in flight carries on), before every background
        job (tiers.py: never all transcribers, then all voices)."""
        key = self._rank(job.recipe.id)
        at = next((i for i, queued in enumerate(self._queue)
                   if queued.entry.background or self._rank(queued.recipe.id) > key), len(self._queue))
        self._queue.insert(at, job)
        self._kick()
        self._changed()

    def first_launch(self, pick: Callable[[], dict]) -> list[str]:
        """The first boxes, started by the person's press (tiers.py). ``pick`` gives ``{"language", "group", "boxes"}``
        for this machine. Only on an install with no box at all (an install that has one, even one whose libraries an
        update took away, is left as it is, for good); what an earlier press began carries on. The boxes started."""
        layout = self.layout()
        if self.waits_for_press():
            body = tiers.write(layout, {**pick(), "state": "downloading", "dropped": [],
                                        "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})
            logger.info("first launch: %s for %s", ", ".join(body["boxes"]), body.get("language"))
        return self.carry_on()

    def waits_for_press(self) -> bool:
        """Whether nothing downloads on this install until the person presses in setup: no box here, and none ever
        begun. An install that has a box is marked so here, for good."""
        layout = self.layout()
        if tiers.read(layout) is not None:
            return False
        if any(self._here(layout, recipe) for recipe in rc.all_recipes()):
            tiers.write(layout, {"state": "skipped", "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})
            return False
        return True

    def _core_back(self, *, by_itself: bool = False) -> bool:
        """The box every voice needs was installed and a file of it is gone or cut short: started again. ``by_itself``:
        each file once for a recipe, so a disk that keeps losing it never downloads in a circle."""
        layout, core = self.layout(), tiers.data()["core"]
        if receipts.read(layout, core) is None:
            return False  # never installed: the first launch brings it
        recipe = rc.load(core)
        gone = set(receipts.missing_files(layout, recipe))
        if not gone:
            return False
        if by_itself:
            names = [rc.name(f) for f in recipe.files if rc.target(layout, f) in gone]
            if set(names) <= receipts.mended(layout, recipe):
                return False
            receipts.mark_mended(layout, recipe, names)
        self.start(core)
        return True

    def top_up_core(self) -> bool:
        return self._core_back(by_itself=True)

    def carry_on(self) -> list[str]:
        """What a press began and isn't here yet, started again (a relaunch): the first boxes, then what was asked for."""
        layout = self.layout()
        started = []
        for box_id in dict.fromkeys([*tiers.pending(layout), *receipts.begun(layout)]):
            try:
                recipe = rc.load(box_id)
                if receipts.status(layout, recipe).state == "ready":
                    continue
                failed = receipts.check_failed(layout, recipe)
                if failed is not None:  # its check failed twice: said, with its Retry, and not loaded at every start
                    with self._lock:
                        if self._job(box_id) is None:
                            self._entries[box_id] = Entry(box_id, "failed", 0, recipe.bytes_total, error=failed)
                    self._changed()
                    continue
                self.start(box_id)
            except KeyError:
                continue
            except PlatformGap as gap:  # this platform has no such box: dropped, the rest still start
                logger.info("first launch: %s left out: %s", box_id, gap)
                tiers.drop(layout, box_id)
                continue
            except BoxLocked as locked:  # it would download and never start: dropped, as if the person cancelled it
                logger.info("first launch: %s left out: %s", box_id, locked)
                tiers.drop(layout, box_id)
                continue
            started.append(box_id)
        tiers.settle(layout, self._available)
        return started

    @staticmethod
    def _here(layout: Layout, recipe: rc.Recipe) -> bool:
        """A box this install already has, even while an update's re-synced venv waits for its libraries: available, or
        its receipt, or every file of it here."""
        return (receipts.status(layout, recipe).available or receipts.read(layout, recipe.id) is not None
                or not receipts.missing_files(layout, recipe))

    def _available(self, box_id: str) -> bool:
        try:
            return receipts.status(self.layout(), rc.load(box_id)).available
        except (KeyError, PlatformGap):
            return True

    def top_up_libraries(self) -> list[str]:
        """Queue the libraries alone for every box whose files are here and whose libraries aren't in the window's venv
        (an update re-synced it; a new release on Windows or Linux has a new one). Listed while they install: until
        then that box is down."""
        layout = self.layout()
        queued = []
        with self._lock:
            for recipe in rc.all_recipes():
                if self._job(recipe.id) is not None or not libraries.missing_for(layout, recipe):
                    continue
                if receipts.missing_files(layout, recipe) or not layout.python(recipe.venv).exists():
                    continue  # not here at all: its Download brings everything
                entry = Entry(recipe.id, "queued", 0, recipe.bytes_total)
                self._entries[recipe.id] = entry
                self._enqueue(Job(recipe, entry, adopt=False, libraries_only=True))
                queued.append(recipe.id)
        return queued

    def restore_venvs(self) -> list[str]:
        """Queue, listed, the venv alone of every box installed under an earlier release whose own venv isn't in this
        one's environment folder (Windows and Linux: each release has its own, ``desktop_bootstrap.paths``, and the old
        one stays for a rollback; models and receipts stay where they were). ``restore_venv`` builds it in a new folder
        from its hashed lock with uv's cache, then the box's self-check and its receipt again: no model downloads. Only
        a box with a receipt, every file here, that this machine can start, and either nothing at its venv's place in
        this release's folder or a restore mark from an earlier start (failed, or not finished). The mark, written now,
        keeps the box missing until its own self-check passes on that venv. Every start until it is back; a Download
        joins it."""
        if not per_release_venvs():
            return []  # the Mac app's venvs, and a source run's, outlive a release
        layout = self.layout()
        candidates = [recipe for recipe in rc.all_recipes()
                      if recipe.venv != "core" and receipts.read(layout, recipe.id) is not None
                      and not receipts.missing_files(layout, recipe)
                      and (receipts.restoring(layout, recipe) is not None or new_place(layout, recipe.venv))]
        allowed = [recipe for recipe in candidates if self._start_reason(recipe.id) is None]  # outside the lock
        queued = []
        with self._lock:
            for recipe in allowed:
                if self._job(recipe.id) is not None:
                    continue
                receipts.mark_restoring(layout, recipe)
                entry = Entry(recipe.id, "queued", 0, recipe.bytes_total)
                self._entries[recipe.id] = entry
                self._enqueue(Job(recipe, entry, adopt=False, restore=True))
                queued.append(recipe.id)
        return queued

    def adopt_all(self) -> list[str]:
        """Queue a background adoption for every box that is installed here but has no receipt (once per recipe)."""
        layout = self.layout()
        queued = []
        with self._lock:
            for recipe in rc.all_recipes():
                if self._job(recipe.id) is not None or receipts.adopt_failed(layout, recipe):
                    continue
                if receipts.status(layout, recipe).state != "adoptable":
                    continue
                if recipe.voices is not None and not voice_packs.installed(layout, recipe) \
                        and not voice_packs.recordings_here(layout, recipe.voices):
                    continue  # it has nothing to speak its self-check with: ``top_up_voices`` first, then the next start
                self._queue.append(Job(recipe, Entry(recipe.id, "queued", 0, recipe.bytes_total, background=True),
                                       adopt=True))
                queued.append(recipe.id)
            if queued:
                self._kick()
        return queued

    def resync_stale(self) -> list[str]:
        """Queue, in the background, a re-sync of every box venv the runner made from an older lock (an update changed
        the lock: Kitten's went torch-free in 592, and an update kept the old 1.4 GB one with torch). ``uv pip sync``
        from uv's cache, then the box's self-check and its receipt again; once per venv, never the window's own
        ("core": the splash keeps it), never a venv the runner didn't make. A failure is the log's, and isn't tried
        again until the lock changes: the box keeps speaking from the old venv meanwhile. The same for a box whose
        listener of this machine's own kind isn't here yet or was never heard (own_chip.py)."""
        layout = self.layout()
        queued: list[str] = []
        venvs: set[str] = set()
        with self._lock:
            for recipe in rc.all_recipes():
                if recipe.venv == "core" or self._job(recipe.id) is not None:
                    continue
                stale = recipe.venv not in venvs and steps.venv_state(layout, recipe.venv) == "stale" \
                    and not receipts.resync_failed(layout, recipe.venv)
                if not stale and not own_chip.wanting(layout, recipe.id):
                    continue
                if receipts.status(layout, recipe).state != "ready":
                    continue  # not installed (or still to adopt): its install or adoption handles the venv
                venvs.add(recipe.venv)
                self._queue.append(Job(recipe, Entry(recipe.id, "queued", 0, recipe.bytes_total, background=True),
                                       adopt=False, venv_only=True))
                queued.append(recipe.id)
            if queued:
                self._kick()
        return queued

    def top_up_parts(self) -> list[str]:
        """Queue, in the background, the missing parts alone of every installed box (an update added them to its recipe:
        Chatterbox's Portugal pack, say), and what the chosen voice needs for a graphics card (graphics_files.py). Once per
        start; a failure is the log's, and the box speaks meanwhile."""
        layout = self.layout()
        queued = []
        missing = {recipe.id: [*parts.missing(layout, recipe), *graphics_files.missing(recipe.id, layout)] for recipe in rc.all_recipes()}
        with self._lock:
            for recipe in rc.all_recipes():
                if self._job(recipe.id) is not None or not missing.get(recipe.id):
                    continue
                if receipts.status(layout, recipe).state != "ready" and recipe.id not in self._waiting:
                    continue  # not installed (its Download brings them), or still to adopt (its adoption queues this)
                size = sum(f["size"] for f in missing[recipe.id])
                self._queue.append(Job(recipe, Entry(recipe.id, "queued", 0, size, background=True), adopt=False,
                                       parts_only=True))
                queued.append(recipe.id)
            if queued:
                self._kick()
        return queued

    def top_up_voices(self) -> list[str]:
        """Queue the voice pack alone for every box whose model is here and whose voices aren't (once per start). Shown
        in the list while its archive downloads; unlisted when every recording is here already (a pack on this machine
        file for file only gets its receipt; one whose notes differ, a registry or a roster, is brought in quietly, and
        a failure is the log's, never a row's: that box speaks meanwhile)."""
        layout = self.layout()
        queued = []
        with self._lock:
            for recipe in rc.all_recipes():
                if self._job(recipe.id) is not None or not voice_packs.needs_top_up(layout, recipe):
                    continue
                quiet = voice_packs.recordings_here(layout, recipe.voices)
                size = int(recipe.voices["archive"]["size"])
                entry = Entry(recipe.id, "queued", 0, size, background=quiet)
                if not quiet:
                    self._entries[recipe.id] = entry
                self._queue.append(Job(recipe, entry, adopt=False, voices_only=True))
                queued.append(recipe.id)
            if queued:
                self._kick()
        return queued

    def cancel(self, box_id: str) -> bool:
        """Orca's cancel: abort at once and drop the entry; the part file stays, so the next download resumes. False when
        there is nothing to stop: no such download, or its check has passed and it is installed."""
        with self._lock:
            job = self._job(box_id)
            if job is None:
                entry = self._entries.get(box_id)
                if entry is not None and entry.state == "failed":
                    del self._entries[box_id]  # a cancel clears a failure from the list
                    self._changed()
                    return True
                return False
            if not job.abort.trigger():
                return False
            if job in self._queue:
                self._queue.remove(job)
                receipts.coming(self.layout(), box_id, False)
                if job.restore:  # never ran: still missing, and says so
                    receipts.mark_restoring(self.layout(), job.recipe, error="cancelled")
            self._entries.pop(box_id, None)
            if receipts.is_unproven(self.layout(), box_id):
                receipts.mark_unproven(self.layout(), box_id, goes_on=False)
            tiers.drop(self.layout(), box_id)
            self._changed()
            return True

    def _wait_for_quiet(self, job: Job) -> None:
        """The box speaks or hears now: its check comes when its worker has closed, in the background."""
        recipe = job.recipe
        logger.info("voice box %s: in use; its check waits", recipe.id)
        with self._lock:
            self._waiting[recipe.id] = Job(recipe, Entry(recipe.id, "queued", 0, recipe.bytes_total, background=True),
                                           adopt=not job.venv_only, venv_only=job.venv_only)
            if job.entry.background:
                self._entries.pop(recipe.id, None)
            else:  # asked for, and it works
                job.entry.state, job.entry.bytes_done = "ready", job.entry.bytes_total
            self._look_later()

    def _look_later(self) -> None:
        if self._again is None:
            self._again = threading.Timer(QUIET_EVERY_S, self.look_again)
            self._again.daemon = True
            self._again.start()

    def look_again(self) -> list[str]:
        """Queue the waiting checks whose box isn't loaded any more; the others keep waiting."""
        layout, queued = self.layout(), []
        with self._lock:
            self._again = None
            for box_id, job in list(self._waiting.items()):
                state = receipts.status(layout, job.recipe).state
                if state != ("ready" if job.venv_only else "adoptable"):
                    del self._waiting[box_id]  # it is proven by now, or it is gone
                elif self._job(box_id) is None and not one_copy.in_use(box_id):
                    del self._waiting[box_id]
                    self._queue.append(job)
                    queued.append(box_id)
            if self._waiting:
                self._look_later()
            if queued:
                self._kick()
        return queued

    def remove(self, box_id: str) -> dict:
        """Remove a box from this machine (setup's page one): ``remove`` above, never while it downloads, nor while an
        installed box needs it (Whisper brings Unified). KeyError for an unknown box; ValueError with one plain line when
        it can't go now. ``{"id", "removed": [paths]}``."""
        from fire_engine import box_catalog

        try:
            recipe = rc.load(box_id)
        except PlatformGap as gap:  # nothing of it is here to remove
            raise ValueError(str(gap)) from gap
        if box_id == tiers.data()["core"]:
            raise ValueError("Every voice engine needs this one.")
        with self._lock:
            if self._job(box_id) is not None:
                raise ValueError(f"{recipe.label} is downloading.")
        layout = self.layout()
        for entry in box_catalog.CATALOG.entries:
            if box_id in entry.requires and entry.id != box_id and self._available(entry.id):
                raise ValueError(f"Required by {entry.label}.")
        gone = remove(recipe, layout)
        receipts.unproven_path(layout, box_id).unlink(missing_ok=True)
        with self._lock:
            self._entries.pop(box_id, None)
        self._changed()
        return {"id": box_id, "removed": gone}

    def list(self) -> list[dict]:
        """Every download this session, in the order they arrive: those already here, those that ran (the one running
        last), then the queue's order."""
        with self._lock:
            queued = [job.recipe.id for job in self._queue]
            ran = {box_id: i for i, box_id in enumerate(self._ran)}

            def place(box_id: str) -> tuple[int, int]:
                if box_id in ran:
                    return (1, ran[box_id])
                if box_id in queued:
                    return (2, queued.index(box_id))
                return (0, 0)  # here without running (ready at once), or started by a door that never queued it

            rows = [e for e in self._entries.values() if not e.background]
            return [e.view() for e in sorted(rows, key=lambda e: place(e.id))]

    def close(self, timeout: float = 2.0) -> None:
        """Fire is closing (a quit, a restart, an update): the job running stops with every process it started, and nothing
        else starts. Nothing is written down as cancelled or failed, so the next start goes on where this one stopped
        (``carry_on``, ``restore_venvs`` and the top-ups), alone on the machine: a self-check or a uv that outlived the
        engine took the memory and the time of the next Fire's own check, or wrote into the venv it was finishing."""
        with self._lock:
            self._closed = True
            self._queue.clear()
            if self._again is not None:
                self._again.cancel()
            job = self._current
        if job is not None and job.abort.trigger():
            logger.info("voice box %s: stopped, as Fire is closing; the next start goes on", job.recipe.id)
            self._idle.wait(timeout)

    def wait_idle(self, timeout: float | None = None) -> bool:
        return self._idle.wait(timeout)

    def _kick(self) -> None:
        if self._closed:
            self._queue.clear()
            return
        self._idle.clear()
        if self._thread is None or not self._thread.is_alive():
            self._thread = threading.Thread(target=self._work, name="voice-box-downloads", daemon=True)
            self._thread.start()

    def _work(self) -> None:
        while True:
            with self._lock:
                if not self._queue:
                    self._current = None
                    self._idle.set()
                    return
                job = self._current = self._queue.popleft()
                if job.recipe.id in self._ran:
                    self._ran.remove(job.recipe.id)
                self._ran.append(job.recipe.id)
                if job.entry.background:
                    self._entries[job.recipe.id] = job.entry
            self._run(job)
            try:
                tiers.settle(self.layout(), self._available)
            except OSError:
                logger.exception("first launch: its record couldn't be written")
            if (job.entry.state == "ready" and not (job.voices_only or job.parts_only)) or job.recipe.id in self._waiting:
                # Installed, or waiting for that while it speaks: its voices and parts, if they aren't here, come next.
                with self._lock:
                    self._current = None
                self.top_up_voices()
                self.top_up_parts()

    def _report(self, job: Job, state: str, done: int, total: int) -> None:
        with self._lock:
            previous = (job.entry.state, job.entry.bytes_done, job.entry.bytes_total)
            if job is self._current:
                self._pace.saw(state, done)
            job.entry.state, job.entry.bytes_done, job.entry.bytes_total = state, done, total
            if previous != (state, done, total) and state != "ready" and not job.entry.background:
                self._changed()

    @staticmethod
    def _why(layout: Layout, recipe: rc.Recipe, err: BaseException, fetched: bool) -> tuple[str, str]:
        """The sentence for the row, and the machine text behind its Copy."""
        otherwise = DOWNLOAD if fetched else SETUP
        line = said(err, otherwise, name=recipe.label)
        if sort(err, otherwise) == NO_ROOM:  # the disk filled on the way: with the figures a retry would check
            try:
                need, free = _room_needed(layout, recipe, plan(layout, recipe, adopt=False)), _free_bytes(layout.models)
                if need > free:
                    line = no_room(recipe.label, rc.gb(need), rc.gb(free))
            except Exception:  # noqa: BLE001 - the sentence without its figures
                logger.info("voice box %s: the room it needs couldn't be worked out", recipe.id)
        return line, details(err)

    def _run(self, job: Job) -> None:
        layout = self.layout()
        label = ("voices" if job.voices_only else "parts" if job.parts_only else "libraries" if job.libraries_only
                 else "venv" if job.venv_only else "restore" if job.restore
                 else "adopt" if job.adopt else "install")
        try:
            if job.venv_only or job.restore:
                total = job.recipe.bytes_total
                self._report(job, "setting-up", total, total)
                ctx = steps.Ctx(layout=layout, abort=job.abort, uv=self._uv_path(),
                                log=lambda line: logger.info("voice box %s (%s): %s", job.recipe.id, label, line))
                how = restore_venv(ctx, job.recipe) if job.restore else steps.ensure_venv(ctx, job.recipe.venv)
                if job.restore:
                    libraries.ensure_for(ctx, job.recipe)
                if job.venv_only and how == "present" and not own_chip.prepare(ctx, job.recipe):
                    self._report(job, "ready", total, total)
                    return  # it runs as before
                self._report(job, "verifying", total, total)
                result = proven(ctx, job.recipe, not job.restore, self._check)
                if not result.get("ok"):
                    raise CheckFailed(f"{job.recipe.label}'s self-check failed after the "
                                      f"{'rebuild' if job.restore else 're-sync'}: {result.get('error') or result}")
                old = receipts.read(layout, job.recipe.id) or {}
                job.abort.finish()
                receipts.write(layout, job.recipe, check=result, venv=how, placed=list(old.get("placed") or []),
                               adopted=bool(old.get("adopted")))
                self._report(job, "ready", total, total)
            elif job.libraries_only:
                total = job.recipe.bytes_total
                self._report(job, "setting-up", total, total)
                ctx = steps.Ctx(layout=layout, abort=job.abort, uv=self._uv_path(),
                                log=lambda line: logger.info("voice box %s (libraries): %s", job.recipe.id, line))
                libraries.ensure_for(ctx, job.recipe)
                self._report(job, "ready", total, total)
            elif job.parts_only:
                need, free = job.entry.bytes_total + VENV_ROOM, _free_bytes(layout.models)
                if need > free:
                    raise NoRoom(job.recipe.label, need, free, layout.models)
                for fetch in (graphics_files.fetch, parts.top_up):
                    fetch(job.recipe, layout, abort=job.abort, opener=self._opener,
                          report=lambda s, d, t: self._report(job, s, d, t),
                          log=lambda line: logger.info("voice box %s (parts): %s", job.recipe.id, line))
            elif job.voices_only:
                voice_packs.top_up(job.recipe, layout, abort=job.abort, opener=self._opener,
                                   report=lambda s, d, t: self._report(job, s, d, t),
                                   log=lambda line: logger.info("voice box %s (voices): %s", job.recipe.id, line))
            else:
                install(job.recipe, layout, adopt=job.adopt, abort=job.abort, opener=self._opener, uv=self._uv_path(),
                        check=self._check, report=lambda s, d, t: self._report(job, s, d, t),
                        log=lambda line: logger.info("voice box %s (%s): %s", job.recipe.id, label, line),
                        background=job.entry.background)
            logger.info("voice box %s: ready (%s)", job.recipe.id, label)
        except Aborted:
            if not self._closed:
                logger.info("voice box %s: cancelled; its part files stay for the next download", job.recipe.id)
            if job.restore and not self._closed:
                receipts.mark_restoring(layout, job.recipe, error="cancelled")
        except one_copy.InUse:
            self._wait_for_quiet(job)
        except Exception as err:  # noqa: BLE001 - every failure becomes the row's one line
            if self._closed:  # what it was doing was stopped under it: no failure of the box's
                logger.info("voice box %s (%s): ended as Fire closed: %s", job.recipe.id, label, err)
                return
            message = str(err) or err.__class__.__name__
            fetched = not (job.venv_only or job.restore or job.libraries_only) and job.entry.state != "setting-up"
            line, text = self._why(layout, job.recipe, err, fetched)
            logger.warning("voice box %s (%s) failed: %s", job.recipe.id, label, message)
            if job.adopt and job.entry.background:
                receipts.mark_adopt_failed(layout, job.recipe, message)
            if job.venv_only and not offline(err):  # without internet it is tried again at the next start
                receipts.mark_resync_failed(layout, job.recipe.venv, message)
            if job.restore:  # still missing, and why; the next start tries again
                receipts.mark_restoring(layout, job.recipe, error=message)
            if isinstance(err, CheckFailed) and receipts.is_unproven(layout, job.recipe.id):
                receipts.mark_unproven(layout, job.recipe.id, failed=(job.recipe, message))
            with self._lock:
                job.entry.state, job.entry.error, job.entry.details = "failed", line, text
                self._pace = Pace()  # what it was before it stopped says nothing of the next try
        finally:
            receipts.coming(layout, job.recipe.id, False)
            with self._lock:
                if job.entry.background and job.entry.state == "ready":
                    self._entries.pop(job.recipe.id, None)
            self._changed(settled=True)


def cli_report(stream=sys.stdout) -> Report:
    last: dict = {}

    def report(state: str, done: int, total: int) -> None:
        pct = int(done * 100 / total) if total else 100
        if last.get("key") != (state, pct):
            last["key"] = (state, pct)
            print(f"  {state} {pct}% ({done} of {total} bytes)", file=stream, flush=True)
    return report
