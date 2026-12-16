"""Read-only native notification inventory. Fire never uses these preferences for delivery."""

import asyncio
import json
from functools import lru_cache
from pathlib import Path

from fire_engine.home_sections import orca_profile_documents
from fire_engine.orca_rpc import runtime_json_path


@lru_cache(maxsize=1)
def _profiles(folder: Path) -> tuple[dict, ...]:
    return tuple(json.loads(path.read_text()) for path in sorted(folder.glob("*.json")))


def _value(documents: dict, key: str):
    path = key.split(".")
    root = documents.get("ui") if path[0] == "ui" else documents.get("settings")
    value = root
    for part in path[1:] if path[0] == "ui" else path:
        if not isinstance(value, dict) or part not in value:
            return {}
        value = value[part]
    return {"value": value} if value is None or type(value) in (str, bool, int, float) or (
        isinstance(value, list) and all(isinstance(item, str) for item in value)) else {}


async def profiles(folder: Path, homes: set[str] | None, at: int) -> list[dict]:
    rows = _profiles(folder)
    documents = await asyncio.to_thread(orca_profile_documents, runtime_json_path(), "settings", "ui") \
        if homes is None or "orca" in homes else {}
    out = []
    for row in rows:
        if homes is not None and row["home"] not in homes:
            continue
        settings = row["settings"]
        if row["home"] == "orca":
            settings = [{**field, **_value(documents, field["key"])} for field in settings]
        out.append({**row, "id": "notifications", "settings": settings,
                    "source": {"via": "engine", "name": "Native notification inventory", "at": at}})
    return out
