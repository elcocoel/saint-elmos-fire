"""The page's stream socket (fire_engine/streams.py): every event stream on one WebSocket, off the browser's six
HTTP connections, each run as its own GET through the guard that let the socket in."""

from __future__ import annotations

import asyncio
import json

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from fire_engine.app import HostOriginGuard
from fire_engine.streams import GUARD, EventParser, Module
from test_doors import MYAPP_BASE, FIRE_BASE, _ws_headers, stacks, two_doors  # noqa: F401 - fixtures

BASE = "http://127.0.0.1:8899"
HEADERS = {"Origin": BASE, "Host": "127.0.0.1:8899"}


# ── the event-stream format ─────────────────────────────────────────────────


def test_events_are_read_as_an_eventsource_reads_them():
    parser = EventParser()
    out = []
    for chunk in (b"\xef\xbb\xbfdata: one\r", b"\n\r\n: keepalive\n\n", b"event: named\nid: 7\ndata: a\ndata:b\n\n",
                  b"retry: 1500\ndata: \xc3", b"\xa9\n\n", b"data: no end yet"):
        out += parser.feed(chunk)
    assert out == [
        {"type": "message", "data": "one"},
        {"type": "message", "data": "a\nb", "event": "named", "lastEventId": "7"},
        {"type": "retry", "ms": 1500},
        {"type": "message", "data": "é", "lastEventId": "7"},  # the id stays until the stream says otherwise
    ]
    assert parser.feed(b"\n\n") == [{"type": "message", "data": "no end yet", "lastEventId": "7"}]


def test_a_blank_event_and_a_bare_field_dispatch_nothing_or_empty_data():
    parser = EventParser()
    assert parser.feed(b"event: x\n\ndata\n\n") == [{"type": "message", "data": ""}]


# ── the socket, on a door of its own ────────────────────────────────────────


class Door:
    """A door's guard as the engine runs it: the loopback guard, told it let the socket in (doors.Engine does this)."""

    def __init__(self, app, port: int = 8899) -> None:
        self.guard = HostOriginGuard(app, port=port)
        self.calls: list[str] = []

    async def __call__(self, scope, receive, send):
        self.calls.append(f"{scope['type']} {scope.get('path')}")
        if scope["type"] == "websocket":
            scope = {**scope, GUARD: self}
        await self.guard(scope, receive, send)


@pytest.fixture
def door():
    app = FastAPI()
    seen = {"ended": [], "headers": []}

    @app.get("/api/ticks")
    async def ticks(n: int = 2):
        async def stream():
            try:
                for i in range(n):
                    yield f"data: tick {i}\n\n".encode()
                    await asyncio.sleep(0)
                await asyncio.Event().wait()  # open until the page closes it
            finally:
                seen["ended"].append(n)
        return StreamingResponse(stream(), media_type="text/event-stream")

    @app.get("/api/once")
    async def once():
        async def stream():
            yield b"retry: 50\ndata: only\n\n"
        return StreamingResponse(stream(), media_type="text/event-stream")

    @app.get("/api/plain")
    async def plain():
        return JSONResponse({"ok": True})

    @app.get("/api/headers")
    async def headers(request: Request):
        seen["headers"].append(dict(request.headers))

        async def stream():
            yield b"data: seen\n\n"
            await asyncio.Event().wait()
        return StreamingResponse(stream(), media_type="text/event-stream")

    Module().mount(app)
    door = Door(app)
    with TestClient(door, base_url=BASE) as client:
        yield client, door, seen


def _frames(ws, count: int) -> list[dict]:
    return [ws.receive_json() for _ in range(count)]


def test_a_stream_opens_carries_its_events_and_closes(door):
    client, _door, seen = door
    with client.websocket_connect("/api/streams", headers=HEADERS) as ws:
        ws.send_json({"op": "open", "id": "a", "url": "/api/ticks?n=2"})
        assert _frames(ws, 3) == [{"id": "a", "type": "open"}, {"id": "a", "type": "message", "data": "tick 0"},
                                  {"id": "a", "type": "message", "data": "tick 1"}]
        ws.send_json({"op": "close", "id": "a"})
        ws.send_json({"op": "open", "id": "b", "url": "/api/ticks?n=1"})
        assert _frames(ws, 2) == [{"id": "b", "type": "open"}, {"id": "b", "type": "message", "data": "tick 0"}]
        assert seen["ended"] == [2], "the closed stream's route ended; the other runs on"
    assert sorted(seen["ended"]) == [1, 2], "the socket going away ends every stream it held"


