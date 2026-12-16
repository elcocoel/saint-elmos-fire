"""Apply keeps a recoverable pre-write profile and restarts Orca on backup failure.

Orca's own profile code runs from a private copy of Orca.app (tools/scratch-orca.sh app, or SCRATCH_ORCA_APP), never
the installed app: `orca_app` refuses any path that is, or resolves into, an Applications folder."""
import asyncio
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from fire_engine import orca_settings_apply as settings
from fire_engine.orca_keeper import OrcaKeeper
from fire_engine.orca_rpc import OrcaUnavailable

from tests.orca_copy import orca_copy, scratch_copy


@pytest.fixture(scope="module")
def orca_app():
    return orca_copy()


def test_only_a_scratch_copy_of_orca_runs():
    for installed in ("/Applications/Orca.app", "/System/Volumes/Data/Applications/Orca.app",
                      str(Path.home() / "Applications/Orca.app")):
        with pytest.raises(ValueError, match="installed Orca"):
            scratch_copy(Path(installed))


def test_a_copy_that_links_back_to_the_installed_binary_is_refused(tmp_path):
    binary = tmp_path / "Orca.app/Contents/MacOS"
    binary.mkdir(parents=True)
    (binary / "Orca").symlink_to("/Applications/Orca.app/Contents/MacOS/Orca")
    with pytest.raises(ValueError, match="installed Orca"):
        scratch_copy(tmp_path / "Orca.app")


def test_shell_argument_batch_distinguishes_login_shell_empty_and_exact_arguments():
    key = "terminalDefaultShellArgs"
    assert settings.clean(key, None) is None
    assert settings.clean(key, []) == []
    arguments = ["--rcfile", " /tmp/shell init ", " "]
    assert settings.clean(key, arguments) == arguments


def test_global_recipe_applies_model_before_effort_and_resets_branch_prompt():
    key = "sourceControlAi.modelOverridesByOperation.branchName"
    reset = "sourceControlAi.actions.branchName.commandInputTemplate"
    storage = {"defaultTuiAgent": "codex", "sourceControlAi": {"actions": {"branchName": {
        "commandInputTemplate": "Old instructions", "agentArgs": "--flag",
    }}}}
    snapshot = {"storage": storage, "values": {}, "models": {"codex": []}}
    changes = {key + ".effort": "low", key + ".model": "scratch-model", reset: settings.clean(reset, None)}
    patch = settings.form.storage_patch(snapshot, changes)
    ai = patch["sourceControlAi"]
    assert ai["actions"]["branchName"] == {"agentArgs": "--flag", "commandInputTemplate": "{basePrompt}"}
    assert ai["modelOverridesByOperation"]["branchName"]["selectedThinkingByModel"] == {"scratch-model": "low"}
    assert settings.form.project({**storage, **patch}, key + ".effort") == "low"


def test_global_recipe_picker_writes_agent_model_and_effort_together():
    catalog = {"codex": {"label": "Codex", "defaultModel": "terra", "models": [
        {"value": "terra", "label": "GPT-5.6 Terra", "efforts": [{"value": "low", "label": "Low"}]},
    ]}}
    storage = {"defaultTuiAgent": "claude", "sourceControlAi": {}}
    value = ["codex", "terra", "low"]
    key = "sourceControlAi.actions.commitMessage.selection"
    patch = settings.form.storage_patch({"storage": storage, "values": {}, "recipeAgents": catalog},
                                        {key: settings.clean(key, value)})
    assert settings.form.text_picker({**storage, **patch}, "commitMessage", catalog)["value"] == value


@pytest.fixture
def profile(tmp_path, monkeypatch, orca_app):
    orca = orca_app  # the scratch copy
    monkeypatch.setenv("HOME", str(tmp_path))
    root = tmp_path / "scratch"
    directory = root / "profiles" / "second"
    directory.mkdir(parents=True)
    (root / "orca-profile-index.json").write_text(json.dumps({
        "activeProfileId": "second", "profiles": [{"id": "first"}, {"id": "second"}],
    }))
    # Seed through Orca's own offline profile code, found by export like the writer finds it.
    state = "main/persistence/profile-state/"
    subprocess.run([
        orca / "Contents/MacOS/Orca", "-e",
        "const {find, missing} = require(process.argv[1]).bundleExports(process.argv[2]);"
        f"const active = find('getActiveProfileStateLocation', ['{state}offline-access/profile-state-active-location']);"
        f"const seed = find('updateAgentHookSettingsFromProfileState', ['{state}offline-access/profile-state-offline-settings']);"
        "if (missing.length) throw new Error('Orca does not provide ' + missing.join(', '));"
        "seed(active(process.argv[3]), true);",
        settings.WRITER.with_name("orca_bundle_exports.cjs"), orca / "Contents/Resources/app.asar.unpacked/out", root,
    ], env={"HOME": str(tmp_path), "PATH": os.defpath, "ELECTRON_RUN_AS_NODE": "1"}, check=True)
    return root, directory / "profile-state.db", orca_app


