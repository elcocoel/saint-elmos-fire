"""Pi's native JSONL RPC, with one stdout reader and independent request correlation."""
import asyncio
from contextlib import asynccontextmanager, suppress
import json

from fire_engine.acp_client import AcpError
from fire_engine.cli_launch import launch


class PiRpc:
    def __init__(self, process):
        self.process = process
        self.pending = {}
        self.sequence = 0
        self.takes_images = False  # does the model this runtime is on read images?
        self.events = asyncio.Queue()
        self.reader = asyncio.create_task(self.read())

    @classmethod
    @asynccontextmanager
    async def open(cls, program, folder, *flags, env=None):
        argv, env = launch([program, "--mode", "rpc", "--offline", *flags], env, app="pi")
        process = await asyncio.create_subprocess_exec(
            *argv, cwd=folder, env=env, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, limit=16 * 1024 * 1024)
        rpc = cls(process)
        try:
            yield rpc
        finally:
            await rpc.close()

    async def read(self):
        try:
            while line := await self.process.stdout.readline():
                try:
                    frame = json.loads(line)
                except (ValueError, UnicodeError):
                    continue
                if not isinstance(frame, dict):
                    continue
                if frame.get("type") == "response":
                    future = self.pending.get(frame.get("id"))
                    if future is not None and not future.done():
                        future.set_result(frame)
                else:
                    self.events.put_nowait(frame)
        finally:
            for future in self.pending.values():
                if not future.done():
                    future.set_exception(AcpError("Pi closed before responding."))
            self.events.put_nowait(None)

    async def send(self, frame):
        self.process.stdin.write((json.dumps(frame) + "\n").encode())
        await self.process.stdin.drain()

    async def call(self, command, *, timeout=30, **data):
        self.sequence += 1
        ident = str(self.sequence)
        future = asyncio.get_running_loop().create_future()
        self.pending[ident] = future
        try:
            await self.send({"type": command, "id": ident, **data})
            reply = await asyncio.wait_for(future, timeout)
            if reply.get("command") != command or not reply.get("success"):
                raise AcpError(str(reply.get("error") or f"Pi did not confirm {command}.")[:1000])
            return reply.get("data")
        finally:
            self.pending.pop(ident, None)

    async def close(self):
        self.process.stdin.close()
        if self.process.returncode is None:
            try:
                await asyncio.wait_for(self.process.wait(), 2)
            except TimeoutError:
                with suppress(ProcessLookupError):
                    self.process.kill()
                await self.process.wait()
        await asyncio.gather(self.reader, return_exceptions=True)
