"""Orca's usage meter on every door (a generous lift,
not only the models one person uses).

Orca keeps every provider's rate limits (Claude, Codex, Gemini, Antigravity, OpenCode Go, Kimi, MiniMax, Grok,
Cursor, ZCode, Muse) and hands them to any runtime client over ``accounts.list`` (stablyai/orca @ ccd4592,
src/main/runtime/rpc/methods/accounts/accounts.ts:135-153). The engine only reads; it never fetches a provider
itself:

* ``GET /api/usage``: Orca's cached state (``accounts.list {refreshUsage: false}``, a ~4 ms socket read), kept here
  for ``CACHE_S`` so every door and every poll share one read; reads in flight are shared too.
* ``POST /api/usage/refresh`` ``{}``: Orca's own refresh button (``refreshUsage: true``: every provider fetched now).
* ``POST /api/usage/refresh`` ``{"stale": true}``: what Orca's mobile client asks on open
  (``refreshStaleUsage: true`` with ``refreshUsage: false``, since Orca 1.4.301 takes a missing ``refreshUsage`` as
  true and would fetch every provider: Orca refetches only what is stale, and waits at most 10 s). Orca polls only
  while its window is focused or a paired client watches (``shouldBackgroundPoll``), so a Fire page open beside an
  unfocused Orca asks this, and the engine passes it on at most once per ``STALE_REFRESH_S`` (Orca's own poll
  interval, service-types.ts DEFAULT_POLL_MS); in between, the cache answers.

Where the live connection pushes Orca's account frames (the Mac), the strip follows them. Elsewhere (Linux, Windows, a
Mac with live off or reconnecting) ``UsageFeed`` reads Orca's cache every ``READ_S`` while a page is open, as the page
did before the projection: Orca's live readings (a Claude chat's limits after each turn) reach the strip within a
minute, and the stale refresh still goes at most once per ``STALE_REFRESH_S``.

Every answer is ``{ok: true, rateLimits, configured, readAt}``: the eleven providers in Orca's own
``ProviderRateLimits`` shape (src/shared/rate-limit-types.ts), the setup flags Orca's bar uses to keep a provider
that is set up but not read yet (presence only), and when the engine read it (epoch ms). Account lists, emails and
ids stay out: switching accounts opens Orca. Orca unreachable (or an Orca without ``accounts.list``) is a 503 with
words, never an empty "all fine".

All of it is socket I/O on the event loop (no thread, no blocking call), bounded by timeouts, and nothing on the
voice path waits on it.
"""

from __future__ import annotations

import asyncio
import json
import copy
import logging
import time
import weakref
from typing import Any, Callable

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from fire_engine.orca_chat import OrcaCallError, _frame_result
from fire_engine.orca_home import OrcaOff
from fire_engine.orca_rpc import OrcaUnavailable

logger = logging.getLogger(__name__)

#: How long a read of Orca's cache stands (Orca's own floor for polling, service-types.ts MIN_POLL_MS).
CACHE_S = 30.0
#: How often an open page may have Orca refresh what is stale (Orca's poll interval, DEFAULT_POLL_MS).
STALE_REFRESH_S = 15 * 60.0
#: How often an open page's projection reads Orca's cache without the live connection (the page's own poll before the
#: projection, UsageMeter.tsx POLL_MS): one ~4 ms socket read, at most one per ``CACHE_S`` in any case.
READ_S = 60.0
READ_TIMEOUT_S = 5.0
STALE_TIMEOUT_S = 15.0  # Orca waits up to 10 s for the stale refresh (accounts.ts STALE_USAGE_WAIT_MS)
REFRESH_TIMEOUT_S = 45.0  # a full refresh asks every provider (Codex starts its app-server)

#: Orca's RateLimitState keys for the eleven providers, in Orca's bar order (use-status-bar-controller.ts).
PROVIDER_KEYS = ("claude", "codex", "gemini", "antigravity", "opencodeGo", "kimi", "minimax", "grok", "cursor",
                 "zcode", "muse")
#: Orca's presence flags (main keeps every secret; these say only that one is set).
FLAG_KEYS = ("minimaxCookieConfigured", "minimaxApiKeyConfigured", "opencodeGoApiKeyConfigured",
             "grokAuthConfigured", "cursorAuthConfigured", "zcodePlanApiKeyConfigured")

