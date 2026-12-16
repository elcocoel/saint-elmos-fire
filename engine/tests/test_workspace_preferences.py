import asyncio
import json

from fastapi.testclient import TestClient

from conftest import FakeOrcaChat, FakeResources
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane
from fire_engine import orca_world
from fire_engine.workspace_preferences import PATH


def test_workspace_defaults_are_shared_revision_checked_and_owner_only(tmp_path, monkeypatch):
    from fire_engine import workspace_preferences

    monkeypatch.setattr(workspace_preferences, 'orca_profile_documents', lambda *_: {'settings': {'nestWorkspaces': False}})
    guard, _ = create_app(port=8848, lane=ChatLane(FakeOrcaChat()), resources=FakeResources(),
                          chat_voices=ChatVoices(tmp_path), warm=False)
    base = 'http://127.0.0.1:8848'
    owner = {'Origin': base}
    with TestClient(guard, base_url=base) as client:
        revision = client.get(PATH).json()['revision']
        patch = {'revision': revision, 'nestWorkspaces': True, 'allowArtifactPublishing': True,
                 'worktreeVisibilityDefaults': {'external': 'hide', 'customSources': [{'id': 'scratch', 'rootPath': '/scratch/trees'}],
                                                'sourcePreferences': {'builtIn': {'claude': 'show'}, 'custom': {'scratch': 'show'}}}}
        assert client.post(PATH, json=patch, headers={**owner, 'Authorization': 'Bearer scratch'}).status_code == 403
        saved = client.post(PATH, json=patch, headers=owner).json()
        assert saved['revision'] != revision
        for name in ('nestWorkspaces', 'allowArtifactPublishing', 'worktreeVisibilityDefaults'):
            assert saved[name] == patch[name]
        assert client.get(PATH).json() == saved
        assert json.loads((tmp_path / 'workspace-defaults.json').read_text()) == {key: saved[key] for key in patch if key != 'revision'}
        assert client.post(PATH, json=patch, headers=owner).status_code == 409
        removal = {'revision': saved['revision'], 'worktreeVisibilityDefaults': {'external': 'hide'}}
        assert client.post(PATH, json=removal, headers=owner).status_code == 400
        assert client.get(PATH).json() == saved
        assert client.post(PATH, json={**removal, 'confirmed': True}, headers=owner).json()['worktreeVisibilityDefaults']['customSources'] == []


def test_nest_workspaces_is_sent_per_create_without_changing_orca_settings():
    calls = []

    async def record(_rpc, method, params):
        calls.append((method, params))
        return {}, None

    command = {'name': 'workspaces.createNamed', 'family': 'workspaces', 'orca': {'method': 'worktree.create'}, 'effect': 'write'}
    asyncio.run(orca_world.invoke(None, command, {'repo': 'scratch-repo', 'name': 'example'}, None,
                                  agent=False, call_method=record, nest_workspaces=True))
    assert [method for method, _ in calls] == ['worktree.create']
    assert calls[0][1]['nestWorkspaces'] is True


def test_native_visibility_is_seeded_without_overwriting_the_profile(tmp_path, monkeypatch):
    from fire_engine import workspace_preferences

    native = {
        "external": "hide",
        "agentScratch": "show",
        "sourcePreferences": {
            "builtIn": {"claude": "show", "gsd": "hide"},
            "custom": {"staff": "hide", "temp": "show", "missing": "hide"},
        },
        "customSources": [
            {"id": "staff", "rootPath": "/scratch/staff"},
            {"id": "temp", "rootPath": r"\\host\share\worktrees"},
            {"id": "skipped", "rootPath": "relative"},
        ],
    }
    monkeypatch.setattr(workspace_preferences, "orca_profile_documents", lambda *_: {
        "settings": {"nestWorkspaces": True, "worktreeVisibilityDefaults": native}
    })
    expected = {
        "external": "hide",
        "sourcePreferences": {"builtIn": {"claude": "show", "gsd": "hide"},
                              "custom": {"staff": "hide", "temp": "show"}},
        "customSources": native["customSources"][:2],
    }
    guard, _ = create_app(port=8848, lane=ChatLane(FakeOrcaChat()), resources=FakeResources(),
                          chat_voices=ChatVoices(tmp_path), warm=False)
    base = "http://127.0.0.1:8848"
    with TestClient(guard, base_url=base) as client:
        first = client.get(PATH).json()
        assert first["nestWorkspaces"]
        assert first["worktreeVisibilityDefaults"] == expected
        assert not (tmp_path / "workspace-defaults.json").exists()
        saved = client.post(PATH, json={"revision": first["revision"], "nestWorkspaces": False},
                            headers={"Origin": base}).json()
        assert saved["worktreeVisibilityDefaults"] == expected
        assert json.loads((tmp_path / "workspace-defaults.json").read_text())["worktreeVisibilityDefaults"] == expected
        assert client.get(PATH).json() == saved
    assert native["sourcePreferences"]["custom"]["missing"] == "hide"
