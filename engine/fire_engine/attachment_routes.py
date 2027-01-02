"""Chat attachments on every door: Orca's store, through the engine.

A browser has no file paths, so the page streams a file's bytes here and the engine hands them to Orca's
own upload calls, one to one (as Orca's web build does over its own socket,
``web-agent-session-attachment-upload.ts``):

* ``POST /api/chats/{chat}/attachments/start``  ``{name, byteLength}`` → ``{uploadId}``
* ``POST /api/chats/{chat}/attachments/append`` ``{uploadId, offset, contentBase64}`` → ``{receivedBytes}``
* ``POST /api/chats/{chat}/attachments/commit`` ``{uploadId}`` → ``{path, name, byteLength}``
* ``POST /api/chats/{chat}/attachments/abort``  ``{uploadId}`` → ``{aborted}``

Orca's limits apply (50 MiB a file, chunks of 384 KiB in byte order). An upload belongs to the chat it was
started for: this door refuses another chat's upload id.

Read back:

* ``GET /api/chats/{chat}/visual?file=`` a local scratch page, returned as JSON for a sandboxed frame.
* ``GET /api/chats/{chat}/image?path=`` an image's bytes. A store path goes through Orca's store read
  (``agentSessionAttachment.read``: committed store images only). Any other local path only when this chat's
  history names it (``named_paths``), through Orca's chat-image read for the chat's workspace
  (``files.readChatImage``); in another app's chat, wherever on this machine the agent saved it. Store files never change, so their replies may be cached. Since A8 the path may
  also be a relative or ``~/`` markdown image destination the chat's words name: it is resolved against the
  chat's workspace folder (or home), as Orca resolves it, and read the same way.
* ``GET /api/chats/{chat}/attachment-text?path=&offset=&length=[&snapshot=]`` a store file's bytes
  (``agentSessionAttachment.readTextChunk``: ``{size, snapshot, contentBase64, bytesRead, eof}``).

A file the agents can't see, converted on the user's yes (A11, ``attachment_convert.py``):

* ``POST /api/chats/{chat}/attachments/convert`` ``{path, name}`` → ``{path, name, byteLength}``: a committed store file
  (HEIC/HEIF, AVIF, camera RAW → JPEG; TIFF, BMP → PNG) converted locally with ``sips`` and uploaded into Orca's store
  through Orca's own calls, named as the original with the new extension; the original stays as it was.

Local links (``file_links.py``, mounted from here): ``GET /api/chats/{chat}/files/resolve`` and
``POST /api/chats/{chat}/files/open``, where a chat's link to a local file points and Orca's ways to open it.

A spoken turn carries the composer's chips (A7, ``voice_staging.py``):

* ``POST /api/chats/{chat}/attachments/stage`` ``{paths, pending, failed, page}`` → ``{staged, sent}``: what this page's
  composer holds for the chat (stored files only) and how many are still uploading; the next spoken turn into it takes
  them. ``sent``: those of them a spoken turn has carried already, for the page to clear.

Every door is 127.0.0.1 only, behind Fire's Host/Origin guard (POSTs need this door's Origin). Images are
sent with ``Cross-Origin-Resource-Policy: same-origin`` and a sandboxing CSP, so no other site can embed
them and an SVG opened on its own runs nothing.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import time
from collections.abc import Callable
from functools import partial

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response

from fire_engine import attachments as att
from fire_engine import file_links
from fire_engine.attachment_convert import GONE, NOT_CONVERTIBLE, ConvertFailed, convert_bytes, convert_file, converted_name, convertible, stored_original
from fire_engine.lane import ChatLane, ChatNotAllowed
from fire_engine.named_paths import NamedPaths, clean, clean_ref, resolve_ref, workspace_folder
from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.voice_staging import Boxes, StagedAttachments

OUTSIDE = "That chat is outside FIRE_ALLOWED_CHATS."
NOT_FOUND = "Attachment upload was not found"  # Orca's own words for an upload it doesn't hold
NOT_SERVED = "That file isn't one this chat names."
NOT_AN_IMAGE = "Not an attachment image"
UPLOAD_TTL_S = 10 * 60   # Orca forgets an idle upload after 5 minutes; this door's record outlives it
MAX_TRACKED_UPLOADS = 64
STORE_CACHE = "private, max-age=31536000, immutable"
IMAGE_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
}


def _error(text: str, status: int) -> JSONResponse:
    return JSONResponse({"ok": False, "error": text}, status_code=status)


async def _body(request: Request) -> dict:
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001 - any unreadable body is a bad request
        return {}
    return body if isinstance(body, dict) else {}


def _int(value, *, low: int = 0, high: int | None = None) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value < low or (high is not None and value > high):
        return None
    return value


def mount(app: FastAPI, lane: ChatLane, history, *, boxes: Boxes | None = None, door: str = "fire",
          here: Callable[[], bool] = lambda: True) -> NamedPaths:
    """Mount the routes; ``history``: the door's whole-history reader (``speech_replay.ChatHistory``); ``boxes``: every
    door's message boxes (``voice_staging.py``); ``here``: is a page of this door connected?"""
    named = NamedPaths(history)
    # A7: the staged chips per chat; the voice pipeline that hears a spoken turn into the chat takes them.
    staged = StagedAttachments(boxes, door, here)
    app.state.staged_attachments = staged
    uploads: dict[str, tuple[str, float]] = {}  # uploadId -> (chat, last touched)

    def refused(chat: str) -> JSONResponse | None:
        try:
            lane._require_allowed(chat)
        except ChatNotAllowed:
            return _error(OUTSIDE, 403)
        return None

    def prune() -> None:
        now = time.monotonic()
        for upload_id, (_, touched) in list(uploads.items()):
            if now - touched > UPLOAD_TTL_S:
                uploads.pop(upload_id, None)
        while len(uploads) > MAX_TRACKED_UPLOADS:
            uploads.pop(next(iter(uploads)))

    def owned(chat: str, upload_id) -> str | None:
        """The upload id when this door started it for this chat."""
        if not isinstance(upload_id, str) or uploads.get(upload_id, ("", 0))[0] != chat:
            return None
        uploads[upload_id] = (chat, time.monotonic())
        return upload_id

    def app_of(chat: str):
        """The layers when this is another app's chat (its own attachment store: fire_engine/homes/layers.py), else None."""
        layers = getattr(lane, "layers", None)
        return layers if layers is not None and layers.names_home(chat) else None

    async def orca(call):
        try:
            return await call
        except OrcaUnavailable as exc:
            return _error(str(exc), 502)
        except OrcaCallError as exc:
            return _error(str(exc), 422)

    async def keep(chat: str, name: str, data: bytes) -> dict | Response:
        """A file of Fire's own making into the chat's store, as if the page had uploaded it: ``{path, name, byteLength}``."""
        if (denied := refused(chat)) is not None:
            return denied
        app = app_of(chat)
        result = await orca(app.store(chat, name, data) if app else lane._chat.upload_bytes(chat, name, data))
        if isinstance(result, Response):
            return result
        stored = result.get("path")
        if not isinstance(stored, str) or not (app.is_stored(chat, stored) if app else att.is_store_path(stored)):
            return _error(f"{lane.app_name(chat)}'s upload reply was unreadable.", 502)
        return {"path": stored, "name": result.get("name") or name, "byteLength": result.get("byteLength", len(data))}

    app.state.keep_attachment = keep

    @app.post("/api/chats/{chat}/attachments/start")
    async def attachment_start(chat: str, request: Request):
        if (denied := refused(chat)) is not None:
            return denied
        body = await _body(request)
        name = body.get("name")
        if not isinstance(name, str) or not name.strip() or len(name) > 1024:
            return _error("An attachment needs a name.", 400)
        size = _int(body.get("byteLength"))
        if size is None:
            return _error("An attachment needs its size.", 400)
        if size > att.MAX_BYTES:
            return _error(att.COPY["overLimit"].format(name=name), 413)
        app = app_of(chat)
        result = await orca(app.upload("Start", chat, {"name": name, "byteLength": size}) if app
                            else lane._chat.upload_start(chat, name, size))
        if isinstance(result, Response):
            return result
        upload_id = str(result.get("uploadId") or "")
        if not upload_id:
            return _error(f"{lane.app_name(chat)} gave no upload id.", 502)
        prune()
        uploads[upload_id] = (chat, time.monotonic())
        return {"ok": True, "uploadId": upload_id}

    @app.post("/api/chats/{chat}/attachments/append")
    async def attachment_append(chat: str, request: Request):
        if (denied := refused(chat)) is not None:
            return denied
        body = await _body(request)
        upload_id = owned(chat, body.get("uploadId"))
        if upload_id is None:
            return _error(NOT_FOUND, 404)
        offset = _int(body.get("offset"))
        content = body.get("contentBase64")
        if offset is None or not isinstance(content, str):
            return _error("An attachment chunk needs its offset and bytes.", 400)
        if len(content) > att.CHUNK_BASE64_CHARS:
            return _error("Attachment chunk is too large", 413)
        try:
            base64.b64decode(content, validate=True)
        except (binascii.Error, ValueError):
            return _error("Attachment chunk must be base64", 400)
        app = app_of(chat)
        result = await orca(app.upload("Append", chat, {"uploadId": upload_id, "offset": offset, "contentBase64": content})
                            if app else lane._chat.upload_append(upload_id, offset, content))
        if isinstance(result, Response):
            return result
        return {"ok": True, "receivedBytes": result.get("receivedBytes")}

    @app.post("/api/chats/{chat}/attachments/commit")
    async def attachment_commit(chat: str, request: Request):
        if (denied := refused(chat)) is not None:
            return denied
        upload_id = owned(chat, (await _body(request)).get("uploadId"))
        if upload_id is None:
            return _error(NOT_FOUND, 404)
        app = app_of(chat)
        result = await orca(app.upload("Commit", chat, {"uploadId": upload_id}) if app else lane._chat.upload_commit(upload_id))
        uploads.pop(upload_id, None)  # committed or failed, Orca is done with it either way
        if isinstance(result, Response):
            return result
        path = result.get("path")
        if not isinstance(path, str) or not (app.is_stored(chat, path) if app else att.is_store_path(path)):
            return _error(f"{lane.app_name(chat)} stored the attachment somewhere Fire doesn't read.", 502)
        return {"ok": True, "path": path, "name": result.get("name"), "byteLength": result.get("byteLength")}

    @app.post("/api/chats/{chat}/attachments/abort")
    async def attachment_abort(chat: str, request: Request):
        if (denied := refused(chat)) is not None:
            return denied
        upload_id = owned(chat, (await _body(request)).get("uploadId"))
        if upload_id is None:
            return {"ok": True, "aborted": True}  # nothing of this chat's to abort
        uploads.pop(upload_id, None)
        app = app_of(chat)
        result = await orca(app.upload("Abort", chat, {"uploadId": upload_id}) if app else lane._chat.upload_abort(upload_id))
        if isinstance(result, Response):
            return result
        return {"ok": True, "aborted": True}

    @app.post("/api/chats/{chat}/attachments/convert")
    async def attachment_convert(chat: str, request: Request):
        if (denied := refused(chat)) is not None:
            return denied
        body = await _body(request)
        path = body.get("path")
        app = app_of(chat)  # another app's chat: a file this chat put into that app's store, read and written through the app
        if not isinstance(path, str) or not (app.is_stored(chat, path) if app else att.is_store_path(path)):
            return _error("Not a committed chat attachment", 404)
        name = body.get("name") if isinstance(body.get("name"), str) and body.get("name").strip() else path.rsplit("/", 1)[-1]
        if not convertible(name) and not convertible(path):
            return _error(NOT_CONVERTIBLE, 400)
        kind = name if convertible(name) else path.rsplit("/", 1)[-1]
        source = await orca(app.read_stored(chat, path)) if app else stored_original(path)
        if isinstance(source, Response):
            return source
        if source is None:
            return _error(GONE, 404)
        try:
            data = await (convert_bytes(source, kind) if app else convert_file(source, kind))
        except ConvertFailed as exc:
            return _error(str(exc), 422)
        result = await keep(chat, converted_name(name), data)
        return result if isinstance(result, Response) else {"ok": True, **result}

    @app.get("/api/visual-frame")
    async def visual_frame():
        # Older desktop shells admit only a door URL in a subframe. This static, opaque
        # document accepts one page on a private channel. No file or session in its URL.
        return Response("""<!doctype html><meta charset="utf-8"><script>
if (parent !== window) {
  const {port1, port2} = new MessageChannel();
  port1.onmessage = ({data}) => {
    port1.close();
    document.open();
    document.write(data);
    document.close();
  };
  parent.postMessage('fire-chat-visual-frame', location.origin, [port2]);
}
</script>""", media_type="text/html", headers={
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; "
                                       "base-uri about:; form-action 'none'; script-src 'unsafe-inline'; "
                                       "style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:",
        })

    @app.get("/api/chats/{chat}/visual")
    async def chat_visual(chat: str, file: str = ""):
        if (denied := refused(chat)) is not None:
            return denied
        if (app_of(chat) or not file.endswith(".html") or len(file) > 128 or ".." in file
                or any(c in file for c in "/\\:\0")):
            return _error(NOT_SERVED, 404)
        page = await orca(lane._chat.read_visual(chat, file))
        if not isinstance(page, dict):
            return _error(NOT_SERVED, 404)
        return await asyncio.to_thread(JSONResponse, page, headers={**IMAGE_HEADERS, "Cache-Control": "no-store"})

    @app.get("/api/chats/{chat}/image")
    async def chat_image(chat: str, path: str = ""):
        if (denied := refused(chat)) is not None:
            return denied
        app = app_of(chat)
        # One sent before Fire last started is the user's still, wherever its app keeps it (as attachment_text below).
        in_store = await app.is_attached(chat, path) if app else att.is_store_path(path)
        if in_store:
            result = await orca(app.read_attachment(chat, path) if app else lane._chat.read_attachment(path))
        else:
            local = clean(path)
            # A8: a relative or ~/ markdown image the chat names, resolved as Orca resolves it (named_paths.resolve_ref).
            ref = clean_ref(path) if local is None else None
            if (local is None and ref is None) or not att.is_image_path(local or ref):
                return _error(NOT_AN_IMAGE, 404)
            try:
                if not await (named.names(chat, local) if local else named.names_ref(chat, ref)):
                    return _error(NOT_SERVED, 404)
                worktree = app.chat_key(chat) if app else await lane._chat.chat_worktree(chat)
                base = worktree
                if ref is not None and not app and (worktree or "").startswith("folder:"):
                    base = await lane._chat.folder_path(worktree)
            except OrcaUnavailable as exc:
                return _error(str(exc), 502)
            except OrcaCallError as exc:
                return _error(str(exc), 422)
            if ref is not None and base:
                local = resolve_ref(ref, base)
            if not worktree or not local or file_links.elsewhere(local, workspace_folder(base or "")):
                return _error(NOT_SERVED, 404)
            result = await orca(app.read_named(chat, local) if app else lane._chat.read_chat_image(worktree, local))
        if isinstance(result, Response):
            if result.status_code == 422:
                return _error(NOT_AN_IMAGE, 404)
            return result
        mime = str(result.get("mimeType") or "")
        if not mime.startswith("image/") or not isinstance(result.get("content"), str):
            return _error(NOT_AN_IMAGE, 404)
        try:
            data = base64.b64decode(result["content"], validate=True)
        except (binascii.Error, ValueError):
            return _error(f"{lane.app_name(chat)}'s image reply was unreadable.", 502)
        headers = {**IMAGE_HEADERS, **file_links.own_name(path), "Cache-Control": STORE_CACHE if in_store else "private, no-cache"}
        return Response(data, media_type=mime, headers=headers)

    @app.get("/api/chats/{chat}/attachment-text")
    async def attachment_text(chat: str, path: str = "", offset: int = 0, length: int = att.TEXT_CHUNK_MAX_BYTES,
                              snapshot: str | None = None):
        if (denied := refused(chat)) is not None:
            return denied
        app = app_of(chat)
        if not (await app.is_attached(chat, path) if app else att.is_store_path(path)):
            return _error("Not a committed chat attachment", 404)
        if offset < 0 or not 0 < length <= att.TEXT_CHUNK_MAX_BYTES:
            return _error("That range can't be read.", 400)
        result = await orca(app.read_text(chat, path, offset, length) if app
                            else lane._chat.read_text_chunk(path, offset, length, snapshot or None))
        if isinstance(result, Response):
            return result
        return {"ok": True, **{k: result.get(k) for k in ("size", "snapshot", "contentBase64", "bytesRead", "eof")}}

    @app.post("/api/chats/{chat}/attachments/stage")
    async def attachment_stage(chat: str, request: Request):
        if (denied := refused(chat)) is not None:
            return denied
        body = await _body(request)
        paths = body.get("paths")
        if not isinstance(paths, list):
            return _error("A staged set needs its paths.", 400)
        pending = _int(body.get("pending")) if body.get("pending") is not None else 0
        failed = _int(body.get("failed")) if body.get("failed") is not None else 0
        page = body.get("page") if isinstance(body.get("page"), str) else ""
        app = app_of(chat)
        kept = staged.stage(chat, paths, pending or 0, failed or 0, page=page[:64],
                            stored=partial(app.is_stored, chat) if app else att.is_store_path)
        return {"ok": True, "staged": kept, "sent": staged.gone(chat, page[:64])}

    # Local links: where a chat's file link points, and Orca's ways to open it (file_links.py).
    file_links.mount(app, lane, named, refused)
    return named
