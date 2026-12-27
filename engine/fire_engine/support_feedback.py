"""Owner-reviewed diagnostics and feedback. Only the configured Fire service can receive reports."""
from __future__ import annotations

import asyncio
from base64 import b64decode
from binascii import Error as DecodeError
from collections import OrderedDict
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import time
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, HTTPSHandler, Request as OutboundRequest
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request

from fire_engine import desktop_platform
from saint_elmo_kit.registry import write_private_text


def endpoint(value: str | None) -> str | None:
    if not value or any(character.isspace() for character in value):
        return None
    try:
        address = urlsplit(value)
        if (address.scheme == "https" and address.hostname and not address.username and not address.password
                and not address.query and not address.fragment and address.path
                and (address.port is None or 1 <= address.port <= 65535) and len(value) <= 1024):
            return value
    except ValueError:
        pass
    return None


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def send_feedback(destination: str, payload: dict, method: str = "POST") -> str | None:
    data = json.dumps(payload, ensure_ascii=False).encode()
    request = OutboundRequest(destination, data=data, method=method, headers={"Content-Type": "application/json"})
    secure = HTTPSHandler(context=desktop_platform.download_tls_context())
    with build_opener(NoRedirect(), secure).open(request, timeout=15) as result:
        raw = result.read(8193)
        if len(raw) > 8192:
            return None
        try:
            receipt = json.loads(raw) if raw else {}
        except ValueError:
            return None
        reference = receipt.get("reference") if isinstance(receipt, dict) else None
        return reference if isinstance(reference, str) and reference.isprintable() and len(reference) <= 120 else None


TEXT_LIMIT = 32 * 1024
IMAGE_LIMIT = 256 * 1024
REVIEW_LIMIT = 768 * 1024


def attachment_data(file) -> dict:
    if not isinstance(file, dict):
        raise ValueError("Choose a text file or image.")
    name = file.get("name")
    if not isinstance(name, str) or not name.isprintable() or len(name) > 120 or "/" in name or "\\" in name:
        raise ValueError("Choose a file with a valid name.")
    if set(file) == {"name", "contents"}:
        contents = file["contents"]
        if (not name.lower().endswith((".txt", ".json", ".log", ".md"))
                or not isinstance(contents, str) or "\x00" in contents or len(contents.encode()) > TEXT_LIMIT):
            raise ValueError("Text attachments must be under 32 KB.")
        return {"name": name, "contents": contents}
    if set(file) != {"name", "mediaType", "base64"}:
        raise ValueError("Choose a text file or image.")
    media_type, encoded = file["mediaType"], file["base64"]
    if not isinstance(encoded, str) or len(encoded) > (IMAGE_LIMIT + 2) // 3 * 4:
        raise ValueError("Image attachments must be under 256 KB.")
    try:
        body = b64decode(encoded, validate=True)
    except (DecodeError, ValueError) as exc:
        raise ValueError("Could not read the image.") from exc
    matches = ((media_type == "image/png" and body.startswith(b"\x89PNG\r\n\x1a\n"))
               or (media_type == "image/jpeg" and body.startswith(b"\xff\xd8\xff"))
               or (media_type == "image/webp" and body.startswith(b"RIFF") and body[8:12] == b"WEBP"))
    if not matches or len(body) > IMAGE_LIMIT:
        raise ValueError("Choose a PNG, JPEG or WebP image under 256 KB.")
    return {"name": name, "mediaType": media_type, "base64": encoded}


