"""GET /api/world and /api/commands (fire_engine/world_routes.py): the world model's shape, on a stand-in Orca.

Every /api/world answer is checked against packages/saint-elmo-contract/world/schema/world.schema.json, with the
contract's own registry (tools/world_check.py), so the engine and the check read one schema."""

from __future__ import annotations

import importlib.util
import json
import re

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeOrcaChat, FakeResources
from contract_support import PACKAGE
from fire_engine import world_routes
from fire_engine.app import create_app
from fire_engine.homes.routes import OrcaOnly
from fire_engine.lane import ChatLane

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
AGENT = {"Origin": BASE, "Authorization": "Bearer agent-token"}

_spec = importlib.util.spec_from_file_location("world_check", PACKAGE / "tools" / "world_check.py")
world_check = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(world_check)
REGISTRY = world_check.registry()
REF = world_check.validator(REGISTRY, "world.schema.json#/$defs/Ref")
ANSWER = world_check.validator(REGISTRY, "commands.schema.json#/$defs/Answer")
ENTITY = {kind: world_check.validator(REGISTRY, f"world.schema.json#/$defs/{name}")
          for kind, name in world_routes.KINDS.items()}


def assert_world(body: dict) -> None:
    """Every entry: a Ref the world accepts, and an entity its kind's definition accepts, with its home and source."""
    assert body["ok"] is True and isinstance(body["entities"], list)
    for entry in body["entities"]:
        ref, entity = entry["ref"], entry["entity"]
        assert not list(REF.iter_errors(ref)), ref
        errors = [e.message for e in ENTITY[ref["kind"]].iter_errors(entity)]
        assert not errors, (ref, errors)
        assert (entity["home"], entity["id"]) == (ref["home"], ref["id"])
        source = entity["source"]
        if source["via"] == "orca-call":
            assert source["via"] == "orca-call" and "." in source["name"]
        else:
            assert source["via"] == "engine" and source["name"].startswith("GET /api/")


@pytest.fixture
def served():
    chat = FakeOrcaChat()
    lane = ChatLane(chat, allowed={THROWAWAY})
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False, modules=[OrcaOnly(None)])
    with TestClient(guard, base_url=BASE) as client:
        yield client, chat, lane, app


# ── /api/world ──────────────────────────────────────────────────────────────


def test_world_holds_homes_workspaces_chats_and_doors_in_the_schema(served):
    client, *_ = served
    body = client.get("/api/world").json()
    assert_world(body)
    refs = {(e["ref"]["home"], e["ref"]["kind"], e["ref"]["id"]) for e in body["entities"]}
    assert ("orca", "home", "orca") in refs
    assert ("orca", "repo", "r1") in refs
    assert ("orca", "workspace", "r1::/tmp/Fire") in refs
    assert ("orca", "chat", THROWAWAY) in refs
    assert ("orca", "agentKind", "opencode") in refs
    assert ("fire", "door", "fire") in refs
    chat = next(e["entity"] for e in body["entities"] if e["ref"]["kind"] == "chat")
    assert (chat["workspace"], chat["status"], chat["agent"]) == ("r1::/tmp/Fire", "done", "opencode")
    # The stand-in has no usage meter: listed as unavailable with its reason, never an empty "all fine".
    assert [u["source"] for u in body["unavailable"]] == ["GET /api/usage"]


def test_world_scope_by_kind_and_home(served):
    client, *_ = served
    chats = client.get("/api/world", params={"kind": "chat"}).json()
    assert_world(chats)
    assert {e["ref"]["kind"] for e in chats["entities"]} == {"chat"} and chats["scope"]["kind"] == ["chat"]
    fire = client.get("/api/world", params={"home": "fire"}).json()
    assert_world(fire)
    assert {e["ref"]["kind"] for e in fire["entities"]} == {"door"}
    both = client.get("/api/world", params={"home": "orca", "kind": "home,workspace"}).json()
    assert {e["ref"]["kind"] for e in both["entities"]} == {"home", "workspace"}
    bad = client.get("/api/world", params={"kind": "chat,nonsense"})
    assert bad.status_code == 400 and bad.json()["code"] == "invalid_arguments"


