"""Loopback WebSocket carrier for the TLS listener owned by the phone door."""
import asyncio
import contextlib
import time
from collections import deque
from http import HTTPStatus

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed


async def start_relay(host, port, listen_port):
    active = set()
    arrivals = deque()

    def admit(connection, request):
        now = time.monotonic()
        while arrivals and arrivals[0] <= now - 60:
            arrivals.popleft()
        if request.path != "/v1" or request.headers.get_all("Origin"):
            return connection.respond(HTTPStatus.NOT_FOUND, "Unknown route")
        if len(active) >= 64 or len(arrivals) >= 240:
            return connection.respond(HTTPStatus.TOO_MANY_REQUESTS, "Busy")
        arrivals.append(now)

    async def bridge(ws):
        if len(active) >= 64:
            await ws.close(code=1013)
            return
        active.add(ws)
        writer = None
        tasks = []
        try:
            reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), 3)

            async def to_door():
                async for frame in ws:
                    if not isinstance(frame, bytes):
                        await ws.close(code=1003)
                        return
                    writer.write(frame)
                    await writer.drain()

            async def to_phone():
                while data := await reader.read(65536):
                    await ws.send(data)

            tasks = [asyncio.create_task(f()) for f in (to_door, to_phone)]
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        except (ConnectionClosed, OSError, TimeoutError):
            pass
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if writer is not None:
                writer.close()
                with contextlib.suppress(OSError):
                    await writer.wait_closed()
            active.discard(ws)

    return await serve(bridge, "127.0.0.1", listen_port, process_request=admit,
                       compression=None, max_size=65536, max_queue=4, server_header=None)
