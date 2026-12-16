import asyncio
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from fire_engine import window_actions


class Orca:
    def __init__(self, host="local", receipt="ok"):
        self.host = host
        self.calls = []
        self.created = None
        self.receipt = receipt

    async def call(self, method, args, **options):
        self.calls.append(method)
        if method == "terminal.create":
            self.created = args
            return {"ok": True, "result": {"terminal": {"handle": "scratch-pty", "executionHostId": self.host}}}
        if method == "terminal.read":
            token = self.created["env"]["FIRE_FLOATING_READY"]
            return {"ok": True, "result": {"terminal": {"tail": [f"{token}:{self.receipt}"]}}}
        if method == "agentSession.close":
            return {"ok": True, "result": {"ok": False, "error": "Provider still running."}}
        return {"ok": True, "result": {"ok": True}}


def test_floating_terminal_opens_in_orcas_floating_workspace(tmp_path):
    home = Orca()
    assert asyncio.run(window_actions.open_terminal(home, "")) == "scratch-pty"
    assert home.created == {"worktree": "id:global-floating-terminal", "presentation": "background"}
    assert home.calls == ["terminal.create"]
    picked = Orca()
    assert asyncio.run(window_actions.open_terminal(picked, str(tmp_path))) == "scratch-pty"
    assert picked.created["worktree"] == "id:global-floating-terminal"
    assert picked.created["env"]["FIRE_FLOATING_DIRECTORY"] == str(tmp_path)
    assert picked.calls == ["terminal.create", "terminal.read"]


def test_floating_terminal_refuses_a_missing_folder_or_another_host(tmp_path):
    local = Orca()
    with pytest.raises(HTTPException) as missing:
        asyncio.run(window_actions.open_terminal(local, str(tmp_path / "missing")))
    assert missing.value.status_code == 409
    assert local.calls == []

    remote = Orca("nested:scratch/other")
    with pytest.raises(HTTPException) as forbidden:
        asyncio.run(window_actions.open_terminal(remote, ""))
    assert forbidden.value.status_code == 403
    assert remote.calls == ["terminal.create", "terminal.close"]


def test_failed_directory_receipt_closes_terminal(tmp_path):
    rpc = Orca(receipt="failed")
    with pytest.raises(HTTPException) as failure:
        asyncio.run(window_actions.open_terminal(rpc, str(tmp_path)))
    assert failure.value.status_code == 409
    assert rpc.calls == ["terminal.create", "terminal.read", "terminal.close"]


def test_stop_requires_provider_acknowledgment_and_refuses_agents():
    rpc = Orca()
    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed=None, layers=None, _chat=SimpleNamespace(rpc=rpc))
    window_actions.mount(app)
    with TestClient(app) as client:
        request = {"sessionId": "scratch-session", "confirmed": True}
        for route in ("lifecycle", "stop-session", "terminal"):
            assert client.post("/api/window/" + route, json=request,
                               headers={"Authorization": "Bearer scratch"}).status_code == 403
        assert client.post("/api/window/stop-session", json={"sessionId": "scratch-session"}).status_code == 400
        assert client.post("/api/window/stop-session", json=request).status_code == 409
        assert rpc.calls == ["agentSession.close"]


def test_packaged_lifecycle_requires_the_canonical_origin(monkeypatch):
    from fire_engine.app import HostOriginGuard

    port = 17891
    base = f"http://127.0.0.1:{port}"
    cookie = "fire_session=scratch-window-secret"
    monkeypatch.setenv("FIRE_SESSION_SECRET", "scratch-window-secret")
    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed=None, layers=None)
    window_actions.mount(app)
    with TestClient(HostOriginGuard(app, port=port), base_url=base) as client:
        for action in ("restart", "quit", "quitStopped"):
            request = {"action": action, "confirmed": True}
            route = "/api/window/lifecycle"
            assert client.post(route, headers={"Cookie": cookie}, json=request).status_code == 403
            assert client.post(route, headers={"Cookie": cookie, "Origin": f"http://localhost:{port}"},
                               json=request).status_code == 403
            response = client.post(route, headers={"Cookie": cookie, "Origin": base}, json=request)
            assert response.status_code == 200
            assert response.json() == {"ready": True}


def test_only_a_restart_leaves_the_bridges_running():
    """Quitting from the window stops Fire's bridges with it, whatever its words: no engine is coming back."""
    calls = []
    app = FastAPI()
    homes = SimpleNamespace(arm_handoff=lambda: calls.append("arm"), disarm_handoff=lambda: calls.append("disarm"),
                            homes={})
    app.state.lane = SimpleNamespace(allowed=None, layers=SimpleNamespace(homes=homes))
    window_actions.mount(app)
    with TestClient(app) as client:
        for action in ("quit", "quitStopped"):
            assert client.post("/api/window/lifecycle", json={"action": action, "confirmed": True}).status_code == 200
    assert calls == ["disarm", "disarm"]
