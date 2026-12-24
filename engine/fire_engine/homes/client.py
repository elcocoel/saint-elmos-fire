"""The engine's contract client (Fire contract): one AHP connection to one home's bridge.

It connects the way the contract says: a unix socket (``ws+unix:``) or
``ws://127.0.0.1``, ``Authorization: Bearer <token>`` on the upgrade, no ``Origin``. It asks for the saint-elmo/1.0
profile at ``initialize``, keeps a mirror of every subscribed channel by reducing the bridge's actions through AHP's
own reducers (``saint_elmo_kit.ahp_reducers``), checks that ``serverSeq`` only rises, and resumes with ``reconnect``.

Writes are AHP client actions, each with this client's id and the next ``clientSeq``: one send per request, never
retried (today's rule).
"""

from __future__ import annotations

import asyncio
import itertools
import json
import logging
import time
import uuid
from contextvars import ContextVar
from typing import Any, Callable

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

from fire_engine import preview_mode
from saint_elmo_kit import old_name
from saint_elmo_kit.extension import reduce_any

logger = logging.getLogger(__name__)

ROOT = "ahp-root://"
PROFILE = "saint-elmo/1.0"
OFFERED_VERSIONS = ("1.1.0", "1.0.0")
agent_request = ContextVar("home_agent_request", default=False)
READ_METHODS = frozenset({"initialize", "reconnect", "subscribe", "listSessions", "fetchTurns", "resourceRead",
                          "x-saint-elmo/world", "x-saint-elmo/sessionTree", "x-saint-elmo/where"})


class HomeWriteRefused(Exception):
    pass


class HomeRpcError(Exception):
    def __init__(self, method: str, error: dict) -> None:
        super().__init__(f"{method}: {error.get('message')}")
        self.method = method
        self.code = error.get("code")
        self.message = error.get("message")
        self.data = error.get("data")


