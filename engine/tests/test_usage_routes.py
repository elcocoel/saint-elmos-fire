"""Orca's usage meter on every door: GET /api/usage reads Orca's cached rate limits, POST
/api/usage/refresh does Orca's refresh. Served from a recorded ``accounts.list`` answer (fixtures/accounts-list.json:
Orca @ ccd4592, with emails, ids and paths replaced). No Orca."""

from __future__ import annotations

import asyncio
import copy
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeOrcaChat, FakeResources, load_fixture, run
from fire_engine import usage_routes
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.orca_rpc import OrcaUnavailable

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
RECORDED = load_fixture("accounts-list.json")


class UsageRpc:
    """Orca's runtime socket for accounts.list: the recorded answer, every call recorded."""

    def __init__(self, frame: dict | None = None, *, down: bool = False) -> None:
        self.frame = copy.deepcopy(frame if frame is not None else {k: v for k, v in RECORDED.items() if k != "_recorded"})
        self.down = down
        self.calls: list[dict] = []
        self.gate: asyncio.Event | None = None

    async def call(self, method: str, params: dict, *, timeout_s: float = 8.0) -> dict:
        assert method == "accounts.list", method
        self.calls.append(dict(params))
        if self.gate is not None:
            await self.gate.wait()
        if self.down:
            raise OrcaUnavailable("Orca runtime file not found (is Orca running?)")
        return copy.deepcopy(self.frame)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def served():
    rpc = UsageRpc()
    chat = FakeOrcaChat()
    chat.rpc = rpc
    lane = ChatLane(chat, allowed={THROWAWAY})
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        yield client, rpc


# ── the view: Orca's rate limits, nothing personal ─────────────────────────


def test_the_view_carries_all_eleven_providers_in_orca_s_shape():
    view = usage_routes.usage_view(RECORDED["result"], read_at_ms=1)
    assert list(view["rateLimits"]) == list(usage_routes.PROVIDER_KEYS)
    assert len(usage_routes.PROVIDER_KEYS) == 11
    claude = view["rateLimits"]["claude"]
    assert claude["provider"] == "claude" and claude["status"] == "ok"
    # Claude's weekly and its scoped Fable limit, as Orca reads them.
    assert claude["weekly"]["windowMinutes"] == 10080 and claude["fableWeekly"]["windowMinutes"] == 10080
    assert view["rateLimits"]["codex"]["weekly"]["usedPercent"] >= 0
    assert view["rateLimits"]["cursor"]["status"] == "unavailable"
    assert view["readAt"] == 1


def test_the_view_drops_accounts_emails_and_secrets():
    result = copy.deepcopy(RECORDED["result"])
    result["rateLimits"]["antigravity"]["usageMetadata"]["account"] = {"id": "a1", "email": "someone@example.org"}
    result["rateLimits"]["inactiveClaudeAccounts"] = [{"accountId": "x", "rateLimits": None}]
    view = usage_routes.usage_view(result, read_at_ms=1)
    text = json.dumps(view)
    assert "@" not in text and "/Users/" not in text
    assert "inactiveClaudeAccounts" not in text and "antigravityAccounts" not in text
    assert "account" not in view["rateLimits"]["antigravity"]["usageMetadata"]


def test_setup_flags_cross_as_presence_only():
    """What Orca's bar needs to keep a provider that is set up but not yet read (status-bar-provider-visibility.ts):
    the presence flags Orca's state carries, and whether Claude or Codex has a saved account (a count, no account)."""
    view = usage_routes.usage_view(RECORDED["result"], read_at_ms=1)
    configured = view["configured"]
    assert configured["claudeManagedAccounts"] == 1 and configured["codexManagedAccounts"] == 0
    assert configured["cursorAuthConfigured"] is False and configured["minimaxCookieConfigured"] is False
    assert set(configured) == set(usage_routes.FLAG_KEYS) | {"claudeManagedAccounts", "codexManagedAccounts"}


def test_a_missing_or_newer_provider_never_breaks_the_view():
    result = copy.deepcopy(RECORDED["result"])
    del result["rateLimits"]["muse"]
    result["rateLimits"]["newcomer"] = {"provider": "newcomer", "status": "ok"}
    view = usage_routes.usage_view(result, read_at_ms=1)
    assert view["rateLimits"]["muse"] is None
    assert "newcomer" not in view["rateLimits"]


# ── the meter: Orca's cache, read cheaply ───────────────────────────────────


