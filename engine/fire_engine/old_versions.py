"""Fire deletes its own old versions, the same way on every system.

Every update puts a whole version beside the last one, in ``payload/<version>``, and on Windows and Linux its Python in
``rt/environments/<version>``. Once the version that runs has worked (the app then records it: ``last-good`` on the Mac,
``good`` in versions.json elsewhere), the older ones go, in the background. The engine's pass every 30 seconds looks for
that record (models_on_machine.py, ``policy_loop``); one clean follows each time it changes, and one each start.

What stays: every version the app's record names (the one that runs, the one before it, the last that worked, a staged
one), this engine's own, one a bridge's ownership record names (homes/handoff.py), and one a running process names in its
command line or works in: Fire's Orca server runs on across updates (orca_keeper.py). When any of that can't be read,
nothing goes. A version is moved aside in one step and then deleted, so a half-deleted one never passes for a version,
and what can't be moved or deleted now goes at a later clean. Links are never followed: a Mac's version folder links to
the models and the Python every version shares."""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import threading
from pathlib import Path

from fire_engine import machine_readings
from fire_engine.desktop_platform import programs_folder
from fire_engine.update_routes import VERSION

logger = logging.getLogger(__name__)

RELEASE = Path(__file__).resolve().parents[2]
#: A version on its way out: moved aside, not deleted yet.
ASIDE = ".old-"
_NAMES = re.compile(r"[0-9a-f]{40,64}")


def recorded(payloads: Path) -> dict[str, str]:
    """The versions the app's record names: ``current``, ``good``, ``previous`` and ``staged``, those it has. Raises
    ``OSError`` or ``ValueError`` when there is a record that can't be read."""
    try:
        kept = json.loads((payloads / "versions.json").read_text(encoding="utf-8"))
        if not isinstance(kept, dict):
            raise ValueError("versions.json holds no record")
        found = {name: kept.get(name) for name in ("current", "good", "previous", "staged")}
    except FileNotFoundError:  # the Mac's links
        found = {}
        for name, link in (("current", "current"), ("good", "last-good"), ("previous", "previous"), ("staged", "pending")):
            try:
                found[name] = os.readlink(payloads / link)
            except FileNotFoundError:
                continue
    return {name: version for name, version in found.items() if isinstance(version, str) and VERSION.match(version)}


def in_use(data: Path) -> set[str] | None:
    """The versions running processes and the bridges' ownership records name; None when one of them can't be read."""
    commands, folders = machine_readings.process_table(), machine_readings.working_folders()
    if not commands or not folders:
        return None
    try:
        owners = [path.read_text(encoding="utf-8") for path in (data / "homes").glob("*.owner.json")]
    except (OSError, ValueError):
        return None
    return set(_NAMES.findall("\n".join([*(command for _, command in commands.values()), *folders, *owners])))


def _plain(folder: Path) -> bool:
    return folder.is_dir() and not folder.is_symlink() and not os.path.isjunction(folder)


def clean(data: Path, own: str) -> list[str]:
    """Deletes the versions nothing needs, and answers which. ``own``: the version this engine runs."""
    payloads = data / programs_folder("payload")
    places = [folder for folder in (payloads, data / "rt" / programs_folder("environments")) if _plain(folder)]
    # The folders first and what names them after: a version that arrives meanwhile isn't on the list.
    there = [entry for place in places for entry in place.iterdir()
             if VERSION.match(entry.name.removeprefix(ASIDE)) and _plain(entry)]
    used = in_use(data)
    if used is None:
        return []
    gone = []
    for folder in there:
        version = folder.name.removeprefix(ASIDE)
        try:
            if folder.name == version:
                named = recorded(payloads)  # again for each: the app may stage or go back at any moment
                if named.get("current") is None or named["current"] != named.get("good"):
                    break
                if version == own or version in used or version in named.values():
                    continue
                folder = folder.rename(folder.with_name(ASIDE + version))
            shutil.rmtree(folder)
            gone.append(version)
        except (OSError, ValueError) as exc:
            logger.info("old versions: %s stays for now (%s)", version, exc)
    if gone:
        logger.info("old versions: deleted %d", len(gone))
    return gone


class OldVersions:
    """One engine's clean-ups. ``look`` costs two small reads until a version has newly worked."""

    def __init__(self, env=os.environ, release: Path = RELEASE) -> None:
        data, own = env.get("FIRE_DIR"), env.get("FIRE_PAYLOAD_VERSION", "")
        self.data, self.own, self._cleaned = Path(data) if data else None, own, None
        # Only an installed Fire has versions: a checkout's engine never cleans, whatever folder it is given.
        self.installed = bool(data and VERSION.match(own)) and os.path.realpath(
            Path(data) / programs_folder("payload") / own) == os.path.realpath(release)

    def look(self) -> threading.Thread | None:
        """Starts a clean when the version that runs has newly worked. Its thread never holds up a quit."""
        if not self.installed:
            return None
        try:
            named = recorded(self.data / programs_folder("payload"))
        except (OSError, ValueError):
            return None
        good = named.get("good")
        if good is None or good != named.get("current") or good == self._cleaned:
            return None
        self._cleaned = good
        thread = threading.Thread(target=self._clean, name="fire-old-versions", daemon=True)
        thread.start()
        return thread

    def _clean(self) -> None:
        try:
            clean(self.data, self.own)
        except Exception:  # noqa: BLE001 - never this engine's trouble: the next clean tries again
            logger.exception("old versions: the clean-up stopped")
