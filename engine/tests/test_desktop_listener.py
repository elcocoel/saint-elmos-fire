import asyncio
import socket
import threading
from http.client import HTTPConnection

import uvicorn

from fire_engine.desktop_listener import serve_shared


class InheritedListenerLoop(asyncio.SelectorEventLoop):
    """Stand-in for an event loop that cannot register the inherited Winsock listener twice."""

    async def create_server(self, protocol_factory, *args, sock=None, **kwargs):
        if sock is not None and sock.getsockname() == self.inherited:
            raise OSError(87, "The parameter is incorrect")
        return await super().create_server(protocol_factory, *args, sock=sock, **kwargs)


async def app(scope, receive, send):
    if scope["type"] == "lifespan":
        assert (await receive())["type"] == "lifespan.startup"
        await send({"type": "lifespan.startup.complete"})
        assert (await receive())["type"] == "lifespan.shutdown"
        await send({"type": "lifespan.shutdown.complete"})
    elif scope["type"] == "http":
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ready"})


def request(address):
    connection = HTTPConnection(*address, timeout=3)
    try:
        connection.request("GET", "/")
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def listener():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen()
    return sock


def test_a_reserved_listener_and_an_extra_door_serve_two_engine_generations():
    with listener() as reserved:
        address = reserved.getsockname()

        class Loop(InheritedListenerLoop):
            inherited = address

        for _ in range(2):
            with reserved.dup() as handoff, listener() as extra:
                server = uvicorn.Server(uvicorn.Config(app, lifespan="on", timeout_graceful_shutdown=1))
                failures = []

                def serve():
                    try:
                        serve_shared(server, [handoff, extra], Loop)
                    except Exception as error:
                        failures.append(error)

                thread = threading.Thread(target=serve, daemon=True)
                thread.start()
                try:
                    assert request(address) == (200, b"ready")
                    assert request(extra.getsockname()) == (200, b"ready")
                    assert not failures
                finally:
                    server.should_exit = True
                    thread.join(3)
                    assert not thread.is_alive()
        assert reserved.getsockname() == address
