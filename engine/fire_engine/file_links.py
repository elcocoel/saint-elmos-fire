"""Local files in a chat: its links' actions and Fire's read access to them.

A model's link to a local file (``/Users/…``, ``file://…``, ``~/…``, ``docs/x.md``, ``app.py:42``) used to be an ordinary
web link on the page, so a click took Fire's own tab to ``http://127.0.0.1:<port>/<path>`` ("Not found") and the voice
page was gone. Now the page routes every href as Orca does (``native-chat-href-routing.ts``) and asks the engine:

* ``GET  /api/chats/{chat}/files/resolve?path=`` → ``{path, exists, directory, inWorkspace, readable}``: where a link
  points, resolved as Orca resolves a chat's file link (absolute; relative to the chat's workspace folder; ``~/`` from
  home); ``readable``: Fire's own viewer can show it (the read rule below).
* ``POST /api/chats/{chat}/files/open`` ``{path, line?, column?, how, textInViewer?}``: Orca's file-link actions. ``how``:
  ``orca`` opens it in Orca's editor at the line (``files.open`` for the chat's workspace, then ``open -a Orca``, the way
  "Open in Orca" for a chat raises Orca: an RPC selection never raises the window), only for a file inside the chat's
  workspace (the RPC takes a workspace-relative path); ``default`` opens it with the Mac's default app (a folder:
  Finder), unless that would run it (Orca's rule, ``file_kinds.inspect_linked_file``: launchable binaries, bundles and
  archives are revealed in Finder; a script is shown as text, which the page does in its viewer when it says
  ``textInViewer``, else it is revealed); ``reveal`` selects it in Finder. The reply names what happened
  (``outcome``: ``opened``, ``revealed`` or ``view-as-text``), as Orca's main process tells its renderer.

Both act only on a path the chat's own words name (``named_paths``: a markdown link or image, ``@path``, a quoted or bare
path, a tool's input), ``..`` refused; ``open`` also on a file of the chat's own workspace (no dot segment, its realpath
inside), which Fire's viewer reaches from a link inside another file. Every door is 127.0.0.1 only and a POST needs
this door's Origin. Orca's words for
a miss: "File not found: <path>", "Couldn't resolve <path> in this workspace".

The viewer reads files up to 50 MB. A live Orca workspace uses the server's file APIs and a shared workspace watch.

* ``GET /api/chats/{chat}/files/stat?path=`` → ``{path, name, relativePath, size, mtimeMs, directory, kind, mimeType}``;
  ``kind`` (``image``, ``pdf``, ``audio``, ``video``, ``markdown``, ``text``, ``binary``) is Orca's, from the extension
  and a NUL in the first 8 KiB (``file_kinds``).
* ``GET /api/chats/{chat}/files/raw?path=`` → the bytes, typed by Orca's tables; ``ETag`` from size and mtime
  (``If-None-Match`` → 304); ``save=1``: as a file to keep, under its own name; ``Range`` (206) for PDF and media; never cached without asking; sandboxed like the image
  route (nosniff, same-origin only, a CSP that runs nothing). Video and sound go out in pieces as the player takes them,
  whatever their size; every other kind whole, up to the cap.

The read rule: there is none. The engine reads the file itself, off the event loop, from any absolute path on this machine (``~/`` from
home; a relative path from the chat's workspace folder when there is a chat; ``file://`` too), through symlinks, as long
as it is a regular file; a committed file in Orca's attachment store still reads through the store's own
call. In live mode, files inside the Orca chat's workspace use files.stat, files.read and files.readChunk, including
paths only the server has. Folders, devices and pipes are refused. Access is the door's: 127.0.0.1
only and the guard (Host, Origin, the session cookie or the agent token); nothing is reachable from outside the machine.
A click never runs anything: the link *actions* (resolve, open) keep the naming rule above.

Door-neutral routes (one viewer for every door): ``GET /api/files/stat?path=[&chat=]`` and
``GET /api/files/raw?path=[&chat=]`` answer as the chat-keyed ones do, with no chat needed; ``chat`` only gives a
relative path its folder (and must be a chat this door may touch). The chat-keyed routes are thin aliases of them.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import io
import os
import posixpath
import re
import stat
import time
import zipfile
from collections.abc import Callable
from contextlib import aclosing
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote, unquote, urlparse

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from fire_engine import attachments as att, file_discovery, orca_live, world_files
from fire_engine.homes.layers import home_of_key
from fire_engine.file_kinds import BINARY_PROBE_BYTES, file_kind, inspect_linked_file
from fire_engine.lane import ChatLane
from fire_engine.named_paths import NamedPaths, clean, clean_ref, resolve_ref, workspace_folder
from fire_engine.desktop_platform import OrcaOpenError, path_from_uri
from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.store_watch import file_changes

NOT_FOUND = "File not found: {path}"                       # Orca: components.native-chat.fileLinks.notFound
UNRESOLVED = "Couldn't resolve {path} in this workspace"   # Orca: components.native-chat.fileLinks.unresolved
NOT_NAMED = "That file isn't one this chat names."
NOT_IN_WORKSPACE = "Only this workspace’s files open in Orca"
NOT_ORCAS = "Only Orca's own chats open their files in Orca."
TOO_LARGE = "File too large to open"                       # Orca: EditorFileLoadErrorView, file_too_large
ELSEWHERE = "It’s on another computer"
NOT_A_FILE = "This is a folder"
NOT_REGULAR = "This isn’t a normal file"
OPEN_TIMEOUT_S = 10.0
HOWS = ("orca", "default", "reveal")
#: Orca's largest paged read (runtime-paged-file-read.ts:33-35) and its chunk (files.readChunk's 512 KiB cap).
MAX_READ_BYTES = 50 * 1024 * 1024
STORE_CHUNK_BYTES = att.TEXT_CHUNK_MAX_BYTES
#: The kinds a player reads piece by piece (file_kinds).
MEDIA = ("audio", "video")
#: A chat's workspace changes almost never; a viewer polls every 2 s, so its key is kept for a moment.
WORKTREE_TTL_S = 5.0
RAW_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "Cache-Control": "private, no-cache",
    "Accept-Ranges": "bytes",
}
_RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")


def own_name(path: str) -> dict:
    """A file shown in place, saved under its own name: its address here ends in "raw" or "image"."""
    return {"Content-Disposition": f"inline; filename*=UTF-8''{quote(re.split(r'[\\/]', path)[-1], safe='')}"}


def _error(text: str, status: int) -> JSONResponse:
    return JSONResponse({"ok": False, "error": text}, status_code=status)


async def run_open(*args: str) -> int:
    """macOS's ``open`` with these arguments, on whichever system this is; its exit status (bounded)."""
    from fire_engine.desktop_platform import open_with_system
    return await open_with_system(*args, timeout=OPEN_TIMEOUT_S)


