"""ACP v1 over newline-delimited stdio."""
from __future__ import annotations

import asyncio
import contextlib
import json
import time
from pathlib import Path

from fire_engine import acp_agents
from fire_engine.acp_dialect import dialect_of, error_words, own_methods, question_reader
from fire_engine.cli_launch import launch
from fire_engine.fire_folder import fire_folder
from saint_elmo_kit import registry

#: Every agent in the table (engine/connections/acp/agents.json): id -> display name.
AGENTS = acp_agents.names()

#: A turn takes as long as it takes. An app that said nothing for this long in one, while nothing of it waits for the user,
#: is asked whether it is still there ...
QUIET_S = 900.0
#: ... and has this long to answer, or to say anything at all.
THERE_S = 60.0
#: An app whose process ended says its last words within this. A program it started can hold its output open for longer, and
#: asyncio's own ``wait`` waits for that too: a running turn looks this often.
LAST_WORDS_S = 5.0
#: A stopped turn the app doesn't end within this is over all the same (Claude Code's: 10 to hear it, 20 to end).
STOP_S = 30.0


class AcpError(RuntimeError):
    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code


class AcpClosed(AcpError):
    """The app's process ended with this request unanswered."""


class AcpSilent(AcpError):
    """The app's process runs, and it answers nothing any more."""


class AcpClient:
    def __init__(self):
        self.process = None
        self.reader = None
        self.stderr_reader = None
        self.stderr_tail = b""
        self.requests = set()
        self.pending = {}
        #: The turns that run, by the app's own session id: a session can have two, its turn and words added by a command.
        self.turns = {}
        #: When the app last gave a sign of life, or the user last answered it.
        self.heard = time.monotonic()
        self.sequence = 0
        self.on_update = lambda params: None
        self.on_permission = None
        #: What the app says by a notification of its own: (method, params).
        self.on_notice = lambda method, params: None
        #: Asked of the user: (method, params) -> the app's reply, for the methods ``acp_dialect.question_reader`` reads.
        self.on_question = None
        #: A plan it waits with (``planApproval`` in its row): params -> the app's reply.
        self.on_plan = None
        self.asking = {}
        self.capabilities = {}
        #: The app takes words into its running turn (``_session/steering``), as it says when it connects.
        self.steers = False
        #: What the app does by a method of its own (``acp_dialect.own_methods``): Fire's name for it -> the method.
        self.own = {}
        #: The app's version, as it says when it connects.
        self.version = ""
        #: The app's row as it holds for this program (``acp_agents.row``), and its dialect.
        self.program = None
        self.row = {}
        self.dialect = {}

    async def start(self, program, env=None, agent=None, args=None, folder=None, wait=12):
        """Start the vendor's ACP process. ``agent`` is its row in the table, which says how ACP starts for it;
        ``args`` replaces the row's launch arguments (one of the app's own groups: ``hermes -p <profile> acp``);
        ``folder`` is where it starts, when that means something to the app (a folder the user trusts);
        ``wait``: the seconds it has for its first answer."""
        self.program = program
        self.row = await asyncio.to_thread(acp_agents.row, agent, program) if agent in AGENTS else {}
        self.dialect = dialect_of(agent, program)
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
                                   "terminal": False, "auth": {"terminal": True}, "elicitation": {"form": {}, "url": {}},
                                   # an app that hands its tools' pages over only to a client that says it draws them
                                   **({"_meta": told} if (told := (self.dialect.get("pages") or {}).get("told")) else {})},
        }, timeout=wait)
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
            self.heard = time.monotonic()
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
        if message.get("method") == "session/cancel":
            for turn in self.turns.get(message["params"]["sessionId"], ()):
                asyncio.get_running_loop().call_later(STOP_S, self._stopped, turn)
        await self.process.stdin.drain()

    @staticmethod
    def _stopped(turn):
        if not turn.done():
            turn.set_result({"stopReason": "cancelled"})

    async def _turn(self, params):
        """The app's answer to a prompt, once it ends the turn. No limit, as in every other app's chats: the user may take
        their time over a request of the app's, and the work may take long. What ends it besides: the app's process ended
        (AcpClosed), it stands still (AcpSilent), or it didn't hear the user's stop."""
        with self._asked() as (request, future):
            running = self.turns.setdefault(params["sessionId"], [])
            running.append(future)
            watch = None
            try:
                await self.send(id=request, method="session/prompt", params=params)
                self.heard = time.monotonic()
                watch = asyncio.create_task(self._watch(future))
                return await future
            finally:
                if watch is not None:
                    watch.cancel()
                running.remove(future)
                if not running:
                    self.turns.pop(params["sessionId"], None)

    async def _watch(self, turn):
        """Beside a running turn: is the app still there?"""
        while not turn.done():
            await asyncio.sleep(min(LAST_WORDS_S, QUIET_S))
            silent = time.monotonic() - self.heard
            if self.process.returncode is not None:
                if silent >= LAST_WORDS_S and not await self._there(LAST_WORDS_S, sure=False):  # a starter's end isn't the app's
                    self.reader.cancel()  # every request of Fire's ends with it, and the bridge starts the app again
            elif self.requests:
                self.heard = time.monotonic()  # it waits for the user, and may read nothing meanwhile
            elif silent >= QUIET_S and not await self._there(THERE_S) and self.process.returncode is None and not turn.done():
                turn.set_exception(AcpSilent("The app stopped answering."))

    async def _there(self, wait, sure=True):
        """Does the app still answer? It is asked for its list of chats, which changes nothing and which Fire reads anyway. An app
        without one has nothing Fire can ask without leaving an error in its log: ``sure``, what is taken for the answer then."""
        if "list" not in (self.capabilities.get("sessionCapabilities") or {}):
            self.heard = time.monotonic() if sure else self.heard
            return sure
        asked = time.monotonic()
        try:
            await asyncio.wait_for(self.call("session/list", {}, timeout=wait), wait)  # also when it no longer reads
        except (AcpClosed, OSError, TimeoutError):
            return self.heard > asked
        except AcpError:
            pass  # a refusal is an answer
        return True

    @contextlib.contextmanager
    def _asked(self):
        """A request of Fire's: its number, and the future its answer comes in."""
        self.sequence += 1
        request = self.sequence
        self.pending[request] = future = asyncio.get_running_loop().create_future()
        try:
            yield request, future
        finally:
            self.pending.pop(request, None)

    async def call(self, method, params, *, timeout=12):
        """The app's answer. ``timeout``: the seconds it has for it; a turn has no such limit (``_turn``)."""
        if method == "session/prompt":
            return await self._turn(params)
        with self._asked() as (request, future):
            await self.send(id=request, method=method, params=params)
            return await asyncio.wait_for(future, timeout)

    async def _read(self):
        try:
            while line := await self.process.stdout.readline():
                self.heard = time.monotonic()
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
                        if question_reader(message["method"], self.dialect):
                            self.asking[str(request)] = task
                            task.add_done_callback(lambda _, request=str(request): self.asking.pop(request, None))
                    elif message["method"] == "session/update":
                        self.on_update(message.get("params") or {})
                    elif message["method"] == "$/cancel_request":  # the app takes its question back
                        if task := self.asking.get(str((message.get("params") or {}).get("requestId"))):
                            task.cancel()
                    else:
                        self.on_notice(message["method"], message.get("params") or {})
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
            elif self.on_plan and method == (self.dialect.get("planApproval") or {}).get("method"):
                await self.send(id=request, result=await self.on_plan(message.get("params") or {}))
            elif self.on_question and question_reader(method, self.dialect):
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
        finally:
            self.heard = time.monotonic()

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