def saved_state(db):
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        revision, = conn.execute("SELECT value FROM profile_state_meta WHERE key='revision'").fetchone()
        payload, = conn.execute("SELECT payload FROM profile_state_documents WHERE domain='settings'").fetchone()
        return int(revision), json.loads(payload)


async def write_batch(profile, app=None):
    root, _, orca_app = profile
    app = app or orca_app
    changes = {"branchPrefixCustom": "new-prefix", "terminalDefaultShellArgs": ["-i"]}
    snapshot = await settings.native(app, root, "read", {"keys": list(changes)})
    return await settings.native(app, root, "apply", {
        "profileId": "second", "keys": list(changes), "expected": snapshot["values"], "changes": changes,
    })


def test_backup_captures_active_profile_before_batch(profile):
    _, db, orca = profile
    before = saved_state(db)
    asyncio.run(write_batch(profile))
    backup, = db.parent.glob("profile-state.db.backup.*.db")
    assert saved_state(backup) == before
    revision, values = saved_state(db)
    assert revision == before[0] + 1
    assert values["branchPrefixCustom"] == "new-prefix" and values["terminalDefaultShellArgs"] == ["-i"]


def test_backup_failure_aborts_batch_and_restores_server(profile, monkeypatch):
    root, db, orca = profile
    before = saved_state(db)
    keeper = OrcaKeeper(root / "offer", runtime_json=root / "orca-runtime.json")
    stop, start, wake = AsyncMock(), AsyncMock(return_value=None), AsyncMock(return_value=True)
    monkeypatch.setattr(keeper, "_restart_pid", AsyncMock(return_value=123))
    monkeypatch.setattr(keeper, "_stop_server", stop)
    monkeypatch.setattr(keeper, "_start", start)
    monkeypatch.setattr(keeper, "wake", wake)
    # Keep SQLite's read-only WAL connection usable while new backup files are refused.
    with closing(sqlite3.connect(db)) as conn:
        conn.execute("SELECT 1 FROM profile_state_meta").fetchone()
        db.parent.chmod(0o500)
        try:
            with pytest.raises(OrcaUnavailable) as error:
                asyncio.run(keeper.restart_for_settings(lambda: write_batch(profile)))
        finally:
            db.parent.chmod(0o700)
    assert saved_state(db) == before
    assert not list(db.parent.glob("profile-state.db.backup.*"))
    stop.assert_awaited_once_with(123)
    start.assert_awaited_once_with()
    wake.assert_awaited_once_with()
    assert str(error.value) == "Orca could not back up your profile. Your settings were left unchanged."


def test_backup_export_returning_without_a_file_cannot_write(profile, tmp_path):
    _, db, orca = profile
    before = saved_state(db)
    app = tmp_path / "Drifted.app"
    binary = app / "Contents/MacOS/Orca"
    binary.parent.mkdir(parents=True)
    binary.symlink_to(orca / "Contents/MacOS/Orca")
    bundle = Path("Contents/Resources/app.asar.unpacked/out/main")
    chunks = app / bundle / "chunks"
    chunks.mkdir(parents=True)
    (chunks / "profile-state-backup-job-stub.js").write_text("exports.t = async () => {}")
    (app / bundle / "persistence").symlink_to(orca / bundle / "persistence")
    writer = Path("Contents/Resources/orcad-template")
    (app / writer).symlink_to(orca / writer)
    with pytest.raises(OrcaUnavailable, match="could not back up your profile"):
        asyncio.run(write_batch(profile, app))
    assert saved_state(db) == before