def test_many_streams_share_the_one_socket(door):
    client, _door, seen = door
    with client.websocket_connect("/api/streams", headers=HEADERS) as ws:
        for i in range(20):
            ws.send_json({"op": "open", "id": f"s{i}", "url": "/api/ticks?n=1"})
        frames = _frames(ws, 40)
        assert {f["id"] for f in frames if f["type"] == "open"} == {f"s{i}" for i in range(20)}
        assert sum(f["type"] == "message" for f in frames) == 20
    assert len(seen["ended"]) == 20


def test_an_ended_stream_says_so_and_a_refused_one_fails(door):
    client, *_ = door
    with client.websocket_connect("/api/streams", headers=HEADERS) as ws:
        ws.send_json({"op": "open", "id": "e", "url": "/api/once"})
        assert _frames(ws, 4) == [{"id": "e", "type": "open"}, {"id": "e", "type": "retry", "ms": 50},
                                  {"id": "e", "type": "message", "data": "only"}, {"id": "e", "type": "end"}]
        ws.send_json({"op": "open", "id": "p", "url": "/api/plain"})
        assert ws.receive_json() == {"id": "p", "type": "fail", "status": 200}, "not an event stream"
        ws.send_json({"op": "open", "id": "m", "url": "/api/nothing-here"})
        assert ws.receive_json() == {"id": "m", "type": "fail", "status": 404}
        for i, url in enumerate(("/api/streams", "http://elsewhere/api/ticks", "//elsewhere/api/ticks", "/assets/app.js",
                                 "api/ticks", None, 7)):
            ws.send_json({"op": "open", "id": f"bad{i}", "url": url})
            assert ws.receive_json() == {"id": f"bad{i}", "type": "fail", "status": 400}, url


def test_each_stream_runs_through_the_guard_with_the_sockets_headers(door):
    client, guard, seen = door
    with client.websocket_connect("/api/streams", headers={**HEADERS, "Cookie": "a=b"}) as ws:
        ws.send_json({"op": "open", "id": "h", "url": "/api/headers"})
        assert _frames(ws, 2)[1] == {"id": "h", "type": "message", "data": "seen"}
    assert "http /api/headers" in guard.calls, "the stream came in through the door's guard"
    headers = seen["headers"][0]
    assert headers["host"] == "127.0.0.1:8899" and headers["origin"] == BASE and headers["cookie"] == "a=b"
    assert headers["accept"] == "text/event-stream" and "sec-websocket-key" not in headers and "upgrade" not in headers


def test_a_socket_from_another_origin_never_opens(door):
    client, *_ = door
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/streams", headers={**HEADERS, "Origin": "http://elsewhere"}) as ws:
            ws.receive_json()


def test_a_socket_no_guard_let_in_is_refused():
    app = FastAPI()
    Module().mount(app)
    with TestClient(app, base_url=BASE) as client, pytest.raises(WebSocketDisconnect) as refused:
        with client.websocket_connect("/api/streams") as ws:
            ws.receive_json()
    assert refused.value.code == 1008


# ── on the engine's doors ────────────────────────────────────────────────────


def test_every_door_serves_its_streams_through_its_own_guard(two_doors):
    client, *_ = two_doors
    url = FIRE_BASE.replace("http://", "ws://") + "/api/streams"
    with client.websocket_connect(url, headers=_ws_headers(FIRE_BASE)) as ws:
        ws.send_json({"op": "open", "id": "lease", "url": "/api/lease?tab=page-1"})
        assert ws.receive_json() == {"id": "lease", "type": "open"}
        frame = ws.receive_json()
        assert frame["id"] == "lease" and json.loads(frame["data"])["event"] == "lease"
        ws.send_json({"op": "open", "id": "events", "url": "/api/events"})
        assert ws.receive_json() == {"id": "events", "type": "open"}
        assert json.loads(ws.receive_json()["data"])["event"] == "chat_selected"
    with pytest.raises(WebSocketDisconnect):  # the other app's page opening Fire's stream socket
        with client.websocket_connect(url, headers={**_ws_headers(FIRE_BASE), "Origin": MYAPP_BASE}) as ws:
            ws.receive_json()
