"""The order of the downloads ("the user speaking with Fire as soon as
possible"), as data (``tiers.json``) the engine's one queue keeps (``runner.Downloads``), so every door gets it.

* **First launch** (``Downloads.first_launch``, started by the person's first press in setup or on a Download, never
  before it): on an install with no box at all, the core box, the ears for the machine's language (Nemotron Unified, or Whisper where
  Unified can't hear it: ``chat_speech.v1_ears``), and the light voice, Kitten; when Kitten doesn't speak that
  language, the first voice of small, medium, large that does. Kept in ``models/voice-boxes/first-launch.json``, so a
  quit and a relaunch carry on where they were, and a box the person cancels stays cancelled.
* **Then everything else** (setup's picks, Voice settings' Download): the ears a chosen language needs, the small
  voices, the medium voice (Chatterbox with its voices), the full chooser's other picks, the large voice; within a
  bucket the smaller download first. Never "all transcribers, then all voices".

A download someone asks for goes where its rank puts it among the ones waiting (the one downloading carries on), and
before every background job. The rank is stdlib only; picking the first launch's boxes reads the catalog (in the engine).
"""

from __future__ import annotations

import json
import logging
import time
import uuid
from functools import lru_cache
from pathlib import Path

from fire_engine import desktop_platform

logger = logging.getLogger(__name__)

DATA_FILE = Path(__file__).with_name("tiers.json")
BUCKETS = ("ears", "small", "medium", "others", "large")
MARKER = "first-launch.json"


@lru_cache(maxsize=1)
def data() -> dict:
    return json.loads(DATA_FILE.read_text())


# ── the first launch's record ────────────────────────────────────────────────────


def marker_path(layout) -> Path:
    return layout.receipts / MARKER


def read(layout) -> dict | None:
    try:
        body = json.loads(marker_path(layout).read_text())
    except (OSError, ValueError):
        return None
    return body if isinstance(body, dict) else None


def write(layout, body: dict) -> dict:
    path = marker_path(layout)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")  # its own: two requests may write it at once
    try:
        tmp.write_text(json.dumps(body, indent=1) + "\n")
        desktop_platform.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    return body


def brought(layout) -> list[str]:
    """The boxes the first launch brought (or is bringing): setup still opens by itself with only these here."""
    body = read(layout) or {}
    return list(body.get("boxes") or []) if body.get("state") in ("downloading", "done") else []


def pending(layout) -> list[str]:
    body = read(layout) or {}
    if body.get("state") != "downloading":
        return []
    return [box for box in body.get("boxes") or [] if box not in (body.get("dropped") or [])]


def drop(layout, box_id: str) -> None:
    """The person cancelled a box the first launch started: it stays cancelled."""
    body = read(layout)
    if body and body.get("state") == "downloading" and box_id in (body.get("boxes") or []):
        dropped = list(body.get("dropped") or [])
        if box_id not in dropped:
            write(layout, {**body, "dropped": [*dropped, box_id]})


def settle(layout, available) -> None:
    """Done once every box it started (and not cancelled) is here."""
    body = read(layout)
    if body and body.get("state") == "downloading" and all(available(box) for box in pending(layout)):
        write(layout, {**body, "state": "done", "doneAt": time.strftime("%Y-%m-%dT%H:%M:%S%z")})


# ── the rank ───────────────────────────────────────────────────────────────────


def size(box_id: str) -> int:
    """What a box's Download brings, in bytes: its files and its voices."""
    from fire_engine.boxes import recipes as rc
    from fire_engine.platform_data import PlatformGap

    try:
        recipe = rc.load(box_id)
    except (KeyError, OSError, ValueError, PlatformGap):  # PlatformGap: no such box on this platform
        return 0
    voices = int((recipe.voices or {}).get("archive", {}).get("size") or 0)
    return recipe.bytes_total + voices  # every voice box comes with its voices


def rank(box_id: str, layout=None) -> tuple[int, int]:
    """Where a box goes in the queue, smallest first: (its bucket, then its place or its size)."""
    table = data()
    if box_id == table["core"]:
        return (0, 0)
    first = pending(layout) if layout is not None else []
    if box_id in first:
        return (1, first.index(box_id))
    for i, bucket in enumerate(BUCKETS):
        if box_id in table[bucket]:
            return (2 + i, size(box_id))
    return (2 + len(BUCKETS), size(box_id))


def queue_order(box_ids, layout=None) -> list:
    """Box ids (or anything with an ``id``) in the order the queue fetches them (``rank``): the one order setup's page
    one, its receipt, the downloads list and Voice settings all show."""
    return sorted(box_ids, key=lambda item: rank(item if isinstance(item, str) else item.id, layout))


def group(box_id: str) -> str:
    """The list's group for a box: 'ears' (the core box and the ears), then its bucket; a box no list names, 'others'."""
    table = data()
    if box_id == table["core"] or box_id in table["ears"]:
        return "ears"
    return next((bucket for bucket in BUCKETS if box_id in table[bucket]), "others")


# ── the first launch's boxes ──────────────────────────────────────────────────────


def machine_language(languages: list[str]):
    """The machine's language as the chooser offers it (a box_catalog.Lang): the first of its settings' languages
    Fire knows, else English."""
    from fire_engine import first_run

    rows = {row["id"]: row for row in first_run.chooser_languages()}
    group = next((g for g in (first_run._group_of(tag, languages) for tag in languages) if g in rows), "EN")
    return first_run._lang(rows[group])


def _starts(box_id: str) -> bool:
    from fire_engine import voice_boxes

    box = voice_boxes.BY_ID.get(box_id)
    return box is None or voice_boxes.start_reason(box) is None


def pick_first_launch(languages: list[str], memory_gb: float) -> dict:
    """{"language", "group", "boxes"} for a machine with these languages (its settings' order) and this memory."""
    from fire_engine import box_catalog, chat_speech

    table = data()
    lang = machine_language(languages)
    # v1's ears that this machine can start (Whisper where Unified's library won't load on this Linux): a locked pick
    # would only be dropped, and the first launch would bring no ears at all.
    ears = chat_speech.v1_ears(lang.code, _starts)
    by_id = box_catalog.CATALOG.by_id
    candidates = [by_id[i] for i in (*table["small"], *table["medium"], *table["large"])
                  if i in by_id and box_catalog.built(by_id[i]) and box_catalog.allowed(by_id[i], None)]  # never Fish by itself
    speaking = [entry for entry in candidates if box_catalog.covers(entry, lang)]
    fitting = [entry for entry in speaking if box_catalog.fits_alone(entry, memory_gb)]
    voice = (fitting or speaking)[0].id if speaking else table["light"]
    return {"language": lang.code, "group": lang.id, "boxes": [table["core"], ears, voice]}


__all__ = ["BUCKETS", "brought", "data", "drop", "group", "queue_order", "machine_language", "pending", "pick_first_launch", "rank", "read",
           "settle", "size", "write"]
