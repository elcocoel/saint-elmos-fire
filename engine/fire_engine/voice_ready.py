"""One answer to "is the voice ready?", for every place that says it: the downloads pill and the setup
command. The voice the person picked is ready when Fire can hear and that voice can speak, each proven by its own check (``boxes/receipts.py``), and the pipeline they make opens: the same question the voice asks
when it starts (``stack.availability``), so none of them can say ready while another is still waiting.

    GET /api/voice-boxes/ready?pipeline=<the box chosen now>

    {"voice": {"id", "name"},       the voice the person picked, by the name they picked it by (Light, Better)
     "state": "ready" | "downloading" | "checking" | "setting-up" | "failed" | "missing",
     "percent": 0-99 | null,        what has arrived of everything it needs; null once all of it has (what is left is the
                                    state: checking or setting up, never a percent that stands still)
     "secondsLeft": n | null,       for what is still to download, at the speed measured; null until it is
     "works": {"id", "name"} | null another voice that Fire speaks with, and hears, until then
     "error": "…" | null, "retry": [box ids],
     "adding": null | {"voice", "state", "percent", "secondsLeft", "error", "retry"}}   the picked one is ready, and this
                                    one is on its way beside it

``missing``: it isn't here and nothing brings it (nobody pressed). Read on a worker thread: it looks at files.
"""

from __future__ import annotations

import logging
from typing import Callable

from fire_engine import editions
from fire_engine.boxes import receipts, tiers
from fire_engine.boxes import recipes as rc
from fire_engine.platform_data import PlatformGap

logger = logging.getLogger(__name__)

STEPS = {"verifying": "checking", "setting-up": "setting-up"}


def ears_for(ears: str, language: str, here: Callable[[str], bool], coming: Callable[[str], bool]) -> str:
    """The ears a chat in ``language`` hears with on a box with ``ears``: the first here of those that hear it, else the
    first on its way, else the first (chat_speech's own order: ``ChatSpeech._routed``)."""
    from fire_engine.chat_speech import HEARS, V1_EARS, v1_ears

    if ears == "whisper":
        return ears
    first = v1_ears(language)
    order = [*(["parakeet"] if ears == "parakeet" and language in HEARS["parakeet"] else []), first,
             *(e for e in V1_EARS if e != first and language in HEARS[e])]
    return next((e for e in order if here(e)), None) or next((e for e in order if coming(e)), None) or order[0]


def _opens(ears: str, voice: str) -> tuple[bool, str | None]:
    from fire_engine.chat_speech import BOXES
    from fire_engine.stacks import STACKS

    stack = STACKS.get(BOXES.get((ears, voice), ""))
    return stack.availability() if stack is not None else (False, None)


def _name(box_id: str) -> str:
    try:
        recipe = rc.load(box_id)
    except (KeyError, OSError, ValueError, PlatformGap):
        return box_id
    listener = next((row["label"] for row in editions.listeners()), None)
    if recipe.kind == "ears" and listener and editions.current() == "alpha":
        return listener  # alpha's word for the ears a person can add
    return receipts.name(recipe)


def _voice(box_id: str) -> dict:
    return {"id": box_id, "name": _name(box_id)}


def _progress(boxes: list[str], rows: dict[str, dict], here: Callable[[str], bool], speed: float | None) -> dict:
    """Where these boxes stand together: the state, the percent, the time left and what failed."""
    waiting = [box for box in boxes if not here(box)]
    out = {"state": "ready", "percent": None, "secondsLeft": None, "error": None, "retry": []}
    if not waiting:
        return out
    failed = [box for box in waiting if (rows.get(box) or {}).get("state") == "failed"]
    if failed:
        return {**out, "state": "failed", "error": rows[failed[0]].get("error") or "It stopped.", "retry": failed}
    unasked = [box for box in waiting if box not in rows]
    if unasked:
        return {**out, "state": "missing", "retry": unasked}
    total = done = 0
    for box in boxes:
        row = rows.get(box) or {}
        size = int(row.get("bytesTotal") or 0) if row.get("state") not in (None, "queued") else tiers.size(box)
        total += size
        done += size if here(box) else min(int(row.get("bytesDone") or 0), size)
    left = total - done
    if left <= 0:  # everything has arrived: "ready" by its row counts only once its own check says so (``here``)
        return {**out, "state": next((STEPS[rows[box]["state"]] for box in waiting if rows[box]["state"] in STEPS), "checking")}
    # Anything still to come is a download, whatever part of it is being checked meanwhile.
    return {**out, "state": "downloading", "percent": int(100 * done / total),
            "secondsLeft": round(left / speed) if speed else None}


def answer(pipeline: str | None, language: str | None = None, *, manager=None,
           opens: Callable[[str, str], tuple[bool, str | None]] = _opens) -> dict | None:
    """The answer for a box (its pipeline id; None: the default one). None for a box of its own kind (GPT Realtime)."""
    from fire_engine.boxes.routes import downloads
    from fire_engine.chat_speech import DEFAULT_LANGUAGE, can_speak
    from fire_engine.voice_boxes import current

    ears, voice = current(pipeline)
    if ears is None or voice is None:
        return None
    manager = manager or downloads()
    layout = manager.layout()
    listed = manager.list()
    rows = {row["id"]: row for row in listed}
    seen: dict[str, bool] = {}

    def here(box: str) -> bool:
        if box not in seen:
            seen[box] = receipts.box_status(box, layout).available
        return seen[box]

    def coming(box: str) -> bool:
        return box in rows and rows[box]["state"] != "failed"

    core, language = tiers.data()["core"], language or DEFAULT_LANGUAGE
    ears = ears_for(ears, language, here, coming)
    hears = here(core) and here(ears)
    speed = manager.speed()
    # The first launch's small voice comes first and speaks meanwhile: its bytes are on this one's way too.
    needed = [core, ears, voice]
    first = [box for box in tiers.brought(layout) if box not in needed and (here(box) or coming(box))]
    out = {"voice": _voice(voice), "works": None, "adding": None, **_progress(needed, rows, here, speed)}
    if out["state"] in ("downloading", "checking", "setting-up") and first:
        out.update(_progress([core, ears, *first, voice], rows, here, speed))
    if out["state"] == "ready":
        ok, reason = opens(ears, voice)
        if not ok:  # its files and checks are here, and this machine won't start it (yet): never "ready" on files alone
            checking = bool(reason) and reason.endswith("is being checked on this machine.")
            out.update(state="checking" if checking else "failed", error=None if checking else reason)
    if out["state"] == "ready":
        others = [row for row in listed if row["id"] not in needed and row["state"] != "ready" and not here(row["id"])]
        # The voice they are adding, else the ears; one failure never hides another download still going.
        others.sort(key=lambda row: (row["state"] == "failed", rc.load(row["id"]).kind != "voice"))
        if others:
            box = others[0]["id"]
            out["adding"] = {"voice": _voice(box), **_progress([box], rows, here, speed)}
    elif hears:
        small = tiers.data()["small"]
        speaks = next((v for v in (*small, *tiers.data()["medium"]) if v != voice and rc.has(v) and here(v)
                       and can_speak(v, language) and opens(ears, v)[0]), None)
        out["works"] = _voice(speaks) if speaks else None
    return out


__all__ = ["answer", "ears_for"]
