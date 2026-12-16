"""The installed shell's authenticated HTTP/WebSocket boundary and served door discovery."""
import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from conftest import FakeOrcaChat, FakeResources
from fire_engine.doors import Engine, make_door

PORT = 18910
BASE = f"http://127.0.0.1:{PORT}"
AUTH = {"cookie": "fire_session=test-session"}
ORIGINS = {"fire": BASE, "myapp": f"http://127.0.0.1:{PORT + 1}"}


@pytest.fixture
def served(monkeypatch):
    monkeypatch.setenv("FIRE_SESSION_SECRET", "test-session")
    engine = Engine([make_door("fire", PORT), make_door("fire", PORT + 1, name="myapp")], warm=False,
                    resources=FakeResources(), orca=FakeOrcaChat())
    with TestClient(engine.by_name["fire"].asgi, base_url=BASE) as client:
        yield client


@pytest.mark.parametrize("headers", [{}, {"cookie": "fire_session=old"}, {**AUTH, "origin": "null"},
                                     {**AUTH, "origin": "http://127.0.0.1:8848"},
                                     {**AUTH, "host": f"localhost:{PORT}"},
                                     [*AUTH.items(), ("origin", BASE), ("origin", "https://example.org")]])
def test_page_and_discovery_require_current_secret_and_origin(served, headers):
    for path in ("/", "/api/health", "/api/surface"):
        assert served.get(path, headers=headers).status_code == 403


def test_authenticated_discovery_and_mutations(served):
    assert served.get("/api/surface", headers=AUTH).json()["origins"] == ORIGINS
    assert served.post("/api/lease", json={"tab": "test"}, headers=AUTH).status_code == 403
    assert served.post("/api/lease", json={"tab": "test"}, headers={**AUTH, "origin": BASE}).status_code == 200


def test_websocket_authentication(served):
    upgrade = {"host": f"127.0.0.1:{PORT}", "origin": BASE}
    for headers in (upgrade, {**AUTH, **upgrade, "origin": "https://example.org"}):
        with pytest.raises(WebSocketDisconnect):
            with served.websocket_connect("/api/surface/socket?tab=test", headers=headers):
                pass
    with served.websocket_connect("/api/surface/socket?tab=test", headers={**AUTH, **upgrade}):
        pass


def test_local_agent_file_and_bearer_survive_only_one_launch(tmp_path, monkeypatch):
    from contextlib import contextmanager
    import os
    import stat

    from saint_elmo_kit.registry import private_problems

    monkeypatch.setenv("FIRE_DIR", str(tmp_path))
    monkeypatch.setenv("FIRE_SESSION_SECRET", "web-session")
    token_file = tmp_path / "agent-token"

    @contextmanager
    def launch():
        engine = Engine([make_door("fire", PORT), make_door("fire", PORT + 1, name="myapp")], warm=False,
                        resources=FakeResources(), orca=FakeOrcaChat())
        with TestClient(engine, base_url=BASE) as client:
            yield client

    with launch() as client:
        valid = {"authorization": "Bearer " + token_file.read_text().strip()}
        assert private_problems(token_file, folder=False) == []
        if os.name != "nt":
            assert stat.S_IMODE(token_file.stat().st_mode) == 0o600
        assert client.get("/api/surface", headers=valid).json()["origins"] == ORIGINS
        assert client.post("/api/lease", json={"tab": "agent"}, headers=valid).status_code == 200
        assert client.get(ORIGINS["myapp"] + "/api/surface", headers=valid).status_code == 200
        ws = BASE.replace("http:", "ws:") + "/api/surface/socket?tab=agent"
        with client.websocket_connect(ws, headers=valid):
            pass

        for refused in ({}, {"authorization": "Bearer wrong"},
                        {**valid, "host": "foreign.example"}, {**valid, "origin": "https://foreign.example"},
                        httpx.Headers([*valid.items(), ("authorization", "Bearer other")])):
            assert client.get("/api/surface", headers=refused).status_code == 403
            with pytest.raises(WebSocketDisconnect):
                with client.websocket_connect(ws, headers=refused):
                    pass

    with launch() as client:
        assert client.get("/api/surface", headers=valid).status_code == 403
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(ws, headers=valid):
                pass
        fresh = {"authorization": "Bearer " + token_file.read_text().strip()}
        assert client.get("/api/surface", headers=fresh).status_code == 200
