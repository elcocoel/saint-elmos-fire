"""The themes the user made: files per user, beside the roster, never changing it.

The engine keeps the files; the page compiles them. Every test uses a scratch Fire folder."""

from __future__ import annotations

import json
import os
import stat

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine import theme_routes
from fire_engine.theme_routes import MAX_BODY, themes_folder

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}

COKE = {"name": "Coca-Cola", "base": "pitch", "modes": {"dark": {"core": {"accent": "#e50009"}}}}


class _NoOrca:
    async def list_chats(self):
        return []

    async def close(self):
        return None


def _client(monkeypatch, tmp_path, shipped: bool = False):
    monkeypatch.setenv("FIRE_DIR", str(tmp_path / "fire"))
    if not shipped:  # the user's own themes alone; the shipped ones have their own test
        monkeypatch.setattr(theme_routes, "SHIPPED", tmp_path / "no-shipped-themes")
    lane = ChatLane(_NoOrca(), allowed={THROWAWAY})
    guard, _app = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False, name="fire")
    return TestClient(guard, base_url=BASE)


def test_a_theme_is_kept_in_the_fire_folder_owner_only(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    assert client.get("/api/themes").json()["themes"] == []
    answer = client.put("/api/themes/coca-cola", json=COKE, headers=ORIGIN)
    assert answer.status_code == 200, answer.text
    path = tmp_path / "fire" / "themes" / "coca-cola.json"
    assert answer.json() == {"ok": True, "id": "coca-cola", "path": str(path)}
    assert json.loads(path.read_text())["name"] == "Coca-Cola"
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(path.parent).st_mode) == 0o700
    listed = client.get("/api/themes").json()
    assert [t["id"] for t in listed["themes"]] == ["coca-cola"]
    assert client.get("/api/themes/coca-cola").json()["theme"]["modes"]["dark"]["core"]["accent"] == "#e50009"


