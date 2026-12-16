"""The window's layouts the user made: files per user in the Fire folder.

The engine keeps the files; the page checks them (packages/layout/src/schema.ts). Every test uses a scratch folder."""

from __future__ import annotations

import json
import os
import stat

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.layout_routes import MAX_BODY

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}

PANEL_RIGHT = {
    "id": "root", "type": "column", "cloned_from": {"name": "fire", "version": "shipped-0"},
    "children": [
        {"id": "frame", "type": "row", "children": [
            {"id": "rail", "type": "block", "content": {"block": "rail"}},
            {"id": "panes", "type": "block", "size": {"weight": 1}, "content": {"block": "panes"}},
            {"id": "panel", "type": "block", "content": {"block": "panel"}},
        ]},
        {"id": "usage", "type": "block", "content": {"block": "usage"}},
    ],
}


class _NoOrca:
    async def list_chats(self):
        return []

    async def close(self):
        return None


def _client(monkeypatch, tmp_path):
    monkeypatch.setenv("FIRE_DIR", str(tmp_path / "fire"))
    lane = ChatLane(_NoOrca(), allowed={THROWAWAY})
    guard, _app = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False, name="fire")
    return TestClient(guard, base_url=BASE)


def test_a_copy_is_kept_in_the_fire_folder_owner_only_and_read_back_as_text(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    assert client.get("/api/layouts").json()["layouts"] == []
    answer = client.put("/api/layouts/panel-right?create=1", json=PANEL_RIGHT, headers=ORIGIN)
    assert answer.status_code == 200, answer.text
    path = tmp_path / "fire" / "layouts" / "panel-right.json"
    body = answer.json()
    assert body["ok"] is True and body["file"] == str(path) and len(body["version"]) == 16
    assert json.loads(path.read_text()) == PANEL_RIGHT
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(path.parent).st_mode) == 0o700
    one = client.get("/api/layouts/panel-right").json()
    assert one["version"] == body["version"] and json.loads(one["text"]) == PANEL_RIGHT
    listed = client.get("/api/layouts").json()
    assert [(item["name"], item["error"]) for item in listed["layouts"]] == [("panel-right", None)]


def test_a_name_in_use_is_refused_on_create_and_a_shipped_name_always(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    assert client.put("/api/layouts/mine?create=1", json=PANEL_RIGHT, headers=ORIGIN).status_code == 200
    again = client.put("/api/layouts/mine?create=1", json=PANEL_RIGHT, headers=ORIGIN)
    assert again.status_code == 409 and again.json()["exists"] is True
    # Without create, the same name is written over (the page's own save).
    assert client.put("/api/layouts/mine", json=PANEL_RIGHT, headers=ORIGIN).status_code == 200
    assert client.put("/api/layouts/fire", json=PANEL_RIGHT, headers=ORIGIN).status_code == 400
    assert client.get("/api/layouts/fire").status_code == 404
    # A name that would leave the folder never reaches a write (no route, or refused).
    assert client.put("/api/layouts/..%2Fescape", json=PANEL_RIGHT, headers=ORIGIN).status_code in (400, 404, 405)
    assert not (tmp_path / "fire" / "escape.json").exists()
    assert client.put("/api/layouts/Bad_Name", json=PANEL_RIGHT, headers=ORIGIN).status_code == 400


def test_only_an_object_of_at_most_max_body_is_kept(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    assert client.put("/api/layouts/mine", content=b"[1, 2]", headers={**ORIGIN, "Content-Type": "application/json"}).status_code == 400
    big = {"id": "root", "pad": "x" * MAX_BODY}
    assert client.put("/api/layouts/mine", json=big, headers=ORIGIN).status_code == 413
    assert not (tmp_path / "fire" / "layouts" / "mine.json").exists()


def test_undo_removes_a_copy_only_while_it_is_still_the_copy_that_was_made(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    made = client.put("/api/layouts/panel-right?create=1", json=PANEL_RIGHT, headers=ORIGIN).json()["version"]
    path = tmp_path / "fire" / "layouts" / "panel-right.json"
    # Someone edits it by hand: the copy stays.
    path.write_text(path.read_text().replace('"rail"', '"rail" ', 1))
    stays = client.delete(f"/api/layouts/panel-right?version={made}", headers=ORIGIN)
    assert stays.status_code == 409 and path.exists()
    now = client.get("/api/layouts/panel-right").json()["version"]
    gone = client.delete(f"/api/layouts/panel-right?version={now}", headers=ORIGIN)
    assert gone.json() == {"ok": True, "removed": True} and not path.exists()


def test_a_broken_files_reason_is_written_beside_it_and_cleared_when_good(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    client.put("/api/layouts/panel-right", json=PANEL_RIGHT, headers=ORIGIN)
    folder = tmp_path / "fire" / "layouts"
    reason = "frame › clock: Fire has no block called “clock”."
    wrote = client.post("/api/layouts/panel-right/error", json={"reason": reason}, headers=ORIGIN).json()
    assert wrote["written"] is True
    assert (folder / "panel-right.error").read_text(encoding="utf-8") == reason + "\n"
    assert client.get("/api/layouts").json()["layouts"][0]["error"] == reason
    client.post("/api/layouts/panel-right/error", json={"reason": None}, headers=ORIGIN)
    assert not (folder / "panel-right.error").exists()
    # No error file for a layout that isn't there.
    assert client.post("/api/layouts/nothing/error", json={"reason": "x"}, headers=ORIGIN).json()["written"] is False
    assert not (folder / "nothing.error").exists()


def test_a_hand_made_file_with_a_shipped_name_is_moved_aside_as_edited(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    folder = tmp_path / "fire" / "layouts"
    folder.mkdir(parents=True)
    (folder / "fire.json").write_text(json.dumps(PANEL_RIGHT))
    listed = client.get("/api/layouts").json()
    assert [item["name"] for item in listed["layouts"]] == ["fire-edited"]
    assert not (folder / "fire.json").exists() and (folder / "fire-edited.json").exists()
