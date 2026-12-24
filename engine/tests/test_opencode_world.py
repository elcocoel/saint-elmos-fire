"""OpenCode's HTTP inventory and the authority around its existing ACP writer."""
import runpy
from pathlib import Path

from test_world_routes import AGENT, ENTITY, ORIGIN, served  # noqa: F401

from fire_engine import world_home
from fire_engine.homes.supervisor import chat_id


def test_opencode_native_workspace_follows_the_project_and_keeps_the_fire_address():
    world = Path(__file__).resolve().parents[1] / "connections/opencode/world.py"
    assert world.is_file(), "OpenCode has no native world adapter"
    read = runpy.run_path(str(world))["workspace_rows"]
    projects = [{"id": "native-project", "canonical": "/tmp/root", "vcs": "git", "sandboxes": ["/tmp/old-unverified"]}]
    sessions = [
        {"id": "ses_parent", "projectID": "native-project", "location": {"directory": "/tmp/root/sub"}},
        {"id": "ses_remote", "projectID": "global", "location": {"directory": "/tmp/folder"}},
    ]
    worktrees = {"native-project": [{"directory": "/tmp/other", "strategy": "git"}]}
    rows = {(row["kind"], row["id"]): row["fields"] for row in read(projects, sessions, worktrees)}
    root = rows["project", "opencode~file:///tmp/root"]
    assert root["raw"]["projectId"] == "native-project"
    checkout = rows["workspace", "opencode~/tmp/root/sub"]
    assert checkout["project"] == "opencode~file:///tmp/root"
    assert checkout["kind"] == "cwd"
    assert rows["workspace", "opencode~/tmp/other"]["kind"] == "worktree"
    assert ("workspace", "opencode~/tmp/old-unverified") not in rows
    assert rows["workspace", "opencode~/tmp/folder"]["project"] == "opencode~file:///tmp/folder"


def test_v2_inventory_events_seed_and_only_pass_catalogue_changes():
    import asyncio
    from contextlib import aclosing

    path = Path(__file__).resolve().parents[1] / "connections/opencode/native.py"
    Native = runpy.run_path(str(path))["Native"]

    async def answer(reader, writer):
        request = await reader.readuntil(b"\r\n\r\n")
        assert request.startswith(b"GET /api/event?")
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
                     b'data: {"type":"session.text.delta"}\n\n'
                     b'data: {"payload":{"type":"session.renamed"}}\n\n')
        await writer.drain()
        writer.close()

    async def check():
        server = await asyncio.start_server(answer, "127.0.0.1", 0)
        client = Native(f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}", "scratch")
        async with server, aclosing(client.inventory_events()) as feed:
            assert await anext(feed) is None
            assert await anext(feed) == {"type": "session.renamed"}

    asyncio.run(asyncio.wait_for(check(), 5))


def test_opencode_child_session_has_an_independent_id_and_links_only_to_a_listed_chat():
    world = Path(__file__).resolve().parents[1] / "connections/opencode/world.py"
    assert world.is_file(), "OpenCode has no native child projection"
    project = runpy.run_path(str(world))["child_rows"]
    source = [
        {"id": "ses_child", "parentID": "ses_parent", "outcome": "succeeded",
         "agent": "explore", "title": "Read the scratch file", "time": {"busy": 1, "idle": 2}},
        {"id": "ses_another", "parentID": "ses_parent", "time": {"busy": 10}},
        {"id": "ses_unrelated", "parentID": "ses_other", "time": {"busy": 10}},
    ]
    child = project("ses_parent", source, {"ses_child": "ahp-session:/fire-child"})
    assert set(child) == {"ses_child", "ses_another"}
    assert child["ses_child"]["membership"] == "settled"
    assert child["ses_child"]["chat"] == "ahp-session:/fire-child"
    assert child["ses_another"]["membership"] == "live"
    assert "chat" not in child["ses_another"]

    summary = {"title": "Parent", "status": 1, "_meta": {
        "saint-elmo/agentRef": {"agent": "opencode", "id": "ses_parent", "transport": "opencode"},
        "saint-elmo/tree": {"workspace": "/tmp/root"},
        "saint-elmo/childWork": child,
    }}
    rows = world_home.chat_entities("opencode", "opencode~fire-parent", summary, {}, 0)
    by_ref = {(row["ref"]["kind"], row["ref"]["id"]): row["entity"] for row in rows}
    assert by_ref["providerConversation", "ses_parent"]["chat"] == "opencode~fire-parent"
    assert by_ref["childWork", "ses_child"]["chat"] == chat_id("opencode", "ahp-session:/fire-child")
    for (kind, _), entity in by_ref.items():
        ENTITY[kind].validate(entity)


