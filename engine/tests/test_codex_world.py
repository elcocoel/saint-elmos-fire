"""Codex world projections use the same chat mirror and command handlers as Fire."""
from pathlib import Path

import pytest

from fire_engine import world_home
from test_world_routes import AGENT, ENTITY, ORIGIN, served  # noqa: F401

CHAT = "codex~local"
NATIVE = "01994600-b487-7e3d-9ede-483181633a21"
CHILD = "01994600-b487-7e3d-9ede-483181633a22"


@pytest.fixture(autouse=True)
def _beside_its_bridge(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "connections/codex"))


def test_search_keeps_native_result_order_snippet_and_the_hosted_chat_key():
    import asyncio
    import runpy
    from pathlib import Path
    from types import SimpleNamespace

    async def call(method, args):
        assert method == "thread/search"
        assert args["searchTerm"] == "witness"
        return {"data": [
            {"thread": {"id": NATIVE, "name": "Scratch", "projectId": "demo", "cwd": "/tmp/demo",
                        "updatedAt": 40}, "snippet": "The witness is open."},
            {"thread": {"id": "private", "name": "No hosted chat"}, "snippet": "witness"},
        ]}

    parts = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/codex/world.py"))
    channel = "ahp-session:/local"
    app = SimpleNamespace(native={"local": NATIVE}, metadata={}, projects={"demo": {"name": "Demo"}},
                          rpc=SimpleNamespace(call=call))
    host = SimpleNamespace(requests={}, sessions={channel: {"title": "Scratch"}})
    older = []

    async def hold(rows):  # what Codex finds beyond the list is asked for: one that isn't shown has no row
        older.extend(rows)

    async def only_chats(rows):
        return rows

    async def thread_rows(threads, archived):
        return [(thread["id"], archived) for thread in threads]
    world = parts["World"](SimpleNamespace(home_id="codex", app=app, host=host, thread_rows=thread_rows,
                                           chat_lists=[SimpleNamespace(hold=hold, only_chats=only_chats)]))
    rows = asyncio.run(world.search_chats("witness"))
    assert older == [("private", False)]
    assert rows == [(NATIVE, {"agent": "codex", "nativeId": NATIVE, "chat": CHAT, "title": "Scratch",
                             "cwd": "/tmp/demo", "sessionGroup": "Demo", "lastActiveAt": 40_000,
                             "searchSnippet": "The witness is open."})]


def test_plugin_projection_keeps_gallery_title_and_marketplace():
    import runpy
    from pathlib import Path

    parts = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/codex/world.py"))
    marketplace = {"name": "market", "interface": {"displayName": "Curated"}}
    plugin = {"id": "draft@market", "name": "draft", "installed": True, "enabled": False,
              "interface": {"displayName": "Draft Review", "category": "Writing", "shortDescription": "Review drafts."}}
    fields = parts["World"].plugin_summary(marketplace, plugin)
    assert fields["name"] == "Draft Review"
    assert fields["marketplace"] == "Curated"
    assert fields["group"] == "Writing"
    assert fields["description"] == "Review drafts."
    assert fields["installed"] and not fields["enabled"]
    assert fields["pluginKey"] == "draft@market"


def test_plugin_gallery_preserves_featured_order_and_bounds_local_artwork(tmp_path):
    import asyncio
    from base64 import b64encode
    import runpy
    from pathlib import Path
    from types import SimpleNamespace

    parts = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/codex/world.py"))
    root = tmp_path / "plugin"
    root.mkdir()
    icon = root / "logo.svg"
    logo = b'<svg xmlns="http://www.w3.org/2000/svg"/>'
    icon.write_bytes(logo)
    plugin = {"id": "draft@market", "name": "draft", "source": {"type": "local", "path": str(root)},
              "interface": {"logo": str(icon)}}
    market = {"name": "market", "plugins": [plugin]}

    async def call(method, args):
        if method == "plugin/list":
            return {"featuredPluginIds": ["other@market", plugin["id"]], "marketplaces": [market]}
        return {"marketplaces": [{**market, "plugins": [{**plugin, "installed": True}]}]}

    app = SimpleNamespace(native={}, metadata={}, rpc=SimpleNamespace(call=call))
    world = parts["World"](SimpleNamespace(home_id="codex", app=app,
                                          host=SimpleNamespace(requests={}, sessions={})))
    native_market, entry, rank = asyncio.run(world.plugin_catalogue())["codex~draft@market"]
    fields = world.plugin_summary(native_market, entry, rank)
    assert fields["featuredRank"] == 2 and fields["installed"] is True
    assert fields["artwork"] == "data:image/svg+xml;base64," + b64encode(logo).decode("ascii")
    outside = tmp_path / "outside.svg"
    outside.write_bytes(logo)
    link = root / "escape.svg"
    link.symlink_to(outside)
    assert "artwork" not in world.plugin_summary(market, {**plugin, "interface": {"logo": str(link)}})