def test_published_usage_and_a_connected_app_s_limits_are_one_strip():
    """Orca's own reading of a provider stands; an app's shows where Orca has none, and says which app it came from."""
    week = {"usedPercent": 40.0, "windowMinutes": 10080, "resetsAt": None, "resetDescription": None}
    asked = []

    async def usage(home_id, refresh):
        asked.append((home_id, refresh))
        return {"rateLimits": {key: {"provider": key, "session": None, "weekly": week, "updatedAt": 5, "error": None, "status": "ok"}
                               for key in ("fixture", "codex")}, "configured": {}, "readAt": 5}

    async def show():
        rpc, link = UsageRpc(), object()
        orca = SimpleNamespace(rpc=rpc, home=SimpleNamespace(quiet=lambda: False))
        feed = usage_routes.UsageFeed(orca, SimpleNamespace(usage_homes=lambda: {"app": link}, home_usage=usage), lambda: None)
        first = usage_routes.usage_view(RECORDED["result"], read_at_ms=1)
        assert feed.view(first)["view"]["readAt"] == 1  # nothing waits for the app
        await feed.apps.settled()
        view = feed.view({**first, "readAt": 25})["view"]
        assert view["rateLimits"]["fixture"]["weekly"] == week and view["readAt"] == 25
        assert view["rateLimits"]["codex"] == first["rateLimits"]["codex"] and view["apps"] == {"fixture": "app"}
        assert asked == [("app", "none")] and rpc.calls == []
        await feed.close()

    run(show())


def test_reads_orca_s_cache_and_never_forces_a_provider_fetch():
    async def scenario():
        rpc, clock = UsageRpc(), Clock()
        meter = usage_routes.UsageMeter(rpc, clock=clock)
        await meter.current()
        assert rpc.calls == [{"refreshUsage": False}]
    run(scenario())


def test_reads_within_the_cache_window_share_one_orca_call():
    async def scenario():
        rpc, clock = UsageRpc(), Clock()
        meter = usage_routes.UsageMeter(rpc, clock=clock)
        first = await meter.current()
        clock.now += usage_routes.CACHE_S - 1
        assert await meter.current() == first
        assert len(rpc.calls) == 1
        clock.now += 2
        await meter.current()
        assert len(rpc.calls) == 2
    run(scenario())


def test_concurrent_reads_wait_for_one_call():
    async def scenario():
        rpc, clock = UsageRpc(), Clock()
        rpc.gate = asyncio.Event()
        meter = usage_routes.UsageMeter(rpc, clock=clock)
        reads = [asyncio.create_task(meter.current()) for _ in range(5)]
        await asyncio.sleep(0)
        rpc.gate.set()
        views = await asyncio.gather(*reads)
        assert len(rpc.calls) == 1 and all(v == views[0] for v in views)
    run(scenario())


def test_orca_down_raises_and_is_never_an_empty_all_fine():
    async def scenario():
        meter = usage_routes.UsageMeter(UsageRpc(down=True), clock=Clock())
        with pytest.raises(OrcaUnavailable):
            await meter.current()
    run(scenario())


def test_the_refresh_is_orca_s_own_and_updates_the_cache():
    async def scenario():
        rpc, clock = UsageRpc(), Clock()
        meter = usage_routes.UsageMeter(rpc, clock=clock)
        await meter.current()
        rpc.frame["result"]["rateLimits"]["codex"]["weekly"]["usedPercent"] = 99
        view = await meter.refresh()
        assert rpc.calls[-1] == {"refreshUsage": True}
        assert view["rateLimits"]["codex"]["weekly"]["usedPercent"] == 99
        assert (await meter.current())["rateLimits"]["codex"]["weekly"]["usedPercent"] == 99
        assert len(rpc.calls) == 2  # the refresh's answer is the cache now
    run(scenario())


def test_a_stale_refresh_runs_at_most_as_often_as_orca_polls():
    """Orca polls every 15 minutes while someone watches (service-types.ts DEFAULT_POLL_MS); its mobile client asks for
    refreshStaleUsage on open. An open page asks the same, and the engine passes it on at most once per poll interval."""
    async def scenario():
        rpc, clock = UsageRpc(), Clock()
        meter = usage_routes.UsageMeter(rpc, clock=clock)
        await meter.refresh(stale=True)
        assert rpc.calls == [{"refreshUsage": False, "refreshStaleUsage": True}]
        clock.now += usage_routes.CACHE_S - 1
        await meter.refresh(stale=True)
        assert rpc.calls == [{"refreshUsage": False, "refreshStaleUsage": True}]  # within the interval: the cache answers
        clock.now = 1000.0 + usage_routes.STALE_REFRESH_S - 1
        await meter.refresh(stale=True)
        assert rpc.calls[-1] == {"refreshUsage": False}  # still within it, the cache aged: a plain read
        clock.now = 1000.0 + usage_routes.STALE_REFRESH_S + 1
        await meter.refresh(stale=True)
        assert rpc.calls[-1] == {"refreshUsage": False, "refreshStaleUsage": True}
        assert len(rpc.calls) == 3
    run(scenario())