def test_opencode_named_command_cannot_write_via_agent_token(served):
    client, *_ = served
    assert "opencode" in world_home.APPS
    response = client.post("/api/commands", headers=AGENT, json={
        "operation": "invoke", "action": "chats.stop",
        "arguments": {"conversationId": "opencode~hosted"},
    })
    assert response.json()["code"] == "action_unavailable"


def test_opencode_world_command_cannot_mismatch_target_and_route(served):
    client, *_ = served
    response = client.post("/api/commands", headers=ORIGIN, json={
        "operation": "invoke", "action": "chats.stop",
        "target": {"home": "opencode", "kind": "chat", "id": "opencode~hosted"},
        "arguments": {"conversationId": "copilot~different"},
    })
    assert response.json()["code"] == "invalid_arguments"


def test_sessions_keep_native_scope_order_and_link_only_to_hosted_chats():
    from datetime import datetime, timezone
    world = Path(__file__).resolve().parents[1] / "connections/opencode/world.py"
    project = runpy.run_path(str(world))["vault_rows"]
    now = int(datetime.now(timezone.utc).timestamp() * 1000)
    sessions = [
        {"id": "ses_old", "title": "Older session", "location": {"directory": "/tmp/work"}, "time": {"updated": 1}},
        {"id": "ses_empty", "location": {"directory": "/tmp/work"}, "time": {"created": 1, "updated": 1}},
        {"id": "ses_fallback", "title": "New session - 2026-11-27T02:43:12.562Z",
         "location": {"directory": "/tmp/work"}, "time": {"created": 1795747392562, "updated": 1}},
        {"id": "ses_named", "title": "Session", "location": {"directory": "/tmp/work"}, "time": {"updated": 1}},
        {"id": "ses_active", "title": "Main session", "location": {"directory": "/tmp/work"}, "time": {"updated": now}},
        {"id": "ses_archived", "title": "Archived session", "time": {"updated": now, "archived": now}},
        {"id": "ses_child", "title": "Child session", "parentID": "ses_active", "time": {"updated": now}},
    ]
    rows = list(project(sessions, {"ses_active": "opencode~linked"}))
    by_id = {record["id"]: record["fields"] for record in rows}
    assert rows.index(next(r for r in rows if r["id"] == "ses_active")) < rows.index(next(r for r in rows if r["id"] == "ses_old"))
    assert by_id["ses_active"]["workspace"] == "opencode~/tmp/work"
    assert by_id["ses_active"]["chat"] == "opencode~linked"
    assert by_id["ses_active"]["sessionType"] == "session"
    assert by_id["ses_old"]["chat"] is None
    assert by_id["ses_child"]["sessionType"] == "child"
    assert by_id["ses_archived"]["sessionType"] == "archived"
    assert by_id["ses_empty"]["title"] == by_id["ses_fallback"]["title"] == "New session"
    assert by_id["ses_empty"]["titleKind"] == by_id["ses_fallback"]["titleKind"] == "fallback"
    assert by_id["ses_named"]["title"] == "Session" and by_id["ses_named"]["titleKind"] == "named"