def test_settings_use_codex_config_layer_version_and_managed_origins():
    import runpy
    from pathlib import Path

    make_scope = runpy.run_path(str(Path(__file__).resolve().parents[1] /
                                  "connections/codex/section_settings.py"))["settings_scope"]
    packet = {"config": {"model_verbosity": "medium", "web_search": "cached"},
              "origins": {"web_search": {"name": {"type": "mdm"}}},
              "layers": [{"name": {"type": "user"}, "version": "version-5"}]}
    row, version = make_scope(packet, {}, {}, [])
    assert version == "version-5"
    assert row["values"]["outputDetail"]["value"] == "medium"
    assert row["values"]["webSearch"]["state"] == "managed"
    assert row["values"]["webSearch"]["source"] == "Admin config"
    assert len(row["revision"]) == 64
    ENTITY["settingsScope"].validate({**row, "id": "codex~config", "home": "codex", "source": {"via": "x-saint-elmo", "name": "config/read", "at": 0}})


def test_live_state_keeps_native_identity_child_and_pending_approval():
    summary = {"title": "Scratch", "status": 24, "_meta": {
        "saint-elmo/status": "blocked",
        "saint-elmo/agentRef": {"agent": "codex", "id": NATIVE},
        "saint-elmo/childWork": {CHILD: {"kind": "agent", "state": "working", "title": "Witness"}},
    }}
    state = {"config": {"values": {"model": "gpt-6-luna", "effort": "low"}},
             "activeTurn": {"id": "t", "message": {"text": "scratch"}, "responseParts": [
                 {"kind": "toolCall", "toolCall": {
                     "toolCallId": "shell", "toolName": "commandExecution", "status": "pending-confirmation",
                     "toolInput": "pwd", "options": [{"id": "accept", "label": "Accept", "kind": "approve"}]}}]}}
    rows = world_home.chat_entities("codex", CHAT, summary, state, 0)
    by_kind = {row["ref"]["kind"]: row["entity"] for row in rows}
    assert by_kind["chat"]["conversations"][0]["nativeId"] == NATIVE
    assert by_kind["chat"]["status"] == "blocked"
    assert by_kind["childWork"]["providerId"] == CHILD
    assert by_kind["childWork"]["parent"] == CHAT
    assert "chat" not in by_kind["childWork"]  # the app-server may not have a durable child thread
    assert by_kind["request"]["id"] == "t:shell:approval"
    assert by_kind["turn"]["state"] == "running"
    assert by_kind["chatOptions"]["model"] == "gpt-6-luna"
    for row in rows:
        ENTITY[row["ref"]["kind"]].validate(row["entity"])


def test_project_chat_links_to_native_project_and_keeps_recency():
    summary = {
        "title": "Prepare fixtures", "status": 1, "modifiedAt": "2026-11-27T03:40:00Z",
        "project": {"uri": "codex-project:/sample", "displayName": "Sample"},
        "_meta": {"saint-elmo/agentRef": {"agent": "codex", "id": NATIVE}},
    }
    row = world_home.chat_entities("codex", CHAT, summary, {}, 0)[0]["entity"]
    assert row["project"] == "codex~codex-project:/sample"
    assert row["updatedAt"] == 1795750800000
    ENTITY["chat"].validate(row)
    unassigned = {**summary, "project": {"uri": "file:///tmp/scratch", "displayName": "scratch"}}
    assert "project" not in world_home.chat_entities("codex", CHAT, unassigned, {}, 0)[0]["entity"]


