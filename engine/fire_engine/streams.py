"""The page's event streams, on one WebSocket: outside the browser's HTTP connection pool.

A browser holds at most six HTTP/1.1 connections to one host (Chromium's and WebKit's limit; Fire's window is a
WKWebView, and the phone loads the same page), and an EventSource holds one for as long as it is open. The page keeps a
stream for its events, the mic lease and Orca's live feed, and a watch for every pane beside the selected one and every
open file. Six of them took every connection, and every other request of the page (a send, a pane's close) queued for
good. A WebSocket is outside that pool, so the page opens all its streams on this one socket
(``packages/ui/src/event-streams.ts``) and no number of panes or files can starve its fetches:

  WS /api/streams   up    {op: "open", id, url}       url: the stream's own GET route, "/api/..."
                          {op: "close", id}
                    down  {id, type: "open"}           the route answered 200 text/event-stream; its events follow
                          {id, type: "message", data, event?, lastEventId?}    one event, as an EventSource parses it
                          {id, type: "retry", ms}      the stream's ``retry:`` field
                          {id, type: "end"}            the stream ended; the page opens it again later, as an
                                                       EventSource does
                          {id, type: "fail", status}   refused (not 200, or not an event stream): never opened again

Each stream is the door's own GET route for that URL, run in this process with the socket's headers and through the
guard that let the socket in (the guard puts itself in the socket's scope under ``GUARD``): the same guard, route and
events an EventSource gets. So the routes stay as they are (tools, tests and an older page keep using them over HTTP),
and a stream route added later works on the socket with no change here.
"""

from __future__ import annotations

import asyncio
import codecs
import contextlib
import json
import logging
import re
from urllib.parse import unquote, urlsplit

from fastapi import WebSocket

logger = logging.getLogger(__name__)

PATH = "/api/streams"
#: The scope key under which a guard (``app.HostOriginGuard``, ``phone_door.PhoneGuard``) puts itself on a WebSocket it
#: lets in: each stream runs through it again, as its own GET would.
GUARD = "fire.guard"
MAX_STREAMS = 256  # open at once, per socket
MAX_FRAME = 16 * 1024  # an up frame
MAX_ID = 64
MAX_URL = 8 * 1024
#: The socket's headers that belong to its handshake, not to a GET.
_HANDSHAKE = frozenset({b"connection", b"upgrade", b"accept", b"sec-websocket-key", b"sec-websocket-version",
                        b"sec-websocket-extensions", b"sec-websocket-protocol"})
_LINE = re.compile(r"\r\n|\r|\n")


class EventParser:
    """The text/event-stream format, read as an EventSource reads it (HTML, "Interpreting an event stream")."""

    def __init__(self) -> None:
        self._decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        self._buffer = ""
        self._started = False
        self._data: list[str] = []
        self._event = ""
        self._last_id = ""

    def feed(self, chunk: bytes) -> list[dict]:
        text = self._decoder.decode(chunk)
        if not self._started and text:
            self._started = True
            text = text.removeprefix("﻿")
        self._buffer += text
        out: list[dict] = []
        while match := _LINE.search(self._buffer):
            if match.group() == "\r" and match.end() == len(self._buffer):
                break  # a CR at the end may be the first half of a CRLF
            line, self._buffer = self._buffer[:match.start()], self._buffer[match.end():]
            self._line(line, out)
        return out

    def _line(self, line: str, out: list[dict]) -> None:
        if not line:
            if self._data:
                event = {"type": "message", "data": "\n".join(self._data)}
                if self._event and self._event != "message":
                    event["event"] = self._event
                if self._last_id:
                    event["lastEventId"] = self._last_id
                out.append(event)
            self._data, self._event = [], ""
            return
        if line.startswith(":"):
            return  # a comment: the routes' keepalives
        name, colon, value = line.partition(":")
        if colon and value.startswith(" "):
            value = value[1:]
        if name == "data":
            self._data.append(value)
        elif name == "event":
            self._event = value
        elif name == "id" and "\0" not in value:
            self._last_id = value
        elif name == "retry" and value.isascii() and value.isdigit():
            out.append({"type": "retry", "ms": int(value)})


def _target(url) -> tuple[str, bytes, bytes] | None:
    """A stream's URL as (path, raw path, query): one of this door's own routes under /api/, never this socket."""
    if not isinstance(url, str) or not url or len(url) > MAX_URL or not url.isascii():
        return None
    parts = urlsplit(url)
    if parts.scheme or parts.netloc or parts.fragment or not parts.path.startswith("/api/"):
        return None
    path = unquote(parts.path)
    if path == PATH or "\0" in path:
        return None
    return path, parts.path.encode("ascii"), parts.query.encode("ascii")


