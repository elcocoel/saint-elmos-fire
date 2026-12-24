"""Orca's workspace registration stays scoped to one local worktree."""
import asyncio
import json
import subprocess

import pytest

from fire_engine import mcp_registration
from connections.orca import mcp


def git(path, *args):
    return subprocess.check_output(["git", "-C", path, *args], stderr=subprocess.DEVNULL)


@pytest.fixture
def repo(tmp_path):
    path = tmp_path / "project"
    path.mkdir()
    git(path, "init")
    return path.resolve()


def test_edit_preserves_existing_json_and_uses_starter_formatting():
    raw = '{\r\n\t"mcpServers": {\r\n\t\t"old": {"command":"node"}\r\n\t},\r\n\t"notes": "\\u00e9"\r\n}\r\n'
    config = {"type": "stdio", "command": "node", "args": []}
    added = mcp.edit(raw, "new", config)
    assert json.loads(added)["mcpServers"]["new"] == config
    assert mcp.edit(added, "new", None) == raw
    created = mcp.edit(mcp.STARTER, "new", config)
    assert created == json.dumps({"mcpServers": {"new": config}}, indent=2) + "\n"
    assert mcp.edit(created, "new", None) == mcp.STARTER
    assert mcp.edit(mcp.edit('{"mcpServers":{}}', "new", config), "new", None) == '{"mcpServers":{}}'


@pytest.mark.parametrize("raw", ["{}", '{"other": 1}', '{\n  "other": 1\n}\n'])
def test_a_file_without_servers_gets_its_server_where_orca_reads_it(raw):
    config = {"command": "new"}
    added = json.loads(mcp.edit(raw, "new", config))
    assert added == {**json.loads(raw), "mcpServers": {"new": config}}


@pytest.mark.parametrize("raw", [
    '{"url":"https://user:secret@example.com/mcp"}',
    '{"url":"https://example.com/mcp","headers":{"Authorization":"secret"}}',
    '{"command":"npx","args":["opaque-token"]}',
    '{"command":"node","oauth":{"token":"secret"}}',
    '{"command":"node","enabled_tools":["one"]}',
])
def test_secret_or_lossy_copies_are_dimmed(raw):
    source = json.loads(raw)
    portable = mcp_registration.portable_config(source)
    assert not mcp.source_supported(source) or mcp.native_config("probe", portable) is None


def test_project_catalog_only_accepts_registered_local_git_worktrees(repo):
    row = {"id": "repo", "path": str(repo), "kind": "git", "displayName": "Project"}
    worktree = {"id": "tree", "repoId": "repo", "path": str(repo), "branch": "refs/heads/main"}
    assert set(mcp.projects_from([row], [worktree])) == {"tree"}
    for field, value in (("hostId", "runtime:remote"), ("connectionId", "ssh"), ("isBare", True)):
        assert not mcp.projects_from([row], [{**worktree, field: value}])
    assert not mcp.projects_from([{**row, "executionHostId": "ssh:dev"}], [worktree])
    assert not mcp.projects_from([], [worktree])


@pytest.mark.parametrize("alternate", [
    ".cursor/mcp.json", ".claude/mcp.json", ".claude.json", ".github/mcp.json",
    ".qoder/settings.json", ".qoder/settings.local.json",
])
def test_other_project_declaration_blocks_copy(repo, alternate, monkeypatch):
    monkeypatch.setenv("HOME", str(repo.parent))
    path = repo / alternate
    path.parent.mkdir(exist_ok=True)
    path.write_text('{"mcpServers":{"probe":{"command":"other"}}}')
    project = mcp.Project("tree", "Project", repo, "main")
    with pytest.raises(ValueError, match="already declares"):
        mcp.snapshot(project, "probe", False)
    assert not (repo / mcp.FILE).exists()


def test_snapshot_rejects_symlinks_and_reports_tracked_file(repo, monkeypatch):
    monkeypatch.setenv("HOME", str(repo.parent))
    project = mcp.Project("tree", "Project", repo, "main")
    config = repo / mcp.FILE
    config.write_text(mcp.STARTER)
    assert mcp.snapshot(project, "probe", False).tracked is False
    git(repo, "add", mcp.FILE)
    assert mcp.snapshot(project, "probe", False).tracked is True
    config.unlink()
    outside = repo.parent / "outside.json"
    outside.write_text(mcp.STARTER)
    config.symlink_to(outside)
    with pytest.raises(ValueError, match="regular file"):
        mcp.snapshot(project, "probe", False)


def test_project_confirmation_and_ownership_are_bound_to_the_selected_destination(tmp_path):
    async def run():
        store = mcp_registration.Registrations(tmp_path)
        options = {"app": "orca", "project": "one", "source": {"home": "fire", "id": "probe"}}
        destination = "one", "revision", {"title": "This changes Project's .mcp.json.", "tracked": True}
        receipt = []
        declaration = ("probe", {"command": "node"})

        async def write(params):
            receipt.append(params)
            return {"registered": True}

        ask = await store.change(options, declaration, write, project=destination)
        assert ask["preview"] == destination[2]
        assert not receipt
        with pytest.raises(ValueError, match="confirmation changed"):
            await store.change({**options, "project": "two", "confirmation": ask["confirmation"]},
                               declaration, write, project=destination)
        ask = await store.change(options, declaration, write, project=destination)
        completed = await store.change({**options, "confirmation": ask["confirmation"]},
                                       declaration, write, project=destination)
        assert completed == {"registered": True}
        assert len(receipt) == 1
        assert receipt[0]["config"] == {"type": "stdio", "command": "node", "args": []}
        assert mcp_registration.copy_key("orca", "probe", "one") in store.read()["copies"]
        assert mcp_registration.copy_key("orca", "probe", "two") not in store.read()["copies"]

    asyncio.run(run())


def test_claude_local_scope_and_ancestors_take_precedence(repo, monkeypatch):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(repo.parent))
    project = mcp.Project("tree", "Project", repo, "main")
    (repo.parent / ".claude.json").write_text(json.dumps({
        "projects": {str(repo): {"mcpServers": {"local": {"command": "node"}}}},
    }))
    (repo.parent / ".mcp.json").write_text('{"mcpServers":{"ancestor":{"command":"node"}}}')
    for name in ("local", "ancestor"):
        with pytest.raises(ValueError, match="already declares"):
            mcp.snapshot(project, name, False)
    assert mcp.snapshot(project, "new", False).text is None