class Reports:
    def __init__(self, root: Path, destination: str | None, transport=send_feedback):
        self.file = root / "support" / "diagnostics.json"
        self.destination = destination
        self.transport = transport
        self.lock = asyncio.Lock()
        self.drafts: OrderedDict[str, tuple[float, dict, str | None]] = OrderedDict()

    def read(self) -> dict | None:
        if not self.file.is_file() or self.file.is_symlink():
            return None
        with self.file.open("rb") as stream:
            raw = stream.read(8193)
        if len(raw) > 8192:
            raise ValueError("Diagnostic file is too large.")
        record = json.loads(raw)
        if (not isinstance(record, dict) or record.get("name") != "fire-diagnostics.json"
                or record.get("status") not in ("ready", "sent") or not isinstance(record.get("contents"), str)):
            raise ValueError("Invalid diagnostic file.")
        return {**record, "revision": sha256(raw).hexdigest()}

    def create(self, payload: str | None) -> dict:
        content = {"version": 1, "application": "Fire", "createdAt": datetime.now(timezone.utc).isoformat(),
                   **desktop_platform.system_report()}
        if isinstance(payload, str) and len(payload) <= 128 and payload.isascii():
            content["payload"] = payload
        record = {"name": "fire-diagnostics.json", "status": "ready", "contents": json.dumps(content, indent=2) + "\n"}
        return self.save(record)

    def save(self, record: dict) -> dict:
        value = {key: val for key, val in record.items() if key != "revision"}
        data = json.dumps(value, ensure_ascii=False) + "\n"
        self.file.parent.mkdir(parents=True, exist_ok=True)
        write_private_text(self.file, data)
        return {**value, "revision": sha256(data.encode()).hexdigest()}

    def review(self, request: dict) -> dict:
        kind = request.get("kind")
        message = request.get("message")
        reference = request.get("reference", "")
        if (set(request) - {"kind", "message", "reference", "diagnosticRevision", "attachments"}
                or kind not in ("feedback", "crash", "diagnostics")
                or not isinstance(message, str) or not message.strip() or len(message) > 8000
                or not isinstance(reference, str) or len(reference) > 120
                or "\x00" in message or reference and not reference.isprintable()):
            raise ValueError("Enter a report and an optional reference.")
        revision = request.get("diagnosticRevision")
        attachment = self.read() if revision is not None else None
        if revision is not None and (not attachment or attachment["revision"] != revision):
            raise ValueError("The diagnostic file changed. Review it again.")
        if kind == "diagnostics" and not attachment:
            raise ValueError("Create a diagnostic file first.")
        files = request.get("attachments", [])
        if not isinstance(files, list) or len(files) > 2:
            raise ValueError("Choose up to two attachments.")
        attachments = [attachment_data(file) for file in files]
        if attachment:
            attachments.append({"name": attachment["name"], "contents": attachment["contents"]})
        payload = {"kind": kind, "message": message, "reference": reference, "attachments": attachments}
        self.drafts = OrderedDict((key, value) for key, value in self.drafts.items() if value[0] > time.monotonic())
        while len(self.drafts) >= 8:
            self.drafts.popitem(last=False)
        identifier = uuid4().hex
        self.drafts[identifier] = (time.monotonic() + 900, payload, revision)
        return {"id": identifier, "destination": self.destination, "payload": payload}

    async def submit(self, identifier: str) -> str | None:
        if self.destination is None:
            raise ValueError("There is no Fire feedback destination.")
        lookup = self.drafts.get(identifier)
        if not lookup or lookup[0] <= time.monotonic():
            raise ValueError("Review the report again.")
        _, payload, revision = lookup
        attachment = self.read() if revision is not None else None
        if revision is not None and (not attachment or attachment["revision"] != revision):
            raise ValueError("The diagnostic file changed. Review it again.")
        # No retries after an ambiguous network response. A new review is required before sending again.
        del self.drafts[identifier]
        reference = await asyncio.to_thread(self.transport, self.destination, payload)
        if attachment:
            self.save({**attachment, "status": "sent", "reference": reference, "destination": self.destination})
        return reference


def mount(app: FastAPI, *, destination=None, transport=send_feedback):
    def owner(request: Request) -> Reports:
        if "authorization" in request.headers or getattr(app.state.lane, "allowed", None) is not None:
            raise HTTPException(403, "Open Help in the owner’s Fire window.")
        store = getattr(app.state, "support_reports", None)
        if store is None:
            root = app.state.chat_voices.state_root
            store = Reports(root, endpoint(destination or os.getenv("FIRE_FEEDBACK_URL")), transport)
            app.state.support_reports = store
        return store

    @app.get("/api/help/diagnostics")
    async def diagnostics(request: Request):
        store = owner(request)
        async with store.lock:
            try:
                record = await asyncio.to_thread(store.read)
                return {"report": record, "destination": store.destination}
            except (ValueError, OSError):
                raise HTTPException(409, "Could not read the diagnostic file.") from None

    @app.post("/api/help/diagnostics")
    async def diagnostic_action(request: Request, body: dict):
        store = owner(request)
        action = body.get("action")
        if set(body) - {"action", "revision", "confirmed"} or body.get("confirmed") is not True:
            raise HTTPException(422, "Confirm the diagnostic file action.")
        async with store.lock:
            try:
                previous = await asyncio.to_thread(store.read)
                if action == "create" and previous is None:
                    return {"report": await asyncio.to_thread(store.create, os.getenv("FIRE_PAYLOAD_VERSION"))}
                if (previous and body.get("revision") == previous["revision"]
                        and (action, previous["status"]) in (("discard", "ready"), ("delete", "sent"), ("deleteLocal", "sent"))):
                    if action == "delete":
                        if not previous.get("reference") or not store.destination or store.destination != previous.get("destination"):
                            raise HTTPException(409, "Only the local file can be removed.")
                        try:
                            await asyncio.to_thread(store.transport, store.destination, {"reference": previous["reference"]}, "DELETE")
                        except OSError:
                            raise HTTPException(502, "Fire could not confirm deletion.") from None
                    await asyncio.to_thread(store.file.unlink)
                    return {"report": None}
                raise HTTPException(409, "The diagnostic file changed. Review it again.")
            except (ValueError, OSError):
                raise HTTPException(409, "Could not change the diagnostic file.") from None

    @app.post("/api/help/feedback/review")
    async def review(request: Request):
        store = owner(request)
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > REVIEW_LIMIT:
                raise HTTPException(413, "The attachments are too large.")
            raw.extend(chunk)
        async with store.lock:
            try:
                body = json.loads(raw)
                if not isinstance(body, dict):
                    raise ValueError("Enter a report.")
                return await asyncio.to_thread(store.review, body)
            except (ValueError, OSError) as exc:
                raise HTTPException(409, str(exc)) from None

    @app.post("/api/help/feedback/send")
    async def submit(request: Request, body: dict):
        store = owner(request)
        if set(body) != {"id", "confirmed"} or not isinstance(body["id"], str) or body["confirmed"] is not True:
            raise HTTPException(422, "Confirm the reviewed report.")
        async with store.lock:
            try:
                return {"sent": True, "reference": await store.submit(body["id"])}
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from None
            except OSError:
                raise HTTPException(502, "Fire could not confirm delivery.") from None