def _inside(path: str, folder: str | None) -> bool:
    from fire_engine.desktop_platform import path_inside
    return path_inside(folder, path)


def elsewhere(path: str, folder: str | None) -> bool:
    """A file on another computer, outside the share the chat's project (``folder``) or the home folder is on: an agent
    can name one to make this machine sign in there, so the disk is never asked about it."""
    from fire_engine.desktop_platform import on_another_computer
    return on_another_computer(path, folder, os.path.expanduser("~"))


@dataclass(frozen=True)
class Readable:
    """A local file, an Orca workspace file or an attachment-store path."""
    path: str
    store: bool = False
    in_chat_workspace: bool = False
    relative: str | None = None
    worktree: str | None = None


def _local_stat(path: str) -> dict:
    """``{size, isDirectory, mtime}`` from the disk (symlinks followed); raises OSError."""
    info = os.stat(path)
    if stat.S_ISDIR(info.st_mode):
        return {"size": 0, "isDirectory": True, "mtime": None}
    if not stat.S_ISREG(info.st_mode):
        raise NotARegularFile(path)
    return {"size": info.st_size, "isDirectory": False, "mtime": int(info.st_mtime * 1000)}


def _local_read(path: str, offset: int, length: int) -> bytes:
    with open(path, "rb") as handle:
        handle.seek(offset)
        return handle.read(length)


class NotARegularFile(OSError):
    """A device, a pipe or a socket: reading it could block forever, so the viewer never opens one."""