def test_tree_projection_keeps_nesting_folds_and_unheard_in_the_schema():
    tree = {"capturedAt": 5, "projects": [
        {"id": "project:p1", "name": "P", "workspaces": [
            {"id": "w1", "name": "main", "status": "active", "lastActivityAt": 7, "unread": True, "pinned": False,
             "unregistered": False, "hiddenInOrca": True,
             "chats": [{"sessionId": "claude_a", "title": "A", "agent": "claude", "state": "working",
                        "background": True, "outcome": None, "lastActiveAt": 9, "unheard": True}],
             "hidden": [{"sessionId": "claude_h", "title": "H", "agent": "claude", "state": "odd-word"}],
             "closed": [{"sessionId": "codex_c", "title": "C", "agent": "codex"}],
             "children": [{"id": "w2", "name": "child", "status": None, "lastActivityAt": None, "chats": [],
                           "closed": [], "children": []}]}]},
        {"id": "other", "name": "Other", "workspaces": []}]}
    entries = world_routes.tree_entities("orca", tree, 1, "GET /api/tree")
    assert_world({"ok": True, "entities": entries})
    by = {(e["ref"]["kind"], e["ref"]["id"]): e["entity"] for e in entries}
    assert ("project", "project:p1") in by and not any(k == "repo" or i == "other" for k, i in by)
    assert by[("workspace", "w2")]["parent"] == "w1" and by[("workspace", "w1")]["flags"]["hiddenInHome"] is True
    assert by[("chat", "codex_c")]["closed"] is True
    assert "status" not in by[("chat", "claude_h")]  # not one of the contract's status words: kept raw only
    assert by[("notice", "claude_a:unheard")]["chat"] == "claude_a"
    assert by[("chat", "claude_a")]["source"]["version"] == 5


def test_usage_and_home_projections_in_the_schema():
    window = {"usedPercent": 40, "windowMinutes": 300, "resetsAt": 123, "resetDescription": None}
    usage = {"ok": True, "readAt": 77, "rateLimits": {"claude": {"provider": "claude", "session": window,
                                                                 "weekly": None}, "codex": None}}
    pools = world_routes.usage_entities(usage, 1)
    assert_world({"ok": True, "entities": pools})
    assert [p["entity"]["windows"] for p in pools] == [[{"name": "session", "usedPercent": 40, "windowMinutes": 300,
                                                         "resetsAt": 123}]]
    assert world_routes.usage_entities({"ok": True, "off": True}, 1) == []
    homes = world_routes.home_entities([
        {"id": "orca", "name": "Orca", "agent": "orca", "state": "not connected", "reason": "Orca isn't open.",
         "builtIn": True},
        {"id": "claude-code", "name": "Claude Code", "agent": "claude", "state": "waiting"}], 1)
    assert_world({"ok": True, "entities": homes})
    assert [h["entity"]["connection"] for h in homes] == ["notOpen", "waiting"]


# ── /api/commands ───────────────────────────────────────────────────────────


def _routes(app) -> list[tuple[set, re.Pattern]]:
    out = []
    for route in app.routes:
        methods = getattr(route, "methods", None)
        if methods and getattr(route, "path", None):
            out.append((methods, re.compile("^" + re.sub(r"\{[^}]+\}", "[^/]+", route.path) + "$")))
    return out


def test_discover_lists_every_available_family_command_and_each_route_exists(served):
    client, _, _, app = served
    body = client.get("/api/commands").json()
    assert body["ok"] is True and not list(ANSWER.iter_errors(body))
    listed = {c["name"]: c for c in body["result"]["commands"]}
    assert listed == {c["name"]: c for c in client.post("/api/commands", json={"operation": "discover"},
                                                      headers=ORIGIN).json()["result"]["commands"]}
    families = world_routes.load_commands()
    # This existing stand-in exposes the tree, not the administrative Orca socket.
    families = {name: entry for name, entry in families.items()
                if not world_routes.orca_world_admin.is_direct(entry) and not entry.get("home")}
    routes = world_routes.served_routes(app)
    expected = {n for n, e in families.items() if all(world_routes.has_route(routes, route) for route
                in [e["engine"], e.get("requiresRoute")] if route)}
    assert set(listed) == expected
    assert set(families) - expected == {
        "chats.acknowledge", "files.read", "files.stat", "chats.accountUsage",
        "agents.launchSettings", "agents.setLaunchSettings",
        "workspaces.activate", "workspaces.set", "workspaces.markRead", "workspaces.reorder",
        "projects.rename", "view.sidebar.configure",
        "chats.stopTask", "chats.command",
        "chats.restart", "chats.restartOffers", "chats.dismissRestartOffers",
        "chats.continueInterrupted", "chats.cancelUsageContinuation",
        "chats.autoName", "chats.fork", "chats.handoffStatus", "crew.address", "history.preview",
        "history.revealSavedLocation", "parties.open", "placement.activate", "placement.move", "placement.setProps", "workers.allowAutoClose",
        "workers.dockRead", "workers.dockStop", "workers.dockClear", "workers.answerApproval", "chats.stopAllTasks",
        "agentCliUpdate.check", "agentCliUpdate.run",
    }
    # The "/" list, a question's answer and cancel, going back to an earlier message, the goal, and an item's whole text,
    # are every app's: there without Orca too. That an agent is refused the answer and the cancel is tests/test_agent_cards.py's.
    assert {"chats.send", "chats.history", "chats.commands", "chats.answer", "chats.cancelRequest", "chats.rewind", "chats.goal", "chats.item", "view.read", "homes.list"} <= set(listed)
    routes = _routes(app)
    for name, c in listed.items():
        assert c["status"] in ("done", "partial") and c["support"] == {"state": "supported"}
        method, path = c["engine"].split(" ", 1)
        sample = re.sub(r"\{[^}]+\}", "x", path)
        assert any(method in ms and rx.match(sample) for ms, rx in routes), f"{name}: no route {c['engine']}"
    # From an agent, home writes are listed as denied (agency false for now); reads and Agency's own stay supported.
    agent = {c["name"]: c for c in client.get("/api/commands", headers=AGENT).json()["result"]["commands"]}
    assert agent["chats.send"]["support"]["state"] == "denied"
    assert agent["chats.history"]["support"]["state"] == "supported"
    assert agent["panes.split"]["support"]["state"] == "supported"


