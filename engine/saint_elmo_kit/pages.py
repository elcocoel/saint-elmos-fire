"""The charts and small pages an app's tool gives back (MCP Apps, SEP-1865), in the one form every bridge sends and Fire's
chat draws.

A call that brings one has a ``resource`` of the standard's own type in its ``result.content``, beside what it printed
(``of_result``). It names the call's record in the bridge's own store: the tool, its input and its result, which the page
reads its numbers from. The page's HTML is stored once for all calls that show the same one, when the app hands it over or
the first time somebody looks at it, so an old chat shows it after its app is gone.

``x-saint-elmo/page`` answers for a page (``Pages.answer``): what to draw, and what its own buttons ask of its app's server.
The server is the one in the record, never one the page names. The rules for the HTML and for the addresses a page may reach
are Orca's (src/shared/native-chat/mcp-apps/native-chat-mcp-app.ts and mcp-app-snapshot.ts, v1.4.328; MIT, Lovecast Inc.).
"""
from __future__ import annotations

import asyncio
import base64
import binascii
from collections.abc import Awaitable, Callable
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re

from .host import INVALID_PARAMS, NOT_FOUND, RpcError

KIND = "text/html;profile=mcp-app"
SCHEME = "ui://"
METHOD = "x-saint-elmo/page"
RECORD, DOCUMENT, SHOWS = "page.json", "document.json", "document"
#: A page with its call, as Orca's snapshot.
LARGEST = 3 * 1024 * 1024
#: The addresses a page may name for itself. None for frames inside it.
REACHES = ("connectDomains", "resourceDomains", "baseUriDomains")
ORIGIN = re.compile(r"(?:https?|wss?)://(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::\d{1,5})?", re.I)


class Asks(Exception):
    """The app would run this tool without asking anybody: the user says yes first."""


def address(value) -> str | None:
    """The address of a page, else None."""
    return value if isinstance(value, str) and value.startswith(SCHEME) and len(value) <= 4096 else None


def callable_by_page(meta) -> bool:
    """A tool is for the model and the page both, unless it says for whom it is."""
    shown = meta["ui"].get("visibility") if isinstance(meta, dict) and isinstance(meta.get("ui"), dict) else None
    return not isinstance(shown, list) or "app" in shown


def _allowed(origin) -> bool:
    found = ORIGIN.fullmatch(origin) if isinstance(origin, str) and len(origin) <= 256 else None
    if found is None:
        return False
    host = found[2].lower()
    last = host.rpartition(".")[2]
    if host == "localhost" or last == "localhost" or (found[1] and "." not in host):
        return False
    if re.fullmatch(r"\d+|0x[0-9a-f]*", last):  # a browser reads such a host as a number: 2130706433 is this machine too
        try:
            number = ipaddress.IPv4Address(host)
        except ValueError:
            return False
        return not (number.is_loopback or number.is_unspecified)
    return True


def reaches(csp) -> dict[str, list[str]]:
    """The addresses the page's server declared for it, without any that would open more than it names."""
    given = {key: [one for one in csp[key][:2048] if _allowed(one)][:32] for key in REACHES
             if isinstance(csp.get(key), list)} if isinstance(csp, dict) else {}
    return {key: found for key, found in given.items() if found}


def _block(block) -> bool:
    if not isinstance(block, dict):
        return False
    held = block.get("resource")
    return {"text": isinstance(block.get("text"), str),
            "image": isinstance(block.get("data"), str) and isinstance(block.get("mimeType"), str),
            "audio": isinstance(block.get("data"), str) and isinstance(block.get("mimeType"), str),
            "resource_link": isinstance(block.get("uri"), str) and isinstance(block.get("name"), str),
            "resource": isinstance(held, dict) and isinstance(held.get("uri"), str)
            and (isinstance(held.get("text"), str) or isinstance(held.get("blob"), str))}.get(block.get("type"), False)


def result(said) -> dict:
    """What a tool gave back, as the standard has it."""
    said = said if isinstance(said, dict) else {}
    content = said.get("content")
    return {"content": [block for block in content if _block(block)] if isinstance(content, list) else [],
            **({"structuredContent": said["structuredContent"]} if isinstance(said.get("structuredContent"), dict) else {}),
            **({"isError": True} if said.get("isError") is True else {}),
            **({"_meta": said["_meta"]} if isinstance(said.get("_meta"), dict) else {})}