def test_the_sessions_search_asks_opencode_for_the_words(monkeypatch):
    import asyncio
    import sys
    from types import SimpleNamespace

    asked = []

    async def sessions(**filters):
        asked.append(filters)
        return [], False

    folder = Path(__file__).resolve().parents[1] / "connections/opencode"
    monkeypatch.syspath_prepend(str(folder))
    own = [file.stem for file in folder.glob("*.py")]
    for name in own:  # another connection's test may hold a module of the same name
        monkeypatch.delitem(sys.modules, name, raising=False)
    world = runpy.run_path(str(folder / "bridge.py"))["OpenCodeHome"].world
    for name in own:
        sys.modules.pop(name, None)
    home = SimpleNamespace(native=SimpleNamespace(sessions=sessions), chats={}, workspace_folder=lambda _: None)
    for params in ({"kinds": ["vaultRecord"], "query": " blue car "}, {"kinds": ["vaultRecord"]}):
        assert asyncio.run(world(home, None, params)) == {"rows": [], "unavailable": []}
    assert asked == [{"search": "blue car"}, {}], "a session past the pages read is still found by its words"


def test_worktree_projection_keeps_base_branch_and_isolated_checkout_distinct():
    read = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))["workspace_rows"]
    projects = [{"id": "project", "canonical": "/tmp/base", "vcs": "git"}]
    worktrees = {"project": [{"directory": "/tmp/isolated", "strategy": "git", "branch": "opencode/isolated"}]}
    rows = {r["id"]: r["fields"] for r in read(projects, [], worktrees)}
    assert rows["opencode~/tmp/base"]["checkoutKind"] == "base"
    assert rows["opencode~/tmp/isolated"]["checkoutKind"] == "worktree"
    assert rows["opencode~/tmp/isolated"]["branch"] == "opencode/isolated"
    assert "branch" not in rows["opencode~/tmp/base"]


def test_agent_picker_keeps_native_identifier_description_and_mode():
    project = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))["profile_rows"]
    rows = list(project([
        {"id":"build","name":"Build","description":"Runs tools","mode":"primary","model":{"providerID":"local","model":"ridge"}},
        {"id":"internal","hidden":True},
    ]))
    assert len(rows) == 1
    assert rows[0]["fields"] | {"name": "Build"} == rows[0]["fields"]
    assert rows[0]["fields"]["label"] == "build"
    assert rows[0]["fields"]["description"] == "Runs tools"
    assert rows[0]["fields"]["group"] == "Primary"
    assert rows[0]["fields"]["model"] == "local/ridge"


def test_saved_permissions_keep_rule_order_and_config_readings_name_no_secret():
    project = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))
    entries = [{"type":"document","path":"/tmp/repo/opencode.json","info":{
        "default_agent":"build","model":{"providerID":"local","model":"coast"},"timezone":"UTC",
        "providers":{"local":{"settings":{"apiKey":"omit-me"}}},
        "permissions":[{"action":"shell","resource":"*","effect":"ask"},
                       {"action":"shell","resource":"git status *","effect":"allow"}],
    }}]
    [(source, fields)] = project["config_readings"](entries)
    assert str(source) == "/tmp/repo/opencode.json"
    assert (fields["model"], fields["defaultAgent"]) == ("local/coast", "build")
    assert "omit-me" not in str(fields)
    rows = list(project["permission_scopes"](entries, [{"action":"shell","resource":"git log *"}]))
    assert rows[0]["fields"]["values"]["rules"]["value"] == ["shell * → ask", "shell git status * → allow"]
    assert rows[0]["fields"]["values"]["saved"]["value"] == ["shell git log *"]


def test_skill_and_command_details_keep_native_names_and_skill_source():
    project = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))
    skills = list(project["skill_details"]([{"id":"tide","name":"Tide check","path":"/tmp/SKILL.md",
                                            "description":"Check tides","content":"# Tide check","autoinvoke":False}]))
    assert skills[0]["fields"]["content"] == "# Tide check"
    assert skills[0]["fields"]["autoinvoke"] is False
    commands = list(project["command_rows"]([{"name":"review","description":"review changes"}]))
    assert commands[0]["fields"]["name"] == "Switch session"
    assert commands[0]["fields"]["shortcut"] == "ctrl+x l"
    assert commands[-1]["fields"]["name"] == "/review"
    assert commands[-1]["fields"]["group"] == "Slash commands"