UNREACHABLE = "Orca isn't answering, so usage can't be read."
NOT_SHARED = "This Orca doesn't share its usage."
NO_ORCA = "Orca isn't connected here."


def _provider(raw: Any) -> dict | None:
    """One provider as Orca sends it, minus the one personal field (Antigravity's verified login)."""
    if not isinstance(raw, dict):
        return None
    out = copy.deepcopy(raw)
    meta = out.get("usageMetadata")
    if isinstance(meta, dict):
        meta.pop("account", None)
    return out


def _saved_accounts(result: dict, provider: str) -> int:
    accounts = (result.get(provider) or {}).get("accounts")
    return len(accounts) if isinstance(accounts, list) else 0


def usage_view(result: dict, *, read_at_ms: int) -> dict:
    """The page's view of an ``accounts.list`` result."""
    state = result.get("rateLimits") if isinstance(result.get("rateLimits"), dict) else {}
    configured: dict[str, Any] = {key: state.get(key) is True for key in FLAG_KEYS}
    # Orca's durable setup for Claude and Codex is a saved account (status-bar-provider-visibility.ts): a count only.
    configured["claudeManagedAccounts"] = _saved_accounts(result, "claude")
    configured["codexManagedAccounts"] = _saved_accounts(result, "codex")
    return {
        "rateLimits": {key: _provider(state.get(key)) for key in PROVIDER_KEYS},
        "configured": configured,
        "readAt": read_at_ms,
    }


def account_rows(snapshot: dict) -> list[dict]:
    """Only the world Account fields. Labels, directories and provider identities stay in Orca."""
    rows = []
    for provider in ("claude", "codex", "opencode", "devin"):
        group = snapshot.get(provider)
        if not isinstance(group, dict):
            continue
        targets = group.get("activeAccountIdsByRuntime")
        if isinstance(targets, dict):
            active = [targets.get("host"), *(targets.get("wsl") or {}).values()]
        else:
            active = [group.get("activeAccountId")]
        for item in group.get("accounts") or []:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]:
                continue
            row = {"id": item["id"], "provider": provider, "active": item["id"] in active}
            if isinstance(item.get("authMethod"), str):
                row["authMethod"] = item["authMethod"]
            rows.append(row)
    return rows


class UsageMeter:
    """Orca's rate limits, read cheaply: one cached read shared by every door, refreshes passed through."""

    def __init__(self, rpc, *, clock: Callable[[], float] = time.monotonic,
                 wall: Callable[[], float] = time.time) -> None:
        self._rpc = rpc
        self._clock = clock
        self._wall = wall
        self._view: dict | None = None
        self._read_at = float("-inf")
        self._stale_at = float("-inf")
        self._inflight: dict[str, asyncio.Future] = {}

    async def _list(self, params: dict, timeout_s: float) -> dict:
        frame = await self._rpc.call("accounts.list", params, timeout_s=timeout_s)
        error = frame.get("error") if not frame.get("ok") else None
        if isinstance(error, dict) and error.get("code") == "method_not_found":
            raise OrcaCallError(NOT_SHARED)
        view = usage_view(_frame_result(frame), read_at_ms=int(self._wall() * 1000))
        self._view, self._read_at = view, self._clock()
        return view

    async def _shared(self, key: str, params: dict, timeout_s: float) -> dict:
        """One call per kind at a time: whoever asks meanwhile waits for the same answer."""
        task = self._inflight.get(key)
        if task is None:
            task = asyncio.ensure_future(self._list(params, timeout_s))
            self._inflight[key] = task
            task.add_done_callback(lambda _t, k=key: self._inflight.pop(k, None))
        return await asyncio.shield(task)

    async def current(self) -> dict:
        """Orca's cached state, read at most once per ``CACHE_S``."""
        if self._view is not None and self._clock() - self._read_at < CACHE_S:
            return self._view
        return await self._shared("read", {"refreshUsage": False}, READ_TIMEOUT_S)

    async def refresh(self, *, stale: bool = False) -> dict:
        """Orca's refresh (every provider now), or with ``stale``: Orca's refresh of what is stale, at most once per
        ``STALE_REFRESH_S`` (in between, the cached state)."""
        if not stale:
            return await self._shared("refresh", {"refreshUsage": True}, REFRESH_TIMEOUT_S)
        if self._clock() - self._stale_at < STALE_REFRESH_S:
            return await self.current()
        self._stale_at = self._clock()
        return await self._shared("stale", {"refreshUsage": False, "refreshStaleUsage": True}, STALE_TIMEOUT_S)


