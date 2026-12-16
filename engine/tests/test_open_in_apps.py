import pytest
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import open_in_apps


def test_open_in_settings_read_back_and_launch_only_the_saved_revision(tmp_path):
    calls = []

    async def run(args):
        calls.append(args)

    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed=None)
    open_in_apps.mount(app, tmp_path, run=run)
    client = TestClient(app)
    route = "/api/settings/open-in"
    initial = client.get(route).json()
    assert initial["apps"][0]["label"] == "VS Code"

    apps = [{"id": "fixture", "label": "Scratch editor", "command": 'fixture --flag "two words"', "enabled": True}]
    patch = {"revision": initial["revision"], "apps": apps}
    assert client.put(route, headers={"Authorization": "Bearer agent"}, json=patch).status_code == 403
    changed = client.put(route, json=patch)
    assert changed.status_code == 200, changed.text
    saved = changed.json()
    assert saved["apps"] == apps and client.get(route).json() == saved
    assert (tmp_path / "open-in-apps.json").is_file()
    assert client.put(route, json=patch).status_code == 409

    target = tmp_path / "file with spaces.txt"
    target.write_text("Scratch")
    launch = {"app": "fixture", "revision": saved["revision"], "path": str(target)}
    assert client.post(route + "/launch", json=launch, headers={"Authorization": "Bearer agent"}).status_code == 403
    assert client.post(route + "/launch", json={**launch, "command": "unexpected"}).status_code == 400
    assert client.post(route + "/launch", json=launch).json() == {"ok": True}
    assert calls == [["fixture", "--flag", "two words", str(target.resolve())]]

    off = [{**apps[0], "enabled": False}]
    disabled = client.put(route, json={"revision": saved["revision"], "apps": off}).json()
    assert client.post(route + "/launch", json=launch).status_code == 409
    assert client.post(route + "/launch", json={**launch, "revision": disabled["revision"]}).status_code == 404
    assert len(calls) == 1
    assert client.put(route, json={"revision": disabled["revision"], "apps": []}).json()["apps"] == []


def test_open_in_workspace_rejects_remote_and_escaping_paths(tmp_path, monkeypatch):
    from fire_engine import orca_world

    async def show(_rpc, method, params, **_kwargs):
        assert method == "worktree.show" and params["worktree"] == "id:scratch"
        return {"worktree": {"identity": {"executionHostId": host}, "path": str(root)}}, None

    async def run(args):
        received.append(args)

    root = tmp_path / "workspace"
    root.mkdir()
    (root / "note.md").write_text("Scratch")
    (root / "outside").symlink_to(tmp_path)
    host = "ssh:test"
    received = []
    monkeypatch.setattr(orca_world, "rpc_for", lambda _app: object())
    monkeypatch.setattr(orca_world, "call", show)
    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed=None)
    open_in_apps.mount(app, tmp_path, run=run)
    client = TestClient(app)
    base = "/api/settings/open-in"
    saved = client.get(base).json()
    args = {"app": "vscode", "revision": saved["revision"], "workspace": "scratch"}
    assert client.post(base + "/launch", json={**args, "path": "note.md"}).status_code == 409
    host = "local"
    assert client.post(base + "/launch", json={**args, "path": "outside"}).status_code == 400
    assert client.post(base + "/launch", json={**args, "path": "../"}).status_code == 400
    assert client.post(base + "/launch", json={**args, "path": "note.md"}).status_code == 200
    assert received == [["code", str((root / "note.md").resolve())]]


@pytest.mark.parametrize("system, ids", [("darwin", ["finder", "terminal"]), ("win32", []), ("linux", [])])
def test_the_engine_offers_this_machines_own_apps(monkeypatch, system, ids):
    """Finder and Terminal belong to the machine the engine runs on, which the page (maybe on a phone) can't tell."""
    import sys



    monkeypatch.setattr(sys, "platform", system)
    assert [row["id"] for row in open_in_apps.Preferences.snapshot([])["presets"]] == ids