def test_fire_rail_seeds_each_home_and_saves_owner_changes(tmp_path, monkeypatch):
    import sqlite3
    from contextlib import closing

    from fire_engine import orca_live
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.homes.routes import Runtime
    from fire_engine.orca_home import OrcaHome

    monkeypatch.setattr(orca_live, "hub", lambda: object())
    runtime_file = tmp_path / "orca" / "runtime.json"
    db = runtime_file.parent / "profiles" / "demo" / "profile-state.db"
    db.parent.mkdir(parents=True)
    (runtime_file.parent / "orca-profile-index.json").write_text('{"activeProfileId":"demo"}')

    def native(values):
        with closing(sqlite3.connect(db)) as conn, conn:
            conn.execute("create table if not exists profile_state_documents (domain text primary key, payload text)")
            conn.execute("insert or replace into profile_state_documents values ('settings', ?)", (json.dumps(values),))

    native({"showSkillsButton": True, "showTasksButton": False})
    state = tmp_path / "state"
    home = OrcaHome(state, stand_in=True)
    home.runtime_json = runtime_file
    runtime = Runtime(tmp_path, state, address=BASE, orca_home=home)
    extra = {"id": "demo", "name": "Demo", "agent": "demo", "state": "connected", "sections": [
        {"id": "skills", "label": "Skills", "icon": "book", "view": "skills",
         "setting": {"key": "skills", "default": False}},
        {"id": "help", "label": "Help", "icon": "book", "view": "help"},
    ]}

    async def listing():
        return [home.entry(), extra, {**extra, "id": "offline", "state": "unreachable"}]

    async def downloads(_):
        return []

    monkeypatch.setattr(runtime.setup, "listing", listing)
    monkeypatch.setattr(runtime.setup, "downloads", downloads)
    monkeypatch.setattr(runtime.setup, "tick", lambda: None)
    chat = FakeOrcaChat()
    guard, _ = create_app(port=PORT, lane=ChatLane(chat, allowed={THROWAWAY}), resources=FakeResources(),
                          warm=False, modules=[runtime.module()], chat_voices=ChatVoices(state))
    guard.secret = "scratch-user-session"
    guard.agent_token = b"agent-token"
    name = "settings.rail.setVisibility"
    args = {"home": "demo", "section": "skills", "visible": True}
    command = {"operation": "invoke", "action": name, "arguments": args}

    def sections(client):
        rows = client.get("/api/homes").json()["homes"]
        return {row["id"]: {sec["id"]: sec.get("railVisible") for sec in row["sections"]} for row in rows}

    with TestClient(guard, base_url=BASE) as client:
        listed = client.get("/api/commands", headers=AGENT).json()["result"]["commands"]
        assert next(entry for entry in listed if entry["name"] == name)["support"]["state"] == "denied"
        assert client.post("/api/commands", headers=AGENT, json=command).json()["code"] == "action_unavailable"
        client.cookies.set("fire_session", "scratch-user-session")
        before = sections(client)
        assert before["orca"]["skills"] is True and before["orca"]["tasks"] is False
        assert before["orca"]["artifacts"] is True  # Fire has a screen for it; Orca's own "off" is its default
        assert before["demo"] == {"skills": False, "help": True}
        assert all(value is None for value in before["offline"].values())
        for invalid in ({}, {**args, "visible": "true"}, {**args, "section": "missing"}, {**args, "home": "offline"},
                        {**args, "extra": True}):
            refused = client.post("/api/commands", headers=ORIGIN, json={**command, "arguments": invalid}).json()
            assert refused["code"] == "invalid_arguments"
        saved = client.post("/api/commands", headers=ORIGIN, json=command).json()
        assert saved["ok"] and saved["result"]["view"] == args

        native({"showSkillsButton": False, "showTasksButton": True})
        artifacts = {"home": "orca", "section": "artifacts", "visible": False}
        native_after_edit = db.read_bytes()
        saved = client.post("/api/commands", headers=ORIGIN, json={**command, "arguments": artifacts}).json()
        assert saved["ok"] and db.read_bytes() == native_after_edit
        after = sections(client)
        assert after["demo"] == {"skills": True, "help": True}
        assert after["orca"] == {**before["orca"], "artifacts": False}
        assert_world(client.get("/api/world", params={"kind": "home"}).json())