def test_a_stale_refresh_never_asks_orca_for_every_provider():
    """Orca 1.4.301's accounts.list takes a missing refreshUsage as true: the stale refresh says false, or Orca would
    fetch every provider (slower than the stale wait) instead of only what is stale."""
    async def scenario():
        rpc = UsageRpc()
        await usage_routes.UsageMeter(rpc, clock=Clock()).refresh(stale=True)
        assert rpc.calls == [{"refreshUsage": False, "refreshStaleUsage": True}]
    run(scenario())


def test_without_live_frames_the_strip_reads_orca_s_cache_every_minute(monkeypatch):
    """Linux and Windows have no live connection, so Orca pushes nothing and polls only while its own window is focused.
    The projection reads Orca's cache every READ_S (a Claude chat's limits move after each turn), not once per poll
    interval; the stale refresh still goes at most once per STALE_REFRESH_S."""
    async def scenario():
        rpc, clock = UsageRpc(), Clock()
        usage_routes._meters[rpc] = usage_routes.UsageMeter(rpc, clock=clock)
        monkeypatch.setattr(usage_routes, "time", SimpleNamespace(monotonic=clock, time=lambda: clock.now))
        orca = SimpleNamespace(rpc=rpc, home=SimpleNamespace(quiet=lambda: False))
        feed = usage_routes.UsageFeed(orca, None, lambda: None)
        stale = {"refreshUsage": False, "refreshStaleUsage": True}
        plain = {"refreshUsage": False}

        feed.view(None)
        await feed._task
        assert rpc.calls == [plain, stale]
        codex = feed.view(None)["view"]["rateLimits"]["codex"]["weekly"]["usedPercent"]

        rpc.frame["result"]["rateLimits"]["codex"]["weekly"]["usedPercent"] = codex + 1  # Orca read it meanwhile
        clock.now += usage_routes.READ_S - 1
        feed.view(None)
        assert feed._task is None and len(rpc.calls) == 2  # within the minute: nothing asked
        clock.now += 2
        feed.view(None)
        await feed._task
        assert rpc.calls[2:] == [plain]  # one cache read; the stale refresh waits for its interval
        assert feed.view(None)["view"]["rateLimits"]["codex"]["weekly"]["usedPercent"] == codex + 1

        clock.now = 1000.0 + usage_routes.STALE_REFRESH_S + 1
        feed.view(None)
        await feed._task
        assert rpc.calls[-2:] == [plain, stale]
        await feed.close()

    run(scenario())


def test_live_frames_take_the_place_of_the_minute_read(monkeypatch):
    async def scenario():
        rpc, clock = UsageRpc(), Clock()
        usage_routes._meters[rpc] = usage_routes.UsageMeter(rpc, clock=clock)
        monkeypatch.setattr(usage_routes, "time", SimpleNamespace(monotonic=clock, time=lambda: clock.now))
        orca = SimpleNamespace(rpc=rpc, home=SimpleNamespace(quiet=lambda: False))
        feed = usage_routes.UsageFeed(orca, None, lambda: None)
        live = usage_routes.usage_view(RECORDED["result"], read_at_ms=7)
        for _ in range(3):
            assert feed.view(live)["view"]["readAt"] == 7
            clock.now += usage_routes.READ_S + 1
        assert feed._task is None and rpc.calls == []
        await feed.close()

    run(scenario())


def test_one_meter_per_orca_socket_so_every_door_shares_it():
    rpc = UsageRpc()
    assert usage_routes.meter_for(rpc) is usage_routes.meter_for(rpc)
    assert usage_routes.meter_for(UsageRpc()) is not usage_routes.meter_for(rpc)


# ── the routes ──────────────────────────────────────────────────────────────


def test_get_usage_answers_the_view(served):
    client, rpc = served
    response = client.get("/api/usage")
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True and body["rateLimits"]["claude"]["status"] == "ok"
    assert rpc.calls == [{"refreshUsage": False}]


