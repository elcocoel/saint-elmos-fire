"""The folder an agent starts in when a chat has none of its own: a visible ``Fire`` folder in the user's home.

An agent started in the home folder scans it, and on a Mac that asks for iCloud Drive, Music, Documents, Downloads,
Contacts and Calendar one after another. ``~/Fire`` is no protected place, so nothing asks. It is made when first needed
(a clean install has none). A chat the person points at a folder still opens there. The same on Windows and Linux.
``FIRE_USER_FOLDER`` names another folder (tests, and a machine that wants it elsewhere).
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

NAME = "Fire"


def fire_folder() -> Path:
    """``~/Fire``, created if it isn't there yet. If it can't be made, the system temp folder is the last resort (never the home folder, never a crash)."""
    given = (os.environ.get("FIRE_USER_FOLDER") or "").strip()
    folder = Path(given).expanduser() if given else Path.home() / NAME
    try:
        folder.mkdir(parents=True, exist_ok=True)
    except OSError:
        return Path(tempfile.gettempdir())
    return folder


__all__ = ["NAME", "fire_folder"]
