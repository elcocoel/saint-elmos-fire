"""Closing hides a chat, it never stops it.

The x on a pane tab and the side panel's close hide a chat: it leaves the door's panes and ordinary chat list, keeps
running (nothing reaches Orca), and sits in a "hidden" fold in its workspace. "Stop and close" is Orca's close and
drops it from the hidden set; so does a close Orca makes on its own side. The set lives in the engine
(state/hidden_chats.json), per door (the user's answer 2: an unqualified arrangement reaches the current door)."""

from __future__ import annotations

import json
import os
from contextvars import copy_context
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine import pane_layout
from fire_engine.app import create_app
from fire_engine.chat_lifecycle import ChatLifecycle
from fire_engine.hidden_chats import GONE_GRACE_S, STATE_FILE, HiddenChats
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat, SendReceipt, build_tree
from fire_engine.paired_device import PairedDevice, paired_device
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


# ── who takes from whom: an iPad from the Mac, an iPhone from the Mac or an iPad, whichever was used last; nothing from
# an iPhone (hidden_chats.take, pane_layout.source). Each device has its own closed chats ──

PHONE_BASE = "http://127.0.0.1:8851"


def panes(group: str, front: str = "a") -> dict:
    return {"fire.split-layout": json.dumps({"layout": {"type": "leaf", "groupId": group}, "focusedGroupId": group,
                                             "groups": {group: {"tabOrder": ["a", "b"], "activeTabId": front}}})}


PANES = panes("g1")


class As:
    """The phone door as one paired device reaches it: its guard names the device (test_phone_door.py)."""

    def __init__(self, app, device: PairedDevice) -> None:
        self.app, self.device = app, device

    async def __call__(self, scope, receive, send):
        paired_device.set(self.device)
        await self.app(scope, receive, send)


@pytest.fixture
def world(tmp_path, monkeypatch):
    """The Mac's window, another app's door on the Mac and the phone door, with two iPads and two iPhones, on one
    engine's state."""
    monkeypatch.setattr("voice.capabilities.DEFAULT_STATE_ROOT", tmp_path)
    store = HiddenChats(tmp_path)
    mac, _, mac_lane = make(tmp_path, door="fire", store=store)
    door, _, lane = make(tmp_path, door="phone", store=store, port=8851)
    app, _, _ = make(tmp_path, door="myapp", store=store, port=8847)
    clients = SimpleNamespace(store=store, root=tmp_path, mac_lane=mac_lane, lane=lane, mac=TestClient(mac, base_url=BASE),
                              app=TestClient(app, base_url="http://127.0.0.1:8847"))
    for name in ("ipad", "ipad2", "iphone", "iphone2"):
        setattr(clients, name, TestClient(As(door, PairedDevice(name, name.startswith("iphone"))), base_url=PHONE_BASE))
    with clients.mac, clients.ipad, clients.app:
        yield clients


def origin(client: TestClient) -> dict:
    return {"Origin": str(client.base_url).rstrip("/")}


def press(client: TestClient, what: str, body: dict | None = None):
    return client.post(f"/api/chats/{THROWAWAY}/{what}", json=body or {}, headers=origin(client))


def stamp(client: TestClient) -> str | None:
    return client.get("/api/panes/layout?opening=1").json()["stamp"]


def shown(client: TestClient) -> dict:
    return client.get("/api/panes/layout?opening=1").json()["keys"]


def take(client: TestClient) -> int:
    return client.post("/api/panes/taken", json={"stamp": stamp(client)}, headers=origin(client)).status_code


def send(client: TestClient, keys: dict, used: bool = False):
    return client.put("/api/panes/layout", json={"keys": keys, "used": used}, headers=origin(client))


def use(client: TestClient) -> int:
    return client.post("/api/panes/used", headers=origin(client)).status_code


def lists_it(client: TestClient) -> bool:
    return THROWAWAY in _chat_ids(_workspaces(client.get("/api/tree").json())[WS_A])


def test_a_chat_closed_on_the_mac_is_closed_on_the_ipad_once_it_takes_the_macs_state(world):
    mac, ipad = world.mac, world.ipad
    first = send(mac, PANES).json()["stamp"]
    assert take(ipad) == 200
    press(mac, "hide")
    assert stamp(ipad) != first                                            # a close is a change to take, in a pane or not
    assert lists_it(ipad)                                                  # not before it takes it, as the panes
    assert take(ipad) == 200 and not lists_it(ipad)
    press(mac, "show")                                                     # brought back on the Mac: the same way
    assert not lists_it(ipad)
    assert take(ipad) == 200 and lists_it(ipad)