def test_refresh_routes_pass_orca_s_two_refreshes(served):
    client, rpc = served
    assert client.post("/api/usage/refresh", json={}, headers=ORIGIN).json()["ok"] is True
    assert rpc.calls[-1] == {"refreshUsage": True}
    assert client.post("/api/usage/refresh", json={"stale": True}, headers=ORIGIN).json()["ok"] is True
    assert rpc.calls[-1] == {"refreshUsage": False, "refreshStaleUsage": True}


def test_orca_down_is_a_503_with_words(served):
    client, rpc = served
    rpc.down = True
    response = client.get("/api/usage")
    assert response.status_code == 503
    assert response.json()["ok"] is False and "Orca" in response.json()["error"]
    assert client.post("/api/usage/refresh", json={}, headers=ORIGIN).status_code == 503


def test_an_orca_without_usage_is_a_503_too(served):
    client, rpc = served
    rpc.frame = {"ok": False, "error": {"code": "method_not_found", "message": "Unknown method"}}
    response = client.get("/api/usage")
    assert response.status_code == 503 and response.json()["ok"] is False


def test_a_lane_without_an_orca_socket_is_a_503():
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, _app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        assert client.get("/api/usage").status_code == 503


def test_the_refresh_is_a_write_behind_fire_s_origin_guard(served):
    client, rpc = served
    assert client.post("/api/usage/refresh", json={}, headers={"Origin": "http://evil.example"}).status_code == 403
    assert rpc.calls == []


def test_account_stream_replaces_the_public_snapshot_and_drives_existing_reads(served, monkeypatch):
    from fire_engine import orca_live
    live = orca_live.OrcaLive(None)
    monkeypatch.setattr(orca_live, "_hub", live)
    client, rpc = served
    result = copy.deepcopy(RECORDED["result"])
    result["codex"] = {"activeAccountId": "one", "accounts": [{"id": "one", "email": "private@example.org"}]}
    def publish(kind):
        return live.state.apply({"t": "frame", "key": "accounts", "stream": "accounts.subscribe",
                                 "result": {"type": kind, "snapshot": result}})
    frame = publish("ready")[-1]
    assert frame["type"] == "accounts"
    assert "private@example.org" not in json.dumps(live.state.view())
    assert client.get("/api/usage").json()["configured"]["codexManagedAccounts"] == 1
    rows = client.get("/api/world?home=orca&kind=account").json()["entities"]
    assert any(row["entity"].get("id") == "one" and row["entity"]["active"] for row in rows)
    result["codex"] = {"activeAccountId": None, "accounts": []}
    publish("snapshot")
    assert client.get("/api/usage").json()["configured"]["codexManagedAccounts"] == 0
    assert not rpc.calls
    live.state.apply({"t": "close", "key": "accounts"})
    client.get("/api/usage")
    assert rpc.calls == [{"refreshUsage": False}]


@pytest.fixture
def live_configured(monkeypatch, tmp_path):
    monkeypatch.setenv("FIRE_ORCA_LIVE", str(tmp_path / "missing-offer"))


def test_chat_usage_only_reads_the_requested_chat_and_omits_its_identity(live_configured, served, monkeypatch):
    client, rpc = served
    seen = []
    async def scoped(method, params, **kwargs):
        seen.append((method, params))
        return {"ok": True, "result": {"status": "ok", "account": {"email": "private@example.org"},
                                      "rateLimits": RECORDED["result"]["rateLimits"]["codex"]}}
    monkeypatch.setattr(rpc, "call", scoped)
    assert client.get(f"/api/chats/{THROWAWAY}/usage").json() == {
        "ok": True, "status": "ok", "rateLimits": RECORDED["result"]["rateLimits"]["codex"]}
    assert seen == [("agentSession.accountUsage", {"sessionId": THROWAWAY})]
    assert client.get("/api/chats/another/usage").status_code == 403
    assert len(seen) == 1


def test_chat_usage_route_is_absent_with_live_off(served):
    client, rpc = served
    assert client.get(f"/api/chats/{THROWAWAY}/usage").status_code == 404
    assert rpc.calls == []


def test_accounts_use_per_runtime_selection_when_orca_supplies_it():
    snapshot = {"codex": {"accounts": [{"id": "h"}, {"id": "w"}, {"id": "old"}], "activeAccountId": "old",
                          "activeAccountIdsByRuntime": {"host": "h", "wsl": {"Ubuntu": "w"}}}}
    assert {a["id"]: a["active"] for a in usage_routes.account_rows(snapshot)} == {"h": True, "w": True, "old": False}