def test_invoke_reaches_the_existing_handler(served):
    client, chat, *_ = served
    answer = client.post("/api/commands", json={"operation": "invoke", "action": "chats.options",
                                                "target": {"home": "orca", "kind": "chat", "id": THROWAWAY}},
                         headers=ORIGIN).json()
    assert not list(ANSWER.iter_errors(answer))
    assert answer["ok"] is True and answer["result"]["status"] == 200
    assert answer["result"]["view"] == client.get(f"/api/chats/{THROWAWAY}/options").json()
    # The handler's own checks stand: history without a cursor is the latest page (the thread view reads it),
    # and a malformed cursor comes back as FastAPI's 422, named.
    latest = client.post("/api/commands", json={"operation": "invoke", "action": "chats.history",
                                                "arguments": {"session_id": THROWAWAY}}, headers=ORIGIN).json()
    assert latest["ok"] is True and latest["result"]["status"] == 200
    history = client.post("/api/commands", json={"operation": "invoke", "action": "chats.history",
                                                 "arguments": {"session_id": THROWAWAY, "before": "soon"}},
                          headers=ORIGIN).json()
    assert (history["ok"], history["code"]) == (False, "invalid_arguments")
    assert history["message"].startswith("before: ")
    tree = client.post("/api/commands", json={"operation": "invoke", "action": "workspaces.list"}, headers=ORIGIN).json()
    assert tree["ok"] is True and tree["result"]["view"]["projects"][0]["id"] == "repo:r1"
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    sent = client.post("/api/commands", json={"operation": "invoke", "action": "chats.send",
                                              "arguments": {"text": "hello from the world"}}, headers=ORIGIN).json()
    assert sent["ok"] is True and [t for _, t in chat.sent] == ["hello from the world"]


def test_invoke_refusals_keep_agencys_shape(served):
    client, chat, *_ = served
    client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
    refused = client.post("/api/commands", json={"operation": "invoke", "action": "chats.send",
                                                 "arguments": {"text": "from an agent"}}, headers=AGENT).json()
    assert (refused["ok"], refused["code"]) == (False, "action_unavailable") and chat.sent == []
    missing = client.post("/api/commands", json={"operation": "invoke", "action": "chats.history"},
                          headers=ORIGIN).json()
    assert (missing["ok"], missing["code"]) == (False, "invalid_arguments") and "session_id" in missing["message"]
    unknown = client.post("/api/commands", json={"operation": "invoke", "action": "chats.nope"}, headers=ORIGIN).json()
    assert unknown["code"] == "action_unavailable"
    nothing = client.post("/api/commands", json={"operation": "invoke", "action": "chats.send", "arguments": {}},
                          headers=ORIGIN).json()
    assert (nothing["ok"], nothing["code"], nothing["result"]["status"]) == (False, "invalid_arguments", 400)
    # A view command goes to Agency's own route; with no page open, its own answer comes back as it is.
    view = client.post("/api/commands", json={"operation": "invoke", "action": "panes.split"}, headers=ORIGIN).json()
    assert view["ok"] is False and view["code"] == "surface_unavailable"
    for answer in (refused, missing, unknown, nothing, view):
        assert not list(ANSWER.iter_errors(answer)), answer
    bad = client.post("/api/commands", json={"operation": "explode"}, headers=ORIGIN)
    assert bad.status_code == 400 and bad.json()["code"] == "invalid_arguments"
    assert client.post("/api/commands", json={"operation": "discover"}).status_code == 403  # the guard, as ever


class TwoHomes:
    """/api/homes with Orca and a connected app (and one that's waiting), and the app's tree through the contract."""

    name = "homes"

    def mount(self, app) -> None:
        @app.get("/api/homes")
        async def homes():
            return {"homes": [{"id": "orca", "name": "Orca", "agent": "orca", "state": "connected", "builtIn": True},
                              {"id": "echo", "name": "Echo", "agent": "echo", "state": "connected"},
                              {"id": "later", "name": "Later", "agent": "later", "state": "waiting"}]}

        @app.get("/api/homes/{home_id}/tree")
        async def tree(home_id: str):
            assert home_id == "echo"  # a home that isn't connected is never asked
            return {"capturedAt": 3, "projects": [{"id": "echo~/tmp/e", "name": "e", "workspaces": [
                {"id": "echo~/tmp/e", "name": "e", "chats": [{"sessionId": "echo~s1", "title": "Hi", "agent": "echo",
                                                              "state": "idle"}], "children": []}]}]}


def test_world_reads_every_connected_home_through_the_contract():
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, _ = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False, modules=[TwoHomes()])
    with TestClient(guard, base_url=BASE) as client:
        body = client.get("/api/world").json()
        assert_world(body)
        refs = {(e["ref"]["home"], e["ref"]["kind"], e["ref"]["id"]) for e in body["entities"]}
        assert {("echo", "chat", "echo~s1"), ("echo", "workspace", "echo~/tmp/e"), ("orca", "chat", THROWAWAY),
                ("later", "home", "later")} <= refs
        assert next(e["entity"]["connection"] for e in body["entities"] if e["ref"]["id"] == "later") == "waiting"
        echo = client.get("/api/world", params={"home": "echo", "kind": "chat"}).json()
        assert [e["entity"]["source"]["name"] for e in echo["entities"]] == ["GET /api/homes/echo/tree"]