_meters: "weakref.WeakKeyDictionary[Any, UsageMeter]" = weakref.WeakKeyDictionary()


def meter_for(rpc) -> UsageMeter:
    """One meter per Orca socket client: the doors share the engine's OrcaChat, so they share its reads."""
    meter = _meters.get(rpc)
    if meter is None:
        meter = _meters[rpc] = UsageMeter(rpc)
    return meter


def merge_usage(orca: dict, apps: list[dict]) -> dict:
    if not apps:
        return orca
    own = orca if orca.get("ok") and not orca.get("off") else {}
    limits: dict = {}
    configured: dict = {}
    for view in apps:
        for key, value in (view.get("rateLimits") or {}).items():
            limits.setdefault(key, value)
        for key, value in (view.get("configured") or {}).items():
            configured.setdefault(key, value)
    limits.update(own.get("rateLimits") or {})
    configured.update(own.get("configured") or {})
    read_at = max([int(v.get("readAt") or 0) for v in apps] + [int(own.get("readAt") or 0)])
    return {**own, "ok": True, "rateLimits": limits, "configured": configured, "readAt": read_at,
            **({} if own else {"orcaOff": True})}


class UsageFeed:
    """Published accounts plus one shared sample for what isn't pushed: Orca's cache every ``READ_S`` while no live
    account frames arrive (its stale refresh at most once per ``STALE_REFRESH_S``, the meter's own limit), and the
    homes that only answer requests every ``STALE_REFRESH_S``."""

    def __init__(self, orca, layers, changed: Callable[[], None]) -> None:
        self.orca, self.layers, self.changed = orca, layers, changed
        self.fallback: dict = {}
        self.apps: list[dict] = []
        self._orca_due = self._apps_due = float("-inf")
        self._task: asyncio.Task | None = None
        self._receipt = 0

    def invalidate_apps(self) -> None:
        self._apps_due = float("-inf")

    async def _sample(self, backup: bool, apps: bool) -> None:
        receipt = self._receipt
        try:
            if apps:
                sample = await self.layers.account_usage()
                if receipt == self._receipt:
                    self.apps = sample
                    self.changed()
            if backup:
                meter = meter_for(self.orca.rpc)
                try:
                    view = await meter.current()
                    if receipt != self._receipt:
                        return
                    self.fallback = {"ok": True, **view}
                    self.changed()
                    view = {"ok": True, **await meter.refresh(stale=True)}
                except OrcaOff:
                    view = {"ok": True, "off": True}
                except OrcaUnavailable:
                    view = {**self.fallback, "error": UNREACHABLE}
                except OrcaCallError:
                    view = {**self.fallback, "error": NOT_SHARED}
                if receipt == self._receipt:
                    self.fallback = view
                    self.changed()
        finally:
            self._task = None

    def view(self, live_own: dict | None) -> dict:
        now = time.monotonic()
        quiet = self.orca.home.quiet()
        backup = self._orca_due <= now and live_own is None and not quiet
        apps = self.layers is not None and self._apps_due <= now
        if (backup or apps) and self._task is None:
            if backup:
                self._orca_due = now + READ_S
            if apps:
                self._apps_due = now + STALE_REFRESH_S
            self._task = asyncio.create_task(self._sample(backup, apps), name="fire-usage-fallback")
        if quiet:
            orca = {"ok": True, "off": True}
        else:
            orca = {"ok": True, **live_own} if live_own is not None else self.fallback
        merged = merge_usage(orca, self.apps)
        if merged.get("off"):
            merged = {"rateLimits": {}, "configured": {}, "readAt": 0, **merged}
        return {"view": merged if merged.get("ok") else None, "error": merged.get("error")}

    def refresh_receipt(self, orca: dict, apps: list[dict]) -> None:
        self._receipt += 1
        self.fallback = orca if orca.get("ok") else {**self.fallback, **{k: v for k, v in orca.items() if k == "error"}}
        self.apps = apps
        self._apps_due = time.monotonic() + STALE_REFRESH_S
        self.changed()

    async def close(self) -> None:
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)


