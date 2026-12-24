"""Fire owns rail visibility for every connected home."""

import json
import logging
import threading
from pathlib import Path

from fire_engine.home_sections import ORCA_OFF, orca_rail_profile
from saint_elmo_kit.registry import write_private_text

COMMAND = "settings.rail.setVisibility"
#: Fire's defaults have changed once: ORCA_OFF's pages were off. A file from before says so by not naming this number.
DEFAULTS = 2
_LOCK = threading.Lock()
logger = logging.getLogger(__name__)


class RailPreferences:
    def __init__(self, state_root: Path) -> None:
        self.path = state_root / "rail_visibility.json"

    def _load(self) -> dict[str, dict[str, bool]]:
        try:
            saved = json.loads(self.path.read_text())
        except FileNotFoundError:
            return {}
        if (not isinstance(saved, dict) or saved.get("version") != 1 or not isinstance(saved.get("homes"), dict)
                or any(not isinstance(sections, dict) or any(type(value) is not bool for value in sections.values())
                       for sections in saved["homes"].values())):
            raise ValueError("Invalid Fire rail preferences")
        if saved.get("defaults") != DEFAULTS:
            # Fire wrote each page's default beside the user's choices. An "off" here is that old default: start it again.
            orca = saved["homes"].get("orca", {})
            for section in ORCA_OFF.values():
                if orca.get(section) is False:
                    del orca[section]
        return saved["homes"]

    def _save(self, homes: dict[str, dict[str, bool]]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        write_private_text(self.path, json.dumps({"version": 1, "defaults": DEFAULTS, "homes": homes}) + "\n")

    def project(self, rows: list[dict], orca_runtime: Path | None) -> list[dict]:
        """Seed new declarations once and return all rows, including the hidden sections."""
        if not any(row.get("state") == "connected" and row.get("sections") for row in rows):
            return rows
        with _LOCK:
            try:
                homes = self._load()
                writable = True
            except (OSError, ValueError):
                logger.warning("Fire couldn't read its rail preferences")
                homes, writable = {}, False
            projected = []
            changed = False
            for row in rows:
                if row.get("state") != "connected" or not row.get("sections"):
                    projected.append(row)
                    continue
                home = row["id"]
                saved = homes.setdefault(home, {})
                missing = [section for section in row["sections"] if section["id"] not in saved]
                if missing:
                    native, _ = orca_rail_profile(orca_runtime) if home == "orca" else ({}, set())
                    for section in missing:
                        setting = section.get("setting", {})
                        saved[section["id"]] = native.get(setting.get("key"), setting.get("default", True))
                    changed = True
                projected.append({**row, "sections": [
                    {**section, "railVisible": saved[section["id"]]} for section in row["sections"]
                ]})
            if changed and writable:
                try:
                    self._save(homes)
                except OSError:
                    logger.warning("Fire couldn't save its rail defaults")
            return projected

    def set_visibility(self, home: str, section: str, visible: bool) -> None:
        with _LOCK:
            homes = self._load()
            homes.setdefault(home, {})[section] = visible
            self._save(homes)
