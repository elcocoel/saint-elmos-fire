"""A new chat in any folder: the New chat dialog's "Add project".

Orca's way (ccd4592, ``store/repos/repo-add-actions.ts``): ``repo.add {path, kind: "git"}``; when Orca answers "Not a
valid git repository" the page asks "Open as Folder" and the yes is ``repo.add {kind: "folder"}``; "Create new project"
is ``repo.create {parentPath, name, kind: "git"}`` (parent: Orca's default ``~/orca/projects``). The new workspace is
the project's own (``<repoId>::<path>`` in ``worktree.list``); a folder Orca already has is used as it is. Another app
needs no add: its chat starts in the folder (``<home>~<folder>``, createSession), and "Create new project" makes the
folder first. The folder picker is the Mac's own (``choose folder``). Whatever Orca or the app answers is passed on in
its words; nothing is checked here."""

from __future__ import annotations

import asyncio
import os

import httpx
import pytest
from fastapi.testclient import TestClient

from conftest import FakeResources
from fire_engine import projects
from fire_engine.app import create_app
from fire_engine.chat_lifecycle import ChatLifecycle
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat
from test_chat_lifecycle import BASE, ORIGIN, ScriptedOrca

HOME = os.path.expanduser("~")  # any home folder will do; nothing here depends on whose
KNOWN = f"{HOME}/projects/Fire"


class AddingOrca(ScriptedOrca):
    """The lifecycle test's Orca, with projects added and created as Orca's runtime does."""

    def __init__(self, **script):
        super().__init__(**script)
        self.repos = [{"id": "repo-1", "displayName": "Fire", "path": KNOWN, "kind": "git"}]
        self.worktrees = [{"id": f"repo-1::{KNOWN}", "repoId": "repo-1", "path": KNOWN, "displayName": "main",
                           "isMainWorktree": True}]
        self.refuse: str | None = None

    def _add(self, path: str, kind: str) -> dict:
        repo = {"id": f"repo-{len(self.repos) + 1}", "displayName": os.path.basename(path), "path": path, "kind": kind}
        self.repos.append(repo)
        self.worktrees.append({"id": f"{repo['id']}::{path}", "repoId": repo["id"], "path": path,
                               "displayName": "main" if kind == "git" else repo["displayName"], "isMainWorktree": True})
        return repo

    async def call(self, method, params, timeout_s=8.0):
        if method == "worktree.list":
            self.calls.append((method, params))
            return {"ok": True, "result": {"worktrees": list(self.worktrees)}}
        if method == "repo.list":
            self.calls.append((method, params))
            return {"ok": True, "result": {"repos": list(self.repos)}}
        if method == "repo.add":
            self.calls.append((method, params))
            if self.refuse:
                return {"ok": False, "error": {"message": self.refuse}}
            if params.get("kind") == "git" and "/plain" in params["path"]:
                return {"ok": False, "error": {"message": f"Not a valid git repository: {params['path']}"}}
            return {"ok": True, "result": {"repo": self._add(params["path"], params.get("kind") or "git")}}
        if method == "repo.create":
            self.calls.append((method, params))
            path = f"{params['parentPath'].rstrip('/')}/{params['name']}"
            return {"ok": True, "result": {"repo": self._add(path, params.get("kind") or "git")}}
        return await super().call(method, params, timeout_s)


@pytest.fixture
def door():
    rpc = AddingOrca()
    lane = ChatLane(OrcaChat(rpc=rpc), allowed=None)
    lane.lifecycle = ChatLifecycle()
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        yield client, rpc


def _calls(rpc, method):
    return [params for m, params in rpc.calls if m == method]


def test_orca_adds_a_git_folder_as_a_project_and_names_its_workspace(door):
    client, rpc = door
    client.get("/api/tree")                                                  # the 30 s list cache is warm
    answer = client.post("/api/projects/add", headers=ORIGIN, json={"folder": f"{HOME}/code/site/"})
    assert answer.status_code == 200, answer.text
    assert answer.json() == {"ok": True, "worktreeId": f"repo-2::{HOME}/code/site", "name": "site",
                             "path": f"{HOME}/code/site", "added": "project"}
    assert _calls(rpc, "repo.add") == [{"path": f"{HOME}/code/site", "kind": "git"}]
    agents = client.get("/api/workspaces/agents", params={"worktree": f"repo-2::{HOME}/code/site"})
    assert agents.status_code == 200 and agents.json()["agents"]
    before = len(_calls(rpc, "worktree.list"))
    client.get("/api/tree")
    assert len(_calls(rpc, "worktree.list")) > before, "the tree reads Orca's lists again at once, not in 30 s"


