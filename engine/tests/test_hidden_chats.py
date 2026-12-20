"""Closing hides a chat, it never stops it.

The x on a pane tab and the side panel's close hide a chat: it leaves the door's panes and ordinary chat list, keeps
running (nothing reaches Orca), and sits in a "hidden" fold in its workspace. "Stop and close" is Orca's close and
drops it from the hidden set; so does a close Orca makes on its own side. The set lives in the engine
(state/hidden_chats.json), per door (the user's answer 2: an unqualified arrangement reaches the current door)."""

from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine.app import create_app
from fire_engine.chat_lifecycle import ChatLifecycle
from fire_engine.hidden_chats import GONE_GRACE_S, STATE_FILE, HiddenChats
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat, build_tree
from test_terminal_agents import agent_tab, plain
from test_chat_lifecycle import BASE, CLOSED_1, ORIGIN, REAL, WS_A, WS_B, ScriptedOrca, _workspaces

ORCA_WRITES = {"agentSession.close", "session.tabs.close", "agentSession.cancel", "agentSession.send"}


class Clock:
    def __init__(self) -> None:
        self.t = 1_800_000_000.0

    def __call__(self) -> float:
        return self.t


def make(tmp_path: Path, *, working: bool = False, door: str | None = None, store: HiddenChats | None = None,
         port: int = 8848):
    rpc = ScriptedOrca(working=working)
    lane = ChatLane(OrcaChat(rpc=rpc), allowed={THROWAWAY, CLOSED_1})
    lane.lifecycle = ChatLifecycle(opener=_no_open)
    lane.hidden_chats = store or HiddenChats(tmp_path)
    guard, _ = create_app(port=port, lane=lane, resources=FakeResources(), warm=False, name=door)
    return guard, rpc, lane


async def _no_open() -> None:
    return None


def _chat_ids(workspace: dict, key: str = "chats") -> list[str]:
    return [c["sessionId"] for c in workspace.get(key) or []]


def test_hiding_a_working_chat_asks_nothing_and_sends_nothing_to_orca(tmp_path):
    guard, rpc, _ = make(tmp_path, working=True)
    with TestClient(guard, base_url=BASE) as client:
        response = client.post(f"/api/chats/{THROWAWAY}/hide", json={}, headers=ORIGIN)
        assert response.status_code == 200, response.text
        assert response.json() == {"ok": True, "sessionId": THROWAWAY, "hidden": ["fire"]}
        assert not ORCA_WRITES & set(rpc.methods())                       # it keeps running: Orca is never told
        tree = client.get("/api/tree").json()
    workspace = _workspaces(tree)[WS_A]
    assert THROWAWAY not in _chat_ids(workspace)                           # out of the ordinary list (and the panes)
    hidden = workspace["hidden"]
    assert [c["sessionId"] for c in hidden] == [THROWAWAY]                 # in its workspace's hidden fold
    assert hidden[0]["state"] in {"idle", "working", "done", "blocked", "waiting"}   # the row keeps its status dot
    assert hidden[0]["selectable"] is True
    assert THROWAWAY not in _chat_ids(workspace, "closed")                 # hidden is not closed


AGENT = "agent:orca:term_1"


def terminal_chat(tmp_path, store=None):
    guard, rpc, lane = make(tmp_path, store=store)
    lane.allowed.update({AGENT, "agent:orca:shell"})
    terminals = [agent_tab(state="working"), plain(terminal="shell")]
    call = rpc.call

    async def with_terminals(method, params, **kwargs):
        reply = await call(method, params, **kwargs)
        if method == "session.tabs.listAll":
            reply["result"]["snapshots"][0]["tabs"].extend(terminals)
        return reply

    rpc.call = with_terminals
    return guard, rpc, terminals


def test_terminal_agent_hides_and_shows_without_stopping_the_terminal(tmp_path):
    guard, rpc, _ = terminal_chat(tmp_path)
    with TestClient(guard, base_url=BASE) as client:
        assert client.post("/api/chats/agent:orca:shell/hide", json={}, headers=ORIGIN).status_code == 404
        response = client.post(f"/api/chats/{AGENT}/hide", json={}, headers=ORIGIN)
        assert response.status_code == 200, response.text
        assert client.post(f"/api/chats/{AGENT}/show", json={}, headers=ORIGIN).status_code == 200
        assert AGENT in _chat_ids(_workspaces(client.get("/api/tree").json())[WS_A])
    assert not ORCA_WRITES.intersection(rpc.methods())
    assert not any(method.startswith("terminal.") for method in rpc.methods())


def test_hidden_terminal_agent_is_only_in_the_hidden_fold():
    snapshots = [{"worktree": WS_A, "tabs": [agent_tab(state="working")]}]
    workspace = _workspaces(build_tree(snapshots, [], [], hidden_chats={AGENT}))[WS_A]
    assert not workspace["chats"]
    assert _chat_ids(workspace, "hidden") == [AGENT]
    assert workspace["hidden"][0]["terminalAgent"]["handle"] == "term_1"
    assert workspace["hidden"][0]["state"] == "working"


