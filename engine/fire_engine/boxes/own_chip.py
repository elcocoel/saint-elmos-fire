"""The listener as a program of this machine's own kind, where the system translates Fire: Fire's Windows build is x64, and
Windows on ARM translates it. Everything else of Fire stays translated.

Which boxes have one is data: ``ownChip`` in the box's cell of platform_data.json names the environment, whose own cell has the
``chip`` and the ``python`` it is made with. It comes beside the box's own environment, never in its place, in a folder of
its own. The box's self-check hears with it first (``runner.proven``). Whatever fails, making it or hearing with it, the box
runs as it does on every other machine. One that breaks later gives the same sentence to the other listener (``Ears``,
stacks/newest_asr.py) and stays off until Fire starts again.

What it proved stands in its folder, for the lock it was made from. Stdlib only."""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path

from fire_engine import platform_data, this_machine
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.layout import Layout
from fire_engine.desktop_platform import UnsupportedPlatform

logger = logging.getLogger(__name__)

SAID = ".fire-own-chip.json"
TRYING, HEARD, REFUSED = "trying", "heard", "refused"
#: The boxes whose own listener broke since Fire started.
_off: set[str] = set()


def environment(box_id: str | None) -> str | None:
    """The environment a box's listener of this machine's own kind runs in; None where nothing is translated, or none is made."""
    if not box_id or not this_machine.this().translated:
        return None
    try:
        return platform_data.cell(("boxes", box_id)).get("ownChip")
    except (KeyError, platform_data.PlatformGap, UnsupportedPlatform):
        return None


def _read(layout: Layout, name: str) -> dict:
    try:
        said = json.loads((layout.venvs[name] / SAID).read_text(encoding="utf-8"))
        return said if said["lock"] == rc.lock_digest(name) else {}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def _write(layout: Layout, box_id: str, what: str | None) -> None:
    name = environment(box_id)
    said = {**_read(layout, name), "lock": rc.lock_digest(name), box_id: what}
    file = layout.venvs[name] / SAID
    new = file.with_name(SAID + ".new")
    new.write_text(json.dumps(said) + "\n", encoding="utf-8")
    os.replace(new, file)


def python(box_id: str | None, layout: Layout | None = None, *, trying: bool = False) -> Path | None:
    """The Python a box's own listener runs in, once it has heard the self-check's words (``trying``: before that too)."""
    name = environment(box_id)
    if name is None or box_id in _off:
        return None
    layout = layout or Layout.for_engine()
    if name not in layout.venvs or _read(layout, name).get(box_id) not in ((TRYING, HEARD) if trying else (HEARD,)):
        return None
    found = layout.python(name)
    return found if found.is_file() else None


def wanting(layout: Layout, box_id: str) -> bool:
    """Whether a box could have its own listener here and it was never made, or never heard."""
    name = environment(box_id)
    return name in layout.venvs and _read(layout, name).get(box_id) in (None, TRYING)


def prepare(ctx, recipe: rc.Recipe) -> bool:
    """Its environment is here and the next self-check hears with it. False, and never an error, where there is none."""
    from fire_engine.boxes import steps
    from fire_engine.boxes.download import Aborted

    layout, name = ctx.layout, environment(recipe.id)
    if name not in layout.venvs or _read(layout, name).get(recipe.id) == REFUSED:
        return False
    try:
        if steps.venv_state(layout, name) != "ours":
            if ctx.adopt:
                return False
            steps.ensure_venv(ctx, name)
        if _read(layout, name).get(recipe.id) != HEARD:
            _write(layout, recipe.id, TRYING)
    except Aborted:
        raise
    except Exception as error:  # noqa: BLE001 - whatever it is, the box runs as on every other machine
        logger.warning("voice box %s: no listener of this machine's own kind: %s", recipe.id, error)
        return False
    _off.discard(recipe.id)
    return True


def keep(layout: Layout, box_id: str, what: str | None) -> None:
    """What its self-check said; None: nothing yet, and the other listener hears the next one."""
    try:
        _write(layout, box_id, what)
    except OSError as error:
        logger.warning("voice box %s: what its own listener said was not kept: %s", box_id, error)


def off(box_id: str, why) -> None:
    """The other listener hears from here, until Fire starts again or ``on``."""
    logger.warning("voice box %s: its listener of this machine's own kind failed (%s); the other one hears now", box_id, why)
    _off.add(box_id)


def on(box_id: str) -> None:
    """The other one failed at the same: it wasn't this one's fault."""
    _off.discard(box_id)