class HomeClient:
    def __init__(self, url: str, token: str, *, client_id: str | None = None, ask_profile: bool = True,
                 extra_headers: dict | None = None, timeout_s: float = 10.0) -> None:
        if not (url.startswith("ws+unix:/") or url.startswith("ws://127.0.0.1:")):
            raise ValueError("a home is reached only over a unix socket or 127.0.0.1")
        self.url = url
        self._token = token
        self.client_id = client_id or f"fire-{uuid.uuid4().hex[:12]}"
        self.ask_profile = ask_profile
        self.extra_headers = extra_headers or {}
        self.timeout_s = timeout_s
        self.ws: ClientConnection | None = None
        self.initialized: dict | None = None
        self.profile: dict | None = None
        self.old_names = False  # a bridge from before the contract's new name, on this connection (old_name.py)
        self.states: dict[str, dict] = {}
        self.from_seq: dict[str, int] = {}
        self.last_seen = 0
        self.sent_at: float | None = None  # when this client last sent an action (time.monotonic)
        self.seq_errors: list[str] = []
        self.envelopes: list[dict] = []  # every action envelope received, in order
        self.notifications: list[dict] = []  # every other server notification
        self._ids = itertools.count(1)
        self._client_seq = itertools.count(1)
        self._pending: dict[int, tuple[str, asyncio.Future]] = {}
        self._changed = asyncio.Condition()
        self._reader: asyncio.Task | None = None
        self.listeners: list[Callable[[dict], None]] = []

    def __repr__(self) -> str:  # never show the token
        return f"HomeClient(url={self.url!r}, client_id={self.client_id!r})"

    # ── the connection ───────────────────────────────────────────────────────

    async def _open(self) -> None:
        headers = {"Authorization": f"Bearer {self._token}", **self.extra_headers}
        if self.url.startswith("ws+unix:"):
            from websockets.asyncio.client import unix_connect
            self.ws = await unix_connect(self.url[len("ws+unix:"):], uri="ws://localhost/",
                                         additional_headers=headers, max_size=16 * 1024 * 1024, open_timeout=self.timeout_s)
        else:
            # Always direct: a system or HTTP(S)_PROXY proxy can't reach this machine's 127.0.0.1, and Windows'
            # "<local>" bypass doesn't cover it.
            self.ws = await connect(self.url, additional_headers=headers, max_size=16 * 1024 * 1024,
                                    open_timeout=self.timeout_s, proxy=None)
        self._reader = asyncio.get_running_loop().create_task(self._read())

    async def connect(self, *, subscriptions: tuple[str, ...] = (ROOT,), versions: tuple[str, ...] = OFFERED_VERSIONS,
                      locale: str | None = None) -> dict:
        await self._open()
        params: dict = {"channel": ROOT, "protocolVersions": list(versions), "clientId": self.client_id,
                        "clientInfo": {"name": "fire", "version": "0.1.0"}, "initialSubscriptions": list(subscriptions)}
        if locale:
            params["locale"] = locale
        if self.ask_profile:
            asked = {"profile": PROFILE, "accepts": [PROFILE], "client": "engine"}
            params["_meta"] = {"saint-elmo/profile": asked, **old_name.offer(asked)}
        result = await self.request("initialize", params)
        self.initialized = result
        meta = result.get("_meta") if isinstance(result.get("_meta"), dict) else {}
        profile = meta.get("saint-elmo/profile")
        self.profile = profile if isinstance(profile, dict) and profile.get("profile") == PROFILE else None
        self.last_seen = max(self.last_seen, int(result.get("serverSeq") or 0))
        for snap in result.get("snapshots") or []:
            self._apply_snapshot(snap)
        return result

    async def reconnect(self) -> dict:
        """After a drop: a new socket, then ``reconnect`` with what was last seen."""
        await self._drop()
        await self._open()
        result = await self.request("reconnect", {"channel": ROOT, "clientId": self.client_id,
                                                  "lastSeenServerSeq": self.last_seen,
                                                  "subscriptions": sorted(self.states)})
        if result.get("type") == "replay":
            for envelope in result.get("actions") or []:
                self._apply_envelope(envelope)
        else:
            for snap in result.get("snapshots") or []:
                self._apply_snapshot(snap)
        for channel in result.get("missing") or []:
            self.states.pop(channel, None)
        return result

    async def _drop(self) -> None:
        if self._reader is not None:
            self._reader.cancel()
            self._reader = None
        if self.ws is not None:
            await self.ws.close()
            self.ws = None
        for _method, future in self._pending.values():
            if not future.done():
                future.set_exception(ConnectionError("the connection to the home dropped"))
        self._pending.clear()

    async def close(self) -> None:
        await self._drop()

    async def _read(self) -> None:
        try:
            async for raw in self.ws:
                message = json.loads(raw)
                self.old_names = self.old_names or old_name.answers(message)
                message = old_name.to_new(message) if self.old_names else message
                if "id" in message and "method" not in message:
                    pending = self._pending.pop(message["id"], None)
                    if pending is not None and not pending[1].done():
                        pending[1].set_result(message)
                elif message.get("method") == "action":
                    self._apply_envelope(message.get("params") or {})
                else:
                    self.notifications.append(message)
                    for listener in list(self.listeners):
                        listener(message)
                async with self._changed:
                    self._changed.notify_all()
        except (ConnectionClosed, asyncio.CancelledError):
            pass

    # ── requests and actions ─────────────────────────────────────────────────

    def _require_user_write(self):
        if agent_request.get() and (self.profile or {}).get("userWritesOnly") is True:
            raise HomeWriteRefused("This home accepts writes from the user's own Fire session only.")

    async def request(self, method: str, params: dict | None = None, *, timeout_s: float | None = None) -> Any:
        if preview_mode.on() and not preview_mode.bridge_request_allowed(method, params):
            preview_mode.refuse_bridge(method)
            raise HomeWriteRefused(preview_mode.MESSAGE)
        if method not in READ_METHODS:
            self._require_user_write()
        if self.ws is None:
            raise ConnectionError("not connected")
        request_id = next(self._ids)
        future = asyncio.get_running_loop().create_future()
        self._pending[request_id] = (method, future)
        await self._send({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}})
        message = await asyncio.wait_for(future, timeout_s or self.timeout_s)
        if "error" in message:
            raise HomeRpcError(method, message["error"])
        return message.get("result")

    async def subscribe(self, channel: str, **params) -> dict:
        result = await self.request("subscribe", {"channel": channel, **params})
        snapshot = (result or {}).get("snapshot")
        if snapshot:
            self._apply_snapshot(snapshot)
        return self.states.get(channel, {})

    async def unsubscribe(self, channel: str) -> None:
        await self._notify("unsubscribe", {"channel": channel})
        self.states.pop(channel, None)

    async def dispatch(self, channel: str, action: dict) -> int:
        """One client action. Returns its clientSeq; the bridge's echo (or rejection) carries it back."""
        if preview_mode.on():
            preview_mode.refuse_bridge(f"action {action.get('type') if isinstance(action, dict) else action}")
            raise HomeWriteRefused(preview_mode.MESSAGE)
        self._require_user_write()
        client_seq = next(self._client_seq)
        self.sent_at = time.monotonic()
        await self._notify("dispatchAction", {"channel": channel, "clientSeq": client_seq, "action": action})
        return client_seq

    async def _notify(self, method: str, params: dict) -> None:
        if self.ws is None:
            raise ConnectionError("not connected")
        await self._send({"jsonrpc": "2.0", "method": method, "params": params})

    async def _send(self, message: dict) -> None:
        await self.ws.send(json.dumps(old_name.to_old(message) if self.old_names else message))

    async def wait_for(self, predicate: Callable[["HomeClient"], Any], timeout_s: float = 10.0) -> Any:
        """Wait until ``predicate(self)`` is truthy, re-checked on every message; returns its value."""
        async def wait():
            async with self._changed:
                while True:
                    value = predicate(self)
                    if value:
                        return value
                    await self._changed.wait()
        return await asyncio.wait_for(wait(), timeout_s)

    def echo_of(self, client_seq: int) -> list[dict]:
        return [e for e in self.envelopes
                if (e.get("origin") or {}).get("clientId") == self.client_id and e["origin"].get("clientSeq") == client_seq]

    # ── the mirror ───────────────────────────────────────────────────────────

    def _apply_snapshot(self, snapshot: dict) -> None:
        channel = snapshot.get("resource")
        if isinstance(channel, str) and isinstance(snapshot.get("state"), dict):
            state, start = snapshot["state"], int(snapshot.get("fromSeq") or 0)
            # The reader may be ahead: what the bridge sent after this snapshot can be here before it.
            for envelope in list(itertools.takewhile(lambda e: e["serverSeq"] > start, reversed(self.envelopes)))[::-1]:
                if envelope.get("channel") == channel and not envelope.get("rejectionReason"):
                    state = reduce_any(channel, state, envelope.get("action") or {})
            self.states[channel], self.from_seq[channel] = state, start

    def _apply_envelope(self, envelope: dict) -> None:
        seq = envelope.get("serverSeq")
        if not isinstance(seq, int):
            self.seq_errors.append(f"an action without a serverSeq: {envelope.get('action', {}).get('type')}")
            return
        if seq <= self.last_seen:
            self.seq_errors.append(f"serverSeq went from {self.last_seen} to {seq}")
        self.last_seen = max(self.last_seen, seq)
        self.envelopes.append(envelope)
        channel = envelope.get("channel")
        if channel in self.states and seq > self.from_seq.get(channel, 0) and not envelope.get("rejectionReason"):
            self.states[channel] = reduce_any(channel, self.states[channel], envelope.get("action") or {})
        for listener in list(self.listeners):
            listener({"method": "action", "params": envelope})
