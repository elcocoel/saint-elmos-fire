"""Why an app did not start, in its own words: a bridge leaves them in its log, the engine reads them there."""
from __future__ import annotations

import re
import sys
from pathlib import Path

from .plain_error import NO_REASON, plain_error

#: In a bridge's log: the app's own reason for not starting (``say_start_failed``), for the row the user reads.
START_SAID = "The app did not start: "
START_MAX = 300
_COLOUR = re.compile(r"\x1b\[[0-9;]*m")
_LOGGED = re.compile(r"^\d{4}-\d\d-\d\dT\S+\s+(?P<level>[A-Z]+)\s+[\w:.]+:\s*")
_ERRING = re.compile(r"error|cannot|can't|could not|failed|invalid|not found|no such|denied|refused|unsupported", re.IGNORECASE)
_STACK = re.compile(r"^(?:at |File \"|Traceback|\^|Node\.js v|node:|throw |[{}\[\]]|(?:code|errno|syscall|path): )")


def start_reason(printed: str) -> str:
    """The app's own reason for not starting, from what it printed: its last error line, or its last words. "" for none."""
    lines = [line.strip() for line in _COLOUR.sub("", printed or "").splitlines()]
    lines = [line for line in lines if line and not _STACK.match(line)]
    logged = [line for line in lines if (kind := _LOGGED.match(line)) and kind["level"] == "ERROR"]
    erring = logged or [line for line in lines if _ERRING.search(line)] or lines
    reason = plain_error(_LOGGED.sub("", erring[-1])) if erring else NO_REASON
    if reason == NO_REASON:
        return ""
    reason = re.sub(r"[0-9a-fA-F]{32,}", "…", reason.replace(str(Path.home()), "~"))
    return reason if len(reason) <= START_MAX else reason[:START_MAX - 1].rstrip() + "…"


def say_start_failed(printed: str) -> None:
    """A bridge whose app would not start leaves the app's own reason as a line of its log."""
    if reason := start_reason(printed):
        print(START_SAID + reason, file=sys.stderr, flush=True)