def test_world_chat_options_type_the_rows_rendered_by_the_picker(monkeypatch):
    from fire_engine import orca_live
    from fire_engine.orca_chat import options_view
    monkeypatch.setattr(orca_live, "_hub", orca_live.OrcaLive(None))
    view = options_view("codex_fixture", {"current": {"model": "m"}, "models": [
        {"id": "m", "serviceTiers": [{"value": "priority", "label": "Fast"}]}]})
    options = world_check.validator(REGISTRY, "world.schema.json#/$defs/ChatOptions")
    assert options.is_valid(view)
    view["settings"][0]["choices"][0]["value"] = False
    assert not options.is_valid(view)


def test_world_serves_terminal_and_git_worktree_data(served):
    client, chat, *_ = served

    recording = PACKAGE / "world" / "fixtures" / "terminals-git.jsonl"
    results = {row["what"]: row["payload"] for row in map(json.loads, recording.read_text().splitlines())}
    results["worktree.list"] = {"worktrees": [{"id": "scratch-worktree"}]}

    class ScratchRpc:
        async def call(self, method, params, **kwargs):
            return {"ok": True, "result": results[method], "_meta": {"runtimeId": "scratch-runtime"}}

    chat.rpc = ScratchRpc()
    response = client.get("/api/world", params={"home": "orca", "kind": "terminal,gitStatus"})
    assert response.status_code == 200
    body = response.json()
    assert body["unavailable"] == []
    entries = {entry["ref"]["kind"]: entry for entry in body["entities"]}
    terminal, git = entries["terminal"]["entity"], entries["gitStatus"]["entity"]
    assert (terminal["workspace"], terminal["incarnation"], terminal["state"]) == ("scratch-worktree", "scratch-incarnation", "running")
    assert terminal["source"]["runtimeId"] == "scratch-runtime"
    assert git["workspace"] == "scratch-worktree"
    assert git["entries"][0] == {"path": "README.md", "status": "modified", "area": "unstaged", "added": 1, "removed": 1}
    for kind, entry in entries.items():
        REF.validate(entry["ref"])
        ENTITY[kind].validate(entry["entity"])


def test_git_history_is_scoped_and_preserves_merge_parents(served):
    client, chat, *_ = served
    received = []
    item = {"id": "a" * 40, "parentIds": ["b" * 40, "c" * 40],
            "subject": "Merge preview", "message": "Merge preview", "displayId": "aaaaaaa",
            "author": "Scratch", "timestamp": 1795724449000, "references": []}

    class ScratchRpc:
        async def call(self, method, params, **kwargs):
            received.append((method, params))
            return {"ok": True, "result": {"items": [item], "hasMore": True, "refs": "head", "limit": 50}}

    chat.rpc = ScratchRpc()
    body = client.get("/api/world", params={"home": "orca", "kind": "gitHistory", "workspace": "repo::/scratch"}).json()
    assert_world(body)
    assert received == [("git.history", {"worktree": "id:repo::/scratch", "limit": 50})]
    history, = body["entities"]
    assert history["ref"] == {"home": "orca", "kind": "gitHistory", "id": "repo::/scratch"}
    assert history["entity"]["items"] == [item]
    assert history["entity"]["hasMore"] is True


def test_orca_settings_batch_requires_owner_confirmation(monkeypatch):
    from fire_engine import orca_settings_apply

    calls = []

    async def apply(app, target, arguments):
        calls.append((target, arguments))
        return {"saved": True}

    guard, _ = create_app(port=PORT, lane=ChatLane(FakeOrcaChat()), resources=FakeResources(), warm=False)
    guard.secret = "scratch-user-session"
    guard.agent_token = b"agent-token"
    command = {"operation": "invoke", "action": orca_settings_apply.COMMAND, "target": orca_settings_apply.TARGET,
               "arguments": {"revision": "a" * 64, "changes": {"branchPrefix": "custom"}, "confirmed": True}}
    with TestClient(guard, base_url=BASE) as client:
        agent_commands = client.get("/api/commands", headers=AGENT).json()["result"]["commands"]
        advertised = next(row for row in agent_commands if row["name"] == command["action"])
        assert advertised["confirm"] == "human" and advertised["support"]["state"] == "denied"
        assert client.post("/api/commands", headers=AGENT, json=command).json()["code"] == "action_unavailable"
        assert not calls
        client.cookies.set("fire_session", guard.secret)
        unconfirmed = {**command, "arguments": {**command["arguments"], "confirmed": False}}
        assert client.post("/api/commands", headers=ORIGIN, json=unconfirmed).json()["code"] == "invalid_arguments"
        monkeypatch.setattr(orca_settings_apply, "apply", apply)
        assert client.post("/api/commands", headers=ORIGIN, json=command).json()["result"]["view"] == {"saved": True}
        assert calls == [(command["target"], command["arguments"])]


