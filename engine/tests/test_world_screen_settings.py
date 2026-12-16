"""The screen and settings model at Fire's HTTP boundary."""

from test_world_routes import AGENT, ORIGIN, assert_world, served


def invoke(client, action, arguments=None, *, headers=ORIGIN):
    return client.post("/api/commands", headers=headers, json={
        "operation": "invoke", "action": action, "arguments": arguments or {},
    }).json()


def test_settings_route_passes_native_arguments_and_refuses_agent_writes(served, monkeypatch):
    from fire_engine.orca_rpc import OrcaRpc

    calls = []

    async def call(_rpc, method, params, **_kwargs):
        calls.append((method, params))
        return {"ok": True, "result": {"settings": {"machineName": "Scratch"}}}

    monkeypatch.setattr(OrcaRpc, "call", call)
    client, _chat, lane, _app = served
    monkeypatch.setattr(lane._chat, "rpc", OrcaRpc(), raising=False)
    assert invoke(client, "settings.update", {"machineName": "Scratch"})["ok"] is True
    assert invoke(client, "settings.update", {"machineName": "Agent"}, headers=AGENT)["ok"] is False
    assert calls == [("settings.update", {"machineName": "Scratch"})]


def test_world_projects_host_settings_without_environment_values(served, monkeypatch):
    from fire_engine.orca_rpc import OrcaRpc

    async def call(_rpc, method, params, **_kwargs):
        results = {
            "settings.get": {"settings": {"machineName": "Scratch", "agentDefaultEnv": {
                "codex": {"SECRET": "value"},
            }}},
            "settings.getAgentLaunch": {"settings": {"environmentNames": {"codex": ["SECRET"]}}},
            "settings.getTerminalQuickCommands": {"terminalQuickCommands": []},
            "ui.get": {"ui": {"rightSidebarOpen": False, "rightSidebarTab": "files"}},
            "ui.getJiraQuickFilters": {"statuses": []},
            "ui.getJiraSavedFilters": {"filters": [], "activeFilterId": None},
        }
        return {"ok": True, "result": results[method]}

    from fire_engine import home_sections

    monkeypatch.setattr(OrcaRpc, "call", call)
    monkeypatch.setattr(home_sections, "orca_profile_documents", lambda *_: {"settings": {
        "terminalScrollbackRows": 10000, "terminalMacOptionAsAlt": "right",
        "terminalAllowOsc52Clipboard": False, "terminalWordSeparator": "/",
        "terminalTuiScrollSensitivity": "invalid", "openAiApiKey": "secret",
        "pluginAppThemeLight": "match-terminal", "uiLanguage": "es",
        "terminalFontSize": 16, "terminalColorOverridesLight": {"foreground": "#123456", "other": "private"},
        "terminalCustomThemes": [{"id": "scratch", "name": "Scratch", "terminal": {"background": "#fefefe"}}],
        "nativeChatAppearance": {"matchTerminalInterface": True, "ignored": "private"},
        "skipDeleteWorktreeConfirm": True, "skipDeleteAutomationConfirm": False,
        "skipDeleteArtifactConfirm": True,
        "openInApplications": [{"id": "vscode", "label": "VS Code", "command": "code", "ignored": True}],
    }})
    client, _chat, lane, _app = served
    monkeypatch.setattr(lane._chat, "rpc", OrcaRpc(), raising=False)
    body = client.get("/api/world?home=orca&kind=appSettings", headers=ORIGIN).json()
    assert_world(body)
    rows = {e["ref"]["id"]: e["entity"] for e in body["entities"]}
    assert rows["host"]["values"]["machineName"] == "Scratch"
    assert rows["window"]["values"]["rightSidebarOpen"] is False
    assert "agentDefaultEnv" not in rows["host"]["values"]
    assert "value" not in rows["host"]["values"].values()
    local = rows["desktop-profile"]["values"]
    assert local == {"terminalScrollbackRows": 10000, "terminalMacOptionAsAlt": "right",
                     "terminalAllowOsc52Clipboard": False, "terminalWordSeparator": "/",
                     "skipDeleteWorktreeConfirm": True, "skipDeleteAutomationConfirm": False,
                     "skipDeleteArtifactConfirm": True,
                     "pluginAppThemeLight": "match-terminal", "uiLanguage": "es",
                     "terminalFontSize": 16, "terminalColorOverridesLight": {"foreground": "#123456"},
                     "terminalCustomThemes": [{"id": "scratch", "name": "Scratch", "terminal": {"background": "#fefefe"}}],
                     "nativeChatAppearance": {"matchTerminalInterface": True},
                     "openInApplications": [{"id": "vscode", "label": "VS Code", "command": "code"}]}


