"""The folders where the connected apps keep their keys and settings, closed to file links in every app's chats.

Each app says its own: a row of the ACP table in ``keyFolders`` (engine/connections/acp/agents.json), an app with a bridge of
its own in ``Shipped.key_folders`` (connections.py). A folder is written as that app's makers do: ``~`` is the home folder and
``%NAME%`` a variable, which counts only while it is set to a whole path. The usual place stays closed when a variable moves the
folder: what was kept there before is still there. ``open`` names what the app keeps in it that is the user's work and not its
own (OpenCode's and Codex's worktrees): a chat may run there. A ``*`` in it stands for one folder of any name (the pictures
Grok Build made, a folder in each project). ``test_app_places.py`` fails for an app users see that says none.
"""
from __future__ import annotations

import functools
import os
import re
import time
import unicodedata
from pathlib import Path

from fire_engine import acp_agents, desktop_platform

#: Every user's own, whichever app the chat is in.
COMMON = ("~/.ssh", "~/.aws", "~/.gnupg", "~/.config/gh", "~/Library/Keychains")
_VARIABLE = re.compile(r"%([A-Z][A-Z0-9_]*)%")


@functools.lru_cache(maxsize=1)
def said() -> dict[str, tuple]:
    """app -> the folders it says, as written."""
    from fire_engine.connections import SHIPPED

    return {app: tuple(acp_agents.row(app).get("keyFolders") or ()) if app in acp_agents.rows() else shipped.key_folders
            for app, shipped in SHIPPED.items()}


def expand(place: str | dict, env=None) -> Path | None:
    """A folder as an app writes it, on this machine; None when it isn't one here."""
    env = os.environ if env is None else env
    place = {"path": place} if isinstance(place, str) else place
    if place.get("os") not in (None, desktop_platform.node_platform()):
        return None
    values = {name: (env.get(name) or "").strip() for name in _VARIABLE.findall(place["path"])}
    if not all(values.values()):
        return None
    path = Path(_VARIABLE.sub(lambda found: values[found[1]], place["path"])).expanduser()
    return path if path.is_absolute() else None


def folders(env=None) -> dict[Path, tuple[Path, ...]]:
    """Each closed folder on this machine, with the folders inside it that stay open."""
    out: dict[Path, tuple[Path, ...]] = {}
    for place in (*COMMON, *(place for places in said().values() for place in places)):
        if (path := expand(place, env)) is not None:
            out[path] = (*out.get(path, ()), *(path / name for name in (place.get("open") or () if isinstance(place, dict) else ())))
    return out


@functools.lru_cache(maxsize=1)
def _variables() -> tuple[str, ...]:
    return tuple(sorted({name for places in said().values() for place in places
                         for name in _VARIABLE.findall(place if isinstance(place, str) else place["path"])}))


def _name(path: Path) -> str:
    return unicodedata.normalize("NFC", path.name).casefold()


@functools.lru_cache(maxsize=4)
def _held(_values, _period) -> dict[str, list[tuple[Path, tuple[Path, ...]]]]:
    """The closed folders where they really are, by their own names: read once for a listing of thousands of files."""
    out: dict[str, list] = {}
    for folder, exceptions in folders().items():
        real = Path(os.path.realpath(folder))
        out.setdefault(_name(real), []).append((real, tuple(_open(folder, real, inner) for inner in exceptions)))
    return out


def _open(folder: Path, real: Path, inner: Path) -> Path:
    """An open folder where it really is. One with a ``*`` is taken as written: a link on its way opens nothing."""
    return real / inner.relative_to(folder) if "*" in inner.parts else Path(os.path.realpath(inner))


def _opens(path: Path, inner: Path) -> bool:
    if "*" not in inner.parts:
        return _is(path, inner)
    return len(path.parts) == len(inner.parts) and all(said in ("*", part) for part, said in zip(path.parts, inner.parts))


def _is(path: Path, folder: Path) -> bool:
    """The same folder, also when it is written in other capitals: a Mac and Windows take ``.CONFIG/Goose`` for one."""
    if path == folder:
        return True
    try:
        return _name(path) == _name(folder) and os.path.samefile(path, folder)
    except (OSError, ValueError):
        return False


def closed(path) -> bool:
    """Is this path, where it really is, a closed folder or inside one?"""
    real = Path(os.path.realpath(path))
    held = _held((str(Path.home()), *map(os.environ.get, _variables())), int(time.monotonic()))
    above = (real, *real.parents)
    for part in above:
        for folder, exceptions in held.get(_name(part), ()):
            # An open folder holds only what is inside it, never itself.
            if _is(part, folder) and not any(_opens(inside, inner) for inside in above[1:] for inner in exceptions):
                return True
    return False


__all__ = ["COMMON", "closed", "expand", "folders", "said"]
