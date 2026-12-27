"""Fire's settings forms on the owner command boundary."""
import asyncio
import hashlib
import json
import sqlite3
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from conftest import FakeOrcaChat, FakeResources
from fire_engine.app import create_app
from fire_engine import orca_owned_settings, orca_settings_apply, orca_world
from fire_engine.lane import ChatLane

BASE = "http://127.0.0.1:8849"
OWNER = {"Origin": BASE}
AGENT = {**OWNER, "Authorization": "Bearer scratch-agent"}


def test_project_text_recipe_writes_native_model_and_effort_without_replacing_other_actions():
    parent = {"defaultTuiAgent": "codex", "sourceControlAi": {}}
    other = {"commandInputTemplate": "Pull request"}
    repo = {"sourceControlAi": {"actionOverrides": {"pullRequest": other}}}
    key = "sourceControlAi.modelOverridesByOperation.commitMessage"
    ai = orca_owned_settings.project_recipe(repo, key + ".model", "scratch-model", settings=parent)
    assert repo["sourceControlAi"] == {"actionOverrides": {"pullRequest": other}}
    assert ai["modelOverridesByOperation"]["commitMessage"]["selectedModelByAgent"] == {"codex": "scratch-model"}
    changed = orca_owned_settings.project_recipe({"sourceControlAi": ai}, key + ".effort", "low", settings=parent)
    assert changed["modelOverridesByOperation"]["commitMessage"]["selectedThinkingByModel"] == {"scratch-model": "low"}
    assert changed["actionOverrides"]["pullRequest"] == other
    assert orca_owned_settings.verify_recipe({"sourceControlAi": changed}, key + ".effort", "low", settings=parent)
    later = {**parent, "sourceControlAi": {"actions": {"commitMessage": {"agentId": "claude"}}}}
    assert orca_owned_settings.verify_recipe({"sourceControlAi": changed}, key + ".model", "scratch-model", settings=later)
    remote = {"connectionId": "scratch.host", "sourceControlAi": changed}
    updated = orca_owned_settings.project_recipe(remote, key + ".model", "remote-model", settings=parent)
    assert updated["modelOverridesByOperation"]["commitMessage"]["selectedModelByAgentByHost"] == {
        "local": {"codex": "scratch-model"}, "ssh:scratch.host": {"codex": "remote-model"},
    }
    assert orca_owned_settings.verify_recipe({**remote, "sourceControlAi": updated}, key + ".model", "remote-model", settings=parent)
    mode = "sourceControlAi.actionOverrides.commitMessage.mode"
    assert orca_owned_settings.verify_recipe({"sourceControlAi": updated}, mode, "customize", settings=parent)
    restored = orca_owned_settings.project_recipe({"sourceControlAi": updated}, mode, "use-global", settings=parent)
    assert restored == {"actionOverrides": {"pullRequest": other}}


def test_project_recipe_picker_preserves_inherited_agent_and_checks_native_capabilities():
    form = orca_owned_settings.form
    key = "sourceControlAi.actionOverrides.commitMessage.selection"
    settings = {"defaultTuiAgent": "codex"}
    repo = {"sourceControlAi": {"actionOverrides": {"commitMessage": {"agentId": None}}}}
    catalog = {"codex": {"label": "Codex", "defaultModel": "terra", "models": [
        {"value": "terra", "label": "GPT-5.6 Terra",
         "efforts": [{"value": "low", "label": "Low"}], "defaultEffort": "low"},
    ]}}
    picker = form.text_picker(settings, "commitMessage", catalog, project=repo["sourceControlAi"])
    assert picker["value"] == ["default", "", ""]
    assert picker["agentPicker"]["defaultAgent"] == "codex"
    assert picker["agentPicker"]["agents"][0]["defaultModel"] == "terra"
    value = ["default", "terra", "low"]
    saved = orca_owned_settings.project_recipe(repo, key, value, settings=settings, catalog=catalog)
    assert form.text_picker(settings, "commitMessage", catalog, project=saved)["value"] == value
    for rejected in (["unsupported", "", ""], ["codex", "invented-model", ""], ["codex", "", "invented-effort"]):
        with pytest.raises(orca_world.CallFailed):
            orca_owned_settings.project_recipe(repo, key, rejected, settings=settings, catalog=catalog)


