"""Alpha's language add-on: the languages that come only with the second listener (``editions.json``,
alpha.languageAddOn: Danish, Hindi, Turkish and Swahili). Fire offers them everywhere once it is on, and nowhere
without it.

    GET  /api/language-add-on             the languages, the listener that brings them, whether it is on
    POST /api/language-add-on {"on": ...} adds or takes off the languages (Voice settings); downloads nothing itself

The person's choice is one record, ``<state>/language_addon.json``: ``wanted`` (the box on setup's page, ticked by itself
when any of the machine's preferred languages is one of these, until the person says otherwise) and ``on`` (a press
brought it).

**It never hides what the person already has.** A language a chat is in, or an own recording is in, is offered whatever
the add-on says (``in_use``), with that chat, its voice and its files as they were, and nothing downloaded. A Fire set up before the
add-on, on a machine in one of these languages, has it on (``settle``).

The choice a question is asked for (setup's sizes with the box ticked, and without) stands in for the record while it is
answered (``as_if``).
"""

from __future__ import annotations

import json
import logging
import os
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine import editions

logger = logging.getLogger(__name__)

FILE = "language_addon.json"
_asked: ContextVar[bool | None] = ContextVar("fire_language_addon", default=None)
_lock = threading.Lock()
_kept: dict[Path, dict | None] = {}


def codes() -> tuple[str, ...]:
    """The add-on's languages, by code; none in dev, which has every language."""
    return () if editions.current() == "dev" else editions.add_on_languages()


def listener() -> str:
    """The voice box that brings them: the second listener."""
    from fire_engine import chat_speech

    return chat_speech.MULTILINGUAL_EARS


def _path() -> Path:
    from voice.capabilities import DEFAULT_STATE_ROOT

    return Path(DEFAULT_STATE_ROOT) / FILE


def record() -> dict | None:
    """The person's choice, read once (it is asked for with every phrase)."""
    path = _path()
    with _lock:
        if path not in _kept:
            try:
                body = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                body = None
            _kept[path] = {"wanted": bool(body.get("wanted")), "on": bool(body.get("on"))} if isinstance(body, dict) else None
        return _kept[path]


def keep(wanted: bool, on: bool | None = None) -> None:
    """The person's choice. ``on`` None: as it was, less when they take the tick away."""
    was = record() or {"on": False}
    body = {"wanted": wanted, "on": wanted and (was["on"] if on is None else on)}
    path = _path()
    with _lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_name(path.name + ".tmp")
        temp.write_text(json.dumps(body) + "\n", encoding="utf-8")
        os.replace(temp, path)
        _kept[path] = body


def of_machine(tags) -> list[str]:
    """The add-on's languages among a machine's preferred ones (the whole list, not only its first)."""
    from fire_engine import first_run

    own = [str(tag).replace("_", "-").lower().split("-")[0] for tag in tags or ()]
    return [code for code in codes() if code in {first_run.ALIASES.get(name, name) for name in own}]


def ticked(tags) -> bool:
    """Whether the box is ticked as setup opens: the person's choice, else by the machine's languages."""
    was = record()
    return bool(codes()) and (was["wanted"] if was is not None else bool(of_machine(tags)))


def is_on() -> bool:
    """Whether the languages are offered: for the question being answered, else as kept."""
    asked = _asked.get()
    if asked is not None:
        return asked
    was = record()
    return was is not None and was["on"]


@contextmanager
def as_if(on: bool | None):
    """Answer as though the add-on were on (or off); None: as kept."""
    token = _asked.set(on)
    try:
        yield
    finally:
        _asked.reset(token)


_chats: dict[Path, tuple[int, frozenset[str]]] = {}


def in_use(*, by_itself: bool = False) -> frozenset[str]:
    """The add-on's languages the person has already: those their chats are in ("All chats" or one chat's own, as
    ChatSpeech keeps them), and those of their own recordings. ``by_itself``: those a chat that chose none may take from
    the machine; a voice added to the user's own folder, or one chat's pick, moves no other chat."""
    mine = frozenset(codes())
    if not mine:
        return mine
    return (_of_recordings(added=False) if by_itself else _of_chats() | _of_recordings()) & mine


def _of_chats() -> frozenset[str]:
    path = _path().with_name("chat_speech.json")
    try:
        stamp = path.stat().st_mtime_ns
    except OSError:
        return frozenset()
    known = _chats.get(path)
    if known is None or known[0] != stamp:
        try:
            kept = json.loads(path.read_text(encoding="utf-8"))
            entries = [kept.get("default"), *(kept.get("chats") or {}).values()]
        except (OSError, ValueError, AttributeError):
            entries = []
        known = _chats[path] = (stamp, frozenset(str(entry.get("language")) for entry in entries if isinstance(entry, dict)))
    return known[1]


def _of_recordings(*, added: bool = True) -> frozenset[str]:
    from fire_engine import chatterbox

    return frozenset(chatterbox.voice_language(voice) for voice in chatterbox.voice_ids()
                     if chatterbox.is_own(voice) and (added or not chatterbox.is_added(voice)))


def names() -> list[str]:
    from fire_engine import chat_speech

    return [chat_speech.BY_CODE[code].name for code in codes() if code in chat_speech.BY_CODE]


def installed() -> bool:
    from fire_engine import voice_boxes

    box = voice_boxes.BY_ID.get(listener())
    return box is not None and bool(box.installed())


def view(tags=()) -> dict | None:
    """What the page shows of it; None where the edition has no add-on."""
    if not codes():
        return None
    return {"codes": list(codes()), "languages": names(), "box": listener(), "on": is_on(), "installed": installed(),
            "ticked": ticked(tags)}


def settle() -> None:
    """As the engine starts: a Fire set up before the add-on, whose machine is in one of these languages (its first, or
    any of them with the listener here), goes on offering them."""
    if not codes() or record() is not None:
        return
    from fire_engine import first_run, voice_boxes

    tags = first_run.system_language_tags()
    if not of_machine(tags) or not (of_machine(tags[:1]) or installed()):
        return
    if first_run.remembered() is not None or any(box.installed() for box in voice_boxes.BOX_LIST):
        keep(True, on=True)
        logger.info("language add-on: this Fire was set up in one of its languages, so it is on")


def mount(app) -> None:
    try:
        settle()
    except Exception:  # noqa: BLE001 - never the engine's start
        logger.exception("language add-on: this install's languages couldn't be read")

    @app.get("/api/language-add-on")
    def language_add_on():
        from fire_engine import first_run

        return {"languageAddOn": view(first_run.system_language_tags())}

    @app.post("/api/language-add-on")
    async def set_language_add_on(request: Request):
        from fire_engine import first_run

        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict) or type(body.get("on")) is not bool:
            return JSONResponse({"ok": False, "error": 'Send {"on": true} or {"on": false}.'}, status_code=400)
        if not codes():
            return JSONResponse({"ok": False, "error": "This Fire has every language."}, status_code=409)
        keep(body["on"], on=body["on"])
        speech = getattr(request.app.state, "chat_speech", None)
        if speech is not None:
            await speech.boxes_changed()
        return {"ok": True, "languageAddOn": view(first_run.system_language_tags())}


__all__ = ["as_if", "codes", "in_use", "installed", "is_on", "keep", "listener", "mount", "names", "of_machine", "record", "settle", "ticked", "view"]