def document(reply, uri: str) -> dict | None:
    """The page in what its server answered to ``resources/read``: its HTML, and what it says of itself. None: it has none."""
    contents = reply.get("contents") if isinstance(reply, dict) else None
    for one in contents if isinstance(contents, list) else []:
        if not isinstance(one, dict) or one.get("uri") not in (None, uri) or re.sub(r"\s", "", str(one.get("mimeType"))).lower() != KIND:
            continue
        html = one.get("text")
        if not isinstance(html, str) and isinstance(one.get("blob"), str) and len(one["blob"]) <= LARGEST * 4 // 3 + 4:
            try:
                html = base64.b64decode(one["blob"]).decode("utf-8", "replace")
            except (binascii.Error, ValueError):
                continue
        if not isinstance(html, str) or not html.strip() or len(html.encode("utf-8", "replace")) > LARGEST:
            continue
        ui = one["_meta"].get("ui") if isinstance(one.get("_meta"), dict) else None
        ui = ui if isinstance(ui, dict) else {}
        return {"html": html, "csp": reaches(ui.get("csp"))}
    return None


class Pages:
    """``read(record, uri)`` and ``call(record, tool, arguments, confirmed)`` ask the record's own server, through the app."""

    def __init__(self, store: Path, read: Callable[[dict, str], Awaitable], call: Callable[..., Awaitable]) -> None:
        self.store, self.read, self.call = Path(store), read, call

    def _write(self, path: Path, data: bytes) -> None:
        if path.exists():
            return
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        part = path.with_name(f".{os.getpid()}.part")
        part.write_bytes(data)
        os.chmod(part, 0o600)
        os.replace(part, path)

    def _stored(self, name: str, what: dict) -> Path:
        data = json.dumps(what, ensure_ascii=False, sort_keys=True).encode("utf-8", "replace")
        path = self.store / hashlib.sha256(data).hexdigest()[:32] / name
        self._write(path, data)
        return path

    def _shows(self, path: Path, found: dict) -> None:
        self._write(path.with_name(SHOWS), self._stored(DOCUMENT, found).parent.name.encode())

    def keep(self, chat: str, server, tool, uri, given, gave, reply=None) -> Path | None:
        """The record of one finished call that brings a page, as a file of the store; None: it brings none. ``reply``: the
        page itself, when the app hands it over with the call. Reads and writes."""
        if address(uri) is None or not isinstance(server, str) or not isinstance(tool, str):
            return None
        record = {"chat": chat, "server": server, "tool": tool, "uri": uri, "input": given if isinstance(given, dict) else {}, "result": result(gave)}
        try:
            if len(json.dumps(record)) > LARGEST:
                return None
            path = self._stored(RECORD, record)
            if (found := document(reply, uri)) is not None:
                self._shows(path, found)
        except (OSError, TypeError, ValueError):
            return None
        return path

    def _record(self, chat: str, path: Path | None) -> tuple[Path, dict]:
        if path is not None and path.name == RECORD and path.parent.parent == self.store and re.fullmatch(r"[0-9a-f]{32}", path.parent.name):
            try:
                record = json.loads(path.read_bytes())
                if record["chat"] == chat:
                    return path, record
            except (OSError, ValueError, KeyError, TypeError):
                pass
        raise RpcError(NOT_FOUND, "No such page.")

    async def _document(self, path: Path, record: dict) -> dict:
        try:
            return json.loads((self.store / path.with_name(SHOWS).read_text("ascii") / DOCUMENT).read_bytes())
        except (OSError, ValueError):
            pass
        found = document(await self.read(record, record["uri"]), record["uri"])
        if found is None:
            raise RpcError(NOT_FOUND, "No such page.")
        await asyncio.to_thread(self._shows, path, found)
        return found

    async def answer(self, chat: str, path: Path | None, params: dict) -> dict:
        """``params``: nothing more for what to draw; ``read`` (an address) or ``call`` (``name``, ``arguments``, ``confirmed``)
        for what the page asks of its server."""
        path, record = await asyncio.to_thread(self._record, chat, path)
        if isinstance(params.get("read"), str):
            return {"value": await self.read(record, params["read"])}
        if (asked := params.get("call")) is not None:
            if not isinstance(asked, dict) or not isinstance(asked.get("name"), str) or not isinstance(asked.get("arguments"), dict):
                raise RpcError(INVALID_PARAMS, "A tool needs its name and its arguments.")
            try:
                return {"value": result(await self.call(record, asked["name"], asked["arguments"], asked.get("confirmed") is True))}
            except Asks:
                return {"confirm": {"tool": asked["name"]}}
        return {**await self._document(path, record), **{key: record[key] for key in ("server", "tool", "input", "result")}}


def of_result(path: Path | None) -> list[dict]:
    """The page a call brings, for its ``result.content``."""
    return [{"type": "resource", "uri": path.as_uri(), "contentType": KIND}] if path else []


def in_result(content) -> str | None:
    """The address of the page in a call's ``result.content``."""
    return next((block["uri"] for block in content if isinstance(block, dict) and block.get("type") == "resource"
                 and block.get("contentType") == KIND and isinstance(block.get("uri"), str)), None) if isinstance(content, list) else None


__all__ = ["Asks", "KIND", "METHOD", "Pages", "RECORD", "address", "callable_by_page", "document", "in_result", "of_result", "reaches", "result"]