def mount(app: FastAPI, lane) -> None:
    from fire_engine import orca_live

    def meter() -> UsageMeter | None:
        rpc = getattr(lane._chat, "rpc", None)
        return meter_for(rpc) if rpc is not None else None

    async def orca_answer(read) -> JSONResponse:
        current = meter()
        if current is None:
            return JSONResponse({"ok": False, "error": NO_ORCA}, status_code=503)
        # Orca switched off, not on this Mac, or closed (fire_engine/orca_home.py): no meter, and no error to show.
        home = getattr(getattr(lane._chat, "rpc", None), "home", None)
        if home is not None:
            if home.on:
                await home.refresh()
            if home.quiet():
                return JSONResponse({"ok": True, "off": True})
        try:
            view = await read(current)
        except OrcaOff:
            return JSONResponse({"ok": True, "off": True})
        except OrcaUnavailable as exc:
            logger.debug("usage: Orca unreachable (%s)", exc)
            return JSONResponse({"ok": False, "error": UNREACHABLE}, status_code=503)
        except OrcaCallError as exc:
            logger.info("usage: Orca refused accounts.list (%s)", exc)
            return JSONResponse({"ok": False, "error": NOT_SHARED}, status_code=503)
        return JSONResponse({"ok": True, **view})

    async def answer(read, *, refresh: bool = False) -> JSONResponse:
        """Orca's meter, with every connected app's own (x-saint-elmo/accountUsage, fire_engine/homes/layers.py) merged in
        by provider: one strip, as Orca shows every provider in one. Where both name a provider, Orca's reading stands."""
        orca = await orca_answer(read)
        layers = getattr(lane, "layers", None)
        apps = await layers.account_usage() if layers is not None else []
        body = json.loads(orca.body)
        feed = getattr(app.state, "usage_feed", None)
        if refresh and feed is not None:
            feed.refresh_receipt(body, apps)
        return JSONResponse(merge_usage(body, apps)) if apps else orca

    @app.get("/api/usage")
    async def usage():
        """Orca's rate limits for every provider, from Orca's cache (read-only)."""
        async def current(m):
            live = orca_live.hub()
            if live and live.state.usage is not None:
                return live.state.usage
            return await m.current()
        return await answer(current)

    @app.post("/api/usage/refresh")
    async def usage_refresh(request: Request):
        """Orca's refresh: ``{}`` fetches every provider now (the refresh button); ``{"stale": true}`` refetches only
        what is stale, at most once per Orca poll interval (a page opening)."""
        try:
            body = await request.json()
        except Exception:
            body = {}
        stale = isinstance(body, dict) and body.get("stale") is True
        return await answer(lambda m: m.refresh(stale=stale), refresh=True)

    if orca_live.offer_path() is not None:
        @app.get("/api/chats/{session_id}/usage")
        async def chat_usage(session_id: str):
            try:
                lane._require_allowed(session_id)
            except PermissionError as exc:
                return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
            rpc = getattr(lane._chat, "rpc", None)
            if rpc is None:
                return JSONResponse({"ok": False, "error": NO_ORCA}, status_code=503)
            try:
                result = _frame_result(await rpc.call("agentSession.accountUsage", {"sessionId": session_id},
                                                      timeout_s=REFRESH_TIMEOUT_S))
            except (OrcaOff, OrcaUnavailable, OrcaCallError):
                return JSONResponse({"ok": False, "error": "Chat usage is unavailable."}, status_code=503)
            if result.get("status") == "ok" and isinstance(result.get("rateLimits"), dict):
                return {"ok": True, "status": "ok", "rateLimits": _provider(result["rateLimits"])}
            return {"ok": True, "status": "unsupported" if result.get("status") == "unsupported" else "failed"}