def test_world_commands_refuse_an_agent_naming_codex_in_path_arguments(served):
    client, *_ = served
    for action, args in (
        ("chats.rename", {"id": CHAT, "title": "No"}),
        ("chats.close", {"session_id": CHAT}),
        ("chats.start", {"worktree": "codex~/tmp/scratch", "agent": "codex"}),
    ):
        response = client.post("/api/commands", headers=AGENT, json={
            "operation": "invoke", "action": action, "arguments": args})
        assert response.json()["code"] == "action_unavailable", (action, response.json())


def test_command_rejects_a_target_different_from_the_argument(served):
    client, *_ = served
    response = client.post("/api/commands", headers=ORIGIN, json={
        "operation": "invoke", "action": "chats.rename", "arguments": {"id": "orca~somewhere", "title": "No"},
        "target": {"home": "codex", "kind": "chat", "id": CHAT}})
    assert response.json()["code"] == "invalid_arguments"


def test_chat_stream_emits_typed_append_and_remove():
    before = {"kind": "item", "value": {"id": "t:i", "home": "codex", "kind": "message", "text": "one"}}
    after = {"kind": "item", "value": {**before["value"], "text": "one two"}}
    assert world_home.changes("codex", CHAT, [before], [after], 1) == [
        {"type": "append", "seq": 2, "scope": {"home": "codex", "family": "chats",
          "of": {"home": "codex", "kind": "chat", "id": CHAT}}, "item": "t:i", "from": 3, "text": " two"}]
    assert world_home.changes("codex", CHAT, [after], [], 2) == [
        {"type": "remove", "seq": 3, "ref": {"home": "codex", "kind": "item", "id": "t:i"}}]


def test_approval_uses_the_home_view_when_the_selected_poll_is_behind():
    from types import SimpleNamespace
    import asyncio

    from conftest import FakeOrcaChat
    from fire_engine.lane import ChatLane

    item = {"itemId": "t:tool:approval", "revision": 21,
            "body": {"kind": "approval", "options": [{"id": "accept"}]}}
    fake = FakeOrcaChat([{"items": [item], "actionablePromptIds": [item["itemId"]]}])
    lane = ChatLane(fake)
    lane._sel = SimpleNamespace(chat=SimpleNamespace(session_id=CHAT), actionable=[], items={})
    assert asyncio.run(lane.answer_approval_in(CHAT, item["itemId"], "accept"))
    assert fake.approvals == [(CHAT, item["itemId"], 21, "accept")]


def test_codex_activity_settles_a_live_child_without_inventing_a_chat():
    import runpy
    from pathlib import Path
    from types import SimpleNamespace

    path = Path(__file__).resolve().parents[1] / "connections" / "codex" / "world.py"
    namespace = runpy.run_path(str(path))
    updates = []
    host = SimpleNamespace(requests={}, sessions={},
                           update_session=lambda *args: updates.append(args))
    app = SimpleNamespace(metadata={}, native={"local": NATIVE})
    world = namespace["World"](SimpleNamespace(app=app, host=host))
    # Codex publishes both item/started and item/completed for the spawn.
    activity = {"kind": "started", "agentThreadId": CHILD, "agentPath": "/root/witness",
                "model": "gpt-6-luna", "startedAtMs": 3, "completedAtMs": None}
    world.observe_child("local", activity)
    world.observe_child("local", {**activity, "completedAtMs": 3})
    assert len(updates) == 1
    child = world.children_of("local")[CHILD]
    assert child == {"kind": "agent", "state": "working", "membership": "live", "title": "witness",
                     "model": "gpt-6-luna", "startedAt": 3}

    world.observe_child("local", {**activity, "kind": "completed", "startedAtMs": 8, "model": None})
    assert world.children_of("local")[CHILD]["settledAt"] == 8
    assert world.children_of("local")[CHILD]["membership"] == "settled"
    assert len(updates) == 2