def test_another_app_on_the_mac_takes_fires_closed_chats_when_it_opens_and_not_before(world):
    mac, app = world.mac, world.app
    press(mac, "hide")                                                     # closed before the app first took anything
    send(mac, PANES)
    assert shown(app) == PANES and take(app) == 200 and not lists_it(app)
    first = stamp(app)
    press(mac, "show")
    assert not lists_it(app) and stamp(app) != first                       # nothing follows while it is open
    assert take(app) == 200 and lists_it(app)                              # it opens again: open there too
    press(mac, "hide")
    assert lists_it(app)
    assert take(app) == 200 and not lists_it(app)
    assert not lists_it(world.mac)


def test_another_app_has_nothing_to_take_but_as_it_opens(world):
    send(world.mac, PANES)
    asked = world.app.get("/api/panes/layout").json()                      # a return, or a page built before this
    assert (asked["stamp"], asked["keys"], asked["mac"], asked["keeps"]) == (None, {}, False, False)
    assert shown(world.app) == PANES
    for device in (world.ipad, world.iphone):                              # a device takes on a return too
        assert device.get("/api/panes/layout").json()["keys"] == PANES


def test_an_app_limited_to_a_folder_takes_the_closed_chats_and_no_panes(tmp_path, monkeypatch, world):
    lane = ChatLane(OrcaChat(rpc=ScriptedOrca(working=False)), allowed={THROWAWAY})
    lane.lifecycle, lane.hidden_chats = ChatLifecycle(opener=_no_open), world.store
    limited, _ = create_app(port=8846, lane=lane, resources=FakeResources(), warm=False, name="desk",
                            modules=[SimpleNamespace(name="desk", desk_folder=str(tmp_path), mount=lambda app: None)])
    press(world.mac, "hide")
    send(world.mac, PANES)
    with TestClient(limited, base_url="http://127.0.0.1:8846") as desk:
        assert desk.get("/api/panes/layout").json()["stamp"] is None
        answer = desk.get("/api/panes/layout?opening=1").json()
        assert answer["panes"] is False and answer["keys"] == {} and answer["stamp"]
        assert take(desk) == 200 and not lists_it(desk)


def test_what_another_app_closes_or_brings_back_stays_there(world):
    mac, app = world.mac, world.app
    send(mac, PANES)
    take(app)
    kept = mac.get("/api/panes/layout").json()
    assert press(app, "hide").json()["hidden"] == ["myapp"]
    assert not lists_it(app) and lists_it(mac) and lists_it(world.ipad)
    assert mac.get("/api/hidden").json()["hidden"] == [] and mac.get("/api/panes/layout").json() == kept
    press(mac, "hide")
    take(app)
    record, stamped = HiddenChats(world.root)._load()[THROWAWAY]["hiddenAt"], stamp(mac)
    assert press(app, "show").json()["hidden"] == ["fire"] and lists_it(app) and not lists_it(mac)
    world.store._now = lambda: 1_900_000_000.0
    press(app, "hide")
    assert HiddenChats(world.root)._load()[THROWAWAY]["hiddenAt"] == record and stamp(mac) == stamped
    for doors in (["fire"], ["fire", "myapp"]):                            # nor by naming Fire's window
        assert press(app, "show", {"doors": doors}).status_code == 403
        assert press(app, "hide", {"doors": doors}).status_code == 403
    assert not lists_it(mac)
    assert send(app, panes("on-app")).status_code == 403 and use(app) == 403   # its panes are kept nowhere
    assert mac.get("/api/panes/layout").json()["keys"] == PANES


def test_an_apps_own_closes_go_with_its_next_take(world):
    send(world.mac, PANES)
    take(world.app)
    press(world.app, "hide")
    world.store._entries = None                                            # also after a restart
    assert not lists_it(world.app)
    send(world.mac, panes("g2"))
    assert not lists_it(world.app)
    take(world.app)
    assert lists_it(world.app)


