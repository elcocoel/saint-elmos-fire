"""The graphics card on Windows and Linux. Where the computer has one, the listener and Better work on it (``graphics`` in
their entries of speech_parts.json: on which platforms). Which card is ggml's own choice (``speech_engines.ggml_chip``).

Each works there in a program of its own. What that one fails at, the processor does again, and everything after it
(``off``), until Fire is another version or the person turns the switch in Voice settings on again (``turn``).

Not on Windows on ARM: Qualcomm's own driver there gives wrong output for models stored in 8 bits, as this one is. ggml goes
around that since 19 December 2026, and the version parakeet.cpp brings is from May:
https://github.com/ggml-org/llama.cpp/issues/28290 and https://github.com/ggml-org/llama.cpp/pull/30821

Stdlib only."""
from __future__ import annotations

import contextlib
import functools
import json
import logging
import sys
from pathlib import Path

from fire_engine import desktop_platform, native_launch, speech_numbers, speech_rules, this_machine
from fire_engine.boxes import graphics_files, one_copy
from fire_engine.boxes.layout import Layout

logger = logging.getLogger(__name__)

ENGINE = Path(__file__).resolve().parents[2]
#: The program that works on the card, for each box that has one.
WORKERS = {"unified": "asr_worker_unified_graphics.py", "chatterbox": "chatterbox_worker_graphics.py"}
#: A driver can crash the program that asks for a card, or hang it: this is one of its own.
ASK = "import ctypes, sys; sys.path.insert(0, sys.argv[1]); from fire_engine.speech_engines import ggml_chip; ggml_chip(ctypes.CDLL(sys.argv[2]))"
#: The switch as it was kept; None: not read yet.
_kept: dict | None = None


def library() -> Path:
    """The payload's library for graphics cards."""
    return desktop_platform.native_library("parakeet", level="vulkan")


def _served(box_id: str | None) -> bool:
    machine = this_machine.this()
    return box_id in WORKERS and not machine.translated and speech_rules.platform_of(machine) in speech_rules.parts()[box_id]["graphics"]["on"]


@functools.cache
def card() -> bool:
    """Whether ggml finds a graphics card here. A driver that only draws on the processor is none. Blocking, the first
    time: up to half a minute, as a virus scanner may read the library first."""
    return _served("unified") and library().is_file() and native_launch._launch(
        Path(sys.executable), ("-I", "-c", ASK, str(ENGINE), str(library())), more=20) == "exit 0"


def worker(box_id: str | None) -> Path | None:
    """The program that does the box's work on the card; None where the processor does it."""
    if _served(box_id) and is_on() and (graphics_files.recipe(box_id) is None or graphics_files.here(box_id)) and card():
        return ENGINE / "tools" / WORKERS[box_id]
    return None


# ── the switch ──────────────────────────────────────────────────────────────────────


def _file() -> Path:
    return Layout.for_engine().receipts / "graphics.json"


def is_on() -> bool:
    """A failure turned it off for this version of Fire only."""
    global _kept
    if _kept is None:
        try:
            _kept = dict(json.loads(_file().read_text(encoding="utf-8")))
        except (OSError, ValueError, TypeError):
            _kept = {}
    return _kept.get("on", True) or "failed" in _kept and _kept["failed"] != speech_numbers.release()


def turn(on: bool, **why) -> None:
    global _kept
    _kept = {"on": on, **why}
    with contextlib.suppress(OSError):  # then it holds until Fire closes
        _file().parent.mkdir(parents=True, exist_ok=True)
        _file().write_text(json.dumps(_kept) + "\n", encoding="utf-8")


def off(box_id: str, broke) -> None:
    logger.warning("voice box %s: the graphics card failed (%s); the processor does its work now", box_id, broke)
    turn(False, failed=speech_numbers.release())


def on(_box_id: str) -> None:
    """The processor failed at the same: it wasn't the card."""
    turn(True)


def restart() -> None:
    """The person turned the switch: what is loaded closes, and the next sentence starts the other one."""
    for box_id in WORKERS:
        one_copy.rest(box_id)