def test_a_folder_that_isnt_git_asks_open_as_folder_and_the_yes_adds_it_as_a_folder(door):
    client, rpc = door
    asked = client.post("/api/projects/add", headers=ORIGIN, json={"folder": f"{HOME}/plain"})
    assert asked.status_code == 409
    assert asked.json() == {"ok": False, "notGit": True, "folder": f"{HOME}/plain",
                            "error": f"Not a valid git repository: {HOME}/plain"}
    yes = client.post("/api/projects/add", headers=ORIGIN, json={"folder": f"{HOME}/plain", "kind": "folder"})
    assert yes.status_code == 200, yes.text
    assert yes.json()["worktreeId"] == f"repo-2::{HOME}/plain" and yes.json()["added"] == "folder"
    assert _calls(rpc, "repo.add") == [{"path": f"{HOME}/plain", "kind": "git"}, {"path": f"{HOME}/plain", "kind": "folder"}]


def test_a_folder_orca_already_has_is_used_as_it_is(door):
    client, rpc = door
    answer = client.post("/api/projects/add", headers=ORIGIN, json={"folder": KNOWN + "/"})
    assert answer.json() == {"ok": True, "worktreeId": f"repo-1::{KNOWN}", "name": "Fire", "path": KNOWN,
                             "added": "existing"}
    assert _calls(rpc, "repo.add") == []


def test_orcas_no_comes_back_in_its_own_words(door):
    client, rpc = door
    rpc.refuse = "Path does not exist: /nope"
    answer = client.post("/api/projects/add", headers=ORIGIN, json={"folder": "/nope"})
    assert answer.status_code == 503
    assert answer.json() == {"ok": False, "error": "Path does not exist: /nope"}


def test_create_new_project_is_orcas_repo_create_in_its_default_parent(door):
    client, rpc = door
    answer = client.post("/api/projects/create", headers=ORIGIN, json={"name": "my-project"})
    assert answer.status_code == 200, answer.text
    parent = os.path.expanduser("~/orca/projects")
    assert _calls(rpc, "repo.create") == [{"parentPath": parent, "name": "my-project", "kind": "git"}]
    assert answer.json()["worktreeId"] == f"repo-2::{parent}/my-project" and answer.json()["added"] == "project"
    elsewhere = client.post("/api/projects/create", headers=ORIGIN, json={"name": "two", "parent": "~/work"})
    assert _calls(rpc, "repo.create")[-1] == {"parentPath": os.path.expanduser("~/work"), "name": "two", "kind": "git"}
    assert elsewhere.json()["path"] == os.path.expanduser("~/work/two")


def test_the_defaults_say_where_a_new_project_goes(door):
    client, _ = door
    assert client.get("/api/projects/defaults").json() == {"parent": os.path.expanduser("~/orca/projects")}


def test_the_folder_picker_is_the_macs_own(door, monkeypatch):
    client, _ = door
    asked = []

    async def chooser(start):
        asked.append(start)
        return f"{HOME}/code/picked/"

    monkeypatch.setattr(projects, "choose_folder", chooser)
    picked = client.post("/api/folders/pick", headers=ORIGIN, json={"start": "~/code"})
    assert picked.json() == {"ok": True, "path": f"{HOME}/code/picked"}
    assert asked == [os.path.expanduser("~/code")]

    async def cancelled(start):
        return None

    monkeypatch.setattr(projects, "choose_folder", cancelled)
    assert client.post("/api/folders/pick", headers=ORIGIN, json={}).json() == {"ok": False, "cancelled": True}


def test_the_picker_script_asks_for_a_folder_and_reads_a_cancel(monkeypatch):
    """The Mac's picker (desktop_platform.pick_folder runs osascript): a folder, then a cancel."""
    import sys
    seen, answer = [], [(0, f"{HOME}/code/x/\n", "")]

    class Picker:
        async def communicate(self):
            self.returncode, out, err = answer[0]
            return out.encode(), err.encode()

    async def run(*argv, **kwargs):
        seen.append(argv)
        return Picker()

    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(asyncio, "create_subprocess_exec", run)
    assert asyncio.run(projects.choose_folder(f"{HOME}")) == f"{HOME}/code/x/"
    script = " ".join(seen[0])
    assert seen[0][0] == "osascript" and "choose folder" in script and f'POSIX file "{HOME}"' in script

    answer[0] = (1, "", "execution error: User canceled. (-128)")
    assert asyncio.run(projects.choose_folder(None)) is None
    answer[0] = (1, "", "syntax error")
    with pytest.raises(projects.OrcaCallError, match="^syntax error$"):
        asyncio.run(projects.choose_folder(None))


# ── another app: no add, the chat starts in the folder ─────────────────────


