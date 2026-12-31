"""The files of Nod's chat, both ways.

What the user attaches is kept in Fire's own folder until the message goes, then handed to Nod (``POST /api/uploads``, which
answers with Nod's id for it). What a message in the chat holds is Nod's: it gets a place in the same folder under Nod's id,
and is fetched (``GET /api/artifacts/<id>``) the first time it is opened. The page reads both with ``resourceRead``.
"""
from __future__ import annotations

import asyncio
import base64
import mimetypes
import os
from pathlib import Path
import re
from uuid import uuid4

from connections.nod.native import NodError, uuid_text
from fire_engine.desktop_platform import file_uri, path_from_uri
from saint_elmo_kit.host import INVALID_PARAMS, NOT_FOUND, PERMISSION_DENIED, RpcError

MOST = 50 * 1024 * 1024


def _plain(name) -> str:
    """A file's name as a name in a folder of any system."""
    name = re.sub(r'[\x00-\x1f<>:"/\\|?*]', "_", str(name or "").strip()).rstrip(". ")
    return name[-120:] or "file"


class Files:
    def __init__(self, native, store):
        self.native = native
        self.store = Path(store)
        self.uploads = {}
        self.known = {}  # Nod's id of each file seen in the chat -> its name there
        self.fetching = {}

    def requests(self):
        return {"x-saint-elmo/attachmentUploadStart": self.start, "x-saint-elmo/attachmentUploadAppend": self.append,
                "x-saint-elmo/attachmentUploadCommit": self.commit, "x-saint-elmo/attachmentUploadAbort": self.abort,
                "resourceRead": self.read}

    # ── what the user attaches ──

    async def start(self, _conn, params):
        ident = str(uuid4())
        self.uploads[ident] = (_plain(params.get("name")), bytearray())
        return {"uploadId": ident}

    async def append(self, _conn, params):
        held = self.uploads.get(params.get("uploadId"))
        if held is None:
            raise RpcError(NOT_FOUND, "No such upload.")
        if int(params.get("offset") or 0) != len(held[1]):
            raise RpcError(INVALID_PARAMS, "Out of order.")
        try:
            held[1].extend(base64.b64decode(params.get("contentBase64") or ""))
        except ValueError as exc:
            raise RpcError(INVALID_PARAMS, "The upload's piece was unreadable.") from exc
        if len(held[1]) > MOST:
            self.uploads.pop(params.get("uploadId"), None)
            raise RpcError(INVALID_PARAMS, "50 MB at most")
        return {"receivedBytes": len(held[1])}

    async def commit(self, _conn, params):
        held = self.uploads.pop(params.get("uploadId"), None)
        if held is None:
            raise RpcError(NOT_FOUND, "No such upload.")
        path = self.store / params["uploadId"] / held[0]
        await asyncio.to_thread(self._write, path, bytes(held[1]))
        return {"path": str(path), "name": held[0], "byteLength": len(held[1])}

    async def abort(self, _conn, params):
        self.uploads.pop(params.get("uploadId"), None)
        return {"aborted": True}

    @staticmethod
    def _write(path, data):
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        part = path.with_name(f".{uuid4().hex}.part")
        part.write_bytes(data)
        os.chmod(part, 0o600)
        os.replace(part, path)

    async def send(self, attachments):
        """Nod's ids for the files of a message about to go, in their order."""
        ids = []
        for one in attachments or []:
            path = self._inside(one.get("uri") if isinstance(one, dict) else None)
            if path is None or not path.is_file():
                raise NodError("That file is no longer here.")
            kind = str(one.get("contentType") or mimetypes.guess_type(path.name)[0] or "")
            kind = kind if re.fullmatch(r"[\w.+-]+/[\w.+-]+", kind) else "application/octet-stream"
            found = await self.native.upload(path.name, kind, await asyncio.to_thread(path.read_bytes))
            if not isinstance(found, dict) or not uuid_text(found.get("id")):
                raise NodError("Nod did not take the file.")
            ids.append(found["id"])
        return ids

    # ── what the chat holds ──

    def held(self, ident, name, kind):
        """One of Nod's files as a message's attachment (AHP's resource)."""
        self.known[ident] = name = _plain(name)
        return {"type": "resource", "uri": file_uri(self.store / ident / name), "label": name,
                "displayKind": "image" if str(kind).startswith("image/") else "document", "contentType": str(kind)}

    def of(self, message, pictures=()):
        """A message's files, then the pictures of its card."""
        rows = [self.held(one["id"], one.get("name"), one.get("mimeType"))
                for one in message.get("attachments") or [] if isinstance(one, dict) and uuid_text(one.get("id"))]
        shown = {one["id"] for one in message.get("attachments") or [] if isinstance(one, dict) and "id" in one}
        return rows + [self.held(ident, words, "image/png") for ident, words in pictures
                       if uuid_text(ident) and ident not in shown]

    def _inside(self, uri):
        path = path_from_uri(uri) if isinstance(uri, str) else None
        if not path:
            return None
        real, root = Path(os.path.realpath(path)), Path(os.path.realpath(self.store))
        return real if root in real.parents else None

    async def _fetch(self, path):
        ident = path.parent.name
        if self.known.get(ident) != path.name:
            raise RpcError(NOT_FOUND, "No such file.")
        if ident not in self.fetching:
            async def fetch():
                try:
                    data = await self.native.download(f"/api/artifacts/{ident}")
                    await asyncio.to_thread(self._write, path, data)
                finally:
                    self.fetching.pop(ident, None)
            self.fetching[ident] = asyncio.create_task(fetch())
        try:
            await asyncio.shield(self.fetching[ident])
        except NodError as exc:
            raise RpcError(NOT_FOUND, str(exc)) from exc

    async def read(self, _conn, params):
        path = self._inside(params.get("uri"))
        if path is None:
            raise RpcError(PERMISSION_DENIED, "Outside this chat's files.")
        if not path.is_file():
            await self._fetch(path)
        position, length = int(params.get("position") or 0), params.get("length")

        def piece():
            with path.open("rb") as file:
                file.seek(position)
                return file.read(int(length) if isinstance(length, int) else -1), path.stat().st_size

        data, size = await asyncio.to_thread(piece)
        encoding = params.get("encoding") or "base64"
        kind = mimetypes.guess_type(path.name)[0]
        return {"data": data.decode("utf-8", "replace") if encoding == "utf-8" else base64.b64encode(data).decode("ascii"),
                "encoding": encoding, "size": size, **({"contentType": kind} if kind else {})}


__all__ = ["Files"]