def test_orca_commands_keep_selectors_and_write_authority(served):
    client, chat, *_ = served
    received = []

    class ScratchRpc:
        async def call(self, method, params, **kwargs):
            received.append((method, params))
            return {"ok": True, "result": {"entries": []}}

    chat.rpc = ScratchRpc()
    workspace = {"home": "orca", "kind": "workspace", "id": "repo::/scratch"}
    read = {"operation": "invoke", "action": "git.status", "target": workspace,
            "arguments": {"includeIgnored": True, "method": "terminal.send"}}
    write = {"operation": "invoke", "action": "git.stage", "target": workspace,
             "arguments": {"filePath": "README.md"}}
    assert client.post("/api/commands", json=read, headers=AGENT).json()["ok"]
    assert client.post("/api/commands", json=write, headers=AGENT).json()["ok"]  # staging is the agent's
    push = {**write, "action": "git.push", "arguments": {}}
    assert client.post("/api/commands", json=push, headers=AGENT).json()["code"] == "action_unavailable"
    assert client.post("/api/commands", json=write, headers=ORIGIN).json()["ok"]
    place = {"operation": "invoke", "action": "terminals.list", "target": workspace,
             "arguments": {"placeUnshownLiveTerminals": True}}
    assert not client.post("/api/commands", json=place, headers=AGENT).json()["ok"]
    assert received == [
        ("git.status", {"worktree": "id:repo::/scratch", "includeIgnored": True, "method": "terminal.send"}),
        ("git.stage", {"worktree": "id:repo::/scratch", "filePath": "README.md"}),  # the agent's
        ("git.stage", {"worktree": "id:repo::/scratch", "filePath": "README.md"}),  # the user's
    ]


def test_home_sections_follow_the_live_switch_and_world_schema(monkeypatch):
    from fire_engine import orca_live
    from fire_engine.orca_home import OrcaHome, ROW

    home = OrcaHome(None, stand_in=True)
    monkeypatch.setattr(orca_live, "hub", lambda: None)
    assert home.entry() == ROW

    monkeypatch.setattr(orca_live, "hub", lambda: object())
    row = home.entry()
    assert row["sections"][0] == {
        "id": "workspaces", "label": "Workspaces", "icon": "folders", "view": "workspace-tree",
    }
    sections = [section["id"] for section in row["sections"]]
    assert len(sections) == len(set(sections))
    assert "mobile" not in sections
    assert sections[-3:] == ["source-control", "checks", "ports"]
    projected = world_routes.home_entities([row], 0)[0]
    assert projected["entity"]["sections"] == row["sections"]
    ENTITY["home"].validate(projected["entity"])


def test_pane_agent_focus_requires_a_user_and_the_originating_window(served):
    client, *_ = served
    entries = client.get("/api/commands", params={"home": "orca"}, headers=AGENT).json()["result"]["commands"]
    focus = next(entry for entry in entries if entry["name"] == "panes.focusAgent")
    assert focus["support"]["state"] == "denied"
    request = {"operation": "invoke", "action": focus["name"],
               "target": {"home": "orca", "kind": "paneAgent", "id": "old-card"},
               "arguments": {"window": "missing-window"}}
    assert client.post("/api/commands", json=request, headers=AGENT).json()["code"] == "action_unavailable"
    assert client.post("/api/commands", json=request, headers=ORIGIN).json()["code"] == "surface_unavailable"


def test_world_scopes_a_pane_census_without_a_desktop(served):
    client, *_ = served
    body = client.get("/api/world", params={"home": "orca", "kind": "pane,paneAgent"}).json()
    assert_world(body)
    assert body["entities"] == []
    assert body["unavailable"][0]["status"] == 503


def test_plain_world_skips_the_window_census(served, monkeypatch):
    from types import SimpleNamespace

    client, _, _, app = served
    requests = []

    async def command(_door, request, **_):
        requests.append(request)
        return {"ok": True, "result": {"entities": []}}

    monkeypatch.setattr(app.state.surface, "page_for", lambda *_: SimpleNamespace(tab="fire-window"))
    monkeypatch.setattr(app.state.surface, "command", command)
    assert client.get("/api/world").json()["ok"]
    assert client.get("/api/world?home=orca&kind=vaultRecord").json()["ok"]
    assert requests == []
    assert client.get("/api/world?kind=paneAgent").json()["ok"]
    assert requests == [{"operation": "paneCensus"}]
    # The page's own board also asks for the agents in no pane; an agent never gets them.
    assert client.get("/api/world?kind=paneAgent&window=fire-window").json()["ok"]
    assert requests[1:] == [{"operation": "paneCensus", "arguments": {"everywhere": True}}]
    client.get("/api/world?kind=paneAgent&window=fire-window", headers=AGENT)
    assert all("arguments" not in request for request in requests[2:])