def test_apply_rechecks_connection_after_restart_before_the_save_receipt(monkeypatch, tmp_path):
    snapshot = {"profileId": "scratch", "values": {"branchPrefix": "none"}}
    refresh, reconnect = AsyncMock(), AsyncMock()
    home = SimpleNamespace(on=True, refresh=refresh, quiet=lambda: False)
    rpc = SimpleNamespace(home=home, runtime_json=tmp_path / "orca-runtime.json")

    async def restart(write, *, prepare, reconnected):
        assert await prepare()
        await write()
        await reconnected()

    keeper = SimpleNamespace(app_for=lambda: tmp_path / "Orca.app", runtime_json=rpc.runtime_json, restart_for_settings=restart)
    monkeypatch.setattr(settings.orca_live, "hub", lambda: SimpleNamespace(keeper=keeper, reconnect=reconnect))
    monkeypatch.setattr(settings.orca_world_admin, "rpc_for", lambda _: rpc)
    monkeypatch.setattr(settings, "read", AsyncMock(return_value=snapshot))
    monkeypatch.setattr(settings, "native", AsyncMock(return_value={"status": "ok"}))
    assert asyncio.run(settings.apply(None, settings.TARGET, {
        "revision": settings.revision(snapshot), "changes": {"branchPrefix": "custom"}, "confirmed": True,
    })) == {"saved": True}
    assert [call.kwargs for call in refresh.await_args_list] == [{}, {"force": True}]
    reconnect.assert_awaited_once_with()


def test_recipe_batch_normalizes_model_and_preserves_profile_siblings(profile):
    root, db, orca = profile
    keeper = SimpleNamespace(app_for=lambda: orca, runtime_json=root / "orca-runtime.json")
    before = asyncio.run(settings.read(keeper))
    recipe = "sourceControlAi.actions.fixChecks."
    edits = {recipe + "launchPreferences.options": ["effort=high"], recipe + "agentId": "codex",
             recipe + "launchPreferences.model": "gpt-5.5", "jiraIssueKeyCasing": "preserve",
             "sourceControlCompareAgainstUpstream": True}
    patch = settings.form.storage_patch(before, edits)
    request = {"profileId": before["profileId"], "keys": list(patch), "changes": patch,
               "expectedKeys": sorted(settings.STORAGE_KEYS), "expected": before["storage"]}
    assert asyncio.run(settings.native(orca, root, "apply", request))["status"] == "ok"
    assert asyncio.run(settings.native(orca, root, "apply", request))["status"] == "stale"
    after = asyncio.run(settings.read(keeper))
    assert {key: after["values"][key] for key in edits} == edits
    _, doc = saved_state(db)
    prefs = doc["sourceControlAi"]["actions"]["fixChecks"]["launchPreferences"]
    assert prefs["modelSelection"]["model"] == {"agentId": "codex", "value": "gpt-5.5"}
    assert doc["commitMessageAi"]["enabled"] == doc["sourceControlAi"]["enabled"]
    assert "gpt-5.5" in {model["value"] for model in after["models"]["codex"]}
    switched = settings.form.storage_patch(after, {recipe + "agentId": "claude"})
    assert "launchPreferences" not in switched["sourceControlAi"]["actions"]["fixChecks"]