def mount(app: FastAPI, lane: ChatLane, named: NamedPaths, refused: Callable[[str], JSONResponse | None],
          opener: Callable[..., object] | None = None) -> None:
    """Mount the link and read routes (called from attachment_routes.mount, which every door mounts)."""
    from fire_engine import open_in_apps

    if (voices := getattr(app.state, "chat_voices", None)) is not None:
        open_in_apps.mount(app, voices.state_root)
    open_command = opener or run_open
    worktrees: dict[str, tuple[float, str | None]] = {}
    folders: dict[str, str | None] = {}  # a folder workspace's key (a bot's home) to its folder, which never changes

    async def chat_worktree(chat: str) -> str | None:
        now = time.monotonic()
        kept = worktrees.get(chat)
        if kept and now - kept[0] < WORKTREE_TTL_S:
            return kept[1]
        layers = getattr(lane, "layers", None)
        if layers is not None and layers.names_home(chat):
            key = layers.chat_key(chat)  # another app's chat: its own folder (``home:<id>::<folder>``), never Orca
        else:
            key = await lane._chat.chat_worktree(chat)
        worktrees[chat] = (now, key)
        return key

    async def base_of(worktree: str | None) -> str:
        """What a relative path is resolved against: the workspace key, which names its folder, or a bot's folder."""
        if not (worktree or "").startswith("folder:"):
            return worktree or ""
        if not folders.get(worktree):
            folders[worktree] = await lane._chat.folder_path(worktree)
        return folders[worktree] or ""

    def where(path: str) -> tuple[str | None, str | None]:
        """``(local, ref)``: a cleaned absolute path, or a cleaned relative / ``~/`` destination."""
        if not isinstance(path, str) or not path.strip():
            return None, None
        local = clean(path)
        return local, (None if local else clean_ref(path))

    async def target(chat: str, path: str, *, workspace_files: bool = False) -> dict | JSONResponse:
        """A path the chat names, for its link actions; with ``workspace_files`` also any file of the chat's own
        workspace that Fire's viewer may show (the viewer's header acts on a file reached from inside another one)."""
        local, ref = where(path)
        if local is None and ref is None:
            return _error(UNRESOLVED.format(path=path), 404)
        try:
            is_named = await named.names_link(chat, local or ref)
            worktree = await chat_worktree(chat)
            base = await base_of(worktree)
        except OrcaUnavailable as exc:
            return _error(str(exc), 502)
        except OrcaCallError as exc:
            return _error(str(exc), 422)
        if ref is not None:
            local = resolve_ref(ref, base)
            if local is None:
                return _error(UNRESOLVED.format(path=path), 404)
        folder = workspace_folder(base)
        if elsewhere(local, folder):
            return _error(ELSEWHERE, 404)
        inside = _inside(local, folder)
        if not is_named:
            relative = posixpath.relpath(local, folder) if inside and local != folder else None
            plain = relative is not None and not any(part.startswith(".") for part in relative.split("/"))
            if not (workspace_files and plain and _inside(os.path.realpath(local), os.path.realpath(folder))):
                return _error(NOT_NAMED, 404)
        return {
            "path": local,
            "exists": os.path.exists(local),
            "directory": os.path.isdir(local),
            "inWorkspace": inside,
            "worktree": worktree,
            "relativePath": os.path.relpath(local, folder) if inside and local != folder else None,
        }

    async def readable(chat: str | None, path: str) -> Readable | JSONResponse:
        """Where Fire's viewer reads this path from, or why not. Any file on this machine; ``chat`` only gives a
        relative path its folder and tells whether the file lies in the chat's workspace."""
        if isinstance(path, str) and att.is_store_path(path):
            return Readable(path=path, store=True)
        if isinstance(path, str) and path.startswith("file://"):
            path = path_from_uri(path) or unquote(urlparse(path).path)
        local, ref = where(path)
        if local is None and ref is None:
            return _error(UNRESOLVED.format(path=path), 404)
        folder = worktree = None
        try:
            if chat is not None:
                worktree = await chat_worktree(chat)
                base = await base_of(worktree)
                folder = workspace_folder(base)
                if ref is not None:
                    local = resolve_ref(ref, base)
            elif ref is not None and ref.startswith("~/"):
                local = resolve_ref(ref, "")
        except OrcaUnavailable as exc:
            return _error(str(exc), 502)
        except OrcaCallError as exc:
            return _error(str(exc), 422)
        if local is None:
            return _error(UNRESOLVED.format(path=path), 404)
        if chat is not None and elsewhere(local, folder):
            return _error(ELSEWHERE, 404)
        inside = _inside(local, folder) and local != folder
        relative = os.path.relpath(local, folder).replace(os.sep, "/") if inside else None
        if chat and not home_chat(chat) and orca_live.hub() is not None:
            root, owner = folder, worktree
            if not inside:
                try:
                    candidates, _ = await lane._chat._lists()
                except (OrcaUnavailable, OrcaCallError):
                    candidates = []  # the disk reader can still open ordinary files
                holders = [(row["path"], row["id"]) for row in candidates if row.get("id") and
                           row.get("path") and _inside(local, row["path"]) and local != row["path"]]
                root, owner = max(holders, key=lambda item: len(item[0]), default=(None, None))
            # Orca may serve a path absent on this machine. Local symlinks outside its root retain the disk reader.
            if root and owner and _inside(os.path.realpath(local), os.path.realpath(root)):
                return Readable(path=local, in_chat_workspace=inside, worktree=owner,
                                relative=os.path.relpath(local, root).replace(os.sep, "/"))
        if not os.path.lexists(local):
            return _error(NOT_FOUND.format(path=local), 404)
        return Readable(path=local, in_chat_workspace=inside, relative=relative)

    async def file_stat(found: Readable) -> dict:
        """``{size, isDirectory, mtime}`` (the store's size from its first read)."""
        if found.store:
            first = await lane._chat.read_text_chunk(found.path, 0, 1)
            return {"size": int(first.get("size") or 0), "isDirectory": False, "mtime": None,
                    "snapshot": first.get("snapshot")}
        if found.worktree:
            return await lane._chat._result("files.stat", file_params(found))
        return await asyncio.to_thread(_local_stat, found.path)

    def file_params(found: Readable) -> dict:
        return {"worktree": f"id:{found.worktree}", "relativePath": found.relative}

    async def file_read(found: Readable, offset: int, length: int, snapshot: str | None = None) -> bytes:
        """``length`` bytes from ``offset`` (fewer at the end)."""
        if not found.store and not found.worktree:
            return await asyncio.to_thread(_local_read, found.path, offset, length)
        out = bytearray()
        while len(out) < length:
            want = min(length - len(out), STORE_CHUNK_BYTES)
            if found.store:
                reply = await lane._chat.read_text_chunk(found.path, offset + len(out), want, snapshot)
            else:
                reply = await lane._chat._result("files.readChunk", {**file_params(found),
                                                 "offset": offset + len(out), "length": want})
            try:
                piece = base64.b64decode(str(reply.get("contentBase64") or ""), validate=True)
            except (binascii.Error, ValueError) as exc:
                raise OrcaCallError("Orca's file reply was unreadable.") from exc
            out += piece
            if reply.get("eof") or not piece:
                break
        return bytes(out)

    async def pieces(found: Readable, start: int, end: int, snapshot: str | None):
        """Bytes ``start`` to ``end``, each piece read once the one before it is taken: a player that stops, or seeks
        elsewhere, leaves the rest unread."""
        while start <= end:
            data = await file_read(found, start, min(end - start + 1, STORE_CHUNK_BYTES), snapshot)
            if not data:
                raise OSError(f"{found.path} got shorter while it was read")
            yield data
            start += len(data)

    async def described(chat: str | None, path: str, workspace: str = "") -> tuple[Readable, dict, tuple[str, str]] | JSONResponse:
        if workspace:
            if not file_discovery.safe_relative(path) or not await world_files._permitted(lane, workspace):
                return _error("Choose a file inside this workspace.", 404)
            found = Readable(path=path, relative=path, worktree=workspace, in_chat_workspace=True)
        else:
            found = await readable(chat, path)
        if isinstance(found, JSONResponse):
            return found
        try:
            info = await file_stat(found)
            if info.get("isDirectory"):
                return _error(NOT_A_FILE, 400)
            size = int(info.get("size") or 0)
            # A zero-byte server path still needs a regular-file check (a device or FIFO can report size zero).
            probe = min(size, BINARY_PROBE_BYTES) or int(bool(found.worktree))
            head = await file_read(found, 0, probe, info.get("snapshot")) if probe else b""
        except NotARegularFile:
            return _error(NOT_REGULAR, 400)
        except OrcaUnavailable as exc:
            return _error("This workspace is gone" if workspace else str(exc), 502)
        except OrcaCallError as exc:
            message = str(exc).lower()
            if found.worktree:
                if "enoent" in message or "not found" in message or "no such file" in message:
                    return _error(NOT_FOUND.format(path=found.path), 404)
                if "not a regular file" in message:
                    return _error(NOT_REGULAR, 400)
                return _error("Orca couldn’t read it" if workspace else str(exc), 422)
            return _error(str(exc), 404 if not os.path.exists(found.path) else 422)
        except FileNotFoundError:
            return _error(NOT_FOUND.format(path=found.path), 404)
        except OSError as exc:
            return _error(f"Couldn't read {found.path}: {exc.strerror or exc}", 403 if isinstance(exc, PermissionError) else 422)
        return found, info, file_kind(found.path, head)

    @app.get("/api/chats/{chat}/files/resolve")
    async def files_resolve(chat: str, path: str = ""):
        if (denied := refused(chat)) is not None:
            return denied
        found = await target(chat, path)
        if isinstance(found, JSONResponse):
            return found
        layers = getattr(lane, "layers", None)
        app = layers is not None and layers.names_home(chat)
        # "Open in Orca" (the menu row for a file in the chat's workspace) isn't another app's chat's to offer.
        if not app and orca_live.hub() is not None:
            candidate = await readable(chat, path)
            if isinstance(candidate, Readable) and candidate.worktree:
                try:
                    info = await file_stat(candidate)
                except OrcaCallError as exc:
                    if not any(term in str(exc).lower() for term in ("enoent", "not found", "no such file")):
                        return _error(str(exc), 422)
                except OrcaUnavailable as exc:
                    return _error(str(exc), 502)
                else:
                    return {"ok": True, "path": candidate.path, "exists": True, "directory": info["isDirectory"],
                            "inWorkspace": candidate.in_chat_workspace, "readable": not info["isDirectory"]}
        view = found["exists"] and not found["directory"] and await asyncio.to_thread(_is_regular, found["path"])
        return {"ok": True, **{k: found[k] for k in ("path", "exists", "directory")},
                "inWorkspace": found["inWorkspace"] and not app, "readable": view}

    @app.post("/api/chats/{chat}/files/open")
    async def files_open(chat: str, request: Request):
        if (denied := refused(chat)) is not None:
            return denied
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001 - any unreadable body is a bad request
            body = {}
        body = body if isinstance(body, dict) else {}
        how = body.get("how")
        if how not in HOWS:
            return _error("That isn't a way to open a file.", 400)
        found = await target(chat, body.get("path"), workspace_files=True)
        if isinstance(found, JSONResponse):
            return found
        if not found["exists"]:
            return _error(NOT_FOUND.format(path=found["path"]), 404)
        if how == "orca":
            if home_of_key(found["worktree"]):
                return _error(NOT_ORCAS, 400)
            if not found["inWorkspace"] or found["directory"] or not found["relativePath"]:
                return _error(NOT_IN_WORKSPACE, 400)
            params: dict = {"worktree": f"id:{found['worktree']}", "relativePath": found["relativePath"]}
            line, column = body.get("line"), body.get("column")
            if isinstance(line, int) and not isinstance(line, bool) and line > 0:
                params["line"] = line
                if isinstance(column, int) and not isinstance(column, bool) and column > 0:
                    params["column"] = column
            from fire_engine.orca_open import open_orca
            try:
                await open_orca(lambda: open_command("-a", "Orca"),
                                select=lambda: lane._chat._result("files.open", params))
            except OrcaOpenError as exc:
                return _error(str(exc), 422)
            except OrcaUnavailable as exc:
                return _error(str(exc), 502)
            except OrcaCallError as exc:
                return _error(str(exc), 422)
            return {"ok": True, "outcome": "opened"}
        action = "reveal" if how == "reveal" else await asyncio.to_thread(inspect_linked_file, found["path"])
        if action == "view-as-text":
            # A script never reaches the OS: the page shows it as text in its viewer, or it is revealed (Orca).
            if body.get("textInViewer") is True and await asyncio.to_thread(_is_regular, found["path"]):
                return {"ok": True, "outcome": "view-as-text"}
            action = "reveal"
        if action == "reveal":
            if await open_command("-R", found["path"]) != 0:
                return _error(f"Couldn't reveal {found['path']}.", 422)
            return {"ok": True, "outcome": "revealed"}
        if await open_command(found["path"]) != 0:
            return _error(f"Couldn't open {found['path']}.", 422)
        return {"ok": True, "outcome": "opened"}

    async def stat_reply(chat: str | None, path: str, workspace: str = ""):
        result = await described(chat, path, workspace)
        if isinstance(result, JSONResponse):
            return result
        found, info, (kind, mime) = result
        mtime = info.get("mtime")
        return {
            "ok": True, "path": found.path, "name": posixpath.basename(found.path) or found.path,
            "relativePath": found.relative, "inWorkspace": found.in_chat_workspace and not (chat and home_chat(chat)),
            "store": found.store, **({"watch": True} if can_watch(found) else {}),
            **({"localWatch": True} if can_watch(found) and not found.worktree else {}),
            "size": int(info.get("size") or 0), "mtimeMs": mtime if isinstance(mtime, (int, float)) else None,
            "version": _version(info), "directory": False, "kind": kind, "mimeType": mime,
            "tooLarge": kind not in MEDIA and int(info.get("size") or 0) > MAX_READ_BYTES,
        }

    async def raw_reply(chat: str | None, request: Request, path: str, workspace: str = ""):
        result = await described(chat, path, workspace)
        if isinstance(result, JSONResponse):
            return result
        found, info, (_kind, mime) = result
        size = int(info.get("size") or 0)
        if size > MAX_READ_BYTES and _kind not in MEDIA:
            return _error(TOO_LARGE, 413)
        etag = f'"{_version(info)}"'
        headers = {**RAW_HEADERS, **own_name(found.path), "ETag": etag}
        if request.headers.get("if-none-match") == etag:
            return Response(status_code=304, headers=headers)
        start, end, partial = 0, size - 1, False
        wanted = request.headers.get("range")
        if wanted and size:
            match = _RANGE.match(wanted.strip())
            if not match or (not match.group(1) and not match.group(2)):
                return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{size}"})
            if match.group(1):
                start = int(match.group(1))
                end = min(int(match.group(2)), size - 1) if match.group(2) else size - 1
            else:  # the last N bytes
                start, end = max(0, size - int(match.group(2))), size - 1
            if start > end or start >= size:
                return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{size}"})
            partial = True
        if _kind in MEDIA and size:
            headers["Content-Length"] = str(end - start + 1)
            if partial:
                headers["Content-Range"] = f"bytes {start}-{end}/{size}"
            return StreamingResponse(pieces(found, start, end, info.get("snapshot")), status_code=206 if partial else 200,
                                     media_type=mime, headers=headers)
        try:
            data = None
            if found.worktree and not partial and _kind in ("text", "markdown") and 0 < size <= BINARY_PROBE_BYTES:
                # files.read is a UTF-8 preview. Only use a complete, lossless reply for the raw endpoint.
                try:
                    preview = await lane._chat._result("files.read", file_params(found))
                except OrcaCallError:
                    preview = {}
                content = preview.get("content")
                if isinstance(content, str) and not preview.get("truncated") and "\ufffd" not in content:
                    encoded = content.encode("utf-8")
                    if len(encoded) == size:
                        data = encoded
            if data is None:
                data = await file_read(found, start, end - start + 1, info.get("snapshot")) if size else b""
        except OrcaUnavailable as exc:
            return _error("This workspace is gone" if workspace else str(exc), 502)
        except OrcaCallError as exc:
            return _error("Orca couldn’t read it" if workspace else str(exc), 422)
        except FileNotFoundError:
            return _error(NOT_FOUND.format(path=found.path), 404)
        except OSError as exc:
            return _error(f"Couldn't read {found.path}: {exc.strerror or exc}", 403 if isinstance(exc, PermissionError) else 422)
        if partial:
            headers["Content-Range"] = f"bytes {start}-{start + len(data) - 1}/{size}"
        return Response(data, status_code=206 if partial else 200, media_type=mime, headers=headers)

    def home_chat(chat: str) -> bool:
        layers = getattr(lane, "layers", None)
        return layers is not None and layers.names_home(chat)

    def known(chat: str) -> JSONResponse | None:
        """The optional ``chat`` of a door-neutral read: empty means none; else one this door may touch."""
        return refused(chat) if chat else None

    file_discovery.mount(app, chat_worktree, home_chat, refused, lane._chat, lambda: lane.layers)

    def can_watch(found: Readable) -> bool:
        # Attachment snapshots and symbolic links have no stable file identity to watch.
        return not found.store and (bool(found.worktree) or not os.path.islink(found.path))

    def watch_reply(found: Readable | JSONResponse):
        live = orca_live.hub()
        if isinstance(found, JSONResponse):
            return found
        if not can_watch(found) or (found.worktree and live is None):
            return _error("This file has no live watch.", 404)

        async def stream():
            if not found.worktree:
                state = "ready"
                async with aclosing(file_changes(Path(found.path))) as changes:
                    async for _ in changes:
                        yield f"data: {state}\n\n"
                        state = "changed"
                return
            queue = live.watch_file(found.worktree, found.path)
            try:
                while True:
                    try:
                        state = await asyncio.wait_for(queue.get(), timeout=orca_live.SSE_KEEPALIVE_S)
                    except TimeoutError:
                        yield ": keepalive\n\n"
                    else:
                        yield f"data: {state}\n\n"
            finally:
                live.unwatch_file(found.worktree, queue)

        return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})

    if orca_live.offer_path() is not None:
        @app.get("/api/chats/{chat}/files/watch")
        async def files_watch(chat: str, path: str):
            if (denied := refused(chat)) is not None:
                return denied
            return watch_reply(await readable(chat, path))

        @app.get("/api/orca/workspace-file/watch")
        async def workspace_file_watch(workspace: str, path: str):
            workspace = workspace.removeprefix("id:")
            if not workspace or not file_discovery.safe_relative(path) or not await world_files._permitted(lane, workspace):
                return _error("Choose a file inside this workspace.", 404)
            try:
                result = await lane._chat._result("worktree.show", {
                    "worktree": world_files._selector(workspace), "matchFolderWorkspaces": True,
                })
                root = result["worktree"]["path"]
                return watch_reply(Readable(path=posixpath.join(root, path), worktree=workspace, relative=path))
            except (OrcaUnavailable, OrcaCallError, KeyError, TypeError):
                return _error("This file has no Orca watch.", 404)

        @app.get("/api/orca/workspace-file/stat")
        async def workspace_file_stat(workspace: str, path: str):
            if not workspace.removeprefix("id:"):
                return _error("Select a workspace.", 400)
            return await stat_reply(None, path, workspace.removeprefix("id:"))

        @app.get("/api/orca/workspace-file/raw")
        async def workspace_file_raw(request: Request, workspace: str, path: str):
            if not workspace.removeprefix("id:"):
                return _error("Select a workspace.", 400)
            return await raw_reply(None, request, path, workspace.removeprefix("id:"))

        @app.get("/api/orca/workspace-file/archive")
        async def workspace_file_archive(workspace: str, path: str):
            workspace = workspace.removeprefix("id:")
            if not workspace or not file_discovery.safe_relative(path) or not await world_files._permitted(lane, workspace):
                return _error("Choose a folder inside this workspace.", 404)
            remaining_bytes = MAX_READ_BYTES
            remaining_entries = 2000
            folder = posixpath.basename(path)
            pending = [(path, folder)]
            buffer = io.BytesIO()
            try:
                with zipfile.ZipFile(buffer, "w") as archive:
                    while pending:
                        directory, member = pending.pop()
                        archive.writestr(member + "/", b"")
                        after = None
                        while True:
                            params = {"worktree": world_files._selector(workspace), "relativePath": directory, "limit": 128}
                            if after is not None:
                                params["after"] = after
                            page = await lane._chat._result("files.readDir", params)
                            rows = page if isinstance(page, list) else page["entries"]
                            remaining_entries -= len(rows)
                            if remaining_entries < 0:
                                return _error("Too many files to download", 413)
                            for entry in rows:
                                name = entry["name"]
                                if not file_discovery.safe_relative(name) or "/" in name or "\\" in name or entry.get("isSymlink"):
                                    continue
                                child, child_member = (posixpath.join(base, name) for base in (directory, member))
                                if entry["isDirectory"]:
                                    pending.append((child, child_member))
                                    continue
                                found = Readable(path=child, relative=child, worktree=workspace, in_chat_workspace=True)
                                info = await file_stat(found)
                                size = info["size"]
                                remaining_bytes -= size
                                if remaining_bytes < 0:
                                    return _error("Too large to download", 413)
                                archive.writestr(child_member, await file_read(found, 0, size))
                            if isinstance(page, list) or not page["hasMore"] or not rows:
                                break
                            cursor = {key: rows[-1][key] for key in ("name", "isDirectory")}
                            if after == cursor:
                                return _error("The folder changed. Try again", 409)
                            after = cursor
            except (OrcaUnavailable, OrcaCallError, KeyError, ValueError, TypeError):
                return _error("Download didn’t start", 422)
            return Response(buffer.getvalue(), media_type="application/zip", headers={
                **RAW_HEADERS, "Content-Disposition": f"attachment; filename*=UTF-8''{quote(folder, safe='')}.zip",
            })

        @app.post("/api/orca/workspace-file/open")
        async def workspace_file_open(request: Request, workspace: str):
            if "authorization" in request.headers:
                return _error("This action needs the user in Fire.", 403)
            if not workspace or not await world_files._permitted(lane, workspace):
                return _error("Select a workspace.", 404)
            try:
                body = await request.json()
            except ValueError:
                body = None
            if not isinstance(body, dict):
                return _error("Choose a file in this workspace.", 400)
            path, how = body.get("path"), body.get("how")
            if how not in ("reveal", "default") or (path != "" and not file_discovery.safe_relative(path)):
                return _error("Choose a file in this workspace.", 400)
            try:
                result = await lane._chat._result("worktree.show", {
                    "worktree": world_files._selector(workspace), "matchFolderWorkspaces": True,
                })
                worktree = result["worktree"]
                host = (worktree.get("identity") or {}).get("executionHostId") or worktree.get("hostId")
                root = worktree["path"]
                if host != "local" or not os.path.isabs(root):
                    return _error("It’s on another computer", 409)
                target_path = os.path.join(root, path) if path else root
                if not _inside(os.path.realpath(target_path), os.path.realpath(root)) or not os.path.exists(target_path):
                    return _error("This file is gone", 404)
                reveal = how == "reveal" or await asyncio.to_thread(inspect_linked_file, target_path) != "open"
                status = await open_command("-R", target_path) if reveal else await open_command(target_path)
                return {"ok": True} if status == 0 else _error("It didn’t open", 422)
            except (OrcaUnavailable, OrcaCallError, OSError, KeyError, TypeError, ValueError):
                return _error("It didn’t open", 422)

    # Door-neutral reads (one viewer for every door): not keyed to a chat. The guard covers the access.
    @app.get("/api/files/stat")
    async def any_files_stat(path: str = "", chat: str = ""):
        if (denied := known(chat)) is not None:
            return denied
        return await stat_reply(chat or None, path)

    @app.get("/api/files/watch")
    async def any_files_watch(path: str = "", chat: str = ""):
        if (denied := known(chat)) is not None:
            return denied
        return watch_reply(await readable(chat or None, path))

    @app.get("/api/files/raw")
    async def any_files_raw(request: Request, path: str = "", chat: str = ""):
        if (denied := known(chat)) is not None:
            return denied
        return await raw_reply(chat or None, request, path)

    # The chat-keyed routes stay, as thin aliases (``via`` is accepted and ignored: nothing needs naming any more).
    @app.get("/api/chats/{chat}/files/stat")
    async def files_stat(chat: str, path: str = ""):
        if (denied := refused(chat)) is not None:
            return denied
        return await stat_reply(chat, path)

    @app.get("/api/chats/{chat}/files/raw")
    async def files_raw(chat: str, request: Request, path: str = "", via: str = "", save: bool = False):
        if (denied := refused(chat)) is not None:
            return denied
        reply = await raw_reply(chat, request, path)
        if save and reply.status_code == 200:  # its own name, on a phone's save sheet too
            name = re.split(r"[\\/]", path)[-1]
            reply.headers["Content-Disposition"] = f"attachment; filename*=UTF-8''{quote(name, safe='')}"
        return reply


def _is_regular(path: str) -> bool:
    try:
        return stat.S_ISREG(os.stat(path).st_mode)
    except OSError:
        return False


def _version(info: dict) -> str:
    """A file's version for ETag and the viewer's poll: its size and mtime (the store's snapshot)."""
    if info.get("snapshot"):
        return re.sub(r"[^\w.-]", "", str(info["snapshot"]))[:96] or "store"
    mtime = info.get("mtime")
    return f"{int(info.get('size') or 0)}-{int(mtime) if isinstance(mtime, (int, float)) else 0}"
