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
        assert empty == {"ok": True, "mac": False, "keeps": False, "stamp": None, "keys": {}}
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


def test_focus_alone_keeps_the_stamp(tmp_path):
    """A click on another tab or pane, a voice turn or an agent moving focus on the Mac changes no arrangement: the keys
    keep the latest, the stamp stays, so an iPad the user rearranged since keeps its own. Opening, closing or moving a
    chat is a new stamp."""
    layout = pane_layout.PaneLayout(tmp_path)

    def panes(tabs, active, focused="g1", group_focus="main"):
        split = {"groups": {"g1": {"id": "g1", "activeTabId": active, "tabOrder": tabs, "recentTabIds": [active]},
                            "g2": {"id": "g2", "activeTabId": "c9", "tabOrder": ["c9"], "recentTabIds": ["c9"]}},
                 "layout": {"type": "split", "direction": "horizontal", "first": {"type": "leaf", "groupId": "g1"},
                            "second": {"type": "leaf", "groupId": "g2"}, "ratio": 0.5},
                 "focusedGroupId": focused}
        groups = {"main": {"kind": "workspace", "workspaceKey": "w1"}, "windows": [],
                  "layout": {"type": "leaf", "groupId": "main"}, "focused": group_focus}
        return {"fire.split-layout.ws:w1": json.dumps(split), "fire.split-layout.groups": json.dumps(groups)}

    first = layout.put(panes(["c1", "c2"], "c1"))
    assert layout.put(panes(["c1", "c2"], "c2", focused="g2")) == first
    assert json.loads(layout.view()["keys"]["fire.split-layout.ws:w1"])["groups"]["g1"]["activeTabId"] == "c2"
    assert json.loads((tmp_path / pane_layout.FILE).read_text())["stamp"] == first
    opened = layout.put(panes(["c1", "c2", "c3"], "c3"))
    assert opened != first
    assert layout.put(panes(["c2", "c1", "c3"], "c3")) != opened, "the same chats in another order is another arrangement"