def test_browser_tabs_project_as_screens(served, monkeypatch):
    from fire_engine.orca_rpc import OrcaRpc

    async def call(_rpc, method, params, **_kwargs):
        results = {
            "browser.tabList": {"tabs": [{"browserPageId": "page-1", "url": "about:blank", "title": "Blank",
                                        "index": 1, "active": True, "worktreeId": "worktree-1"}]},
            "emulator.list": {"sessions": []},
        }
        return {"ok": True, "result": results[method]}

    monkeypatch.setattr(OrcaRpc, "call", call)
    client, _chat, lane, _app = served
    monkeypatch.setattr(lane._chat, "rpc", OrcaRpc(), raising=False)
    body = client.get("/api/world?home=orca&kind=screen", headers=ORIGIN).json()
    assert_world(body)
    assert len(body["entities"]) == 1
    row = body["entities"][0]["entity"]
    assert (row["id"], row["kind"], row["workspace"], row["url"]) == (
        "browser:page-1", "browser", "worktree-1", "about:blank",
    )


def test_profile_secrets_are_owner_only(served):
    client, *_ = served
    assert invoke(client, "browser.cookie.get", headers=AGENT)["code"] == "action_unavailable"
    assert client.post("/api/orca/world-calls/browser.cookie.get", headers=AGENT, json={}).status_code == 404
    assert client.post("/api/orca/world-calls/runtime.exec", headers=ORIGIN, json={}).status_code == 404


def test_scoped_screencast_relays_binary_and_keeps_live_state_clean(monkeypatch):
    import asyncio
    from fire_engine.orca_live import OrcaLive

    async def exercise():
        live = OrcaLive(None)
        sent = []
        monkeypatch.setattr(live, "_send", sent.append)
        key, queue = live.watch_world_stream("browser.screencast", {"page": "page-1"})
        assert sent[-1] == {"op": "worldStream", "key": key, "method": "browser.screencast",
                            "params": {"page": "page-1"}}
        live.on_event({"t": "frame", "key": key, "stream": "browser.screencast", "runtimeId": "scratch",
                       "result": {"type": "ready", "subscriptionId": "capture-1", "browserPageId": "page-1"}})
        live.on_event({"t": "binary", "key": key, "stream": "browser.screencast", "bytesBase64": "AAEC"})
        assert (await queue.get())["result"]["subscriptionId"] == "capture-1"
        assert (await queue.get())["bytesBase64"] == "AAEC"
        assert key not in live.state.streams
        live.unwatch_world_stream(key)
        assert sent[-1] == {"op": "worldUnsubscribe", "key": key}

    asyncio.run(exercise())


def test_scoped_native_windows_share_screen_addresses(served, monkeypatch):
    from fire_engine.orca_rpc import OrcaRpc

    async def call(_rpc, method, params, **_kwargs):
        if method == "computer.listWindows":
            assert params == {"app": "test.app"}
            return {"ok": True, "result": {"windows": [
                {"app": {"id": "test.app"}, "id": 42, "index": 0, "title": "Window",
                 "width": 800, "height": 600, "isOffscreen": False},
                {"app": {"id": "test.app"}, "id": None, "index": 1, "title": "Second"},
            ]}}
        return {"ok": True, "result": {"tabs": [], "sessions": []}}

    monkeypatch.setattr(OrcaRpc, "call", call)
    client, _chat, lane, _app = served
    monkeypatch.setattr(lane._chat, "rpc", OrcaRpc(), raising=False)
    body = client.get("/api/world", params={"home": "orca", "kind": "screen", "screenApp": "test.app"}).json()
    assert_world(body)
    assert {e["ref"]["id"] for e in body["entities"]} == {"desktop:test.app:id:42", "desktop:test.app:index:1"}
    assert body["entities"][0]["entity"]["width"] == 800


