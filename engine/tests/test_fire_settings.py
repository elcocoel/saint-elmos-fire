"""Fire's own settings, the same on every device Fire is open on (fire_engine/fire_settings.py): one store per state
folder, shared by Fire's doors (the window, the phone door), kept across restarts, only the shared keys, and a change
reaches every open Fire page (not the other app's) on the socket it holds."""

from __future__ import annotations

import json

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine import fire_settings
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane
from fire_engine.surface import SurfaceRelay

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}


class _NoOrca:
    async def list_chats(self):
        return []

    async def close(self):
        return None


def _door(tmp_path, name, surface):
    lane = ChatLane(_NoOrca(), allowed={THROWAWAY})
    guard, _app = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False, name=name,
                             chat_voices=ChatVoices(tmp_path), surface=surface)
    return TestClient(guard, base_url=BASE)


def test_one_store_per_state_folder_kept_across_restarts(tmp_path):
    store = fire_settings.store(tmp_path)
    assert store is fire_settings.store(tmp_path)
    now, changed = store.apply({"switchboard:speech-pipeline": "kokoro", "constellation.appearance.mode": "dark"})
    assert now["revision"] == 1 and changed == {"switchboard:speech-pipeline": "kokoro", "constellation.appearance.mode": "dark"}
    assert store.apply({"switchboard:speech-pipeline": "kokoro"})[1] == {}, "the same value changes nothing"
    assert store.revision == 1
    again = fire_settings.FireSettings(tmp_path)  # a restarted engine
    assert again.view() == {"revision": 1, "values": {"constellation.appearance.mode": "dark", "switchboard:speech-pipeline": "kokoro"}}
    now, changed = again.apply({"constellation.appearance.mode": None})
    assert changed == {"constellation.appearance.mode": None} and now["values"] == {"switchboard:speech-pipeline": "kokoro"}
    assert json.loads((tmp_path / fire_settings.FILE).read_text())["revision"] == 2


def test_the_window_and_the_phone_door_share_it_and_follow_each_change_myapp_does_not(tmp_path):
    relay = SurfaceRelay(doors=["fire", "phone", "myapp"])
    window = _door(tmp_path, "fire", relay)
    phone = _door(tmp_path, "phone", relay)
    myapp = _door(tmp_path, "myapp", relay)
    pages = {door: relay.open(door, f"tab-{door}") for door in ("fire", "phone", "myapp")}

    assert window.get("/api/settings/shared", headers=ORIGIN).json() == {"ok": True, "revision": 0, "values": {}}
    assert myapp.get("/api/settings/shared", headers=ORIGIN).status_code == 404, "its settings are its own"

    answer = phone.post("/api/settings/shared", headers=ORIGIN,
                        json={"values": {"switchboard:speech-pipeline": "kokoro"}, "writer": "ipad"}).json()
    assert answer == {"ok": True, "revision": 1, "values": {"switchboard:speech-pipeline": "kokoro"}}
    assert window.get("/api/settings/shared", headers=ORIGIN).json()["values"] == {"switchboard:speech-pipeline": "kokoro"}
    frame = {"event": "shared_settings", "revision": 1, "values": {"switchboard:speech-pipeline": "kokoro"}, "writer": "ipad"}
    assert pages["fire"].queue.get_nowait() == frame
    assert pages["phone"].queue.get_nowait() == frame
    assert pages["myapp"].queue.empty()

    # The same value again: nothing to tell anyone.
    phone.post("/api/settings/shared", headers=ORIGIN, json={"values": {"switchboard:speech-pipeline": "kokoro"}})
    assert pages["fire"].queue.empty()


def test_only_the_shared_keys_as_text_of_bounded_size(tmp_path):
    window = _door(tmp_path, "fire", SurfaceRelay(doors=["fire"]))
    for body in ({"values": {"fire.panel-width": "300"}}, {"values": {}}, {"values": {"switchboard:voice-mode": 3}},
                 {"values": {"switchboard:voice-mode": "x" * (fire_settings.MAX_VALUE + 1)}}, {"nothing": True}):
        assert window.post("/api/settings/shared", headers=ORIGIN, json=body).status_code == 400, body
    assert not (tmp_path / fire_settings.FILE).exists()


def test_the_page_shares_the_same_keys():
    """The page's SHARED_KEYS (packages/surface/src/shared-settings.ts) are the engine's KEYS, the terminal's included."""
    import re
    from pathlib import Path

    source = (Path(__file__).resolve().parents[2] / "packages/surface/src/shared-settings.ts").read_text()
    block = source.split("export const SHARED_KEYS", 1)[1].split("];", 1)[0]
    page = set(re.findall(r"'([^']+)'", re.sub(r"//[^\n]*", "", block)))
    assert page == set(fire_settings.KEYS)
    assert {"fire.terminal.preferences", "fire.terminal.appearance"} <= page
    assert "fire.terminal.device" not in page