def test_pane_census_returns_review_and_chat_facts_for_its_open_card(served, monkeypatch):
    from types import SimpleNamespace
    from fire_engine import orca_live, orca_world

    client, _, _, app = served
    card = {"id": "card", "home": "orca", "window": "fire-window", "pane": "left", "chat": THROWAWAY,
            "workspace": "worktree", "agent": "codex", "status": "working", "bucket": "working",
            "title": "Check the release", "active": True}
    status = {"latestPrompt": "Check the release", "lastAssistantMessage": "The tests are passing.",
              "children": [{"id": "reader", "kind": "agent", "name": "Compatibility", "state": "working"},
                           {"id": "process", "kind": "command", "name": "Internal tool", "state": "working"}]}
    live = SimpleNamespace(state=SimpleNamespace(
        status={THROWAWAY: status}, chats={}, streams={"status": "open"}))
    monkeypatch.setattr(orca_live, "hub", lambda: live)
    reads = []

    async def call(_rpc, method, args, **_):
        reads.append((method, args))
        if method == "worktree.show":
            return {"worktree": {"id": "worktree", "repoId": "repo", "branch": "refs/heads/release", "linkedPR": 42}}, None
        assert method == "hostedReview.forBranch"
        return {"review": {"number": 42, "state": "draft"}}, None

    async def command(*_, **__):
        return {"ok": True, "result": {"entities": [
            {"ref": {"home": "orca", "kind": "paneAgent", "id": "card"}, "entity": card}
        ]}}

    monkeypatch.setattr(orca_world, "rpc_for", lambda _: object())
    monkeypatch.setattr(orca_world, "call", call)
    monkeypatch.setattr(app.state.surface, "page_for", lambda *_: SimpleNamespace(tab="fire-window"))
    monkeypatch.setattr(app.state.surface, "command", command)
    body = client.get("/api/world?kind=paneAgent&window=fire-window").json()
    assert_world(body)
    entity, = (row["entity"] for row in body["entities"])
    assert entity["lastUserMessage"] == "Check the release"
    assert entity["lastAgentMessage"] == "The tests are passing."
    assert entity["subagents"] == [{"id": "reader", "name": "Compatibility", "status": "working"}]
    assert entity["review"] == {"number": 42, "state": "draft"}
    assert len(reads) == 2
    assert reads[-1][1]["linkedGitHubPR"] == 42


def test_git_partial_discard_is_a_destructive_home_command(served):
    client, _, *_ = served
    listing = {entry["name"]: entry for entry in client.get("/api/commands", headers=ORIGIN).json()["result"]["commands"]}
    workspace = {"home": "orca", "kind": "workspace", "id": "repo::/scratch"}
    action = "git.discardSelection"
    assert (listing[action]["effect"], listing[action]["confirm"]) == ("destructive", "human")
    reply = client.post("/api/commands", json={
        "operation": "invoke", "action": action, "target": workspace,
        "arguments": {"filePath": "README.md", "version": "a" * 64, "edits": ["del:1:0"]},
    }, headers=AGENT).json()
    assert not reply["ok"] and reply["code"] == "action_unavailable"


def test_git_partial_selection_preserves_untouched_lines_and_file_boundaries():
    from fire_engine.orca_git_selection import edit_selection, selection_patch

    before = "header\nalpha\nbeta\nend"
    after = "header\nALPHA\nBETA\nend\n"
    edits = ["del:2:1", "del:3:1", "add:3:2", "add:3:3"]
    assert edit_selection(before, after, edits, False) == "header\nALPHA\nBETA\nend"
    assert edit_selection(before, after, edits, True) == "header\nalpha\nbeta\nend\n"
    assert edit_selection(before, after, ["add:3:2"], False) == "header\nalpha\nbeta\nALPHA\nend"
    patch = selection_patch('docs/a"雪.txt', before, after, create=False, remove=False)
    assert patch.startswith('--- "a/docs/a\\042\\351\\233\\252.txt"\n+++ "b/docs/a\\042\\351\\233\\252.txt"\n')
    assert "\\ No newline at end of file\n" in patch
    assert selection_patch("a", "", "new\n", create=True, remove=False).startswith("--- /dev/null\n")
    assert selection_patch("a", "new\n", "", create=False, remove=True).splitlines()[1] == "+++ /dev/null"

def test_world_tab_recents_use_orca_order_with_most_recent_last():
    from fire_engine.world_chat import _tab_entities

    snapshot = {
        "worktree": "scratch-worktree",
        "tabGroups": [{"id": "group", "tabOrder": ["older", "newest"], "recentTabIds": ["older", "newest"]}],
        "tabs": [{"id": "older::leaf", "parentTabId": "older", "type": "terminal"},
                 {"id": "newest", "type": "browser"}],
    }
    rows = _tab_entities([snapshot], 100, None, lambda kind: kind == "hostTab", None)
    assert {row["ref"]["id"]: row["entity"]["recentRank"] for row in rows} == {"older::leaf": 1, "newest": 0}