def test_a_chat_marked_closed_in_another_app_by_hand_opens_there_once_fire_reopened_it(tmp_path, world):
    (tmp_path / STATE_FILE).write_text(json.dumps({"version": 1, "hidden": {
        THROWAWAY: {"doors": ["fire", "myapp"], "hiddenAt": 1}, CLOSED_1: {"doors": ["phone"], "hiddenAt": 2}}}))
    world.store.invalidate()
    send(world.mac, PANES)
    assert not lists_it(world.app)
    press(world.mac, "show")
    assert take(world.app) == 200 and lists_it(world.app)
    assert HiddenChats(tmp_path)._load() == {CLOSED_1: {"doors": ["phone"], "hiddenAt": 2}}   # nobody else's touched


def test_what_a_device_closes_or_brings_back_reaches_no_other(world):
    send(world.mac, PANES)
    others = {"mac": world.mac, "ipad": world.ipad, "ipad2": world.ipad2, "iphone": world.iphone, "iphone2": world.iphone2}
    for client in list(others.values())[1:]:
        take(client)
    kept = world.mac.get("/api/panes/layout").json()
    for name, client in others.items():
        if name == "mac":
            continue
        assert press(client, "hide").json()["hidden"] == ["phone"]
        assert {n for n, c in others.items() if not lists_it(c)} == {name}
        assert HiddenChats(world.root).view("fire") == []                  # also as kept
        assert press(client, "show").json()["hidden"] == []
        assert all(lists_it(c) for c in others.values())
    assert world.mac.get("/api/panes/layout").json() == kept               # the Mac's panes and their stamp as they were
    press(world.mac, "hide")
    record = world.mac.get("/api/hidden").json()["hidden"]
    for client in (world.ipad, world.iphone):
        take(client)
        press(client, "show")
        assert lists_it(client) and not lists_it(world.mac)
        press(client, "hide")
        for doors in (["fire"], ["fire", "phone"]):                        # nor by naming the Mac's window
            assert press(client, "show", {"doors": doors}).status_code == 403
            assert press(client, "hide", {"doors": doors}).status_code == 403
    assert world.mac.get("/api/hidden").json()["hidden"] == record


def test_a_devices_own_closes_last_until_it_takes_a_newer_state(world):
    send(world.mac, PANES)
    take(world.ipad)
    press(world.ipad, "hide")
    take(world.ipad2)
    assert not lists_it(world.ipad) and lists_it(world.ipad2)              # another iPad's take is its own
    world.store._entries = None                                            # also after a restart
    assert not lists_it(world.ipad)
    send(world.mac, panes("g2"))
    assert not lists_it(world.ipad)
    take(world.ipad)
    assert lists_it(world.ipad)                                            # the Mac's state again, where it is open


def test_an_iphone_takes_from_the_one_used_last(world):
    mac, ipad, iphone = world.mac, world.ipad, world.iphone
    send(mac, PANES)
    take(ipad)
    press(ipad, "hide")
    send(ipad, panes("on-ipad"))
    assert shown(iphone) == PANES                                          # nothing used yet: the Mac's
    assert use(ipad) == 200
    from_ipad = stamp(iphone)
    assert shown(iphone) == panes("on-ipad") and take(iphone) == 200
    assert not lists_it(iphone) and lists_it(mac)                          # with the chats closed there
    assert shown(ipad) == PANES and shown(world.ipad2) == PANES            # an iPad still takes from the Mac alone
    assert use(mac) == 200
    assert shown(iphone) == PANES and stamp(iphone) != from_ipad
    assert take(iphone) == 200 and lists_it(iphone) and not lists_it(ipad)
    use(ipad)
    send(world.ipad2, panes("second"))
    use(world.ipad2)                                                       # of two iPads, the one used last
    assert shown(iphone) == panes("second")
    restarted = pane_layout.PaneLayout(world.root)
    assert restarted.source(PairedDevice("iphone", True))[0] == "ipad2"
    world.store.forget_device("ipad2")                                     # removed: the one used before it
    pane_layout.store(world.root).forget_device("ipad2")
    assert shown(iphone) == panes("on-ipad")


def test_an_agent_at_work_or_an_open_app_is_not_use(world):
    mac, ipad, iphone = world.mac, world.ipad, world.iphone
    send(mac, PANES)
    send(ipad, panes("on-ipad"))
    use(ipad)
    taken = stamp(iphone)
    send(mac, panes("moved-by-an-agent"))                                  # the Mac's panes change with nobody there
    ipad.get("/api/tree"), mac.get("/api/tree")
    assert mac.post("/api/panes/used", headers={**origin(mac), "Authorization": "Bearer agent"}).status_code in (401, 403)
    assert stamp(iphone) == taken and shown(iphone) == panes("on-ipad")
    send(ipad, panes("on-ipad", front="b"))                                # another chat in front, by itself
    assert stamp(iphone) == taken
    use(ipad)                                                              # and used there: that chat is the one in front
    assert stamp(iphone) != taken


