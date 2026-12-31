"""The Python host kit: an AHP 1.1.0 host that speaks the Saint Elmo contract.

A bridge builds on this and only maps its home app: it registers request handlers, decides what to do with client
actions, and emits actions as its app changes. The kit does the rest, the same way for every bridge:

- **Transports:** a unix socket (``ws+unix:``, 0600) or ``ws://127.0.0.1:<port>``, never another address. One JSON-RPC
  message per WebSocket text frame.
- **Safety:** ``Authorization: Bearer <token>`` on the upgrade, compared in constant time and never logged; any
  ``Origin`` header refused (no browsers); ``ping`` answered before ``initialize``.
- **The handshake:** AHP's version negotiation with the profile's baselines; the profile in the result's ``_meta``
  (left out in AHP-only mode); initial subscriptions.
- **State:** every channel's state is the reduction of the host's own actions through AHP's reducers, so a snapshot
  always equals what a client builds from the actions. ``serverSeq`` rises by one per action; a replay buffer serves
  ``reconnect``; past it, fresh snapshots.
- **The catalogue:** ``listSessions`` (newest first, AHP's ``limit`` and ``cursor``) and the ``root/session*`` notifications
  from one table of summaries. A bridge reads its app's old chats through ``chat_list.py``, so the table holds the newest ones
  and what the user went looking for, however many the app has.
"""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import time
from collections import deque
from dataclasses import dataclass, field
from http import HTTPStatus
from pathlib import Path
from typing import Any, Awaitable, Callable

from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.exceptions import ConnectionClosed

from saint_elmo_kit import chat_list, helper_chats, old_name
from saint_elmo_kit.extension import reduce_any
from saint_elmo_kit.negotiate import InvalidVersion, negotiate
from saint_elmo_kit.start_reason import start_reason

logger = logging.getLogger(__name__)

ROOT = "ahp-root://"
#: What Fire adds to AHP's ``subscribe`` (``_meta``) to read a chat for its row in the list: nobody opened it.
FOR_ROW = "saint-elmo/row"
#: A subscribe's error when the app hasn't answered yet, such as while it waits for the user: worth asking again, a refusal isn't.
NO_ANSWER = "No answer in time."
#: On a chat's "model" setting: its choices are this chat's own, not those of the app's new chats (another provider's).
OWN_MODELS = "x-saint-elmo/ownModels"
# AHP error codes (types/common/errors.ts)
PARSE_ERROR, INVALID_REQUEST, METHOD_NOT_FOUND, INVALID_PARAMS, INTERNAL_ERROR = -32700, -32600, -32601, -32602, -32603
SESSION_NOT_FOUND, SESSION_EXISTS, UNSUPPORTED_VERSION = -32001, -32003, -32005
NOT_FOUND, PERMISSION_DENIED, ALREADY_EXISTS, CONFLICT = -32008, -32009, -32010, -32011
MAX_FRAME = 16 * 1024 * 1024
#: A bridge with no client looks this often whether the engine that started it still runs.
ENGINE_CHECK_S = 3.0
#: And this soon again when another process was at the ownership records just then.
HELD_S = 0.05


class RpcError(Exception):
    def __init__(self, code: int, message: str, data: Any = None) -> None:
        super().__init__(message)
        self.code, self.message, self.data = code, message, data

    def as_json(self) -> dict:
        error: dict = {"code": self.code, "message": self.message}
        if self.data is not None:
            error["data"] = self.data
        return error


def extension_error(code: int, message: str, kind: str, text: str | None = None) -> RpcError:
    data = {"kind": kind}
    if text:
        data["text"] = text
    return RpcError(code, message, data)


@dataclass(eq=False)
class Conn:
    ws: ServerConnection
    outbox: asyncio.Queue = field(default_factory=asyncio.Queue)
    client_id: str | None = None
    initialized: bool = False
    protocol_version: str | None = None
    profile_requested: bool = False
    subscriptions: set = field(default_factory=set)
    meta: dict = field(default_factory=dict)  # a subscription's _meta (e.g. saint-elmo/pace), by channel
    old_names: bool = False  # an older Fire on the other end (old_name.py)

    def send(self, message: dict) -> None:
        message = old_name.to_old(message) if self.old_names else message
        self.outbox.put_nowait(json.dumps(message, ensure_ascii=False))


Handler = Callable[[Conn, dict], Awaitable[Any]]
DispatchHandler = Callable[[Conn, str, dict, int], Awaitable[None]]