class _Socket:
    """One page's stream socket: its streams, each a task running its route."""

    def __init__(self, websocket: WebSocket) -> None:
        self.websocket = websocket
        scope = websocket.scope
        self.entry = scope.get(GUARD)
        self.headers = [(k, v) for k, v in scope.get("headers") or [] if k.lower() not in _HANDSHAKE]
        self.headers.append((b"accept", b"text/event-stream"))
        self.streams: dict[str, tuple[asyncio.Task, asyncio.Event]] = {}
        self._sending = asyncio.Lock()

    async def down(self, frame: dict) -> None:
        async with self._sending:
            await self.websocket.send_text(json.dumps(frame, ensure_ascii=False))

    def _scope(self, path: str, raw_path: bytes, query: bytes) -> dict:
        socket = self.websocket.scope
        scope = {
            "type": "http",
            # Before 2.4, a streaming response listens for the disconnect this socket sends when the stream closes.
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "https" if socket.get("scheme") == "wss" else "http",
            "path": path,
            "raw_path": raw_path,
            "query_string": query,
            "root_path": socket.get("root_path", ""),
            "headers": list(self.headers),
            "client": socket.get("client"),
            "server": socket.get("server"),
            "extensions": {},
        }
        if "state" in socket:
            scope["state"] = dict(socket["state"])
        return scope

    async def _run(self, stream_id: str, target: tuple[str, bytes, bytes], closed: asyncio.Event) -> None:
        answered = None  # True: an event stream; False: refused
        asked = False
        parser = EventParser()

        async def receive() -> dict:
            nonlocal asked
            if not asked:
                asked = True
                return {"type": "http.request", "body": b"", "more_body": False}
            await closed.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict) -> None:
            nonlocal answered
            if closed.is_set():
                raise OSError("the stream is closed")
            if message["type"] == "http.response.start":
                headers = {k.lower(): v for k, v in message.get("headers") or []}
                kind = headers.get(b"content-type", b"").split(b";")[0].strip().lower()
                answered = message["status"] == 200 and kind == b"text/event-stream"
                await self.down({"id": stream_id, "type": "open"} if answered
                                else {"id": stream_id, "type": "fail", "status": message["status"]})
            elif message["type"] == "http.response.body" and answered:
                for event in parser.feed(message.get("body", b"")):
                    await self.down({"id": stream_id, **event})

        try:
            await self.entry(self._scope(*target), receive, send)
        except asyncio.CancelledError:
            raise
        except Exception:  # a route that fails mid-stream: as a dropped connection, which the page opens again
            logger.debug("streams: %s failed", target[0], exc_info=True)
        if closed.is_set() or answered is False:
            return  # closed by the page, or refused (the page has its "fail")
        closed.set()
        with contextlib.suppress(Exception):  # ended, or dropped before it answered: the page opens it again
            await self.down({"id": stream_id, "type": "end"})

    def _close(self, stream_id: str) -> None:
        stream = self.streams.pop(stream_id, None)
        if stream is not None:
            task, closed = stream
            closed.set()
            task.cancel()

    async def _open(self, stream_id: str, url) -> None:
        self._close(stream_id)
        target = _target(url)
        if target is None:
            await self.down({"id": stream_id, "type": "fail", "status": 400})
            return
        for gone in [key for key, (task, _closed) in self.streams.items() if task.done()]:
            del self.streams[gone]
        if len(self.streams) >= MAX_STREAMS:
            await self.down({"id": stream_id, "type": "fail", "status": 429})
            return
        closed = asyncio.Event()
        task = asyncio.create_task(self._run(stream_id, target, closed), name=f"fire-stream {target[0]}")
        self.streams[stream_id] = (task, closed)

    async def serve(self) -> None:
        if self.entry is None:  # no guard let this socket in: its streams would skip one
            await self.websocket.close(code=1008)
            return
        await self.websocket.accept()
        try:
            while True:
                message = await self.websocket.receive()
                if message["type"] == "websocket.disconnect":
                    return
                text = message.get("text")
                if not isinstance(text, str) or len(text) > MAX_FRAME:
                    continue
                try:
                    frame = json.loads(text)
                except ValueError:
                    continue
                stream_id = frame.get("id") if isinstance(frame, dict) else None
                if not isinstance(stream_id, str) or not 0 < len(stream_id) <= MAX_ID:
                    continue
                if frame.get("op") == "open":
                    await self._open(stream_id, frame.get("url"))
                elif frame.get("op") == "close":
                    self._close(stream_id)
        except Exception:  # the socket went away while a frame was sent or read
            logger.debug("streams: socket ended", exc_info=True)
        finally:
            tasks = [task for task, _closed in self.streams.values()]
            for stream_id in list(self.streams):
                self._close(stream_id)
            if tasks:  # each route's own ending (its finally) runs before the socket's handler returns
                await asyncio.wait(tasks)


class Module:
    """The stream socket, on every door (fire_engine/doors.py mounts it with the door's other modules)."""

    name = "streams"

    def mount(self, app) -> None:
        @app.websocket(PATH)
        async def event_streams(websocket: WebSocket):
            await _Socket(websocket).serve()


__all__ = ["GUARD", "PATH", "EventParser", "Module"]