def test_a_message_the_user_sends_is_use(world):
    send(world.mac, PANES)
    send(world.ipad, panes("on-ipad"))
    body = {"text": "hello", "sessionId": THROWAWAY, "resend": True}

    async def sent(session_id, text, **_):
        return SendReceipt(ok=True, client_operation_id="op", user_item_id="item", error=None)

    for lane in (world.lane, world.mac_lane):
        lane._chat.send = sent
    assert world.ipad.post("/api/turn", json=body, headers=origin(world.ipad)).status_code == 200
    assert shown(world.iphone) == panes("on-ipad")
    assert world.mac.post("/api/turn", json=body, headers=origin(world.mac)).status_code == 200
    assert shown(world.iphone) == PANES
    world.iphone.post("/api/turn", json=body, headers=origin(world.iphone))
    assert shown(world.iphone) == PANES and shown(world.iphone2) == PANES


def test_the_iphones_chat_in_front_follows_the_users_not_the_ipads_stamp(world):
    mac, ipad, iphone = world.mac, world.ipad, world.iphone
    send(mac, PANES)
    use(mac)
    for_ipad, for_iphone = stamp(ipad), stamp(iphone)
    use(mac)                                                               # used with nothing changed: nothing to take
    assert stamp(iphone) == for_iphone
    send(mac, panes("g1", front="b"), used=True)
    assert stamp(ipad) == for_ipad and stamp(iphone) != for_iphone


def test_nothing_is_kept_of_an_iphone(world):
    send(world.mac, PANES)
    assert send(world.iphone, panes("on-iphone")).status_code == 403 and use(world.iphone) == 403
    answers = {n: getattr(world, n).get("/api/panes/layout").json() for n in ("mac", "ipad", "iphone")}
    assert {n: (a["mac"], a["keeps"]) for n, a in answers.items()} == {"mac": (True, True), "ipad": (False, True), "iphone": (False, False)}
    assert "on-iphone" not in (world.root / pane_layout.FILE).read_text()


def test_only_a_paired_device_takes_and_only_the_latest(world):
    old = send(world.mac, PANES).json()["stamp"]
    press(world.mac, "hide")
    for client in (world.ipad, world.iphone):
        assert client.post("/api/panes/taken", json={"stamp": old}, headers=origin(client)).status_code == 409
        assert client.post("/api/panes/taken", json={}, headers=origin(client)).status_code == 400
    assert take(world.mac) == 403


def test_a_device_starts_with_the_chats_closed_before_it_had_its_own(tmp_path):
    (tmp_path / STATE_FILE).write_text(json.dumps({"version": 1, "hidden": {
        "a": {"doors": ["fire"], "hiddenAt": 1}, "b": {"doors": ["phone"], "hiddenAt": 2},
        "c": {"doors": ["fire", "phone"], "hiddenAt": 3}, "d": {"doors": ["myapp"], "hiddenAt": 4}}}))

    def on(name, call):
        def run():
            paired_device.set(PairedDevice(name))
            return call(HiddenChats(tmp_path))
        return copy_context().run(run)

    assert on("ipad", lambda store: store.hidden_in("phone")) == {"a", "b", "c"}
    on("ipad", lambda store: store.show("a", ["phone"]))                   # brought back on the iPad: it stays back
    assert on("ipad", lambda store: store.hidden_in("phone")) == {"b", "c"}
    assert on("iphone", lambda store: store.hidden_in("phone")) == {"a", "b", "c"}
    HiddenChats(tmp_path).hide("e", ["fire", "phone"])                     # this machine naming the phones: every one
    assert "e" in on("ipad", lambda store: store.hidden_in("phone")) & on("iphone", lambda store: store.hidden_in("phone"))
    HiddenChats(tmp_path).forget("b")                                      # stopped and closed: out everywhere
    assert on("ipad", lambda store: store.hidden_in("phone")) == {"c", "e"}
    assert HiddenChats(tmp_path).hidden_in("fire") == {"a", "c", "e"} and HiddenChats(tmp_path).hidden_in("myapp") == {"d"}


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
