"""A box's parts: recipe files with ``"role": "part"``, which download with the box (a fresh install fetches them like
any other file) but which the box doesn't need to be available. The engine uses a part once it is here. Chatterbox's
were the Portugal pack (``t3_pt_pt`` and ``s3gen_v3`` of ``ResembleAI/Chatterbox-Multilingual-pt-pt``), taken out
the same day (Portuguese is one language and Chatterbox's is Brazil's; the pack is set aside). No recipe carries a
part now; the machinery stays for the next one.

An install from before a part existed gets it alone, in the background, once the engine has started (``top_up``, queued
by ``runner.Downloads.top_up_parts``): only the missing part files download, each checked by its sha256 before it moves
into place; the box's other files are never fetched or re-checked, and it keeps speaking meanwhile. Stdlib only.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from fire_engine.boxes import recipes as rc
from fire_engine.boxes.download import Abort, IntegrityError, Opener, download_file_with_retry, sha256_of
from fire_engine.boxes.layout import Layout

ROLE = "part"


class PartError(RuntimeError):
    pass


def files(recipe: rc.Recipe) -> list[dict]:
    return [f for f in recipe.files if f.get("role") == ROLE]


def _at_size(path: Path, size: int) -> bool:
    try:
        return path.stat().st_size == size
    except OSError:
        return False


def missing(layout: Layout, recipe: rc.Recipe) -> list[dict]:
    """The box's part files not on this machine at their size."""
    return [f for f in files(recipe) if not _at_size(rc.target(layout, f), f["size"])]


def top_up(recipe: rc.Recipe, layout: Layout, *, abort: Abort | None = None, opener: Opener,
           report: Callable[[str, int, int], None] = lambda state, done, total: None,
           log: Callable[[str], None] = lambda line: None) -> list[str]:
    """Download, check and place the missing parts; the paths placed. Someone else's file in a part's place (other
    bytes at another size) is left as it is, and that part isn't fetched; a damaged one in Fire's own folder is replaced."""
    abort = abort or Abort()
    todo = []
    for f in missing(layout, recipe):
        dest = rc.target(layout, f)
        if (dest.exists() or dest.is_symlink()) and not layout.owns(dest):
            log(f"{dest} is already on this machine with other bytes; left as it is")
            continue
        todo.append(f)
    total = sum(f["size"] for f in todo)
    done = 0
    staging = layout.staging / f"{recipe.id}.parts"
    placed: list[str] = []
    for f in todo:
        part = staging / rc.stage_key(f)
        for attempt in (1, 2):
            base = done
            report("downloading", base, total)
            download_file_with_retry(rc.url(f), part, f["size"], opener=opener, abort=abort,
                                     on_progress=lambda n, base=base: report("downloading", base + n, total))
            report("verifying", base + f["size"], total)
            try:
                if sha256_of(part, abort) != f["sha256"]:
                    raise IntegrityError("Downloaded model file failed integrity verification", url=rc.url(f))
                break
            except IntegrityError as err:
                part.unlink(missing_ok=True)
                log(f"{rc.name(f)} from {rc.source(f)} didn't match its hash (attempt {attempt}); deleted")
                if attempt == 2:
                    raise PartError(f"{rc.name(f)} from {rc.source(f)} didn't match its recipe's hash twice") from err
        done += f["size"]
        dest = rc.target(layout, f)
        dest.parent.mkdir(parents=True, exist_ok=True)
        part.replace(dest)
        placed.append(str(dest))
        home = f.get("as") or f
        ref = rc.repo_dir(layout, home["repo"]) / "refs" / "main" if home.get("repo") else None
        if ref and not ref.exists():
            ref.parent.mkdir(parents=True, exist_ok=True)
            ref.write_text(home["rev"])
    report("ready", total, total)
    return placed
