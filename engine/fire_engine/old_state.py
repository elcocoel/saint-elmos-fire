"""What Fire carries from the old app's state, once, when it runs from its own data folder.

The first desktop shells kept their data in a folder named Mini-Elmo (window_tools.OLD_APP); Fire's sits
beside it, named Fire, on every system (the Mac's Application Support, Windows' LOCALAPPDATA, Linux's XDG_DATA_HOME).
The move to Fire copied the state by hand and left settings behind, among them the phone relay: the engine started
without one and a paired phone worked only on the home Wi-Fi.

``carry(env)`` copies each file in ``CARRIED`` from ``<base>/Mini-Elmo/state`` to ``<base>/Fire/state`` when Fire's
state doesn't have it yet. It runs only when ``FIRE_STATE`` is a Fire data folder's ``state`` with the old folder
beside it, so a checkout, a scratch world or a test never reads the user's old state. It never overwrites, never
deletes, and logs what it carried.
"""
from __future__ import annotations

import logging
import os
import shutil
from pathlib import Path

from fire_engine.window_tools import OLD_APP

logger = logging.getLogger("fire.old_state")

#: The data folder's name, the same on every system (engine/start: FIRE_STATE is "<data folder>/state").
APP = "Fire"

#: Settings the old app kept that Fire reads from the same place. Paths are relative to the state folder.
CARRIED = (
    "phone/relay-url",  # the phone relay's wss URL (fire_engine/phone_door.py PhoneSettings)
)


def old_state(env: dict) -> Path | None:
    """The old app's state beside this Fire data folder's, or None when this isn't one."""
    raw = (env.get("FIRE_STATE") or "").strip()
    if not raw:
        return None
    state = Path(raw)
    if state.name != "state" or state.parent.name != APP:
        return None
    old = state.parent.parent / OLD_APP / "state"
    return old if old.is_dir() else None


def carry(env: dict | None = None) -> list[str]:
    """Copy what Fire still lacks from the old app's state; the relative paths carried."""
    env = os.environ if env is None else env
    old = old_state(env)
    if old is None:
        return []
    state = Path(env["FIRE_STATE"])
    carried = []
    for name in CARRIED:
        source, target = old / name, state / name
        if target.exists() or not source.is_file():
            continue
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
        except OSError as exc:
            logger.warning("old state: could not carry %s from %s: %s", name, old, exc)
            continue
        carried.append(name)
        logger.warning("old state: carried %s from %s", name, old)
    return carried