def test_service_and_plugin_rows_keep_native_state_and_omit_connection_secrets():
    project = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))
    mcp = next(project["mcp_rows"]([{"name":"tides","status":{"status":"failed","error":"Process stopped"}}]))
    assert mcp["fields"]["status"] == "Failed"
    assert mcp["fields"]["error"] == "Process stopped"
    good = {"id":"openai","name":"OpenAI","methods":[{"type":"key"}],"connections":[]}
    hidden = {"id":"mcp","name":"MCP","metadata":{"source":"mcp"},"methods":[]}
    rows = list(project["integration_rows"]([hidden, good]))
    assert len(rows) == 1 and rows[0]["fields"]["group"] == "Popular"
    plugin = next(project["plugin_rows"]([{"id":"tides","source":{"type":"package","target":"tide-kit","version":"2"},
                                         "state":{"status":"active"},"features":{"server":True}}]))
    assert plugin["fields"]["origin"] == "tide-kit"
    assert plugin["fields"]["version"] == "2"
    assert plugin["fields"]["types"] == ["server"]
    # OpenCode's own parts come in the same list: they are not the user's plugins.
    assert list(project["plugin_rows"]([{"id":"bash","source":{"type":"builtin"},"state":{"status":"active"}}])) == []


def test_file_tree_joins_safe_native_paths_and_ignores_paths_outside_the_workspace():
    project = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))
    records = [{"type":"file","path":"notes/shoreline.md"}, {"type":"directory","path":"notes/"},
               {"type":"file","path":"../private.txt"}, {"type":"file","path":"/private.txt"}]
    files = list(project["file_rows"](records, "opencode~/tmp/fixture", [
        {"file":"notes/shoreline.md","status":"modified","additions":2,"deletions":0}]))
    assert files[-1]["fields"]["change"] == "Modified · +2 −0"
    assert [(r["id"], r["fields"]["parent"], r["fields"]["entryType"]) for r in files] == [
        ("notes", None, "directory"), ("notes/shoreline.md", "notes", "file")]


def test_stats_count_cache_tokens_as_opencode_does_and_preserve_breakdown_units():
    project = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))
    tokens = {"input": 3, "output": 2, "reasoning": 1, "cache": {"read": 5, "write": 7}}
    native = {
        "tokens": tokens, "cost": 0.08, "sessions": 2, "streak": 1, "activeDays": 1, "prompts": 4,
        "activity": [{"date":"2026-11-27","steps":7}],
        "range": {"from": 1767225600000, "to": 1795824000000},
        "models": [{"model":{"providerID":"local","id":"ridge"},"steps":7,"tokens":tokens,"cost":0.08}],
        "tools": {"usage":[{"name":"read","calls":2,"succeeded":1,"failed":1,"unfinished":0,"durationP50":100}]},
    }
    stats, model, totals, tool = project["usage_rows"](native)
    assert stats["fields"]["metrics"][0] == {"id":"tokens","name":"Total tokens","value":18}
    assert stats["fields"]["activity"][0] == {"date":"2026-11-27","count":7}
    assert (stats["fields"]["startDate"], stats["fields"]["endDate"]) == ("2026-01-01", "2026-11-27")
    assert stats["fields"]["metrics"][-1] == {"id":"streak","name":"Best streak","value":1,"unit":"days"}
    assert model["fields"]["title"] == "local/ridge"
    assert totals["fields"]["metrics"][:2] == [{"id":"inputTokens","name":"Input tokens","value":3},
                                               {"id":"outputTokens","name":"Output tokens","value":3}]  # the reasoning in it
    assert {"id":"cost","name":"Cost","value":0.08,"unit":"USD"} in totals["fields"]["metrics"]
    assert {"id":"medianTime","name":"Median time","value":100,"unit":"ms"} in tool["fields"]["metrics"]


def test_only_a_go_plan_has_limits_and_they_are_the_account_orca_reads_too():
    plan = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))["plan_limits"]
    meter = lambda used: {"percent": used, "limited": False, "resetsAt": 1795824000000}
    found = plan({"workspace": {"id": "w"}, "budgets": [], "go": {"rolling": meter(12), "weekly": meter(30), "monthly": meter(44)}})
    assert found["provider"] == "opencode-go"
    assert [(found[key]["usedPercent"], found[key]["windowMinutes"], found[key]["resetsAt"]) for key in ("session", "weekly", "monthly")] == [
        (12.0, 300, 1795824000000), (30.0, 10080, 1795824000000), (44.0, 43200, 1795824000000)]
    assert plan(None) is None and plan({"workspace": {"id": "w"}, "budgets": []}) is None


