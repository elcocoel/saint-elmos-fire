"""One copy of a model at a time: a box's self-check and that box's own workers never hold it in memory together.

A check (``runner.run_check``) loads the box's whole model in a process of its own. Beside a worker that already holds it,
that is a second copy (Better: 4.8 GB), and a machine whose memory runs out ends Fire. So:

* a check doesn't begin while a worker of its box is loaded, or is loading (``checking`` raises ``InUse``);
* a worker about to load while its box is being checked stops that check at once, waits until its processes are gone,
  and loads (``loading``). The voice never waits for a check to finish: the check gives way, and runs another time.

Every worker says so here itself, in the one place it starts its process: ``ChatterboxTTS``, ``WorkerTTS``
(voice_engines.py) and ``Ears`` (stacks/newest_asr.py). A check's own worker is in the check's process, with a registry
of its own there."""

from __future__ import annotations

import logging
import threading
import weakref
from collections import Counter
from contextlib import contextmanager

from fire_engine.boxes.download import Abort, Aborted

logger = logging.getLogger(__name__)

#: The longest a voice waits for a stopped check's processes to be gone; then it loads anyway.
GONE_S = 5.0


class InUse(Exception):
    """The box's own worker is loaded, or just began to load: its check didn't run to its end."""


class _Check:
    def __init__(self) -> None:
        self.abort = Abort()
        self.gave_way = False
        self.gone = threading.Event()


_lock = threading.Lock()
_workers: dict[str, weakref.WeakSet] = {}
_loading: Counter = Counter()
_checks: dict[str, _Check] = {}


def _runs(worker) -> bool:
    process = getattr(worker, "_process", None)
    return process is not None and process.poll() is None


def _loaded(box_id: str) -> list:
    return [worker for worker in _workers.get(box_id, ()) if _runs(worker)]


def in_use(box_id: str) -> bool:
    with _lock:
        return _loading[box_id] > 0 or bool(_loaded(box_id))


@contextmanager
def loading(box_id: str | None, worker):
    """Around a worker's start, from before its process begins until it has answered. ``box_id`` None: no box."""
    if not box_id:
        yield
        return
    with _lock:
        _loading[box_id] += 1
        _workers.setdefault(box_id, weakref.WeakSet()).add(worker)
        check = _checks.get(box_id)
        if check is not None:
            check.gave_way = True
    try:
        if check is not None:
            logger.info("voice boxes: %s is needed now; its check gives way", box_id)
            check.abort.trigger()
            if not check.gone.wait(GONE_S):
                logger.warning("voice boxes: %s's check didn't stop in %.0f s; its voice loads anyway", box_id, GONE_S)
        yield
    finally:
        with _lock:
            _loading[box_id] -= 1


@contextmanager
def checking(box_id: str, abort: Abort):
    """Around a box's check; gives the check its own ``Abort`` (the job's ends it too). ``InUse`` when a worker of the box
    is loaded, or when one stopped this check to load."""
    check = _Check()
    with _lock:
        if _loading[box_id] > 0 or _loaded(box_id) or box_id in _checks:
            raise InUse(box_id)
        _checks[box_id] = check
    detach = abort.on_abort(check.abort.trigger)
    try:
        if abort.aborted:
            raise Aborted("Aborted")
        yield check.abort
    except Aborted:
        if check.gave_way and not abort.aborted:
            raise InUse(box_id) from None
        raise
    finally:
        detach()
        with _lock:
            _checks.pop(box_id, None)
        check.gone.set()


def rest(box_id: str) -> None:
    """Close the box's loaded workers, each between two requests. For a box that isn't available (what a
    worker of it still holds are files that were replaced), and when the graphics card's switch turned."""
    with _lock:
        loaded = _loaded(box_id)
    for worker in loaded:
        worker.rest()