def test_hidden_terminal_agent_stays_hidden_until_the_terminal_is_gone(tmp_path):
    clock = Clock()
    store = HiddenChats(tmp_path, now=clock)
    guard, _, terminals = terminal_chat(tmp_path, store)
    store.hide(AGENT, ["fire"])
    with TestClient(guard, base_url=BASE) as client:
        client.get("/api/tree")
        clock.t += GONE_GRACE_S + 1
        workspace = _workspaces(client.get("/api/tree").json())[WS_A]
        assert store.hidden_in("fire") == {AGENT}
        assert AGENT not in _chat_ids(workspace) and THROWAWAY in _chat_ids(workspace)
        terminals.clear()
        client.get("/api/tree")
        clock.t += GONE_GRACE_S + 1
        client.get("/api/tree")
        assert not store.hidden_in("fire")


def test_show_brings_it_back_into_the_ordinary_list(tmp_path):
    guard, rpc, _ = make(tmp_path)
    with TestClient(guard, base_url=BASE) as client:
        client.post(f"/api/chats/{THROWAWAY}/hide", json={}, headers=ORIGIN)
        shown = client.post(f"/api/chats/{THROWAWAY}/show", json={}, headers=ORIGIN)
        assert shown.status_code == 200 and shown.json() == {"ok": True, "sessionId": THROWAWAY, "hidden": []}
        workspace = _workspaces(client.get("/api/tree").json())[WS_A]
    assert THROWAWAY in _chat_ids(workspace) and not workspace.get("hidden")
    assert not ORCA_WRITES & set(rpc.methods())


def test_the_set_lives_in_the_engines_state_folder(tmp_path):
    guard, _, _ = make(tmp_path)
    with TestClient(guard, base_url=BASE) as client:
        client.post(f"/api/chats/{THROWAWAY}/hide", json={}, headers=ORIGIN)
        listed = client.get("/api/hidden").json()
    assert listed["door"] == "fire" and [h["sessionId"] for h in listed["hidden"]] == [THROWAWAY]
    saved = json.loads((tmp_path / STATE_FILE).read_text())
    assert saved["version"] == 1 and saved["hidden"][THROWAWAY]["doors"] == ["fire"]
    assert HiddenChats(tmp_path).hidden_in("fire") == {THROWAWAY}           # a restart reads it back
    assert not [p for p in tmp_path.iterdir() if p.name != STATE_FILE]       # written whole (no temp file left)


def test_the_default_store_is_fire_engine_state(tmp_path, monkeypatch):
    store = HiddenChats()
    assert store.path == Path(os.environ["FIRE_STATE"]) / STATE_FILE


def test_hiding_reaches_the_current_door_only_unless_doors_are_named(tmp_path):
    store = HiddenChats(tmp_path)
    fire, _, _ = make(tmp_path, door="fire", store=store)
    myapp, _, _ = make(tmp_path, door="myapp", store=store, port=8847)
    with TestClient(fire, base_url=BASE) as f, TestClient(myapp, base_url="http://127.0.0.1:8847") as b:
        f.post(f"/api/chats/{THROWAWAY}/hide", json={}, headers=ORIGIN)
        assert THROWAWAY not in _chat_ids(_workspaces(f.get("/api/tree").json())[WS_A])
        assert THROWAWAY in _chat_ids(_workspaces(b.get("/api/tree").json())[WS_A])   # the other app still lists it
        both = f.post(f"/api/chats/{THROWAWAY}/hide", json={"doors": ["fire", "myapp"]}, headers=ORIGIN)
        assert both.json()["hidden"] == ["fire", "myapp"]
        assert THROWAWAY not in _chat_ids(_workspaces(b.get("/api/tree").json())[WS_A])
        shown = b.post(f"/api/chats/{THROWAWAY}/show", json={}, headers={"Origin": "http://127.0.0.1:8847"})
        assert shown.json()["hidden"] == ["fire"]                                   # shown in the other app, still hidden in Fire


def test_stop_and_close_drops_it_from_the_hidden_set(tmp_path):
    guard, rpc, lane = make(tmp_path, working=True)
    with TestClient(guard, base_url=BASE) as client:
        client.post(f"/api/chats/{THROWAWAY}/hide", json={}, headers=ORIGIN)
        refused = client.post(f"/api/chats/{THROWAWAY}/close", json={}, headers=ORIGIN)
        assert refused.status_code == 409 and refused.json()["needsConfirm"] is True   # still asks when working
        assert lane.hidden_chats.hidden_in("fire") == {THROWAWAY}
        closed = client.post(f"/api/chats/{THROWAWAY}/close", json={"stop": True}, headers=ORIGIN)
        assert closed.status_code == 200 and closed.json()["stopped"] is True
        assert lane.hidden_chats.hidden_in("fire") == set()
        workspace = _workspaces(client.get("/api/tree").json())[WS_A]
    assert THROWAWAY in _chat_ids(workspace, "closed") and not workspace.get("hidden")