def test_only_native_approval_choices_are_offered():
    import runpy
    from pathlib import Path

    path = Path(__file__).resolve().parents[1] / "connections" / "codex" / "asks.py"
    choose = runpy.run_path(str(path))["approval_choices"]
    defaults = [{"id": "accept"}, {"id": "acceptForSession"}, {"id": "decline"}, {"id": "cancel"}]
    offered = ["cancel", {"acceptWithExecpolicyAmendment": {"execpolicy_amendment": ["printf"]}}, "accept"]
    defaults = [{**option, "kind": "approve" if option["id"].startswith("accept") else "deny"} for option in defaults]
    assert [(o["id"], o.get("label")) for o in choose(defaults, offered)] == [("accept", None), ("acceptAlways", "Always allow"), ("cancel", None)]
    assert choose(defaults, None) == defaults


def test_a_choice_that_lasts_says_what_for_and_goes_back_whole():
    from pathlib import Path
    import runpy

    lasting = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections" / "codex" / "asks.py"))["lasting_choices"]
    rule = lambda *words: {"acceptWithExecpolicyAmendment": {"execpolicy_amendment": list(words)}}  # noqa: E731
    host = lambda action: {"applyNetworkPolicyAmendment": {"network_policy_amendment": {"host": "a.example", "action": action}}}  # noqa: E731
    assert [(o["label"], d, c) for o, d, c in lasting([rule("git", "add"), "accept", host("allow"), host("deny")])] == [
        ("Always allow", rule("git", "add"), "git add"), ("Always allow", host("allow"), "a.example"), ("Always deny", host("deny"), "a.example")]
    assert lasting([rule("/bin/zsh", "-lc", "npm test")])[0][2] == "npm test"
    assert lasting([rule(r"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe", "-Command", "npm test")])[0][2] == "npm test"
    assert lasting([rule("bash", "-lc", "a\nb"), rule(), {"other": {}}]) == lasting(None) == []


def test_mcp_registration_uses_versioned_native_key_and_checks_readback():
    import asyncio
    import runpy
    from pathlib import Path

    from types import SimpleNamespace

    import pytest

    from fire_engine import mcp_registration
    from saint_elmo_kit.host import RpcError

    make = runpy.run_path(str(Path(__file__).resolve().parents[1] /
                             "connections/codex/section_settings.py"))["SectionSettings"]
    config = {"command": "/bin/echo", "args": ["notes"]}
    servers = {"stay": {"command": "/bin/true"}}
    reads = []

    async def call(method, args):
        if method == "config/read":
            reads.append(args)
            return {"config": {"mcp_servers": dict(servers)},
                    "layers": [{"name": {"type": "user"}, "version": str(len(reads)),
                                "config": {"mcp_servers": dict(servers)}}]}
        assert method == "config/batchWrite"
        assert args["expectedVersion"] == str(len(reads))
        assert args["edits"] == [{"keyPath": "mcp_servers.notes", "mergeStrategy": "replace",
                                  "value": None if "notes" in servers else config}]
        if "notes" in servers:
            del servers["notes"]
        else:
            servers["notes"] = config

    async def exercise():
        bridge = SimpleNamespace(home_id="codex", app=SimpleNamespace(rpc=SimpleNamespace(call=call)),
                                 host=SimpleNamespace(requests={}), world=SimpleNamespace(mcp_seen=[{"old": True}]))
        make(bridge)
        change = bridge.host.requests[mcp_registration.NATIVE_METHOD]
        add = {"name": "notes", "config": config, "remove": False}
        assert await change(None, add) == {"registered": True}
        assert len(reads) == 2 and bridge.world.mcp_seen == []
        with pytest.raises(RpcError, match="already has"):
            await change(None, add)
        with pytest.raises(RpcError, match="registration changed"):
            await change(None, {**add, "remove": True, "config": {"command": "/bin/false"}})
        assert await change(None, {**add, "remove": True}) == {"registered": False}
        assert len(reads) == 6 and list(servers) == ["stay"]

    asyncio.run(exercise())