def test_open_code_subagent_tasks_use_native_parent_and_distinct_fire_address():
    project = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))
    source = [{"id":"ses_child","parentID":"ses_parent","title":"Explore headland","agent":"explore",
               "outcome":"succeeded","time":{"busy":1000,"idle":2000}}]
    [result] = project["task_rows"]("ses_parent", "opencode~parent", source, {"ses_child":"opencode~child"})
    [task] = result["fields"]["tasks"]
    assert task["chat"] == "opencode~child"
    assert task["id"] == "ses_child"
    assert task["agentType"] == "explore"
    assert task["status"] == "succeeded"
    assert task["finished"].endswith("02.000Z")


def test_model_picker_groups_enabled_models_and_keeps_private_provider_options_out():
    project = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))
    items = [{"providerID":"lab","id":"coast","name":"Coast","enabled":True,"status":"active",
              "limit":{"context":8192,"output":1024},"headers":{"secret":"omit-me"},
              "capabilities":{"input":["text","image"]},"cost":[{"input":0.25,"output":2}]},
             {"providerID":"lab","id":"bb","name":"Bay","enabled":True,"status":"active"},
             {"providerID":"lab","id":"old","name":"Legacy","type":"chat","enabled":True,"status":"deprecated"}]
    providers = [{"id":"lab","name":"Local laboratory","settings":{"apiKey":"omit-me"}}]
    [r] = list(project["model_scopes"](items, providers, "lab/coast"))
    assert r["fields"]["label"] == "Local laboratory"
    values = r["fields"]["values"]
    assert values["model"]["value"] == "Coast"
    assert values["identifiers"]["value"] == ["lab/coast", "lab/bb"]
    assert values["inputs"]["value"] == ["text", "image"]
    assert values["price"]["value"] == "$0.25/$2"
    assert values["models"]["value"] == ["Coast", "Bay"]
    assert "Legacy" not in str(values) and "omit-me" not in str(values)


def test_opencode_worktree_creation_is_discovered_and_refused_for_agents(served):
    client, *_ = served
    action = "workspaces.opencode.create"
    assert action in world_home.APPS["opencode"].commands
    reply = client.post("/api/commands", headers=AGENT, json={
        "operation": "invoke", "action": action,
        "target": {"home": "opencode", "kind": "workspace", "id": "opencode~/tmp/checkouts"},
        "arguments": {"name": "coastal-survey"},
    }).json()
    assert reply["code"] == "action_unavailable"


def test_routable_open_code_section_kinds(served):
    client, *_ = served
    for kind in ("usageReport", "modelScope", "serviceIntegration"):
        response = client.get("/api/world", params={"home": "opencode", "kind": kind})
        assert response.status_code == 200


def test_cli_preferences_read_native_jsonc_and_keep_defaults_without_other_fields(tmp_path):
    world = Path(__file__).resolve().parents[1] / "connections/opencode/preferences.py"
    preferences = runpy.run_path(str(world))["cli_preferences"]
    file = tmp_path / "cli.json"
    file.write_text('{"theme":{"mode":"light",}, // native comment\n'
                    ' "session":{"permissions":"prompt"}, "scroll":{"speed":2,"acceleration":true},'
                    ' "terminal":{"copy":"manual"}}')
    [record] = preferences(file)
    values = record["fields"]["values"]
    assert values["theme.mode"]["value"] == "light"
    assert values["theme.name"]["value"] == "opencode"
    assert values["session.permissions"]["value"] == "prompt"
    assert "model" not in values
    assert values["scroll.speed"]["value"] == 2
    assert values["scroll.acceleration"]["value"] is True
    assert values["terminal.copy"]["value"] == "manual"
    from fire_engine.settings_files import declared_fields
    unified = {field["id"] for field in declared_fields("opencode") if field.get("unified") == "terminal"}
    assert unified == {"scroll.speed", "scroll.acceleration", "terminal.copy"}


