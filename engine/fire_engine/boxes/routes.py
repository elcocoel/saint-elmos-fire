"""The voice-box download routes, the seam the first run and Voice settings call:

    POST /api/voice-boxes/<id>/download   -> that box's entry: started, queued, joined in flight, or ready; 409 with
                                          one line for a box this machine can't start (``voice_boxes.start_reason``)
    POST /api/voice-boxes/<id>/cancel     -> {"id", "cancelled"}: stops at once; the part file stays for a resume
    POST /api/voice-boxes/<id>/remove     {"confirm": true} -> {"id", "removed": [paths]}: the box's downloaded files
                                          and its runtime when nothing else uses it (runner.remove); 400 without the
                                          person's confirmation, 409 with one line when it can't go now
    GET  /api/voice-boxes/downloads       -> [{id, label, kind, group, state: queued|downloading|verifying|setting-up|
                                               ready|failed, bytesDone, bytesTotal, error?}], in the order they arrive
                                               (``group``: ``tiers.group``, the list's visual groups)

One queue per engine (both doors share it), in the order ``tiers.py`` gives. On an install with no box at all nothing
downloads until the person presses (setup's button, or a box's Download): then the first launch's boxes come first (the
core box, the ears and the light voice for the machine's language, so the person hears Fire within minutes), then what
was asked for (``pressed``). As the engine starts, what an earlier press began carries on, and a box
whose libraries an update took from the window's venv gets them back (``libraries.py``), as does, on Windows and Linux,
an installed box whose own venv a new release's environment folder doesn't have yet (``Downloads.restore_venvs``). About
a minute after the engine starts, boxes that are installed but have no receipt are adopted once in the background, and a
box whose model is here but whose voice pack isn't gets the pack alone (``voice_packs.py``). ``FIRE_BOXES_ADOPT=0``
turns all of it off, and the server tests do.
"""

from __future__ import annotations

import asyncio
import logging
import os
import threading

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine.boxes.runner import BoxLocked, Downloads

logger = logging.getLogger(__name__)

ADOPT_DELAY_S = float(os.environ.get("FIRE_BOXES_ADOPT_DELAY", "60"))

_downloads: Downloads | None = None
_adopt_timer: threading.Timer | None = None
_lock = threading.Lock()
_press_lock = threading.Lock()


def downloads() -> Downloads:
    global _downloads
    with _lock:
        if _downloads is None:
            _downloads = Downloads()
        return _downloads


def close() -> None:
    """The engine is closing: its queue's work stops with it, and the next start goes on (``Downloads.close``)."""
    global _downloads, _adopt_timer
    with _lock:
        manager, _downloads = _downloads, None
        if _adopt_timer is not None:
            _adopt_timer.cancel()
            _adopt_timer = None
    if manager is not None:
        manager.close()


def _by_itself() -> bool:
    """Whether the engine's own downloads run at all (``FIRE_BOXES_ADOPT=0``: never, as in the tests)."""
    return os.environ.get("FIRE_BOXES_ADOPT", "1").strip() != "0"


def voice_chosen() -> None:
    """Another voice, or the graphics card's switch: what the voice needs for the card downloads (graphics_files.py)."""
    if _by_itself() and _downloads is not None:
        threading.Thread(target=_downloads.top_up_parts, name="voice-box-chosen", daemon=True).start()


def pressed(manager: Downloads | None = None) -> None:
    """The person pressed for a download: the first launch's boxes start, before what was asked for. Nothing on an
    install that has a box, or whose first boxes were begun before."""
    if not _by_itself():
        return
    manager = manager or downloads()
    with _press_lock:
        try:
            if manager.waits_for_press():
                manager.first_launch(_pick)
        except Exception:  # noqa: BLE001 - what was asked for still downloads
            logger.exception("voice boxes: the first launch's downloads couldn't start")


def _top_up(manager: Downloads) -> None:
    if manager.waits_for_press():
        return
    manager.adopt_all()
    manager.top_up_voices()
    manager.resync_stale()
    manager.top_up_parts()


def _schedule_adopt(manager: Downloads) -> None:
    global _adopt_timer
    if not _by_itself():
        return
    with _lock:
        if _adopt_timer is not None:
            return
        _adopt_timer = threading.Timer(ADOPT_DELAY_S, _top_up, (manager,))
        _adopt_timer.daemon = True
        _adopt_timer.start()


