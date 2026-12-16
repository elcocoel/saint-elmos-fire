"""Accept the Windows broker's shared listener outside the engine's completion port."""

import asyncio
import logging
import select
import socket


logger = logging.getLogger(__name__)


class SharedListener:
    """Uvicorn's server handle for the inherited socket. Connected sockets use ordinary loop transports."""

    def __init__(self, loop, listener, protocol_factory, ssl):
        self.loop = loop
        self.listener = listener
        self.protocol_factory = protocol_factory
        self.ssl = ssl
        self.sockets = (listener,)
        self.wake, self.stop = socket.socketpair()
        self.closed = False
        self.task = loop.create_task(self._serve())

    def _accept(self):
        while True:
            readable, _, _ = select.select([self.listener, self.wake], [], [])
            if self.wake in readable:
                return None
            try:
                client, _ = self.listener.accept()
            except BlockingIOError:
                continue
            return client

    async def _serve(self):
        try:
            while not self.closed:
                try:
                    client = await asyncio.to_thread(self._accept)
                except OSError:
                    if not self.closed:
                        logger.exception("The shell's listener stopped accepting connections")
                    break
                if client is None:
                    break
                if self.closed:
                    client.close()
                    break
                try:
                    await self.loop.connect_accepted_socket(self.protocol_factory, client, ssl=self.ssl)
                except OSError:
                    client.close()
                except asyncio.CancelledError:
                    client.close()
                    raise
        finally:
            self.close()
            self.wake.close()
            self.listener.close()

    def close(self):
        self.closed = True
        self.stop.close()

    async def wait_closed(self):
        await self.task


def serve_shared(server, sockets, base_loop):
    """Keep normal async transports, including child processes. Only the broker's listener is polled with select."""
    inherited = sockets[0]

    class Loop(base_loop):
        async def create_server(self, protocol_factory, *args, sock=None, **options):
            if sock is not inherited:
                return await super().create_server(protocol_factory, *args, sock=sock, **options)
            sock.setblocking(False)
            sock.listen(options.get("backlog", 100))
            return SharedListener(self, sock, protocol_factory, options.get("ssl"))

    with asyncio.Runner(loop_factory=Loop) as runner:
        runner.run(server.serve(sockets=sockets))
