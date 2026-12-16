"""Owner window attachment to a native PTY. Binary frames are PTY bytes."""
from __future__ import annotations

import asyncio
import base64
from contextlib import asynccontextmanager, suppress
import json
import logging
import struct
from urllib.parse import urlencode
from uuid import uuid4

from fastapi import WebSocket, WebSocketDisconnect
from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException

from fire_engine import orca_live, world_home
from fire_engine.homes.client import HomeRpcError

MAX_INPUT = 64 * 1024
ATTACH_TIMEOUT = 12
logger = logging.getLogger(__name__)


def grid(cols, rows):
    if type(cols) is not int or type(rows) is not int or not 2 <= cols <= 1000 or not 1 <= rows <= 500:
        raise ValueError("Invalid terminal dimensions")
    return {"cols": cols, "rows": rows}


class OrcaTerminal:
    def __init__(self, live, key, queue):
        self.live, self.key, self.queue = live, key, queue
        self.attempt = None

    async def output(self):
        while True:
            item = await (self.queue.get() if self.attempt else asyncio.wait_for(self.queue.get(), ATTACH_TIMEOUT))
            if item is None:
                raise ConnectionError("Terminal output overflowed")
            frame, raw = item
            kind = frame["type"]
            if kind in ("down", "close"):
                raise ConnectionError("Terminal stream closed")
            if kind == "frame":
                status = frame["result"].get("type")
                if status == "end":
                    yield {"type": "stopped"}
                    return
                if status == "error":
                    raise ConnectionError("Terminal could not attach")
            binary = frame.get("binary")
            if not binary or binary["streamId"] != 1:
                continue
            opcode = binary["opcode"]
            payload = base64.b64decode(binary["payloadBase64"], validate=True)
            if opcode == "SnapshotStart":
                meta = json.loads(payload)
                self.attempt = None
                yield {"type": "reset", **grid(meta["cols"], meta["rows"])}
            elif opcode == "SnapshotEnd":
                self.attempt = raw["attempt"]
                yield {"type": "ready"}
            elif opcode in ("SnapshotChunk", "Output"):
                if payload:
                    yield payload
                self.live.ack_terminal(self.key, raw)
            elif opcode == "Resized":
                size = json.loads(payload)
                yield {"type": "size", **grid(size["cols"], size["rows"])}
            elif opcode in ("Error", "WriteUnavailable"):
                raise ConnectionError("Orca refused terminal access")

    def control(self, op, **fields):
        if not self.attempt:
            return
        self.live._send({"op": op, "key": self.key, "attempt": self.attempt, **fields})

    async def input(self, keys):
        self.control("terminalInput", data=base64.b64encode(keys).decode("ascii"))

    async def resize(self, cols, rows):
        self.control("terminalResize", cols=cols, rows=rows)


@asynccontextmanager
async def attach_orca(_app, handle):
    live = orca_live.hub()
    if live is None or len(live.terminal_watchers) >= 64:
        raise ConnectionError("Orca terminal streams unavailable")
    key, queue = live.watch_terminal("terminal.multiplex", {"surfaceClient": uuid4().hex}, [handle])
    try:
        yield OrcaTerminal(live, key, queue)
    finally:
        live.unwatch_terminal(key)


