"""The user's own voices: recordings in ``<Fire folder>/voices`` (``chatterbox.own_folder``), beside their themes and
layouts. Every WAV in the folder is a voice of theirs, read in place; ``roster.json`` beside them gives each its shown
name and language. The user may put recordings there themselves, and Voice settings adds one:

  GET  /api/own-voices                        {ok, folder, shows}   shows: this door can open the folder
  POST /api/own-voices?name=<>&language=<>    <the audio file>  -> {ok, id, name, language}
  POST /api/own-voices/show                   opens the folder in the file manager (this machine's doors only)

A recording is copied in under its name and nothing there is ever replaced. A WAV is kept byte for byte; another format
``soundfile`` reads becomes a 16-bit WAV, which every platform's Chatterbox reads.
"""

from __future__ import annotations

import io
import json
import logging
import os
import re
import tempfile
import threading
import unicodedata
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from fire_engine import chatterbox

logger = logging.getLogger(__name__)

MAX_BODY = 100 * 1024 * 1024
MAX_NAME = 60
#: Chatterbox conditions its speech on the first 6 s of a recording and its sound on the first 10 s.
MIN_SECONDS = 6
MAX_SECONDS = 5 * 60
FORMATS = frozenset({"WAV", "WAVEX", "MP3", "FLAC", "OGG", "AIFF"})
#: The WAV samples every platform's reader takes as they are; a rarer kind is written again as 16-bit.
PLAIN_WAV = frozenset({"PCM_U8", "PCM_16", "PCM_24", "PCM_32", "FLOAT"})

UNUSABLE = "Fire can't use this file. Choose a WAV, MP3, FLAC, OGG or AIFF recording."
TOO_SHORT = f"This recording is too short. Choose one of at least {MIN_SECONDS} seconds."
TOO_LONG = "This recording is too long. Choose one of at most 5 minutes."
TAKEN = "There is already a voice called “{}”. Choose another name."

#: What no file name may hold on one of the platforms, and Windows' device names.
_NOT_IN_A_NAME = re.compile(r'[<>:"/\\|?*%#\x00-\x1f\x7f]')
_DEVICE = re.compile(r"(con|prn|aux|nul|com\d|lpt\d)(\..*)?", re.I)
_adding = threading.Lock()


class Refused(Exception):
    def __init__(self, line: str, status: int = 400) -> None:
        super().__init__(line)
        self.status = status


def _as_wav(data: bytes) -> bytes:
    """The recording as the WAV that is kept: its own bytes when it is one already."""
    import soundfile as sf

    try:
        with sf.SoundFile(io.BytesIO(data)) as sound:
            if sound.format not in FORMATS or sound.samplerate <= 0:
                raise Refused(UNUSABLE)
            if sound.frames > MAX_SECONDS * sound.samplerate:
                raise Refused(TOO_LONG)
            samples, rate = sound.read(dtype="float32", always_2d=True), sound.samplerate
            as_it_is = sound.format in ("WAV", "WAVEX") and sound.subtype in PLAIN_WAV
        if len(samples) < MIN_SECONDS * rate:
            raise Refused(TOO_SHORT)
        if as_it_is:
            return data
        out = io.BytesIO()
        sf.write(out, samples, rate, format="WAV", subtype="PCM_16")
        return out.getvalue()
    except (RuntimeError, ValueError, TypeError) as exc:  # soundfile's own errors are RuntimeErrors
        raise Refused(UNUSABLE) from exc


def _file_name(name: str) -> str:
    """The voice's name as a file name every platform takes."""
    stem = _NOT_IN_A_NAME.sub(" ", name)
    stem = re.sub(r"\s+", " ", stem).strip(" .") or "Voice"
    return f"{stem} voice" if _DEVICE.fullmatch(stem) else stem


def _taken(name: str, stem: str, folder: Path) -> bool:
    """Whether a voice already has this name, as a file or as it is shown, in either folder (capitals don't count)."""
    used = {n.casefold() for n in (*chatterbox.voice_names(), *chatterbox.our_voices())}
    used |= {chatterbox.voice_meta(n)["label"].casefold() for n in chatterbox.voice_names()}
    return bool({name.casefold(), stem.casefold()} & used) or (folder / f"{stem}.wav").exists()


