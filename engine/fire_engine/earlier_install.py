"""Was this Fire set up before it waited for a press? Read once, as an engine first starts on a data folder.

A new Fire starts with Orca not connected: its server and live connection start only once the person connects it. An
install an earlier version set up never wrote that down (Orca was connected by being here), so it says so for itself:
anything below is something only a Fire that had already run left behind. The answer is kept in ``<state>/orca.json``
(``orca_home.py``), which is the only word from then on.
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path

logger = logging.getLogger(__name__)

#: "1" or "0": what an engine with no ``orca.json`` takes Orca for, whatever the folder says (tests: tools/engine_env.py).
CONNECTED_ENV = "FIRE_ORCA_CONNECTED"


def traces(state_root: Path, fire_dir: Path | None, receipts: Path | None) -> list[str]:
    """What an earlier run left: setup's own choice, the apps' entries and settings ledger, Orca's pairing, the boxes."""
    found = []
    if (state_root / "first_run.json").exists():
        found.append("setup's choice")
    if fire_dir is not None:
        if (fire_dir / "window-tools.json").exists():
            found.append("the apps' settings ledger")
        if any(path.name.count(".") == 1 for path in (fire_dir / "homes").glob("*.json")):
            found.append("a connected app")
        if (fire_dir / "orca-pairing" / "serve.out").exists():
            found.append("Orca's pairing")
    if receipts is not None and receipts.is_dir() and any(receipts.glob("*.json")):
        found.append("a voice")
    return found


def orca_connected(state_root: Path, *, orca_here, env: dict | None = None, keep: bool = True) -> bool:
    """Whether Orca counts as connected on a folder with no ``orca.json``, kept there (not with ``keep`` False).
    ``orca_here()``: is Orca on this machine? On an earlier install without it, there was nothing to connect."""
    from fire_engine.homes.supervisor import fire_dir

    env = os.environ if env is None else env
    asked = (env.get(CONNECTED_ENV) or "").strip()
    if asked in ("0", "1"):
        return asked == "1"
    folder = fire_dir(env)
    try:
        from fire_engine.boxes.layout import Layout

        receipts = Layout.for_engine(env).receipts
    except Exception:  # noqa: BLE001 - the other traces still count
        receipts = None
    found = traces(Path(state_root), folder, receipts)
    paired = folder is not None and (folder / "orca-pairing" / "serve.out").exists()
    on = bool(found) and (paired or bool(orca_here()))
    logger.info("orca: %s", f"stays connected; this Fire was set up before ({', '.join(found)})" if on
                else "not connected until the person connects it")
    if keep:
        path = Path(state_root) / "orca.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps({"connected": True} if on else {"connected": False, "chosen": False}))
        os.replace(temp, path)
    return on


__all__ = ["CONNECTED_ENV", "orca_connected", "traces"]