def test_a_chat_orca_closes_on_its_own_drops_out_after_a_second_look(tmp_path):
    clock = Clock()
    store = HiddenChats(tmp_path, now=clock)
    guard, rpc, _ = make(tmp_path, store=store)
    with TestClient(guard, base_url=BASE) as client:
        client.post(f"/api/chats/{THROWAWAY}/hide", json={}, headers=ORIGIN)
        rpc.open.pop(THROWAWAY)                                   # Orca closed it (its own close button)
        client.get("/api/tree")
        assert store.hidden_in("fire") == {THROWAWAY}             # one read is not enough (Orca may be restarting)
        clock.t += GONE_GRACE_S + 1
        client.get("/api/tree")
        assert store.hidden_in("fire") == set()
        rpc.open[THROWAWAY] = WS_A                                # reopened later: an ordinary chat again
        workspace = _workspaces(client.get("/api/tree").json())[WS_A]
    assert THROWAWAY in _chat_ids(workspace) and not workspace.get("hidden")


def test_a_chat_seen_again_within_the_grace_stays_hidden(tmp_path):
    clock = Clock()
    store = HiddenChats(tmp_path, now=clock)
    store.hide(THROWAWAY, ["fire"])
    store.prune(set())                                            # an empty listAll is no evidence at all
    store.prune({"someone_else"})
    clock.t += GONE_GRACE_S / 2
    store.prune({THROWAWAY})                                      # back: the gone mark is forgotten
    clock.t += GONE_GRACE_S
    store.prune({"someone_else"})
    assert store.hidden_in("fire") == {THROWAWAY}


def test_reopening_a_closed_chat_does_not_bring_it_back_hidden(tmp_path):
    guard, _, lane = make(tmp_path)
    lane.hidden_chats.hide(CLOSED_1, ["fire"])
    with TestClient(guard, base_url=BASE) as client:
        assert client.post(f"/api/chats/{CLOSED_1}/reopen", headers=ORIGIN).status_code == 200
    assert lane.hidden_chats.hidden_in("fire") == set()


def test_only_open_allowed_chats_hide_and_writes_need_the_pages_origin(tmp_path):
    guard, rpc, _ = make(tmp_path)
    with TestClient(guard, base_url=BASE) as client:
        assert client.post(f"/api/chats/{REAL}/hide", json={}, headers=ORIGIN).status_code == 403
        assert client.post(f"/api/chats/{CLOSED_1}/hide", json={}, headers=ORIGIN).status_code == 404   # not open
        assert client.post(f"/api/chats/{THROWAWAY}/hide", json={}).status_code == 403                   # no Origin
        bad = client.post(f"/api/chats/{THROWAWAY}/hide", json={"doors": "fire"}, headers=ORIGIN)
        assert bad.status_code == 400
        assert client.get("/api/hidden").json()["hidden"] == []


def test_a_workspace_whose_chats_are_all_hidden_is_still_listed():
    snapshots = [{"worktree": WS_B, "tabs": [{"type": "agent-session", "sessionId": "codex_1", "agent": "codex",
                                              "chatStatus": {"state": "working"}}]}]
    worktrees = [{"id": WS_B, "repoId": "repo-1", "projectId": "repo:repo-1", "displayName": "wt-b"}]
    tree = build_tree(snapshots, worktrees, [], hidden_chats={"codex_1"})
    workspace = _workspaces(tree)[WS_B]
    assert workspace["chats"] == [] and [c["sessionId"] for c in workspace["hidden"]] == ["codex_1"]
    assert workspace["hidden"][0]["state"] == "working"
    plain = _workspaces(build_tree(snapshots, worktrees, []))[WS_B]
    assert "hidden" not in plain                                   # the tree's shape is unchanged when nothing is hidden


def test_select_none_lets_the_voice_go(tmp_path):
    # Hiding the chat the voice is on moves the voice to the chat in view, or to none. The page asks for
    # none with sessionId null; the lane lets go and says so on the event stream (chat_selected, chat null).
    from fire_engine.lane import ChatSelected

    guard, _, lane = make(tmp_path)
    events = lane.subscribe()
    with TestClient(guard, base_url=BASE) as client:
        assert client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN).status_code == 200
        assert lane.selected is not None
        while not events.empty():
            events.get_nowait()
        none = client.post("/api/chats/select", json={"sessionId": None}, headers=ORIGIN)
        assert none.status_code == 200 and none.json() == {"ok": True, "chat": None}
        assert lane.selected is None
        seen = [events.get_nowait() for _ in range(events.qsize())]
        assert any(isinstance(e, ChatSelected) and e.chat is None for e in seen)
        again = client.post("/api/chats/select", json={"sessionId": None}, headers=ORIGIN)
        assert again.status_code == 200                                                 # nothing to let go: fine