def test_ssh_edits_commit_with_profile_and_reclaim_alias(profile):
    root, db, orca = profile
    row = {"id": "one", "label": "Lab", "host": "box", "port": 22, "username": "me", "configHost": "lab",
           "remoteRuntimeResolution": {"cached": True}}
    history = {"exhaustedTiers": 0, "names": ["Nautilus"]}
    old_namespace, new_namespace = "ssh:box|22|me:repo", "ssh:box-next|2222|me:repo"
    # A namespace the edited target already has: its names merge (Orca's merge, or Fire's where Orca keeps it inside
    # the app). Labels outside Orca's creature names, so both merges answer the same.
    moved, kept = {"exhaustedTiers": 0, "names": ["lab-one"]}, {"exhaustedTiers": 2, "names": ["lab-two"]}
    old_other, new_other = "ssh:box|22|me:other", "ssh:box-next|2222|me:other"
    documents = {"sshTargets": [row], "deletedSshConfigAliases": ["lab", "keep"],
                 "retiredWorktreeNamesByNamespace": {old_namespace: history, old_other: moved, new_other: kept}}
    # Seed the offline fixture through Orca's own writer, including checksums and revision.
    writer = orca / "Contents/Resources/orcad-template/profile-state-writer-worker-entry.js"
    subprocess.run([orca / "Contents/MacOS/Orca", "-e", """
        const { Worker } = require('node:worker_threads');
        const [entry, databasePath, revision, docs] = process.argv.slice(1);
        const worker = new Worker(entry, {workerData: {databasePath, profileId: 'second', revision: +revision}, execArgv: []});
        worker.on('message', reply => {
          if (!reply.ok) throw new Error('Fixture writer failed');
          if (reply.id === 0) worker.postMessage({id: 1, command: 'write-domains',
            replacements: Object.entries(JSON.parse(docs)).map(([domain, value]) => ({domain, payload: JSON.stringify(value)}))});
          if (reply.id === 1) worker.postMessage({id: 2, command: 'close', refreshLegacyDocuments: false});
        });
    """, writer, db, str(saved_state(db)[0]), json.dumps(documents)],
                   env={"HOME": str(root), "PATH": os.defpath, "ELECTRON_RUN_AS_NODE": "1"}, check=True)
    before_revision = saved_state(db)[0]
    before = asyncio.run(settings.native(orca, root, "read", {"keys": ["sshTargets", "jiraIssueKeyCasing"]}))
    expected = before["values"]
    rows = settings.ssh.patch(expected["sshTargets"], {
        "sshTargets.port": ["Lab · 2222"], "sshTargets.host": ["Lab · box-next"], "sshTargets.label": ["me@box-next"],
    })
    patch = {"sshTargets": rows, "jiraIssueKeyCasing": "preserve"}
    assert asyncio.run(settings.native(orca, root, "apply", {
        "profileId": "second", "keys": list(patch), "changes": patch, "expected": expected,
    })) == {"status": "ok"}
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        saved = {domain: json.loads(payload) for domain, payload in conn.execute(
            "SELECT domain,payload FROM profile_state_documents")}
    assert saved_state(db)[0] == before_revision + 1
    assert saved["settings"]["jiraIssueKeyCasing"] == "preserve"
    assert saved["sshTargets"] == rows and "remoteRuntimeResolution" not in rows[0]
    assert rows[0]["configHost"] == "lab"
    assert saved["deletedSshConfigAliases"] == ["keep"]
    assert saved["retiredWorktreeNamesByNamespace"] == {
        old_namespace: history, new_namespace: history, old_other: moved,
        new_other: {"exhaustedTiers": 2, "names": ["lab-two", "lab-one"]}}
    with pytest.raises(settings.orca_world.CallFailed):
        settings.ssh.patch([{**row, "orcadFence": {}}], {"sshTargets.port": ["Lab · 2223"]})


@pytest.mark.parametrize(("key", "invalid_value"), [
    ("jiraIssueKeyCasing", "uppercase"), ("sourceControlCompareAgainstUpstream", 1),
    ("nativeChatIdleStopMinutes", float("nan")), ("claudeAgentTeamsMode", "native"),
    ("sourceControlAi.actions.fixChecks.launchPreferences.options", ["constructor=bad"]),
    ("nativeChatShellEnvironmentVariables", ["BAD NAME"]), ("localWindowsRuntimeDefault", "wsl:"),
])
def test_invalid_desktop_values_refused_before_restart(key, invalid_value):
    with pytest.raises(settings.orca_world.CallFailed):
        settings.clean(key, invalid_value)


def test_generated_text_model_updates_registered_hosts_and_clears_native_argument(profile):
    root, db, orca = profile
    keeper = SimpleNamespace(app_for=lambda: orca, runtime_json=root / "orca-runtime.json")
    snapshot = asyncio.run(settings.read(keeper))
    action = "sourceControlAi.actions.commitMessage."
    model = "sourceControlAi.modelOverridesByOperation.commitMessage.model"
    snapshot["modelHosts"] = ["ssh:lab"]
    patch = settings.form.storage_patch(snapshot, {
        model: "gpt-5.5", action + "agentId": "codex", action + "agentArgs": "--model old --verbose",
    })
    answer = asyncio.run(settings.native(orca, root, "apply", {
        "profileId": "second", "keys": list(patch), "changes": patch, "expected": snapshot["storage"],
        "expectedKeys": sorted(settings.STORAGE_KEYS), "textModels": [{"action": "commitMessage", "agent": "codex"}],
    }))
    assert answer["status"] == "ok"
    ai = saved_state(db)[1]["sourceControlAi"]
    assert ai["actions"]["commitMessage"]["agentArgs"] == "--verbose"
    assert ai["modelOverridesByOperation"]["commitMessage"]["selectedModelByAgentByHost"] == {"ssh:lab": {"codex": "gpt-5.5"}}
    assert asyncio.run(settings.read(keeper))["values"][model] == "gpt-5.5"
