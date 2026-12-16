# Lifted from: Saint Elmo Systems
# Mode: shim
# Modifications: 1. only TERM_GRACE_SECONDS, _sweep_leftover_group
#   and reap_sync are kept, byte-identical; every other function, the buffer
#   policy and the TYPE_CHECKING imports are dropped; 2. new module docstring and only
#   the imports/logger these lines need.
"""Child-process teardown seam (the part nemotron_sibling.py uses)."""

from __future__ import annotations

import contextlib
import logging
import os
import signal
from typing import Any

logger = logging.getLogger(__name__)

# The one grace a child gets to honour SIGTERM before the seam escalates to
# SIGKILL. Decided here, once, for every runtime — same reasoning as the buffer
# above: a timeout chosen separately at each teardown site is a timeout chosen
# by accident. See the "child lifetime" section.
TERM_GRACE_SECONDS = 5.0


def _sweep_leftover_group(group: int | None, *, label: str) -> None:
    """Kill descendants that outlived a leader which exited gracefully.

    Honest about the one residual race: once the leader is reaped its pid is
    free, so a group id could in principle be re-issued. We therefore only
    signal a group that still answers ``killpg(group, 0)`` — POSIX keeps a group
    id reserved while the group has members — and never our own group. What
    remains is a pid wraparound landing between the leader's reap and this
    probe; that is stated rather than papered over.
    """
    if group is None or group in (0, os.getpgrp()):
        return
    try:
        os.killpg(group, 0)
    except OSError:
        return  # the group is empty: nothing outlived the leader
    logger.warning(
        "transport.reap: %s exited but left descendants in group %d; killing the group",
        label, group,
    )
    with contextlib.suppress(OSError):
        os.killpg(group, signal.SIGKILL)


def reap_sync(proc: Any, *, label: str = "child", grace: float = TERM_GRACE_SECONDS) -> int | None:
    """:func:`reap` for a blocking ``subprocess.Popen`` child (no event loop).

    Same order, same group discipline, same bounded waits. Kept here rather than
    reinvented at the one sync call site, because "there is only one owner" is
    the whole point — a second correct-looking teardown somewhere else is how
    this bug class comes back.
    """
    if proc is None or proc.poll() is not None:
        return getattr(proc, "returncode", None)
    from fire_engine.worker_process import kill_tree, process_groups
    if not process_groups():
        kill_tree(proc)
        return proc.wait(timeout=grace)
    pid = proc.pid
    try:
        group = pid if os.getpgid(pid) == pid else None
    except OSError:
        group = None

    def _signal(sig: int) -> None:
        try:
            os.killpg(group, sig) if group is not None else proc.send_signal(sig)
        except (ProcessLookupError, OSError):
            pass

    _signal(signal.SIGTERM)
    try:
        proc.wait(timeout=grace)
    except Exception:
        logger.warning("transport.reap_sync: %s ignored SIGTERM; escalating", label)
        _signal(signal.SIGKILL)
        with contextlib.suppress(Exception):
            proc.wait(timeout=grace)
    _sweep_leftover_group(group, label=label)
    return proc.returncode