def test_persistent_terminal_projects_native_session_and_exit_state():
    world = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/opencode/world.py"))
    native = {"id": "pty_persistent_4", "sessionID": "ses_hosted", "title": "Terminal",
              "cwd": "/tmp/scratch", "command": "/bin/zsh", "args": [], "status": "exited",
              "pid": 123, "size": {"rows": 24, "cols": 80}, "exitCode": 7}
    terminal, = world["terminal_rows"]([native, {**native, "sessionID": "ses_other"}],
                                       "ses_hosted", "opencode~hosted", "lease")
    fields = terminal["fields"]
    assert terminal["kind"] == "terminal"
    assert terminal["id"] == fields["handle"] == "opencode~lease:pty_persistent_4"
    assert fields["ptyId"] == "pty_persistent_4" and fields["nativeSessionId"] == "ses_hosted"
    assert fields["chat"] == "opencode~hosted" and fields["state"] == "exited"
    assert fields["exitCode"] == 7 and not fields["writable"]
    ENTITY["terminal"].validate({"id": terminal["id"], "home": "opencode",
                                "source": {"via": "x-saint-elmo", "name": "x-saint-elmo/world", "at": 0}, **fields})


def test_every_persistent_terminal_command_refuses_agents(served, monkeypatch):
    client, *_ = served
    monkeypatch.setattr(world_home, "_home", lambda app, home: object() if home == "opencode" else None)
    commands = client.get("/api/commands", params={"home": "opencode"}, headers=AGENT).json()["result"]["commands"]
    by_name = {entry["name"]: entry for entry in commands}
    for operation, kind, handle, args in [
        ("create", "chat", "opencode~hosted", {}),
        ("open", "terminal", "opencode~lease:pty_persistent_4", {}),
        ("read", "terminal", "opencode~lease:pty_persistent_4", {"screen": True, "limit": 140}),
        ("send", "terminal", "opencode~lease:pty_persistent_4", {"text": "echo okay", "enter": True}),
        ("close", "terminal", "opencode~lease:pty_persistent_4", {}),
    ]:
        action = f"terminals.opencode.{operation}"
        assert by_name[action]["support"]["state"] == "denied"
        response = client.post("/api/commands", headers=AGENT, json={
            "operation": "invoke", "action": action, "target": {"home": "opencode", "kind": kind, "id": handle},
            "arguments": args,
        })
        assert response.json()["code"] == "action_unavailable"


def test_opencode_terminal_commands_require_the_owner_session_even_on_a_scoped_door(served):
    client, *_ = served
    answer = client.post("/api/commands", headers=ORIGIN, json={
        "operation": "invoke", "action": "terminals.opencode.read",
        "target": {"home": "opencode", "kind": "terminal", "id": "opencode~lease:pty_persistent_4"},
        "arguments": {"screen": True, "limit": 140},
    }).json()
    assert not answer["ok"] and answer["result"]["status"] == 403


def test_opencode_terminal_open_and_read_dispatch_to_home(served, monkeypatch):
    from types import SimpleNamespace

    client, _, lane, _ = served
    lane.allowed = None
    calls = []

    async def request(method, params, *, timeout_s):
        calls.append((method, params, timeout_s))
        return {"terminal": {"handle": params["target"]}} if params["operation"] == "open" else {
            "terminal": {"tail": ["Tide is rising"], "status": "running"},
        }

    home = SimpleNamespace(link=SimpleNamespace(client=SimpleNamespace(request=request)))
    monkeypatch.setattr(world_home, "_home", lambda app, owner: home if owner == "opencode" else None)
    target = {"home": "opencode", "kind": "terminal", "id": "opencode~lease:pty_persistent_4"}
    for operation, arguments in [("open", {}), ("read", {"screen": True, "limit": 140})]:
        response = client.post("/api/commands", headers=ORIGIN, json={
            "operation": "invoke", "action": f"terminals.opencode.{operation}", "target": target, "arguments": arguments,
        }).json()
        assert response["ok"], response
        method, params, timeout = calls[-1]
        assert method == "x-saint-elmo/opencodeTerminal" and timeout > 0
        assert params == {"operation": operation, "target": target["id"], "arguments": arguments}