def _carry_on(manager: Downloads) -> None:
    """As the engine starts: an install's boxes get back what an update took, and what a press began carries on. On an
    install still waiting for its first press, nothing."""
    def work() -> None:
        try:
            if manager.waits_for_press():
                logger.info("voice boxes: none here yet; nothing downloads until the person presses in setup")
                return
        except Exception:  # noqa: BLE001 - never the engine's start
            logger.exception("voice boxes: this install's boxes couldn't be read")
            return
        try:
            manager.top_up_core()
        except Exception:  # noqa: BLE001 - never the engine's start
            logger.exception("voice boxes: the files every voice needs couldn't be brought back")
        try:
            manager.top_up_libraries()
        except Exception:  # noqa: BLE001 - never the engine's start
            logger.exception("voice boxes: the libraries' top-up couldn't start")
        try:
            from fire_engine import voice_id_controller

            voice_id_controller.bring_back()
        except Exception:  # noqa: BLE001 - never the engine's start
            logger.exception("Voice ID's libraries couldn't be brought back")
        try:
            manager.restore_venvs()  # before what carries on, so a box it would start joins this instead
        except Exception:  # noqa: BLE001
            logger.exception("voice boxes: restoring the venvs of an earlier release couldn't start")
        try:
            manager.carry_on()
        except Exception:  # noqa: BLE001
            logger.exception("voice boxes: the first launch's downloads couldn't carry on")

    threading.Thread(target=work, name="voice-box-carry-on", daemon=True).start()


def _pick() -> dict:
    from fire_engine import first_run
    from fire_engine.boxes import tiers

    machine = first_run.sense_mac()
    return tiers.pick_first_launch([str(tag) for tag in machine.get("languages") or []],
                                   float(machine.get("memoryGb") or 0))


def described(row: dict) -> dict:
    """A download's entry with what the list draws: the box's name, its kind and its group (tiers.py)."""
    from fire_engine.boxes import receipts, tiers
    from fire_engine.boxes import recipes as rc
    from fire_engine.platform_data import PlatformGap

    try:
        recipe = rc.load(row["id"])
        label, kind = receipts.name(recipe), recipe.kind
    except (KeyError, OSError, ValueError, PlatformGap):
        label, kind = row["id"], "voice"
    return {"id": row["id"], "label": label, "kind": kind, "group": tiers.group(row["id"]),
            **{k: v for k, v in row.items() if k != "id"}}


def mount(app, manager: Downloads | None = None) -> None:
    mgr = manager or downloads()

    async def press() -> None:
        """The person pressed for voices: on an install with no box, the first boxes start before any other."""
        if manager is None:  # only the engine's own queue
            await asyncio.to_thread(pressed, mgr)

    async def start(box_id: str) -> tuple[int, dict]:
        from fire_engine import voice_boxes

        # Windows: whether this box can start, off the event loop (start() then reads the answer); only Fish asks.
        await voice_boxes.asked(box_id)
        try:
            return 200, mgr.start(box_id)
        except KeyError:
            return 404, {"error": f"there is no voice engine {box_id!r}"}
        except BoxLocked as locked:  # this machine can't start it: nothing downloads, and the row says why
            return 409, {"error": str(locked), "locked": True}

    async def start_boxes(box_ids: list[str]) -> list[dict]:
        """Setup's one press (``POST /api/first-run/start``): the first boxes, then these; each one's entry, or its
        error."""
        await press()
        return [{"id": box_id, **(await start(box_id))[1]} for box_id in box_ids]

    app.state.start_voice_boxes = start_boxes

    @app.post("/api/voice-boxes/{box_id}/download")
    async def download_box(box_id: str):
        await press()
        status, body = await start(box_id)
        return body if status == 200 else JSONResponse(body, status_code=status)

    @app.post("/api/voice-boxes/{box_id}/cancel")
    async def cancel_box(box_id: str):
        return {"id": box_id, "cancelled": mgr.cancel(box_id)}

    @app.post("/api/voice-boxes/{box_id}/remove")
    async def remove_box(box_id: str, request: Request):
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict) or body.get("confirm") is not True:
            return JSONResponse({"error": "Removing a box needs the person's confirmation."}, status_code=400)
        try:
            done = mgr.remove(box_id)
        except KeyError:
            return JSONResponse({"error": f"there is no voice engine {box_id!r}"}, status_code=404)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=409)
        # Its workers, if any run (a voice's engine, the ears' speech-to-text), stop too: they would keep the removed model
        # in memory and work from files that are gone (and, after a new download, keep working from the old ones).
        from fire_engine import voice_engines

        resources = getattr(request.app.state, "resources", None)
        closed = bool(voice_engines.close_box_workers(resources, box_id)) if resources is not None else False
        # The chats see it at once (their availability check is cached for seconds): the next phrase of a chat whose
        # voice was in the box goes to an installed voice, and the pages are told.
        speech = getattr(request.app.state, "chat_speech", None)
        if speech is not None:
            await speech.boxes_changed()
        return {**done, "closed": closed}

    @app.get("/api/voice-boxes/downloads")
    async def box_downloads():
        return [described(row) for row in mgr.list()]

    if manager is None:
        if _by_itself():
            _carry_on(mgr)
        _schedule_adopt(mgr)