def test_a_list_of_projects_waits_for_codex_to_name_them_and_for_a_silent_codex_only_once(monkeypatch):
    """Codex is connected before its projects are read: "no projects" was the answer to a section opened meanwhile."""
    import asyncio
    import runpy
    import time
    from pathlib import Path
    from types import SimpleNamespace

    parts = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/codex/world.py"))
    monkeypatch.setitem(parts["World"].inventory.__globals__, "PROJECTS_S", 0.3)
    demo = {"id": "demo", "name": "Demo", "roots": [{"path": "/tmp/demo"}]}

    def world(app):
        async def workspaces(conn, params):
            return {"projects": [{"id": "demo", "name": "Demo", "path": "/tmp/demo"}] if app.projects else [], "workspaces": []}

        bridge = SimpleNamespace(home_id="codex", app=app, host=SimpleNamespace(requests={}, sessions={}),
                                 projects_read=asyncio.Event(), navigation=SimpleNamespace(workspaces=workspaces))
        return bridge, parts["World"](bridge)

    async def exercise():
        app = SimpleNamespace(projects={}, metadata={}, native={})
        bridge, answers = world(app)
        asked = asyncio.create_task(answers.inventory(None, {"kinds": ["project"]}))
        await asyncio.sleep(0.05)
        assert not asked.done()
        app.projects = {"demo": demo}
        bridge.projects_read.set()
        assert [row["fields"]["name"] for row in (await asked)["rows"]] == ["Demo"]

        _, answers = world(SimpleNamespace(projects={}, metadata={}, native={}))
        took = []
        for _ in range(2):
            began = time.monotonic()
            assert (await answers.inventory(None, {"kinds": ["project"]}))["rows"] == []
            took.append(time.monotonic() - began)
        assert took[0] >= 0.25 and took[1] < 0.1

    asyncio.run(exercise())


def test_a_folder_is_one_project_and_what_goes_wrong_is_said_plainly(tmp_path, monkeypatch):
    """Adding a folder twice made two projects, and a slow or older Codex answered with "Internal error"."""
    import asyncio
    import runpy
    from pathlib import Path
    from types import SimpleNamespace

    import pytest

    from saint_elmo_kit.host import RpcError

    parts = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/codex/world.py"))
    monkeypatch.setitem(parts["World"].project_command.__globals__, "PROJECTS_S", 0.05)
    real, link = tmp_path / "site", tmp_path / "link"
    real.mkdir()
    link.symlink_to(real)
    made, fail = [], []

    async def call(method, args, wait=90):
        await asyncio.sleep(0.01)
        if fail:
            raise fail[0]
        made.append(args)
        return {"project": {"id": f"p{len(made)}", "name": args["name"], "roots": args["roots"]}}

    async def exercise():
        app = SimpleNamespace(projects={}, metadata={}, native={}, rpc=SimpleNamespace(call=call))
        world = parts["World"](SimpleNamespace(home_id="codex", app=app, projects_read=asyncio.Event(),
                                               host=SimpleNamespace(requests={}, sessions={})))

        async def add(folder):
            return await world.project_command(None, {"operation": "add", "arguments": {"folder": str(folder)}})

        first = await asyncio.gather(add(real), add(real))
        assert first[0] == first[1] == {"id": "codex~codex-project:/p1", "path": str(real.resolve())}
        assert await add(link) == first[0] and len(made) == 1
        other = tmp_path / "other"
        other.mkdir()
        for error, status, words in (
                (TimeoutError("Codex didn’t answer."), 504, "Codex didn’t answer. It may still appear"),
                (RuntimeError("Invalid request: unknown variant `project/create`, expected one of …"), 501,
                 "Update Codex to add projects"),
                (RuntimeError("sqlite: disk I/O error at 0x7f"), None, "Codex couldn’t add it")):
            fail[:] = [error]
            with pytest.raises(RpcError) as refused:
                await add(other)
            assert (refused.value.message, (refused.value.data or {}).get("status")) == (words, status)

    asyncio.run(exercise())