def test_browser_screen_ref_supplies_native_page_id(served, monkeypatch):
    from fire_engine.orca_rpc import OrcaRpc

    async def call(_rpc, method, params, **_kwargs):
        assert (method, params) == ("browser.tabShow", {"page": "page-1"})
        return {"ok": True, "result": {"title": "Scratch"}}

    monkeypatch.setattr(OrcaRpc, "call", call)
    client, _chat, lane, _app = served
    monkeypatch.setattr(lane._chat, "rpc", OrcaRpc(), raising=False)
    response = client.post("/api/commands", headers=ORIGIN, json={
        "operation": "invoke", "action": "browser.tabShow",
        "target": {"home": "orca", "kind": "screen", "id": "browser:page-1"},
    }).json()
    assert response["result"]["view"]["title"] == "Scratch"


def test_host_diagnostics_accept_fractional_cpu(served, monkeypatch):
    from fire_engine.orca_rpc import OrcaRpc

    async def call(_rpc, method, params, **_kwargs):
        value = {"totalCpu": 0.7, "app": {"other": {"cpu": 0.7, "memory": 4096}}}
        return {"ok": True, "result": value if method == "diagnostics.memory" else {}}

    monkeypatch.setattr(OrcaRpc, "call", call)
    client, _chat, lane, _app = served
    monkeypatch.setattr(lane._chat, "rpc", OrcaRpc(), raising=False)
    body = client.get("/api/world?home=orca&kind=hostStatus").json()
    assert_world(body)
    resources = next(row["entity"] for row in body["entities"] if row["ref"]["id"] == "resources")
    assert resources["values"]["totalCpu"] == 0.7


def test_native_peer_streams_publish_their_frame_contract_and_owner_requirement(served):
    client, *_ = served
    world = client.get("/api/world?home=orca&kind=orcaCapability").json()
    assert_world(world)
    native = {row["ref"]["id"]: row["entity"] for row in world["entities"] if "frameSchema" in row["entity"]}
    assert set(native) == {"browser.clientHost.attach", "desktopBrowserBridge.attach", "network.browserTunnel"}
    for method, record in native.items():
        assert record["frameSchema"].endswith("#/$defs/" + method)
        assert record["family"] == "screens" and record["reason"]


def test_hints_cannot_claim_the_renderer_role_and_private_streams_require_the_owner(served):
    client, *_ = served
    path = "/api/orca/world-stream/"
    for method in ("runtime.clientEvents.subscribe", "accounts.subscribe", "accounts.antigravityChatSignInSubscribe"):
        assert client.post(path + method, headers=AGENT, json={}).status_code == 403
    args = {"browserHostRequests": True}
    assert client.post(path + "runtime.clientEvents.subscribe", headers=ORIGIN, json=args).status_code == 400
    assert invoke(client, "runtime.clientEvents.subscribe", args)["ok"] is False


def test_workspace_delete_selects_the_native_method_and_refuses_agents(served, monkeypatch):
    from fire_engine.orca_rpc import OrcaRpc

    calls = []

    async def call(_rpc, method, params, **_kwargs):
        calls.append((method, params))
        return {"ok": True, "result": {"removed": True}}

    monkeypatch.setattr(OrcaRpc, "call", call)
    client, _, lane, _ = served
    monkeypatch.setattr(lane, "allowed", None)
    monkeypatch.setattr(lane._chat, "rpc", OrcaRpc(), raising=False)

    def remove(ident, headers=ORIGIN):
        return client.post("/api/commands", headers=headers, json={
            "operation": "invoke", "action": "workspaces.remove",
            "target": {"home": "orca", "kind": "workspace", "id": ident}, "arguments": {},
        }).json()

    worktree = remove("repo::/tmp/scratch")
    assert worktree["ok"] is True, worktree
    assert remove("folder:scratch-folder")["ok"] is True
    assert remove("folder:scratch-folder", AGENT)["code"] == "action_unavailable"
    assert calls == [
        ("worktree.rm", {"worktree": "id:repo::/tmp/scratch"}),
        ("folderWorkspace.delete", {"folderWorkspaceId": "scratch-folder", "requireUniqueId": True}),
    ]