def test_the_version_changes_when_a_theme_does_and_a_hand_written_file_is_listed(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    client.put("/api/themes/coca-cola", json=COKE, headers=ORIGIN)
    first = client.get("/api/themes").json()["version"]
    assert client.get("/api/themes").json()["version"] == first
    # An agent writes one itself, with no id: its file's name is its id.
    folder = tmp_path / "fire" / "themes"
    (folder / "steel.json").write_text(json.dumps({"name": "Steel", "base": "meridian"}))
    (folder / "broken.json").write_text("{not json")
    listed = client.get("/api/themes").json()
    assert listed["version"] != first
    assert {t["id"] for t in listed["themes"]} == {"coca-cola", "steel"}
    assert [u["file"] for u in listed["unreadable"]] == ["broken.json"]


def test_the_shipped_themes_are_never_replaced_and_ids_stay_in_the_folder(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    for bad in ("pitch", "saint-elmo", "Coca-Cola", "..", "a" * 49):
        answer = client.put(f"/api/themes/{bad}", json=COKE, headers=ORIGIN)
        assert answer.status_code in (400, 404, 405), (bad, answer.status_code)
    assert client.put("/api/themes/x", content=b"[1, 2]", headers={**ORIGIN, "Content-Type": "application/json"}).status_code == 400
    big = {"name": "Big", "pad": "x" * MAX_BODY}
    assert client.put("/api/themes/big", json=big, headers=ORIGIN).status_code == 413
    assert not (tmp_path / "fire" / "themes" / "pitch.json").exists()


def test_remove(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    client.put("/api/themes/coca-cola", json=COKE, headers=ORIGIN)
    assert client.delete("/api/themes/coca-cola", headers=ORIGIN).json() == {"ok": True, "removed": True}
    assert client.delete("/api/themes/coca-cola", headers=ORIGIN).json() == {"ok": True, "removed": False}
    assert client.get("/api/themes/coca-cola").status_code == 404


def test_without_a_fire_folder_they_live_in_the_engines_state(monkeypatch, tmp_path):
    monkeypatch.delenv("FIRE_DIR", raising=False)
    assert themes_folder(tmp_path / "state") == tmp_path / "state" / "themes"
    monkeypatch.setenv("FIRE_DIR", str(tmp_path / "me"))
    assert themes_folder(tmp_path / "state") == tmp_path / "me" / "themes"


def test_another_origin_cannot_write_one(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    answer = client.put("/api/themes/coca-cola", json=COKE, headers={"Origin": "https://example.com"})
    assert answer.status_code == 403
    assert not (tmp_path / "fire" / "themes" / "coca-cola.json").exists()


def test_the_shipped_themes_show_on_a_fresh_install_and_a_users_own_copy_takes_their_place(monkeypatch, tmp_path):
    # The app's made themes ship built in, so a fresh install lists them in Appearance, exactly as the files in
    # fire_engine/themes/ say: Fire's own in their order, then the classics by name. They come before the user's own; a user's file of the same id replaces one;
    # deleting it brings the shipped one back, and a shipped theme itself is never removed.
    client = _client(monkeypatch, tmp_path, shipped=True)
    listed = client.get("/api/themes").json()
    own = ["blood-guild", "guild-atlas", "raidguild", "riso", "solarpunk", "vaporwave", "deep-sea", "e-ink"]
    classics = ["ayu", "catppuccin", "dracula", "everforest", "flexoki", "gruvbox", "iceberg", "kanagawa", "melange",
                "night-owl", "nord", "one", "oxocarbon", "rose-pine", "solarized", "synthwave-84", "tokyo-night"]
    assert [t["id"] for t in listed["themes"]] == own + classics
    assert [t["id"] for t in listed["themes"] if t.get("group") == "Classics"] == classics
    assert listed["shipped"] == own + classics and listed["unreadable"] == []
    shipped = json.loads((theme_routes.SHIPPED / "raidguild.json").read_text())
    assert listed["themes"][2] == shipped and shipped["name"] == "RaidGuild" and shipped["base"] == "pitch"
    assert client.get("/api/themes/guild-atlas").json()["theme"]["name"] == "Guild Atlas"
    assert not (tmp_path / "fire" / "themes").exists()  # nothing written to the user's folder
    mine = {**shipped, "name": "My RaidGuild"}
    client.put("/api/themes/raidguild", json=mine, headers=ORIGIN)
    listed = client.get("/api/themes").json()
    assert [t["id"] for t in listed["themes"]] == [t for t in own + classics if t != "raidguild"] + ["raidguild"]
    assert listed["themes"][-1]["name"] == "My RaidGuild" and "raidguild" not in listed["shipped"]
    assert client.delete("/api/themes/raidguild", headers=ORIGIN).json() == {"ok": True, "removed": True}
    assert client.get("/api/themes/raidguild").json()["theme"]["name"] == "RaidGuild"
    assert client.delete("/api/themes/raidguild", headers=ORIGIN).json() == {"ok": True, "removed": False}
    assert (theme_routes.SHIPPED / "raidguild.json").is_file()


def test_a_users_file_that_says_a_shipped_id_stays_and_is_listed_once(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path, shipped=True)
    folder = tmp_path / "fire" / "themes"
    folder.mkdir(parents=True)
    # Theirs from before the app shipped one: under the same file name, or under another that says the same id.
    (folder / "gruvbox.json").write_text(json.dumps({"id": "gruvbox", "name": "My Gruvbox", "base": "pitch"}))
    (folder / "our-nord.json").write_text(json.dumps({"id": "nord", "name": "Our Nord", "base": "pitch"}))
    listed = client.get("/api/themes").json()
    ids = [t["id"] for t in listed["themes"]]
    assert len(ids) == len(set(ids)) == 25
    assert {t["id"]: t["name"] for t in listed["themes"] if t["id"] in ("gruvbox", "nord")} == {"gruvbox": "My Gruvbox", "nord": "Our Nord"}
    assert not {"gruvbox", "nord"} & set(listed["shipped"]) and len(listed["shipped"]) == 23
    assert json.loads((folder / "gruvbox.json").read_text())["name"] == "My Gruvbox"