class OrcaSettings:
    def __init__(self):
        self.settings = {
            "minimaxGroupId": "", "minimaxEndpoint": "overseas",
            "nativeChatCiResultLines": True, "nativeChatAutoContinueAfterUsageLimit": False,
            "agentDefaultEnv": {"TOKEN": "never-return-this"},
        }
        self.limit = {"maxTerminals": 256, "daemonNonce": "test-daemon", "editable": True, "source": "default"}
        self.repo = {"id": "r1", "displayName": "Scratch project", "symlinkPaths": [], "worktreeBaseRef": "main"}
        self.project = {"id": "repo:r1", "sourceRepoIds": ["r1"]}
        self.platform = "darwin"
        self.issue_command = None
        self.setups = []
        self.ssh_targets = []
        self.writes = []

    async def call(self, method, params, *, timeout_s):
        if method == "settings.update":
            self.writes.append((method, params))
            self.settings.update(params)
        elif method == "terminalDaemon.setLimit":
            self.writes.append((method, params))
            self.limit.update(maxTerminals=params["maxTerminals"], source="configured")
        elif method == "repo.update":
            self.writes.append((method, params))
            self.repo.update(params["updates"])
        elif method == "projectHostSetup.update":
            self.writes.append((method, params))
            setup = next(row for row in self.setups if row["id"] == params["setupId"] and row["hostId"] == params["hostId"])
            setup.update(params["updates"])
            return {"ok": True, "result": {"result": {"setup": setup}}}
        elif method == "project.update":
            self.writes.append((method, params))
            self.project.update(params["updates"])
        elif method == "repo.issueCommandWrite":
            self.writes.append((method, params))
            self.issue_command = params["content"]
        results = {
            "settings.get": {"settings": self.settings}, "settings.update": {"settings": self.settings},
            "settings.getAgentLaunch": {"settings": {}}, "settings.getTerminalQuickCommands": {"terminalQuickCommands": []},
            "ui.get": {"ui": {}}, "ui.getJiraQuickFilters": {"statuses": []},
            "terminalDaemon.limit": self.limit, "terminalDaemon.setLimit": self.limit,
            "repo.list": {"repos": [self.repo]},
            "repo.show": {"repo": self.repo}, "repo.update": {"repo": self.repo},
            "repo.hooksCheck": {"status": "ok", "hooks": None}, "repo.sparsePresets": {"presets": []},
            "host.platform": {"platform": self.platform}, "project.list": {"projects": [self.project]},
            "project.update": {"project": self.project}, "host.wsl.listDistros": ["Ubuntu"],
            "accounts.list": {"rateLimits": {"opencodeGoApiKeyConfigured": True}},
            "github.listBindableAccounts": {"accounts": []}, "jira.listProjects": [],
            "ssh.listEditableTargets": {"targets": []}, "ssh.listTargetSummaries": {"targets": self.ssh_targets},
            "projectHostSetup.list": {"setups": self.setups},
            "repo.baseRefDefault": {"defaultBaseRef": "main"},
            "repo.issueCommandRead": {"localContent": self.issue_command}, "repo.issueCommandWrite": {"ok": True},
        }
        return {"ok": True, "result": results[method], "_meta": {"runtimeId": "scratch-runtime"}}


