"""A voice or listener that is on this machine and won't load: a file of it may be damaged at its right size (a disk
that filled up, a sudden power cut, a cleaner), which ``receipts.status`` can't see from sizes. Whoever fails to load a
box says so here (``suspect``). Its files are read against their hashes once, on a thread; a damaged one in Fire's own
folder is taken away, so the box shows as not here, and it is fetched again, shown like any download: each file once
for a recipe (``receipts.mark_mended``), so a bad disk or source never downloads in a circle. A box whose files are
all sound is left as it is: something else failed. Never raises: the caller is already telling a failure."""

from __future__ import annotations

import logging
import threading

from fire_engine.boxes import receipts
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.download import Abort, sha256_of
from fire_engine.boxes.layout import Layout

logger = logging.getLogger(__name__)

_lock = threading.Lock()
#: The boxes being read now, and those read and found sound (with the receipt they had): never read for every phrase.
_looking: set[str] = set()
_sound: dict[str, str] = {}


def damaged(layout: Layout, recipe: rc.Recipe) -> list[dict]:
    """The box's files here at their size, in Fire's own folder, whose bytes are not the recipe's."""
    needed = {path for path, _ in recipe.required(layout)}
    out = []
    for f in recipe.files:
        path = rc.target(layout, f)
        if path not in needed or not layout.owns(path):
            continue
        try:
            if path.stat().st_size == f["size"] and sha256_of(path, Abort()) != f["sha256"]:
                out.append(f)
        except OSError:  # it can't be read back: as good as damaged
            out.append(f)
    return out


def mend(box_id: str, manager) -> list[str]:
    """Take a box's damaged files away and fetch them again, once; their names."""
    layout, recipe = manager.layout(), rc.load(box_id)
    if not receipts.status(layout, recipe).available:
        return []
    before = receipts.mended(layout, recipe)
    found = [f for f in damaged(layout, recipe) if rc.name(f) not in before]
    if found:  # marked before anything is taken away: once, whatever comes of it
        receipts.mark_mended(layout, recipe, [rc.name(f) for f in found])
    for f in found:
        logger.warning("voice boxes: %s of %s is damaged; fetching it again", rc.name(f), box_id)
        rc.target(layout, f).unlink(missing_ok=True)
    if found:
        manager.start(box_id)
    return [rc.name(f) for f in found]


def _stamp(box_id: str, layout: Layout) -> str:
    return str((receipts.read(layout, box_id) or {}).get("at"))


def suspect(box_id: str | None, manager=None) -> threading.Thread | None:
    """``box_id`` failed to load. Its look runs on its own thread (returned for the tests), once at a time and once for
    each install of it."""
    from fire_engine.boxes import routes

    if not box_id or (manager is None and not routes._by_itself()):
        return None
    manager = manager or routes.downloads()

    def look() -> None:
        try:
            stamp = _stamp(box_id, manager.layout())
            if _sound.get(box_id) != stamp and not mend(box_id, manager):
                _sound[box_id] = stamp
        except Exception:  # noqa: BLE001 - the failure that brought us here is already told
            logger.exception("voice boxes: %s couldn't be checked", box_id)
        finally:
            with _lock:
                _looking.discard(box_id)

    with _lock:
        if box_id in _looking:
            return None
        _looking.add(box_id)
    thread = threading.Thread(target=look, name=f"voice-box-damage-{box_id}", daemon=True)
    thread.start()
    return thread