class Host:
    def __init__(self, *, token: str, server_info: dict, profile: dict | None = None,
                 speaks: tuple[str, ...] = ("1.1.0",), baselines: tuple[str, ...] = ("1.0.0",),
                 replay_limit: int = 4096, environment: dict | None = None) -> None:
        self._token = token
        self.server_info = server_info
        self.profile = profile  # None: a plain AHP host (no saint-elmo/profile in the handshake)
        self.speaks = speaks
        self.baselines = baselines
        self.environment = environment or {"pathStyle": "posix"}
        self.server_seq = 0
        self.states: dict[str, dict] = {ROOT: {"agents": []}}
        self.sessions: dict[str, dict] = {}  # session URI -> SessionSummary
        self.replay: deque = deque(maxlen=replay_limit)
        self.conns: set[Conn] = set()
        self.requests: dict[str, Handler] = {}
        self.on_dispatch: DispatchHandler | None = None
        self.on_connected: Callable[[Conn], None] | None = None
        self.lists: chat_list.Lists | None = None  # the app's old chats, read a batch at a time
        self.snapshot_view: Callable[[Conn, str, dict, dict], dict] | None = None
        #: channel -> what reads it before it is shown (None: nothing to read), for an app that keeps a chat in a file
        self.reader: Callable[[str], Callable[[], Awaitable[None]] | None] | None = None
        self._server: Server | None = None
        self._socket_path: Path | None = None
        self._tasks: set[asyncio.Task] = set()
        self._alone_timer: asyncio.TimerHandle | None = None
        self._orphan_limit = 0.0
        self._engine_pid = 0  # the engine that started this bridge (0: its agent runs it)
        self._handed_over = False  # its engine left it running for the next one

    def __repr__(self) -> str:  # never show the token
        return f"Host(server_info={self.server_info!r}, conns={len(self.conns)})"

    # ── serving ──────────────────────────────────────────────────────────────

    async def serve_unix(self, path: Path) -> str:
        path = Path(path)
        if path.exists() or path.is_symlink():
            path.unlink()
        from websockets.asyncio.server import unix_serve
        self._server = await unix_serve(self._handle, path=str(path), process_request=self._admit,
                                        max_size=MAX_FRAME, ping_interval=20)
        os.chmod(path, 0o600)
        self._socket_path = path
        self._socket_inode = path.stat().st_ino
        self._watch_alone()
        return f"ws+unix:{path}"

    async def serve_tcp(self, port: int = 0) -> str:
        self._server = await serve(self._handle, "127.0.0.1", port, process_request=self._admit,
                                   max_size=MAX_FRAME, ping_interval=20)
        bound = next(iter(self._server.sockets)).getsockname()[1]
        self._watch_alone()
        return f"ws://127.0.0.1:{bound}"

    # ── a bridge left with no one ────────────────────────────────────────────

    def _watch_alone(self) -> None:
        """A bridge Fire started stops with Fire. Its environment names the engine that started it
        (``SAINT_ELMO_ENGINE_PID``) and its ownership record (``SAINT_ELMO_OWNER_FILE``, fire_engine/homes/handoff.py):
        with no client, it looks every ENGINE_CHECK_S whether that engine still runs, and stops at once when it doesn't,
        a turn running or not. Only a bridge the record says was left running for the next engine (a restart for an
        update) waits for it, up to ``SAINT_ELMO_ORPHAN_EXIT_S`` with no client and no turn. Either way it says so in
        the record before it stops (``stoppingAt``), so no engine takes it over any more; one that an engine took over
        first stays. A bridge its agent runs has none of these, and no such limit."""
        try:
            limit = float(os.environ.get("SAINT_ELMO_ORPHAN_EXIT_S") or 0)
        except ValueError:
            limit = 0
        try:
            engine = int(os.environ.get("SAINT_ELMO_ENGINE_PID") or 0)
        except ValueError:
            engine = 0
        self._orphan_limit = max(limit, 0.0)
        self._engine_pid = engine if engine > 1 else 0
        self._adjust_alone()

    def busy(self) -> bool:
        """A client is connected, or a chat is in a turn (its ``activeTurn``, which an approval waits inside)."""
        from saint_elmo_kit.ahp_reducers import truthy

        return bool(self.conns) or any(isinstance(state, dict) and truthy(state.get("activeTurn"))
                                       for state in self.states.values())

    def _adjust_alone(self) -> None:
        if self.conns:
            self._handed_over = False  # an engine is back: the next one that goes is looked at afresh
        if self._engine_pid and not self._handed_over:
            waits, limit, then = bool(self.conns), ENGINE_CHECK_S, self._look_for_engine
        elif self._orphan_limit:
            waits, limit, then = self.busy(), self._orphan_limit, self._alone
        else:
            return
        if waits:
            self._cancel_alone()
        elif self._alone_timer is None:
            self._alone_timer = asyncio.get_running_loop().call_later(limit, then)

    def _cancel_alone(self) -> None:
        if self._alone_timer is not None:
            self._alone_timer.cancel()
            self._alone_timer = None

    def _owner(self) -> dict:
        """This bridge's ownership record, as its engine wrote it, or {} (none yet, or another process's)."""
        from saint_elmo_kit import registry
        from saint_elmo_kit.kit_platform import own_leaders

        record = registry.read_json(Path(os.environ.get("SAINT_ELMO_OWNER_FILE") or os.devnull))
        return record if isinstance(record, dict) and record.get("pid") in own_leaders() else {}

    @staticmethod
    def _left_running(record: dict) -> bool:
        until = record.get("handoffUntil")  # its engine was killed on the way to a restart it had armed
        return bool(record.get("leftRunningAt")) \
            or isinstance(until, (int, float)) and time.time() <= until + 2 * ENGINE_CHECK_S

    def _say_stopping(self, *, waited: bool = False) -> bool | None:
        """Say in the ownership record that this bridge stops, unless an engine has it or it was left for the next one
        (``waited``: that one never came). False: it stays. None: the records are being written just now, ask again.

        The record is read again in here: its engine may have written it last between our look at it and its end, and
        the next engine may have taken this bridge over since."""
        from saint_elmo_kit import registry
        from saint_elmo_kit.kit_platform import pid_alive

        path = Path(os.environ.get("SAINT_ELMO_OWNER_FILE") or os.devnull)
        with registry.records_held(path.parent) as held:
            if not held:
                return None
            record = self._owner()
            if self._left_running(record):
                if not waited:
                    return False
            elif pid_alive(record.get("engine") or self._engine_pid):
                return False
            if record:
                try:
                    registry.write_private_json(path, {**record, "stoppingAt": registry.now_iso()})
                except OSError as exc:  # a full disk: it stops all the same, and an engine that has it hears it end
                    logger.warning("couldn't say in the ownership record that this bridge stops: %s", exc)
            return True

    def _look_for_engine(self) -> None:
        from saint_elmo_kit.kit_platform import pid_alive

        self._alone_timer = None
        if self.conns or not self._engine_pid:
            return
        record = self._owner()
        if record.get("leftRunningAt"):
            self._handed_over = True
        elif not pid_alive(record.get("engine") or self._engine_pid):
            if self._left_running(record):
                self._handed_over = True
            else:
                stops = self._say_stopping()
                if stops is None:
                    self._alone_timer = asyncio.get_running_loop().call_later(HELD_S, self._look_for_engine)
                    return
                if stops:
                    logger.info("Fire's engine is gone: stopping")
                    self._engine_pid = 0
                    self._stop_group(bool(record))
                    return
        self._adjust_alone()  # its engine is here (it connects again), or the next one is on its way

    def _stop_group(self, owned: bool) -> None:
        """Stop as Fire stops this bridge, with what it started."""
        from saint_elmo_kit.kit_platform import own_leaders, stop_own_group

        leader = own_leaders()[0]
        stop_own_group(leader if owned or leader == os.getpid() else None)

    def _alone(self) -> None:
        from saint_elmo_kit.kit_platform import ask_to_stop

        self._alone_timer = None
        if self._orphan_limit and not self.busy():
            stops = self._say_stopping(waited=True) if self._engine_pid else True
            if stops is None:
                self._alone_timer = asyncio.get_running_loop().call_later(HELD_S, self._alone)
                return
            if not stops:  # the next engine has just taken it over, and connects in a moment
                self._handed_over = False
                self._adjust_alone()
                return
            logger.info("no client for %.0f s and no turn running: stopping", self._orphan_limit)
            ask_to_stop()

    async def close(self) -> None:
        self._orphan_limit, self._engine_pid = 0.0, 0
        self._cancel_alone()
        for task in list(self._tasks):
            task.cancel()
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
        if self._socket_path is not None:
            # Only our own socket: another bridge may have bound this path since (a restart, a check's own bridge).
            try:
                if self._socket_path.stat().st_ino == getattr(self, "_socket_inode", None):
                    self._socket_path.unlink()
            except FileNotFoundError:
                pass

    def spawn(self, coro) -> asyncio.Task:
        """Run bridge work (an agent's turn) beside the connection loop; cancelled on close."""
        task = asyncio.get_running_loop().create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    async def _admit(self, connection: ServerConnection, request):
        if request.headers.get("Origin") is not None:
            logger.warning("refused a connection with an Origin header")
            return connection.respond(HTTPStatus.FORBIDDEN, "Browsers may not connect.\n")
        offered = (request.headers.get("Authorization") or "").encode("utf-8", "replace")
        if not hmac.compare_digest(offered, f"Bearer {self._token}".encode()):
            logger.warning("refused a connection without the right token")
            return connection.respond(HTTPStatus.UNAUTHORIZED, "A valid token is required.\n")
        return None

    async def _writer(self, conn: Conn) -> None:
        try:
            while True:
                await conn.ws.send(await conn.outbox.get())
        except (ConnectionClosed, asyncio.CancelledError):
            pass

    async def _handle(self, ws: ServerConnection) -> None:
        conn = Conn(ws)
        self.conns.add(conn)
        self._adjust_alone()
        writer = asyncio.get_running_loop().create_task(self._writer(conn))
        try:
            async for raw in ws:
                await self._receive(conn, raw)
        except ConnectionClosed:
            pass
        finally:
            self.conns.discard(conn)
            self._adjust_alone()
            await asyncio.sleep(0)
            writer.cancel()

    # ── messages ─────────────────────────────────────────────────────────────

    async def _receive(self, conn: Conn, raw) -> None:
        if isinstance(raw, bytes):
            conn.send({"jsonrpc": "2.0", "id": None, "error": {"code": INVALID_REQUEST, "message": "Text frames only."}})
            return
        try:
            message = json.loads(raw)
        except json.JSONDecodeError:
            conn.send({"jsonrpc": "2.0", "id": None, "error": {"code": PARSE_ERROR, "message": "Parse error"}})
            return
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0" or not isinstance(message.get("method"), str):
            if isinstance(message, dict) and "id" in message and ("result" in message or "error" in message):
                return  # a response to a server request: the kit sends none
            conn.send({"jsonrpc": "2.0", "id": message.get("id") if isinstance(message, dict) else None,
                       "error": {"code": INVALID_REQUEST, "message": "Invalid Request"}})
            return
        conn.old_names = conn.old_names or old_name.asks(message)
        message = old_name.to_new(message) if conn.old_names else message
        method = message["method"]
        params = message.get("params") if isinstance(message.get("params"), dict) else {}
        if "id" not in message:
            await self._notification(conn, method, params)
            return
        request_id = message["id"]
        if method in ("ping", "initialize", "reconnect", "subscribe", "listSessions") and not self._looks_further(method, params):
            await self._answer(conn, request_id, method, params)  # in order with the actions around them
            return
        task = self.spawn(self._answer(conn, request_id, method, params))
        task.set_name(f"ahp-{method}")

    def _looks_further(self, method: str, params: dict) -> bool:
        """The app has to be asked for this one: a chat that isn't in the catalogue, older chats, or a search. Nothing on the
        connection waits for that."""
        if method == "subscribe" and self._reader(params.get("channel")) is not None:
            return True
        if self.lists is None:
            return False
        if method == "subscribe":
            return params.get("channel") not in self.states or params["channel"] in self.lists.unread
        meta = params.get("_meta")
        return method == "listSessions" and isinstance(meta, dict) and any(ask in meta for ask in chat_list.ASKS)

    async def _answer(self, conn: Conn, request_id, method: str, params: dict) -> None:
        try:
            if not conn.initialized and method not in ("ping", "initialize", "reconnect"):
                raise RpcError(INVALID_REQUEST, "Send initialize first.")
            result = await self._dispatch_request(conn, method, params)
            conn.send({"jsonrpc": "2.0", "id": request_id, "result": {} if result is None else result})
            if method in ("initialize", "reconnect") and self.on_connected is not None:
                self.on_connected(conn)
        except RpcError as exc:
            conn.send({"jsonrpc": "2.0", "id": request_id, "error": exc.as_json()})
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - one bad request never takes the bridge down
            logger.exception("request %s failed", method)
            # a chat the app itself would not start (its error is a RuntimeError in every bridge): the user reads why
            why = start_reason(str(exc)) if method == "createSession" and isinstance(exc, RuntimeError) else ""
            conn.send({"jsonrpc": "2.0", "id": request_id, "error": {"code": INTERNAL_ERROR, "message": why or "Internal error"}})

    async def _dispatch_request(self, conn: Conn, method: str, params: dict):
        if method == "ping":
            return {}
        if self.lists is not None and self.lists.unread and (read := self.lists.unread.get(params.get("channel"))):
            await read()
        if method == "initialize":
            await self._read_first(params.get("initialSubscriptions"))
            return self._initialize(conn, params)
        if method == "reconnect":
            await self._read_first(params.get("subscriptions"))
            return self._reconnect(conn, params)
        if method == "subscribe":
            if self.lists is not None and isinstance(params.get("channel"), str) and params["channel"] not in self.states:
                await self.lists.reach(params["channel"])
            await self._read_first([params.get("channel")])
            return self._subscribe(conn, params)
        if method == "listSessions" and "listSessions" not in self.requests:
            if self._looks_further(method, params):
                return await self.lists.answer(params["_meta"])
            limit, cursor = params.get("limit"), params.get("cursor")
            return chat_list.page(self.sessions, limit if type(limit) is int and limit > 0 else None,
                                  cursor if isinstance(cursor, str) else None)
        handler = self.requests.get(method)
        if handler is None:
            if method.startswith("x-saint-elmo/") and self.profile is not None:
                raise extension_error(METHOD_NOT_FOUND, f"{method} is not offered", "saint-elmo/notOffered",
                                      (self.profile.get("notOffered") or {}).get(_capability_of(method)))
            raise RpcError(METHOD_NOT_FOUND, f"Method not found: {method}")
        return await handler(conn, params)

    def _reader(self, channel) -> Callable[[], Awaitable[None]] | None:
        return self.reader(channel) if self.reader is not None and isinstance(channel, str) else None

    async def _read_first(self, channels) -> None:
        for channel in channels if isinstance(channels, list) else []:
            if (read := self._reader(channel)) is not None:
                await read()

    async def _notification(self, conn: Conn, method: str, params: dict) -> None:
        if not conn.initialized:
            return
        if method == "unsubscribe":
            conn.subscriptions.discard(params.get("channel"))
            return
        if method == "dispatchAction":
            channel = params.get("channel")
            action = params.get("action")
            client_seq = params.get("clientSeq")
            if channel not in self.states or not isinstance(action, dict):
                return  # AHP: an action on a channel that doesn't exist is silently ignored
            if self.lists is not None and channel in self.lists.unread:
                await self.lists.unread[channel]()
            if self.on_dispatch is None:
                self.reject(conn, channel, action, client_seq, "This host takes no client actions.")
                return
            try:
                await self.on_dispatch(conn, channel, action, client_seq)
            except Exception:  # noqa: BLE001
                logger.exception("client action %s failed", action.get("type"))
                self.reject(conn, channel, action, client_seq, "The host could not apply this action.")

    # ── the handshake ───────────────────────────────────────────────────────

    def _initialize(self, conn: Conn, params: dict) -> dict:
        offered = params.get("protocolVersions")
        if not isinstance(offered, list) or not isinstance(params.get("clientId"), str):
            raise RpcError(INVALID_PARAMS, "initialize needs protocolVersions and clientId.")
        try:
            version = negotiate(offered, self.baselines)
        except InvalidVersion as exc:
            raise RpcError(INVALID_PARAMS, str(exc)) from None
        if version is None:
            raise RpcError(UNSUPPORTED_VERSION, "Unsupported protocol version", {"supportedVersions": list(self.speaks)})
        conn.client_id = params["clientId"]
        conn.protocol_version = version
        conn.initialized = True
        meta = params.get("_meta") if isinstance(params.get("_meta"), dict) else {}
        conn.profile_requested = isinstance(meta.get("saint-elmo/profile"), dict)
        snapshots = []
        for channel in params.get("initialSubscriptions") or []:
            if channel in self.states:
                conn.subscriptions.add(channel)
                snapshots.append(self._snapshot(conn, channel, {}))
        result: dict = {"protocolVersion": version, "serverSeq": self.server_seq, "serverInfo": self.server_info,
                        "environment": self.environment, "snapshots": snapshots}
        if self.profile is not None:
            result["_meta"] = {"saint-elmo/profile": self.profile}
        return result

    def _reconnect(self, conn: Conn, params: dict) -> dict:
        last = params.get("lastSeenServerSeq")
        wanted = params.get("subscriptions")
        if not isinstance(last, int) or not isinstance(wanted, list) or not isinstance(params.get("clientId"), str):
            raise RpcError(INVALID_PARAMS, "reconnect needs clientId, lastSeenServerSeq and subscriptions.")
        conn.client_id = params["clientId"]
        conn.initialized = True
        known = [c for c in wanted if c in self.states]
        missing = [c for c in wanted if c not in self.states]
        conn.subscriptions = set(known)
        oldest = self.replay[0]["serverSeq"] if self.replay else self.server_seq + 1
        if last >= self.server_seq or oldest <= last + 1:
            actions = [env for env in self.replay if env["serverSeq"] > last and env["channel"] in conn.subscriptions]
            return {"type": "replay", "actions": actions, "missing": missing}
        return {"type": "snapshot", "snapshots": [self._snapshot(conn, c, {}) for c in known], "missing": missing}

    def _subscribe(self, conn: Conn, params: dict) -> dict:
        channel = params.get("channel")
        if channel not in self.states:
            raise RpcError(NOT_FOUND, f"No such channel: {channel}")
        conn.subscriptions.add(channel)
        if isinstance(params.get("_meta"), dict):
            conn.meta[channel] = params["_meta"]
        return {"snapshot": self._snapshot(conn, channel, params)}

    def _snapshot(self, conn: Conn, channel: str, params: dict) -> dict:
        state = self.states[channel]
        if self.snapshot_view is not None:
            state = self.snapshot_view(conn, channel, state, params)
        return {"resource": channel, "state": state, "fromSeq": self.server_seq}

    # ── what a bridge calls ─────────────────────────────────────────────────

    def add_channel(self, channel: str, state: dict) -> None:
        self.states[channel] = state

    def put_state(self, channel: str, state: dict) -> None:
        """A state made elsewhere, for a channel nobody is subscribed to: there is no action to send."""
        changed = bool(self.states[channel].get("activeTurn")) != bool(state.get("activeTurn"))
        self.states[channel] = state
        if changed:
            self._adjust_alone()

    def remove_channel(self, channel: str) -> None:
        old = self.states.pop(channel, None)
        if old and old.get("activeTurn"):
            self._adjust_alone()
        for conn in self.conns:
            conn.subscriptions.discard(channel)

    def emit(self, channel: str, action: dict, *, origin: dict | None = None) -> dict:
        """One action: reduce it into the channel's state, give it the next serverSeq, keep it for replay, and send
        it to every subscriber."""
        previous = self.states[channel]
        self.states[channel] = reduce_any(channel, previous, action)
        if bool(previous.get("activeTurn")) != bool(self.states[channel].get("activeTurn")):
            self._adjust_alone()
        self.server_seq += 1
        envelope: dict = {"channel": channel, "action": action, "serverSeq": self.server_seq}
        if origin is not None:
            envelope["origin"] = origin
        self.replay.append(envelope)
        self._broadcast(channel, {"jsonrpc": "2.0", "method": "action", "params": envelope})
        return envelope

    def settings_are(self, channel: str, values: dict, schema: dict | None = None) -> None:
        """What a chat runs on now, by its app's own word: every open page is told, when it isn't what the chat shows. The
        one way for every connection to change a value it shows by itself (engine/tests/test_shows_what_runs.py)."""
        shown = self.states[channel].get("config") or {}
        if schema is not None and shown.get("schema") != schema:
            self.emit(channel, {"type": "chat/moved", "schema": schema})
        if values != shown.get("values"):
            self.emit(channel, {"type": "chat/configChanged", "config": values, "replace": True})

    def accept(self, conn: Conn, channel: str, action: dict, client_seq) -> dict:
        """A client action the bridge took: echoed with its origin, exactly once."""
        return self.emit(channel, action, origin={"clientId": conn.client_id, "clientSeq": client_seq})

    def reject(self, conn: Conn, channel: str, action: dict, client_seq, reason: str) -> None:
        """A client action the bridge refused: echoed with a rejectionReason, state unchanged."""
        self.server_seq += 1
        envelope = {"channel": channel, "action": action, "serverSeq": self.server_seq,
                    "origin": {"clientId": conn.client_id, "clientSeq": client_seq}, "rejectionReason": reason}
        self.replay.append(envelope)
        self._broadcast(channel, {"jsonrpc": "2.0", "method": "action", "params": envelope})

    def notify(self, method: str, params: dict) -> None:
        """A protocol notification (not stored, not replayed) to the subscribers of params.channel."""
        self._broadcast(params["channel"], {"jsonrpc": "2.0", "method": method, "params": params})

    def _broadcast(self, channel: str, message: dict) -> None:
        for conn in list(self.conns):
            if channel in conn.subscriptions:
                conn.send(message)

    # the catalogue

    def in_use(self, *channels: str) -> bool:
        """Somebody has one of these open, or a turn runs in it: it stays in the catalogue, however old it is."""
        return any(channel in conn.subscriptions for conn in self.conns for channel in channels) or any(
            (self.states.get(channel) or {}).get("activeTurn") for channel in channels)

    def add_session(self, summary: dict) -> None:
        if self.lists is not None and summary["resource"] in self.lists.helpers:
            summary = {**summary, "_meta": {**(summary.get("_meta") or {}), helper_chats.MARK: self.lists.helpers[summary["resource"]]}}
        self.sessions[summary["resource"]] = summary
        self.emit(ROOT, {"type": "root/activeSessionsChanged", "activeSessions": len(self.sessions)})
        self.notify("root/sessionAdded", {"channel": ROOT, "summary": summary})

    def update_session(self, resource: str, changes: dict) -> None:
        summary = self.sessions.get(resource)
        if summary is None:
            return
        merged = dict(summary)
        for key, value in changes.items():
            if key == "_meta" and isinstance(value, dict):
                merged["_meta"] = {**(summary.get("_meta") or {}), **value}
            else:
                merged[key] = value
        # A stopped turn and a successful turn can have the same AHP activity bits. Carry
        # the actual outcome beside status so a consumer of the root catalogue can tell.
        meta = merged.get("_meta") or {}
        chat = self.states.get(merged.get("defaultChat") or (self.states.get(resource) or {}).get("defaultChat")) or {}
        turns = chat.get("turns") or []
        if meta.get("saint-elmo/status") in ("done", "failed") and turns:
            turn = turns[-1]
            if isinstance(turn.get("id"), str) and turn.get("state") in ("complete", "error", "cancelled"):
                ending = {"id": turn["id"], "state": turn["state"]}
                if meta.get("saint-elmo/lastTurn") != ending:
                    changes = {**changes, "_meta": {**(changes.get("_meta") or {}), "saint-elmo/lastTurn": ending}}
                    merged["_meta"] = {**meta, "saint-elmo/lastTurn": ending}
        if merged == summary:
            return
        self.sessions[resource] = merged
        self.notify("root/sessionSummaryChanged", {"channel": ROOT, "session": resource, "changes": changes})

    def remove_session(self, resource: str) -> None:
        if self.lists is not None:
            self.lists.helpers.pop(resource, None)
        if self.sessions.pop(resource, None) is not None:
            self.emit(ROOT, {"type": "root/activeSessionsChanged", "activeSessions": len(self.sessions)})
            self.notify("root/sessionRemoved", {"channel": ROOT, "session": resource})


def _capability_of(method: str) -> str | None:
    table = {
        "x-saint-elmo/workspaces": "workspaces", "x-saint-elmo/where": "where", "x-saint-elmo/crew": "crew", "x-saint-elmo/outline": "outline",
        "x-saint-elmo/handoffContext": "handoff", "x-saint-elmo/closed": "closeReopen", "x-saint-elmo/close": "closeReopen",
        "x-saint-elmo/reopen": "closeReopen", "x-saint-elmo/reveal": "reveal", "x-saint-elmo/queueResume": "queuePause",
        "x-saint-elmo/findPaths": "search", "x-saint-elmo/search": "search", "x-saint-elmo/gitStatus": "git",
        "x-saint-elmo/gitDiff": "git", "x-saint-elmo/accountUsage": "accountUsage", "x-saint-elmo/continue": "continue",
    }
    if method.startswith("x-saint-elmo/attachmentUpload"):
        return "attachmentUpload"
    return table.get(method)