@pytest.fixture
def door():
    chat = FakeOrcaChat()
    chat.rpc = OrcaSettings()
    guard, _ = create_app(port=8849, lane=ChatLane(chat), resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        yield client, chat.rpc


def read(client, headers=OWNER, **params):
    return client.get("/api/world", params={"home": "orca", "kind": "settingsScope", **params}, headers=headers).json()


def save(client, row, changes, headers=OWNER, action="settings.orca.update"):
    return client.post("/api/commands", headers=headers, json={
        "operation": "invoke", "action": action, "target": row["ref"],
        "arguments": {"revision": row["entity"]["revision"], "changes": changes},
    }).json()


def test_owner_values_stay_typed_and_secret_values_never_leave_orca(door):
    client, _ = door
    snapshot = read(client)
    assert snapshot["unavailable"] == []
    row, = snapshot["entities"]
    assert row["ref"] == {"home": "orca", "kind": "settingsScope", "id": "orca-global"}
    values = row["entity"]["values"]
    assert values["nativeChatCiResultLines"]["value"] is True
    assert values["nativeChatCiResultLines"]["state"] == "read-only"
    assert values["maxTerminals"]["value"] == 256
    assert values["branchPrefix"]["state"] == "read-only"
    assert values["branchPrefix"]["value"] == "git-username"
    assert values["branchPrefix"]["detail"] == "No git username configured"
    assert "never-return-this" not in str(snapshot)
    assert read(client, AGENT)["entities"] == []


def test_development_folders_keep_batch_ownership_and_the_provider_key_stays_private(door):
    client, rpc = door
    fields = orca_owned_settings.fields(False)
    folders = fields["devPluginPaths"]
    assert folders["label"] == "Development folders" and folders["presentation"] == "development-folders"
    assert folders["access"] == "batch" and "devPluginPaths" in orca_settings_apply.KEYS
    row, = read(client)["entities"]
    assert row["entity"]["values"]["opencodeGoApiKey"] == {"state": "read-only", "value": "Configured"}
    assert fields["opencodeGoApiKey"]["label"] == "OpenCode Go API Key"
    assert "Orca’s desktop app" in fields["opencodeGoApiKey"]["lockReason"]
    assert not save(client, row, {"opencodeGoApiKey": "scratch-secret"})["ok"]
    assert rpc.writes == []


def test_active_profile_fills_desktop_preferences_and_rereads_without_writing(door, tmp_path, monkeypatch):
    client, rpc = door
    rpc.runtime_json = tmp_path / "orca-runtime.json"
    index = tmp_path / "orca-profile-index.json"
    index.write_text(json.dumps({"activeProfileId": "selected-profile"}))
    paths = {}
    for name, prefix in (("local-default", "none"), ("selected-profile", "custom")):
        db = tmp_path / "profiles" / name / "profile-state.db"
        db.parent.mkdir(parents=True)
        with sqlite3.connect(db) as con:
            con.execute("CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT)")
            con.executemany("INSERT INTO profile_state_documents VALUES (?, ?)", [
                ("settings", json.dumps({
                    "branchPrefix": prefix, "branchPrefixCustom": "desk",
                    "refreshLocalBaseRefOnWorktreeCreate": True, "jiraIssueKeyCasing": "preserve",
                    "sourceControlCompareAgainstUpstream": True,
                    "agentHibernationIdleMs": 2_700_000, "nativeChatCiResultLines": False,
                    "terminalDefaultShell": "/bin/fish", "terminalDefaultShellArgs": [],
                    "machineName": "Scratch Orca", "showMobileButton": False,
                    "mobilePairingConnectionMode": "local-only", "mobilePairingCustomAddress": "::1",
                    "mobilePairingCustomAddresses": ["::1", "127.0.0.1"],
                    "wslHostOfferDismissed": True,
                    "showMenuBarIcon": True, "computerAwakeMode": "always",
                    "floatingTerminalCwd": "/scratch/floating", "floatingTerminalEnabled": True,
                    "experimentalAgentDashboardMode": "pop-out",
                    "floatingTerminalTriggerLocation": "status-bar",
                    "minimizeToTrayOnClose": False, "keepComputerAwakeWhileAgentsRun": True,
                    "hostSettingOverrides": {"local": {"defaultWorktreeLocation": "/scratch/workspaces"}},
                    "httpProxyUrl": "https://proxy-user:proxy-secret@example.invalid:1234",
                    "opencodeGoApiKey": "provider-secret",
                    "sourceControlAi": {"enabled": True, "actions": {"fixChecks": {"agentId": "codex"}}},
                })),
                ("ui", json.dumps({"statusBarItems": ["ports", "codex", {"invalid": True}]})),
                ("repos", json.dumps([{"id": "r1", "worktreeBaseRef": "stale", "hookSettings": {
                    "scripts": {"setup": "printf scratch"},
                }}])),
            ])
        paths[name] = db
    files = (index, *paths.values())
    before = [hashlib.sha256(path.read_bytes()).hexdigest() for path in files]
    connect = sqlite3.connect
    reopened = []

    def read_only(database, **kwargs):
        assert database.endswith("?mode=ro") and kwargs["uri"]
        reopened.append(database)
        return connect(database, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", read_only)
    rpc.settings["sourceControlAi"] = {"enabled": False}
    mobile = client.get("/api/world", params={"home": "orca", "kind": "appSettings"}, headers=OWNER).json()
    profile = next(row["entity"]["values"] for row in mobile["entities"] if row["ref"]["id"] == "desktop-profile")
    assert profile["wslHostOfferDismissed"] is True
    assert profile["showMenuBarIcon"] is True
    assert profile["computerAwakeMode"] == "always"
    assert profile["floatingTerminalCwd"] == "/scratch/floating"
    assert profile["statusBarItems"] == ["ports", "codex"]
    assert profile["experimentalAgentDashboardMode"] == "pop-out"
    assert {key: profile[key] for key in ("machineName", "showMobileButton", "mobilePairingConnectionMode",
                                        "mobilePairingCustomAddress", "mobilePairingCustomAddresses")} == {
        "machineName": "Scratch Orca", "showMobileButton": False, "mobilePairingConnectionMode": "local-only",
        "mobilePairingCustomAddress": "::1", "mobilePairingCustomAddresses": ["::1", "127.0.0.1"],
    }
    row, = read(client)["entities"]
    values = row["entity"]["values"]
    assert values["branchPrefix"]["state"] == "read-only"
    assert values["branchPrefix"]["value"] == "custom"
    assert values["branchPrefixCustom"]["value"] == "desk"
    assert values["jiraIssueKeyCasing"]["value"] == "preserve"
    assert values["refreshLocalBaseRefOnWorktreeCreate"]["value"] is True
    assert values["sourceControlCompareAgainstUpstream"]["value"] is True
    assert values["hostSettingOverrides.local.defaultWorktreeLocation"]["value"] == "/scratch/workspaces"
    assert values["terminalDefaultShell"]["value"] == "/bin/fish"
    assert values["terminalDefaultShellArgs"]["value"] == []
    assert values["agentHibernationIdleMs"]["value"] == 45
    assert values["nativeChatCiResultLines"]["value"] is True
    assert values["sourceControlAi.enabled"]["value"] is False
    assert values["sourceControlAi.actions.fixChecks.agentId"]["value"] == "codex"
    assert values["httpProxyUrl"]["value"] == "https://example.invalid:1234"
    assert values["opencodeGoApiKey"]["value"] == "Configured"
    assert "proxy-secret" not in str(row)
    assert "provider-secret" not in str(row)
    assert all(value["state"] != "unavailable" for value in values.values())
    project, = read(client, repo="r1")["entities"]
    assert project["entity"]["values"]["worktreeBaseRef"]["value"] == "main"
    assert project["entity"]["values"]["hookSettings.scripts.setup"]["value"] == "printf scratch"
    assert [hashlib.sha256(path.read_bytes()).hexdigest() for path in files] == before
    index.write_text(json.dumps({"activeProfileId": "local-default"}))
    assert read(client)["entities"][0]["entity"]["values"]["branchPrefix"]["value"] == "none"
    assert len(reopened) == 4


def test_batch_fields_use_the_writer_snapshot_and_remain_refused_on_the_immediate_route(door, monkeypatch):
    client, rpc = door
    rpc.repo["gitUsername"] = "scratch-user"
    snapshot = {"profileId": "scratch", "values": {
        "branchPrefix": "git-username", "agentHibernationIdleMs": 2_700_000,
        "sourceControlGroupOrder": "staged-first",
    }}
    rpc.settings["sourceControlGroupOrder"] = "changes-first"

    async def writer_read(_keeper):
        return snapshot

    class Keeper:
        async def _restart_pid(self):
            return 100

    monkeypatch.setattr(orca_settings_apply, "keeper_for", lambda _rpc: Keeper())
    monkeypatch.setattr(orca_settings_apply, "read", writer_read)
    row, = read(client)["entities"]
    assert row["entity"]["batchRevision"] == orca_settings_apply.revision(snapshot)
    values = row["entity"]["values"]
    assert values["branchPrefix"] == {"state": "set", "value": "git-username", "detail": "scratch-user"}
    assert values["agentHibernationIdleMs"]["value"] == 45
    assert values["sourceControlGroupOrder"]["value"] == "staged-first"
    assert not save(client, row, {"branchPrefix": "none"})["ok"]
    assert save(client, row, {"minimaxEndpoint": "cn"})["ok"]
    assert rpc.writes == [("settings.update", {"minimaxEndpoint": "cn"})]


def test_ssh_host_editor_uses_the_same_order_and_ownership_as_the_writer(door, monkeypatch):
    client, rpc = door
    rpc.platform = "win32"
    saved_hosts = [
        {"id": "one", "label": "Shared label", "host": "one.invalid", "port": 22, "username": "", "configHost": "saved-alias"},
        {"id": "runtime-ssh-hidden", "label": "Hidden", "host": "hidden.invalid"},
        {"id": "two", "label": "Shared label", "host": "two.invalid", "port": 2202,
         "username": "runner", "orcadFence": {}},
    ]
    columns = orca_settings_apply.ssh
    snapshot = {"profileId": "scratch", "storage": {"sshTargets": saved_hosts},
                "values": {"sshTargets." + field: columns.column(saved_hosts, field) for field in columns.FIELDS}}

    async def writer_read(_keeper):
        return snapshot

    class Keeper:
        async def _restart_pid(self):
            return 100

    monkeypatch.setattr(orca_settings_apply, "keeper_for", lambda _rpc: Keeper())
    monkeypatch.setattr(orca_settings_apply, "read", writer_read)
    row, = read(client)["entities"]
    values = row["entity"]["values"]
    assert values["sshTargets.label"]["hostList"] == {"windows": True, "targets": [
        {"id": "one", "editable": True, "configAlias": "saved-alias"}, {"id": "two", "editable": False},
    ]}
    assert values["sshTargets.host"]["value"] == ["Shared label · one.invalid", "Shared label · two.invalid"]


def test_owned_settings_form_exposes_the_full_profile_writer_allowlist():
    fields = orca_owned_settings.fields(False)
    assert {key for key, field in fields.items() if field.get("access") == "batch"} == orca_settings_apply.KEYS
    assert {key for key, field in fields.items() if field.get("presentation") == "shell-arguments"} == {"terminalDefaultShellArgs"}


def test_experimental_controls_follow_orca_labels_and_platform(door):
    client, rpc = door
    win = "experimentalWslHosts"
    rows, = read(client)["entities"]
    assert rows["entity"]["values"][win]["hidden"] is True
    rpc.platform = "win32"
    rows, = read(client)["entities"]
    assert "hidden" not in rows["entity"]["values"][win]
    assert "wslHostOfferDismissed" not in rows["entity"]["values"]
    fields = orca_owned_settings.fields(False)
    assert fields[win]["label"] == "WSL distros as hosts"
    assert fields["experimentalEphemeralVms"]["label"] == "Cloud VM"


def test_batch_snapshot_probes_connection_when_settings_open_on_startup(monkeypatch):
    connected = False
    snapshot = {"profileId": "scratch", "values": {}}

    async def refresh():
        nonlocal connected
        connected = True

    async def restart_pid():
        return 100

    async def writer_read(_keeper):
        return snapshot

    rpc = SimpleNamespace(home=SimpleNamespace(on=True, refresh=refresh))
    keeper = SimpleNamespace(_restart_pid=restart_pid)
    monkeypatch.setattr(orca_settings_apply, "keeper_for", lambda _rpc: keeper if connected else None)
    monkeypatch.setattr(orca_settings_apply, "read", writer_read)
    assert asyncio.run(orca_owned_settings.batch_snapshot(rpc)) == snapshot


def test_owner_write_checks_scope_value_and_revision_before_native_rpc(door):
    client, rpc = door
    row, = read(client)["entities"]
    assert not save(client, row, {"minimaxEndpoint": "cn"}, AGENT)["ok"]
    assert not save(client, row, {"branchPrefix": "none"})["ok"]
    assert not save(client, row, {"minimaxEndpoint": "arbitrary"})["ok"]
    assert not save(client, row, {"nativeChatAutoContinueAfterUsageLimit": 1})["ok"]
    assert rpc.writes == []
    assert save(client, row, {"minimaxEndpoint": "cn"})["result"]["view"] == {"saved": True}
    assert rpc.writes == [("settings.update", {"minimaxEndpoint": "cn"})]
    assert save(client, row, {"minimaxGroupId": "old-form"})["code"] == "stale"
    fresh, = read(client)["entities"]
    assert fresh["entity"]["values"]["minimaxEndpoint"]["value"] == "cn"


def test_terminal_limit_uses_the_current_daemon_nonce(door):
    client, rpc = door
    row, = read(client)["entities"]
    assert not save(client, row, {"maxTerminals": 0})["ok"]
    assert save(client, row, {"maxTerminals": 2})["ok"]
    assert rpc.writes == [("terminalDaemon.setLimit", {"maxTerminals": 2, "daemonNonce": "test-daemon"})]


def test_project_write_is_scoped_to_the_selected_repo(door):
    client, rpc = door
    row, = read(client, repo="r1")["entities"]
    assert row["ref"] == {"home": "orca", "kind": "settingsScope", "id": "orca-project:r1"}
    assert row["entity"]["label"] == "Scratch project"
    assert not save(client, row, {"worktreeBasePath": "/tmp/scratch"}, AGENT, "settings.orca.projectUpdate")["ok"]
    assert save(client, row, {"worktreeBasePath": "/tmp/scratch"}, action="settings.orca.projectUpdate")["ok"]
    assert rpc.writes == [("repo.update", {"repo": "id:r1", "updates": {"worktreeBasePath": "/tmp/scratch"}})]


def test_windows_project_runtime_can_select_only_a_native_distro(door):
    client, rpc = door
    field = "localWindowsRuntimePreference"
    name = "settings.orca.projectUpdate"
    row, = read(client, repo="r1")["entities"]
    assert row["entity"]["values"][field] == {"state": "read-only", "value": "inherit-global", "hidden": True}
    assert not save(client, row, {field: "wsl:Ubuntu"}, action=name)["ok"]
    rpc.platform = "win32"
    row, = read(client, repo="r1")["entities"]
    assert {"label": "WSL · Ubuntu", "value": "wsl:Ubuntu"} in row["entity"]["values"][field]["options"]
    assert not save(client, row, {field: "wsl:unknown"}, action=name)["ok"]
    assert save(client, row, {field: "wsl:Ubuntu"}, action=name)["ok"]
    assert rpc.writes == [("project.update", {
        "projectId": "repo:r1", "updates": {field: {"kind": "wsl", "distro": "Ubuntu"}},
    })]


def test_new_project_writes_use_native_repo_routes(door):
    client, rpc = door
    action = "settings.orca.projectUpdate"
    hosted = "sourceControlAi.prCreationDefaults.draft"
    row, = read(client, repo="r1")["entities"]
    assert save(client, row, {hosted: "on"}, action=action)["ok"]
    assert rpc.repo["sourceControlAi"]["prCreationDefaults"] == {"draft": True}
    row, = read(client, repo="r1")["entities"]
    assert row["entity"]["values"][hosted]["value"] == "on"
    assert save(client, row, {hosted: "inherit"}, action=action)["ok"]
    row, = read(client, repo="r1")["entities"]
    assert not save(client, row, {"localIssueCommand": "printf scratch"}, AGENT, action)["ok"]
    assert save(client, row, {"localIssueCommand": "printf scratch"}, action=action)["ok"]
    assert rpc.writes[-1] == ("repo.issueCommandWrite", {"repo": "id:r1", "content": "printf scratch"})
    row, = read(client, repo="r1")["entities"]
    assert row["entity"]["values"]["localIssueCommand"]["value"] == "printf scratch"


def test_independent_host_path_is_scoped_and_registered_checkouts_require_reimport(door):
    client, rpc = door
    rpc.repo["path"] = "/scratch/b"
    rpc.setups = [
        {"id": "a", "projectId": "repo:r1", "hostId": "local", "repoId": "", "path": "/scratch/a", "setupState": "not-set-up"},
        {"id": "b", "projectId": "repo:r1", "hostId": "ssh:b", "repoId": "r2", "path": "/scratch/b"},
        {"id": "pending", "projectId": "repo:r1", "hostId": "ssh:pending", "repoId": "", "path": "", "setupState": "not-set-up"},
    ]
    rpc.ssh_targets = [{"id": "b", "label": "Build host"}, {"id": "next", "label": "Next host"}]
    row, = read(client, repo="r1")["entities"]
    locations = row["entity"]["values"]["projectHostSetups"]
    assert locations["value"] == ["/scratch/a", "/scratch/b", ""]
    assert locations["hostLocations"] == [
        {"id": "a", "host": "local", "label": "Local Mac", "editable": True, "status": "Not set up"},
        {"id": "b", "host": "ssh:b", "label": "Build host", "editable": False, "repo": "r2"},
        {"id": "pending", "host": "ssh:pending", "label": "pending", "editable": True, "status": "Not set up"},
    ]
    assert locations["hostSetup"] == {"project": "repo:r1", "options": [{"value": "ssh:next", "label": "Next host"}]}
    action = "settings.orca.projectUpdate"
    assert not save(client, row, {"projectHostSetups": ["/scratch/a", "/new/b", ""]}, action=action)["ok"]
    assert save(client, row, {"projectHostSetups": ["/new/a", "/scratch/b", ""]}, action=action)["ok"]
    assert rpc.writes == [("projectHostSetup.update", {"setupId": "a", "hostId": "local", "updates": {"path": "/new/a"}})]


def test_native_env_editor_preserves_hidden_values_and_validates_agent(door):
    client, rpc = door
    rpc.settings["agentDefaultEnv"] = {"codex": {"TOKEN": "scratch-secret"}}
    row, = read(client)["entities"]
    assert row["entity"]["values"]["agentDefaultEnv"]["value"] == ["codex.TOKEN"]
    assert "scratch-secret" not in str(row)
    assert not save(client, row, {"agentDefaultEnv": ["codex.TOKEN", "unknown.NEW=1"]})["ok"]
    assert save(client, row, {"agentDefaultEnv": ["codex.TOKEN", "codex.NEW=1"]})["ok"]
    assert rpc.settings["agentDefaultEnv"] == {"codex": {"TOKEN": "scratch-secret", "NEW": "1"}}