class OpenCodeTerminal:
    def __init__(self, socket, snapshot, attachment):
        self.socket, self.snapshot, self.attachment = socket, snapshot, attachment
        self.size = None
        self.controller = False
        self.ready = False
        self.desired = None

    async def output(self):
        snapshot_size = self.snapshot["size"]
        self.size = grid(snapshot_size["cols"], snapshot_size["rows"])
        yield {"type": "reset", **self.size}
        checkpoint = base64.b64decode(self.snapshot["checkpoint"], validate=True)
        if checkpoint:
            yield checkpoint
        async with asyncio.timeout(ATTACH_TIMEOUT):
            attached = json.loads(await self.socket.recv())
        if (attached.get("type") != "attached" or attached.get("inputProtocol") != 1
                or attached.get("info", {}).get("status") != "running"):
            raise ConnectionError("OpenCode did not attach a running terminal")
        self.controller = attached.get("role") == "controller"
        while True:
            frame = await (self.socket.recv() if self.ready else asyncio.wait_for(self.socket.recv(), ATTACH_TIMEOUT))
            if isinstance(frame, bytes):
                yield frame
                continue
            message = json.loads(frame)
            kind = message.get("type")
            if kind == "replay_complete":
                self.ready = True
                yield {"type": "ready", "writable": self.controller}
            elif kind == "controller_changed":
                self.controller = message.get("attachmentID") == self.attachment
                if self.ready:
                    yield {"type": "ready", "writable": self.controller}
            elif kind == "resized":
                self.size = grid(message["cols"], message["rows"])
                if self.size == self.desired:
                    # xterm already reflowed locally. Keep its scrollback and let the PTY's redraw arrive.
                    continue
                checkpoint = base64.b64decode(message["checkpoint"], validate=True)
                yield {"type": "reset", **self.size}
                if checkpoint:
                    yield checkpoint
            elif kind == "exited":
                yield {"type": "stopped"}
                return

    async def input(self, keys):
        if self.ready and self.controller and self.size:
            size = self.desired or self.size
            await self.socket.send(struct.pack(">BHH", 1, size["cols"], size["rows"]) + keys)

    async def resize(self, cols, rows):
        self.desired = grid(cols, rows)
        if self.ready and self.controller:
            await self.socket.send(struct.pack(">BHH", 0, cols, rows))


@asynccontextmanager
async def attach_opencode(app, handle):
    home = world_home._home(app, "opencode")
    if home is None:
        raise ConnectionError("OpenCode is not connected")
    offer = await home.link.client.request("x-saint-elmo/opencodeTerminal", {
        "operation": "attach", "target": handle, "arguments": {},
    }, timeout_s=ATTACH_TIMEOUT)
    port, terminal = offer["port"], offer["id"]
    if type(port) is not int or not 1 <= port <= 65535 or not terminal.isascii() or not terminal.replace("_", "").isalnum():
        raise ValueError("Invalid native terminal address")
    attachment = uuid4().hex
    query = urlencode({"ticket": offer["ticket"], "cursor": offer["tail"], "attachment_id": attachment,
                       "takeover": "true", "input_protocol": "1"})
    async with connect(f"ws://127.0.0.1:{port}/api/experimental/persistent-pty/{terminal}/connect?{query}",
                       proxy=None, open_timeout=ATTACH_TIMEOUT, close_timeout=1, max_size=16 * 1024 * 1024) as socket:
        yield OpenCodeTerminal(socket, offer, attachment)


ADAPTERS = {"orca": attach_orca, "opencode": attach_opencode}


async def send_output(socket, terminal):
    async for event in terminal.output():
        if isinstance(event, bytes):
            await socket.send_bytes(event)
        else:
            await socket.send_json(event)


async def receive_input(socket, terminal):
    while True:
        event = await socket.receive()
        if event["type"] == "websocket.disconnect":
            return
        if (data := event.get("bytes")) is not None:
            if not 0 < len(data) <= MAX_INPUT:
                raise ValueError("Invalid terminal input size")
            await terminal.input(data)
        else:
            text = event.get("text") or ""
            if len(text) > 128:
                raise ValueError("Invalid terminal control")
            command = json.loads(text)
            if not isinstance(command, dict) or command.get("type") != "resize":
                raise ValueError("Invalid terminal control")
            await terminal.resize(**grid(command.get("cols"), command.get("rows")))


async def relay(socket, terminal):
    tasks = [asyncio.create_task(send_output(socket, terminal)), asyncio.create_task(receive_input(socket, terminal))]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


def mount(app):
    @app.websocket("/api/terminals/ws")
    async def terminal_socket(socket: WebSocket, home: str = "", terminal: str = ""):
        adapter = ADAPTERS.get(home)
        if ("authorization" in socket.headers or getattr(app.state.lane, "allowed", None) is not None
                or adapter is None or not 0 < len(terminal) <= 256):
            await socket.close(code=1008)
            return
        await socket.accept()
        try:
            async with adapter(app, terminal) as native:
                await relay(socket, native)
        except WebSocketDisconnect:
            return
        except (RuntimeError, OSError, ValueError, KeyError, TypeError, HomeRpcError, WebSocketException) as exc:
            logger.info("Terminal stream interrupted (%s, %s)", home, type(exc).__name__)
            with suppress(WebSocketDisconnect, RuntimeError, OSError):
                await socket.send_json({"type": "unavailable"})
        with suppress(WebSocketDisconnect, RuntimeError, OSError):
            await socket.close()
