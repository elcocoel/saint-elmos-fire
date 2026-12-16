"""A "coordinator" is a relationship the home supplies or the user named, remembered.

The user names it once ("A and B work for the coordinator", "X is a coordinator"); the engine keeps it for every door
(state/chat_roles.json), so "only show the coordinators" can be done again tomorrow without asking. Chats nobody named
stay unclassified: the page leaves them in place and the agent asks about them once."""

from __future__ import annotations

import json

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine.app import create_app
from fire_engine.chat_roles import STATE_FILE, ChatRoles
from fire_engine.lane import ChatLane

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}
COORD, WORKER_A, WORKER_B = "claude_coord", "codex_a", "claude_b"


def test_naming_workers_remembers_them_and_their_coordinator(tmp_path):
    roles = ChatRoles(tmp_path)
    roles.name([WORKER_A, WORKER_B], "worker", coordinator=COORD)
    view = roles.view()
    assert view[WORKER_A] == {"role": "worker", "coordinator": COORD, "by": "user"}
    assert view[COORD] == {"role": "coordinator", "coordinator": None, "by": "user"}  # naming workers names their lead
    again = ChatRoles(tmp_path)  # a restart reads it back
    assert again.view() == view
    saved = json.loads((tmp_path / STATE_FILE).read_text())
    assert set(saved["chats"]) == {COORD, WORKER_A, WORKER_B}


def test_a_new_name_replaces_the_old_and_forget_removes_it(tmp_path):
    roles = ChatRoles(tmp_path)
    roles.name([WORKER_A], "worker", coordinator=COORD)
    roles.name([WORKER_A], "coordinator")
    assert roles.view()[WORKER_A] == {"role": "coordinator", "coordinator": None, "by": "user"}
    roles.forget([WORKER_A, "nobody"])
    assert WORKER_A not in roles.view()


def test_a_chat_cannot_work_for_itself(tmp_path):
    roles = ChatRoles(tmp_path)
    try:
        roles.name([COORD], "worker", coordinator=COORD)
    except ValueError:
        pass
    else:
        raise AssertionError("a chat named as its own coordinator was accepted")


def test_one_store_for_every_door_of_the_engine(tmp_path):
    assert ChatRoles.shared(tmp_path) is ChatRoles.shared(tmp_path)


def test_the_routes_read_name_and_forget(tmp_path):
    from fire_engine.chat_voices import ChatVoices

    lane = ChatLane(_NoOrca(), allowed=None)
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False,
                          chat_voices=ChatVoices(state_root=tmp_path))
    with TestClient(guard, base_url=BASE) as client:
        assert client.get("/api/roles").json() == {"ok": True, "roles": {}}
        bad = client.post("/api/roles", json={"chats": [WORKER_A], "role": "boss"}, headers=ORIGIN)
        assert bad.status_code == 400
        named = client.post("/api/roles", json={"chats": [WORKER_A, WORKER_B], "role": "worker", "coordinator": THROWAWAY},
                            headers=ORIGIN)
        assert named.status_code == 200, named.text
        assert named.json()["roles"][WORKER_B]["coordinator"] == THROWAWAY
        forgot = client.post("/api/roles/forget", json={"chats": [WORKER_B]}, headers=ORIGIN)
        assert WORKER_B not in forgot.json()["roles"] and WORKER_A in forgot.json()["roles"]
    assert (tmp_path / STATE_FILE).is_file()


class _NoOrca:
    async def list_chats(self):
        return []

    async def close(self):
        return None
