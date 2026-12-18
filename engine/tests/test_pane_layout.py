"""The Mac's arrangement of panes, for a paired iPad to take (fire_engine/pane_layout.py): the Mac's window writes it, the
phone door only reads it, an agent can't write it, the stamp changes only when the arrangement does, and it is kept
across restarts. The rule the iPad applies to it is packages/transcript/test/pane-carry.test.mts."""

from __future__ import annotations

import json

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine import pane_layout
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane
from fire_engine.surface import SurfaceRelay

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}
MAC = {"fire.split-layout": '{"layout":{"type":"leaf","groupId":"g1"}}', "fire.split-layout.groups": '{"focused":"main"}'}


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


def test_the_mac_writes_and_the_ipad_reads(tmp_path):
    relay = SurfaceRelay(doors=["fire", "phone"])
    mac, ipad = _door(tmp_path, "fire", relay), _door(tmp_path, "phone", relay)
    with mac, ipad:
        empty = ipad.get("/api/panes/layout").json()
        assert empty == {"ok": True, "mac": False, "stamp": None, "keys": {}}
        assert mac.get("/api/panes/layout").json()["mac"] is True

        first = mac.put("/api/panes/layout", json={"keys": MAC}, headers=ORIGIN).json()
        assert first["ok"] and first["stamp"]
        seen = ipad.get("/api/panes/layout").json()
        assert seen["stamp"] == first["stamp"] and seen["keys"] == MAC

        # The Mac sends the same arrangement again (a reload, a press that changed nothing): the stamp stays.
        assert mac.put("/api/panes/layout", json={"keys": MAC}, headers=ORIGIN).json()["stamp"] == first["stamp"]
        # The Mac rearranged: a new stamp.
        moved = {**MAC, "fire.split-layout": '{"layout":{"type":"leaf","groupId":"g2"}}'}
        assert mac.put("/api/panes/layout", json={"keys": moved}, headers=ORIGIN).json()["stamp"] != first["stamp"]

        # One way: the iPad's arrangement never goes back, and an agent's token can't write it.
        refused = ipad.put("/api/panes/layout", json={"keys": {"fire.split-layout": "{}"}}, headers=ORIGIN)
        assert refused.status_code == 403
        agent = mac.put("/api/panes/layout", json={"keys": {"fire.split-layout": "{}"}},
                        headers={**ORIGIN, "Authorization": "Bearer agent"})
        assert agent.status_code in (401, 403)
        assert ipad.get("/api/panes/layout").json()["keys"] == moved


def test_only_pane_keys_and_kept_across_restarts(tmp_path):
    mac = _door(tmp_path, "fire", SurfaceRelay(doors=["fire"]))
    with mac:
        bad = mac.put("/api/panes/layout", json={"keys": {"fire.theme": "dark"}}, headers=ORIGIN)
        assert bad.status_code == 400
        stamp = mac.put("/api/panes/layout", json={"keys": MAC}, headers=ORIGIN).json()["stamp"]
    again = pane_layout.PaneLayout(tmp_path)  # a restarted engine
    assert again.view() == {"stamp": stamp, "keys": MAC}
    assert json.loads((tmp_path / pane_layout.FILE).read_text())["stamp"] == stamp