def test_mcp_draft_is_owner_only_and_reads_back(tmp_path):
    from fire_engine import mcp_connectors

    chat = FakeOrcaChat()
    guard, app = create_app(port=PORT, lane=ChatLane(chat, allowed=None), resources=FakeResources(),
                            warm=False, modules=[OrcaOnly(None)])
    guard.secret = "scratch-user-session"
    guard.agent_token = b"agent-token"
    store = app.state.mcp_preferences = mcp_connectors.Preferences(tmp_path)
    command = {"operation": "invoke", "action": mcp_connectors.COMMAND,
               "arguments": {"app": "fire", "choice": {"mode": "some", "tools": {
                   "fire_window": ["chats_panes_view"]}}}}
    scope = "/api/world?kind=mcpPreferences,mcpConnector,mcpServer&home=fire"

    with TestClient(guard, base_url=BASE) as client:
        assert client.get(scope, headers=AGENT).json()["unavailable"][0]["status"] == 403
        refusal = client.post("/api/commands", headers=AGENT, json=command).json()
        assert refusal["code"] == "action_unavailable"
        assert not store.path.exists()
        client.cookies.set("fire_session", "scratch-user-session")
        saved = client.post("/api/commands", headers=ORIGIN, json=command).json()
        assert saved["ok"]
        world = client.get(scope).json()
        for row in world["entities"]:
            ENTITY[row["ref"]["kind"]].validate(row["entity"])
        preferences = next(row["entity"] for row in world["entities"] if row["ref"]["kind"] == "mcpPreferences")
        assert preferences["apps"]["fire"] == command["arguments"]["choice"]


def test_mcp_inventory_loads_when_usage_counts_fail(tmp_path, monkeypatch):
    from fire_engine import mcp_connectors

    def fail_counts(*_args):
        raise RuntimeError("Transcript usage unavailable")

    guard, app = create_app(port=PORT, lane=ChatLane(FakeOrcaChat(), allowed=None), resources=FakeResources(),
                            warm=False, modules=[OrcaOnly(None)])
    guard.secret = "scratch-user-session"
    app.state.mcp_preferences = mcp_connectors.Preferences(tmp_path)
    monkeypatch.setattr(mcp_connectors, "transcript_counts", fail_counts)
    with TestClient(guard, base_url=BASE) as client:
        client.cookies.set("fire_session", guard.secret)
        response = client.get("/api/world?kind=mcpConnector,mcpServer,mcpPreferences&home=fire")
    assert response.status_code == 200
    entries = response.json()["entities"]
    assert {row["ref"]["kind"] for row in entries} == {"mcpConnector", "mcpServer", "mcpPreferences"}
    for row in entries:
        ENTITY[row["ref"]["kind"]].validate(row["entity"])
        if row["ref"]["kind"] == "mcpConnector":
            assert row["entity"]["usageSource"] == "Unavailable"
        if row["ref"]["kind"] == "mcpServer":
            assert "usage" not in row["entity"]


@pytest.mark.parametrize("destination", ["fire", "copilot", "gemini", "pi", "claude-code", "opencode", "hermes", "orca"])
def test_mcp_registration_refuses_agent_tokens_and_flag_off_hides_command(tmp_path, monkeypatch, destination):
    from fire_engine import mcp_registration

    def make_door():
        guard, app = create_app(port=PORT, lane=ChatLane(FakeOrcaChat(), allowed=None), resources=FakeResources(),
                                warm=False, modules=[OrcaOnly(None)])
        guard.secret = "scratch-user-session"
        guard.agent_token = b"agent-token"
        app.state.mcp_registrations = mcp_registration.Registrations(tmp_path)
        return guard

    command = {"operation": "invoke", "action": mcp_registration.COMMAND,
               "arguments": {"app": destination, "source": {"home": "codex", "id": "notes"},
                             **({"project": "scratch-project"} if destination == "orca" else {})}}
    with TestClient(make_door(), base_url=BASE) as client:
        catalogue = client.get("/api/commands", headers=AGENT).json()["result"]["commands"]
        entry = next(row for row in catalogue if row["name"] == mcp_registration.COMMAND)
        assert entry["support"]["state"] == "denied"
        assert client.post("/api/commands", headers=AGENT, json=command).json()["code"] == "action_unavailable"
        assert not (tmp_path / mcp_registration.STATE_FILE).exists()

    monkeypatch.setenv("FIRE_MCP_CONNECTORS", "0")
    with TestClient(make_door(), base_url=BASE) as client:
        catalogue = client.get("/api/commands", headers=AGENT).json()["result"]["commands"]
        assert all(row["name"] != mcp_registration.COMMAND for row in catalogue)
