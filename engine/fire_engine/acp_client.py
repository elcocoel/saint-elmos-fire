"""ACP v1 over newline-delimited stdio."""
from __future__ import annotations

import asyncio
import contextlib
import json
from pathlib import Path

from fire_engine import acp_agents
from fire_engine.acp_dialect import QUESTIONS, dialect_of, error_words, own_methods
from fire_engine.cli_launch import launch
from fire_engine.fire_folder import fire_folder
from saint_elmo_kit import registry

#: Every agent in the table (engine/connections/acp/agents.json): id -> display name.
AGENTS = acp_agents.names()


class AcpError(RuntimeError):
    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code


class AcpClosed(AcpError):
    """The app's process ended with this request unanswered."""


class AcpClient:
    def __init__(self):
        self.process = None
        self.reader = None
        self.stderr_reader = None
        self.stderr_tail = b""
        self.requests = set()
        self.pending = {}
        self.sequence = 0
        self.on_update = lambda params: None
        self.on_permission = None
        #: Asked of the user: (method, params) -> the app's reply, for the methods in ``acp_dialect.QUESTIONS``.
        self.on_question = None
        self.asking = {}
        self.capabilities = {}
        #: The app takes words into its running turn (``_session/steering``), as it says when it connects.
        self.steers = False
        #: What the app does by a method of its own (``acp_dialect.own_methods``): Fire's name for it -> the method.
        self.own = {}
        #: The app's version, as it says when it connects.
        self.version = ""
        #: The app's row (``acp_dialect``): where its errors say what is wrong.
        self.dialect = {}

    async def start(self, program, env=None, agent=None, args=None, folder=None):
        """Start the vendor's ACP process. ``agent`` is its row in the table, which says how ACP starts for it;
        ``args`` replaces the row's launch arguments (one of the app's own groups: ``hermes -p <profile> acp``);
        ``folder`` is where it starts, when that means something to the app (a folder the user trusts)."""
        self.dialect = dialect_of(agent)
        argv, child_env = launch([program, *(acp_agents.launch_args(agent) if args is None else args)], env, app=agent)
        self.process = await asyncio.create_subprocess_exec(
            *argv, env=child_env, cwd=folder or fire_folder(),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            limit=8 * 1024 * 1024)
        self.stderr_reader = asyncio.create_task(self._read_stderr())
        self.reader = asyncio.create_task(self._read())
        info = await self.call("initialize", {
            "protocolVersion": 1, "clientInfo": {"name": "fire", "version": "0.1.0"},
            "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False},
                                   "terminal": False, "auth": {"terminal": True}, "elicitation": {"form": {}}},
        })
        if info.get("protocolVersion") != 1:
            raise AcpError("Unsupported ACP version.")
        self.capabilities = info.get("agentCapabilities") or {}
        steering = (info.get("_meta") or {}).get("steering")
        self.steers = isinstance(steering, dict) and steering.get("supported") is True
        self.version = str((info.get("agentInfo") or {}).get("version") or "")
        return info

    async def learn_own(self, kept):
        """What the app does by methods of its own. Asking leaves errors in the app's log, which the user (or the app's own
        check of itself) reads as a fault: each version is asked once, and ``kept`` is the file with what it said."""
        if not (methods := self.dialect.get("methods")):
            return
        known = registry.read_json(kept) or {}
        if self.version and known.get("version") == self.version and known.get("asked") == methods and isinstance(known.get("own"), dict):
            self.own = known["own"]
            return
        self.own, sure = await own_methods(self, self.dialect)
        with contextlib.suppress(OSError):
            registry.write_private_json(kept, {"version": self.version, "asked": methods, "own": self.own if sure else None})

    async def _read_stderr(self):
        while chunk := await self.process.stderr.read(4096):
            self.stderr_tail = (self.stderr_tail + chunk)[-8192:]

    async def startup_error(self):
        if self.stderr_reader is not None:
            try:
                await asyncio.wait_for(asyncio.shield(self.stderr_reader), 0.25)
            except TimeoutError:
                pass
        return self.stderr_tail.decode(errors="replace")

    async def send(self, **message):
        self.process.stdin.write((json.dumps({"jsonrpc": "2.0", **message}) + "\n").encode())
        await self.process.stdin.drain()

    async def call(self, method, params, *, timeout=12):
        self.sequence += 1
        request = self.sequence
        future = asyncio.get_running_loop().create_future()
        self.pending[request] = future
        try:
            await self.send(id=request, method=method, params=params)
            return await asyncio.wait_for(future, timeout)
        finally:
            self.pending.pop(request, None)

    async def _read(self):
        try:
            while line := await self.process.stdout.readline():
                try:
                    message = json.loads(line)
                except (ValueError, UnicodeError):
                    continue  # Some wrappers print banners before starting ACP.
                if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
                    continue
                request = message.get("id")
                if "method" in message:
                    if "id" in message:
                        task = asyncio.create_task(self._answer(request, message))
                        self.requests.add(task)
                        task.add_done_callback(self.requests.discard)
                        if message["method"] in QUESTIONS:
                            self.asking[str(request)] = task
                            task.add_done_callback(lambda _, request=str(request): self.asking.pop(request, None))
                    elif message["method"] == "session/update":
                        self.on_update(message.get("params") or {})
                    elif message["method"] == "$/cancel_request":  # the app takes its question back
                        if task := self.asking.get(str((message.get("params") or {}).get("requestId"))):
                            task.cancel()
                elif request in self.pending and not self.pending[request].done():
                    future = self.pending[request]
                    if error := message.get("error"):
                        future.set_exception(AcpError(error_words(error, self.dialect), error.get("code")))
                    else:
                        future.set_result(message.get("result") or {})
                    await asyncio.sleep(0)  # who asked goes on first: the app's next words come after its answer
        finally:
            for future in self.pending.values():
                if not future.done():
                    future.set_exception(AcpClosed("The app stopped before it answered."))

    async def _answer(self, request, message):
        method = message["method"]
        try:
            if method == "session/request_permission":
                result = await self.on_permission(message["params"]) if self.on_permission else {"outcome": {"outcome": "cancelled"}}
                await self.send(id=request, result=result)
            elif method in QUESTIONS and self.on_question:
                result = await self.on_question(method, message.get("params") or {})
                if result is None:
                    await self.send(id=request, error={"code": -32602, "message": "Fire can't show this question."})
                else:
                    await self.send(id=request, result=result)
            else:
                # No file or terminal capabilities were advertised. The vendor runs its own tools.
                await self.send(id=request, error={"code": -32601, "message": "Method not offered by Fire."})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except asyncio.CancelledError:  # the app took its question back, or it is closing
            with contextlib.suppress(OSError, RuntimeError):
                await self.send(id=request, error={"code": -32800, "message": "The question was withdrawn."})
            raise

    async def close(self):
        if self.process is None:
            return
        if self.process.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                self.process.terminate()
            try:
                await asyncio.wait_for(self.process.wait(), 3)
            except TimeoutError:
                with contextlib.suppress(ProcessLookupError):
                    self.process.kill()
                await self.process.wait()
        tasks = [self.reader, self.stderr_reader, *self.requests]
        tasks = [task for task in tasks if task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