def _write_roster(folder: Path, stem: str, entry: dict) -> None:
    """The new voice's line in ``roster.json``; every other line stays. One that can't be read is never written over."""
    path = folder / chatterbox.ROSTER_FILE
    try:
        roster = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        voices = roster.setdefault("voices", {})
        voices[stem] = entry
    except (OSError, ValueError, AttributeError, TypeError) as exc:
        raise Refused(f"{path.name} in your voices folder can't be read, so the voice was not added.", 409) from exc
    descriptor, temporary = tempfile.mkstemp(dir=folder, prefix=".roster-", suffix=".tmp")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(roster, indent=2) + "\n")
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def _ensure(folder: Path) -> Path:
    from fire_engine.theme_routes import _ensure as ensure  # owner-only, as the themes folder is

    return ensure(folder)


def add(data: bytes, name: str, language: str) -> dict:
    """Copy a recording into the user's voices folder. Raises ``Refused`` with the line to show."""
    folder = chatterbox.own_folder()
    if folder is None:
        raise Refused("This Fire has no folder for voices.", 503)
    name = unicodedata.normalize("NFC", re.sub(r"\s+", " ", name)).strip()
    if not name or len(name) > MAX_NAME:
        raise Refused(f"Give the voice a name of at most {MAX_NAME} characters.")
    if language not in chatterbox.LANGUAGES:
        raise Refused("Choose the voice's language.")
    sound, stem = _as_wav(data), _file_name(name)
    with _adding:
        if _taken(name, stem, folder):
            raise Refused(TAKEN.format(name), 409)
        path = _ensure(folder) / f"{stem}.wav"
        try:
            with path.open("xb") as handle:  # never over a file that is there
                try:
                    handle.write(sound)
                except OSError:
                    handle.close()
                    path.unlink(missing_ok=True)
                    raise
        except FileExistsError:
            raise Refused(TAKEN.format(name), 409) from None
        try:
            _write_roster(folder, stem, {"label": name, "language": language})
        except (Refused, OSError):
            path.unlink(missing_ok=True)  # the copy just made, not the user's file
            raise
    return {"id": chatterbox.PREFIX + stem, "name": name, "language": language}


def mount(app: FastAPI, *, door: str) -> None:
    from fire_engine import desktop_platform

    def shows() -> bool:
        return door != "phone" and desktop_platform.opens_files()

    def refused(line: str, status: int) -> JSONResponse:
        return JSONResponse({"ok": False, "error": line}, status_code=status)

    @app.get("/api/own-voices")
    async def own_voices():
        folder = chatterbox.own_folder()
        return {"ok": True, "folder": str(folder) if folder is not None else None, "shows": folder is not None and shows()}

    @app.post("/api/own-voices")
    async def add_voice(request: Request, name: str = "", language: str = ""):
        data = bytearray()
        async for chunk in request.stream():
            data.extend(chunk)
            if len(data) > MAX_BODY:
                return refused(TOO_LONG, 413)
        try:
            return {"ok": True, **await run_in_threadpool(add, bytes(data), name, language)}
        except Refused as exc:
            return refused(str(exc), exc.status)
        except OSError as exc:
            logger.warning("own voices: could not write the recording: %s", exc)
            return refused("The voice could not be saved.", 500)

    @app.post("/api/own-voices/show")
    async def show_folder(request: Request):
        from fire_engine.file_links import run_open

        folder = chatterbox.own_folder()
        if "authorization" in request.headers or folder is None or not shows():
            return refused("This action needs the user in Fire on this computer.", 403)
        try:
            desktop_platform.refuse_opening("folders")
            await run_open(str(_ensure(folder)))  # its exit status says nothing: Windows' Explorer ends with 1 when it opened
        except OSError:
            return refused("The file manager could not open the folder.", 422)
        return {"ok": True}


__all__ = ["Refused", "add", "mount"]
