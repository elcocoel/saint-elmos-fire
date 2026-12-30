"""The last errors and crashes, for a report the person chooses to send (support_facts.py): when, where in Fire's code, the
error's type and how often. Read from the end of Fire's own logs when somebody asks, never before.

The logs hold spoken words, so nothing is copied from them. A line only counts when it has the shape Fire writes, its place
is a file Fire has, and its type is an error Python or Fire knows; anything else is left out or is "another error".

A log keeps the errors of every version that wrote to it. Only the running version's are told: those whose traceback names
its payload, and those that name none but came after it began. An error whose version and time can't be told is left out."""
from __future__ import annotations

import builtins
import os
import re
from datetime import datetime, timezone
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
#: How much of a log's end is read, and how many different troubles are told.
TAIL, KEEP = 2 * 1024 * 1024, 20
OTHER = "another error"
CRASH = "ended without closing"

_LINE = re.compile(r"(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d),\d{3} (\w+) ([\w.-]+): ")
_FILE = re.compile(r'  File "(?:[^"]*[\\/])?engine[\\/]([\w\\/-]+\.py)", line (\d{1,6}), in ')
#: The version a traceback's file belongs to: an installed Fire runs from payload/<version>/engine
#: (desktop_platform.programs_folder).
_VERSION = re.compile(r'  File "[^"]*[\\/]payload(?:-arm64)?[\\/]([^"\\/]+)[\\/]engine[\\/]')
_ERROR = re.compile(r"([A-Za-z_][\w.]*)(?::|$)")
_SERVER = re.compile(r"INFO: +(Started|Finished) server process \[(\d+)\]$")
_CHAINED = ("The above exception was the direct cause", "During handling of the above exception")


def is_place(value: object) -> bool:
    """A file of Fire's engine, with or without a line: "fire_engine/app.py:120"."""
    found = re.fullmatch(r"([\w/-]+\.py)(?::\d{1,6})?", value) if isinstance(value, str) else None
    return bool(found) and any((ENGINE / found[1]).with_suffix(end).is_file() for end in (".py", ".pyc"))


def is_error(name: object) -> bool:
    """An error's type that Python, Fire or a library loaded here has."""
    if not isinstance(name, str):
        return False
    if isinstance(getattr(builtins, name, None), type) and issubclass(getattr(builtins, name), BaseException):
        return True
    seen, left = set(), [Exception]
    while left:
        for kind in type.__subclasses__(left.pop()):
            if kind not in seen:
                if kind.__name__ == name:
                    return True
                seen.add(kind)
                left.append(kind)
    return False


def error_in(text: object) -> str | None:
    """The type of error an app's or a log's words name, when it is one that exists."""
    return next((word for word in re.findall(r"\b[A-Z]\w*(?:Error|Exception|Timeout)\b", str(text or "")) if is_error(word)), None)


def _utc(stamp: str | None) -> str | None:
    try:
        return datetime.strptime(stamp or "", "%Y-%m-%d %H:%M:%S").astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
    except (ValueError, OSError):
        return None


def _module(logger: str) -> str | None:
    place = logger.replace(".", "/") + ".py"
    return place if is_place(place) else None


def read(text: str, *, running: int | None = None) -> list[dict]:
    """The troubles in a log's text, oldest first. ``running``: the engine that runs now, which has not ended yet."""
    out: list[dict] = []
    at = held = None  # the last time a line told, and the trouble a traceback may still belong to
    place = version = None
    inside = follows = False  # in a traceback; the next traceback belongs to the trouble before it
    engines: dict[str, str | None] = {}
    for line in text.splitlines():
        if stamped := _LINE.match(line):
            at, inside, held, follows = stamped[1], False, None, True
            if stamped[2] in ("ERROR", "CRITICAL", "WARNING") and (where := _module(stamped[3])):
                held = {"lastAt": _utc(at), "place": where, "error": stamped[2].lower()}
                out.append(held)
        elif line == "Traceback (most recent call last):":
            held = held if follows else None
            inside, follows, place, version = True, False, None, None
        elif inside and (frame := _FILE.match(line)):
            where = f"{frame[1]}:{frame[2]}".replace("\\", "/")
            place = where if is_place(where) else place
            if (named := _VERSION.match(line)) and named[1] != "current":
                version = named[1]
        elif inside and line and not line.startswith(" "):
            inside = False
            if found := _ERROR.match(line):
                kind = found[1].rpartition(".")[2]
                kind = kind if is_error(kind) else OTHER
                if held is None:
                    held = {"lastAt": _utc(at), "place": None, "error": kind}
                    out.append(held)
                held.update({"error": kind, **({"place": place} if place else {}), **({"version": version} if version else {})})
        elif line.startswith(_CHAINED):
            follows = True  # the next traceback tells the same trouble, nearer to where it was seen
        elif server := _SERVER.match(line):
            if server[1] == "Started":
                engines.setdefault(server[2], at)
            else:
                engines[server[2]] = "closed"
    last = next(reversed(engines), None)
    for pid, began in engines.items():
        if began != "closed" and pid != str(running) and pid != last:
            out.append({"lastAt": _utc(began), "place": "fire_engine/__main__.py", "error": CRASH})
    return [one for one in out if one["place"]]


def tail(path: Path) -> str:
    try:
        with path.open("rb") as handle:
            size = handle.seek(0, os.SEEK_END)
            handle.seek(max(0, size - TAIL))
            return handle.read(TAIL).decode("utf-8", errors="replace")
    except OSError:
        return ""


def counted(found: list[dict]) -> list[dict]:
    """Each different trouble once, with how often it came and when last; the newest first."""
    out: dict[tuple, dict] = {}
    for one in found:
        kept = out.setdefault((one["place"], one["error"]), {name: one[name] for name in ("lastAt", "place", "error")} | {"count": 0})
        kept["count"] += 1
        kept["lastAt"] = max(filter(None, (kept["lastAt"], one["lastAt"])), default=None)
    return sorted(out.values(), key=lambda one: one["lastAt"] or "", reverse=True)[:KEEP]


def current(found: list[dict], version: str | None, since: str) -> list[dict]:
    """Those of the running version, which began at ``since`` ("2026-12-29T10:35Z")."""
    return [one for one in found if (one["version"] == version if one.get("version") else (one["lastAt"] or "") >= since)]


def last(logs: list[Path], version: str | None, since: str) -> list[dict]:
    return counted(current([one for path in logs for one in read(tail(path), running=os.getpid())], version, since))
