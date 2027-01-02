"""One connection to Chromium, over its developer protocol (flat sessions)."""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging

import websockets

logger = logging.getLogger(__name__)

CALL_S = 30.0


class Refused(RuntimeError):
    """Chromium said no to a call, or is gone."""


class Cdp:
    def __init__(self, socket) -> None:
        self._socket = socket
        self._next = 0
        self._waiting: dict[int, asyncio.Future] = {}
        self.listener = None  # (method, params, session) -> None
        self.closed = asyncio.Event()
        self._going: asyncio.Queue = asyncio.Queue()  # what is sent goes in the order it was asked: a press before its release
        self._tasks = [asyncio.create_task(self._read(), name="fire-browser-cdp"),
                       asyncio.create_task(self._write(), name="fire-browser-cdp-out")]

    @classmethod
    async def open(cls, url: str) -> "Cdp":
        return cls(await websockets.connect(url, max_size=None, ping_interval=None, compression=None, proxy=None))

    async def _read(self) -> None:
        try:
            async for raw in self._socket:
                message = json.loads(raw)
                if (number := message.get("id")) is not None:
                    waiting = self._waiting.pop(number, None)
                    if waiting is not None and not waiting.done():
                        if error := message.get("error"):
                            waiting.set_exception(Refused(error.get("message") or "refused"))
                        else:
                            waiting.set_result(message.get("result") or {})
                elif self.listener is not None:
                    try:
                        self.listener(message["method"], message.get("params") or {}, message.get("sessionId"))
                    except Exception:  # noqa: BLE001 - one event never ends the connection
                        logger.exception("browser: %s", message.get("method"))
        except websockets.ConnectionClosed:
            pass
        finally:
            self.closed.set()
            for waiting in self._waiting.values():
                if not waiting.done():
                    waiting.set_exception(Refused("the browser is gone"))
            self._waiting.clear()

    def send(self, method: str, params: dict | None = None, session: str | None = None) -> asyncio.Future:
        """The call on its way, in the order it was made; its answer may be waited for or not."""
        self._next += 1
        number = self._next
        answer = asyncio.get_running_loop().create_future()
        answer.add_done_callback(lambda done: done.cancelled() or done.exception())  # one nobody waits for is no error
        if self.closed.is_set():
            answer.set_exception(Refused("the browser is gone"))
            return answer
        self._waiting[number] = answer
        message = {"id": number, "method": method, "params": params or {}}
        if session:
            message["sessionId"] = session
        self._going.put_nowait(json.dumps(message))
        return answer

    async def _write(self) -> None:
        with contextlib.suppress(websockets.ConnectionClosed):
            while True:
                await self._socket.send(await self._going.get())

    async def command(self, method: str, params: dict | None = None, session: str | None = None, *,
                   timeout: float = CALL_S) -> dict:
        try:
            return await asyncio.wait_for(self.send(method, params, session), timeout)
        except asyncio.TimeoutError as exc:
            raise Refused(f"{method} didn't answer") from exc

    async def close(self) -> None:
        with contextlib.suppress(Exception):
            await self._socket.close()
        for task in self._tasks:
            task.cancel()