def test_another_app_starts_in_the_folder_and_create_makes_it_first(tmp_path):
    from test_layers import ORIGIN as HOME_ORIGIN, fixture_door, run

    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, _fixture, _homes, orca):
            folder = tmp_path / "somewhere"
            for name, why in (("somewhere", f"The folder {folder} doesn't exist."),
                              ("notes.txt", f"{tmp_path / 'notes.txt'} is a file, not a folder.")):
                (tmp_path / "notes.txt").write_text("a file")
                refused = await client.post("/api/projects/add", headers=HOME_ORIGIN,
                                            json={"folder": str(tmp_path / name), "app": "fx"})
                assert (refused.status_code, refused.json()["error"]) == (503, why)
            bare = await client.post("/api/projects/add", headers=HOME_ORIGIN, json={"folder": "no-such-folder-here", "app": "fx"})
            assert bare.json()["error"] == f"The folder {os.path.expanduser('~/no-such-folder-here')} doesn't exist."
            folder.mkdir()
            added = await client.post("/api/projects/add", headers=HOME_ORIGIN, json={"folder": f"{folder}/", "app": "fx"})
            assert added.status_code == 200, added.text
            assert added.json() == {"ok": True, "worktreeId": f"fx~{folder}", "name": "somewhere", "path": str(folder),
                                    "added": "folder"}
            made = await client.post("/api/projects/create", headers=HOME_ORIGIN,
                                     json={"name": "fresh", "parent": str(tmp_path), "app": "fx"})
            assert made.status_code == 200, made.text
            assert made.json()["worktreeId"] == f"fx~{tmp_path / 'fresh'}" and (tmp_path / "fresh").is_dir()
            agents = await client.get("/api/workspaces/agents", params={"worktree": f"fx~{tmp_path / 'fresh'}"})
            assert agents.status_code == 200 and agents.json()["agents"]
            assert not [c for c in orca.calls if c.startswith("repo.")]

    run(scenario())


def test_an_app_that_keeps_projects_adds_the_folder_with_the_command_it_declares(tmp_path, monkeypatch):
    """The same two routes: from the app's own + and from New chat. An app declares the command (``addProject``)."""
    from fire_engine import world_home
    from test_layers import ORIGIN as HOME_ORIGIN, fixture_door, run

    sent, answer = [], [(200, {"id": "fx~project:1", "path": "/real/site"})]

    async def home_command(server, entry, target, arguments):
        sent.append((entry["name"], target, arguments))
        return answer[0]

    monkeypatch.setattr(world_home, "home_command", home_command)
    monkeypatch.setattr(world_home, "add_project_command", lambda app: "projects.codex.add" if app == "fx" else None)

    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, _fixture, _homes, _orca):
            async def add(route="add", **body):
                return await client.post(f"/api/projects/{route}", headers=HOME_ORIGIN, json={"app": "fx", **body})

            folder = tmp_path / "site"
            folder.mkdir()
            added = await add(folder=str(folder))
            assert added.json() == {"ok": True, "worktreeId": "fx~/real/site", "name": "site", "path": "/real/site",
                                    "added": "project"}
            made = await add("create", name="fresh", parent=str(tmp_path))
            assert made.json()["added"] == "project" and (tmp_path / "fresh").is_dir()
            assert sent == [("projects.codex.add", None, {"folder": str(folder)}),
                            ("projects.codex.add", None, {"folder": str(tmp_path / "fresh")})]
            answer[0] = (400, {"error": "Enter the absolute path of an existing folder."})
            refused = await add(folder=str(folder))
            assert (refused.status_code, refused.json()["error"]) == (503, "Enter the absolute path of an existing folder.")
            answer[0] = (501, {"error": "This Codex keeps no projects."})  # an older app: a chat starts in the folder
            assert (await add(folder=str(folder))).json()["added"] == "folder"

    run(scenario())


def test_codex_declares_its_command_and_an_app_without_one_declares_nothing():
    from fire_engine import world_home
    from fire_engine.world_routes import load_commands

    assert world_home.add_project_command("codex") == "projects.codex.add"
    assert load_commands()["projects.codex.add"]["homeMethod"] == "x-saint-elmo/codexProjects add"
    assert world_home.add_project_command("opencode") is None and world_home.add_project_command("made-up") is None


def test_the_list_cache_is_forgotten_behind_the_lanes_wrappers():
    """The lane's Orca is wrapped (HomesChat › GatedOrcaChat › OrcaChat, each delegating attribute reads): the cache
    that is reset is the real one, not a new attribute on a wrapper."""

    class Wrapper:
        def __init__(self, inner, attr):
            setattr(self, attr, inner)
            self._attr = attr

        def __getattr__(self, name):
            return getattr(object.__getattribute__(self, self._attr), name)

    inner = OrcaChat(rpc=AddingOrca())
    inner._tree_cache = (0.0, [], [])
    lane = type("Lane", (), {})()
    lane._chat = Wrapper(Wrapper(inner, "_inner"), "_orca")
    projects._forget_orca_lists(lane)
    assert inner._tree_cache is None

