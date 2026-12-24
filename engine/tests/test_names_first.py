"""Names first: each app's tree goes out as soon as the app gives it. Closed chats and who runs whom fill in afterwards,
and remove or move nothing that is shown."""

from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace

from conftest import run
from fire_engine import companion_projection
from fire_engine.chat_lifecycle import ChatLifecycle
from fire_engine.companion_projection import CompanionProjection
from fire_engine.heard import HeardMarks
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from fire_engine.orca_chat import OrcaChat
from fire_engine.orca_rpc import OrcaUnavailable


class Client:
    """One app's bridge: what it answers, after how long; None never answers."""

    def __init__(self, crew=0.0, closed=0.0, rows=None) -> None:
        self.after = {"x-saint-elmo/crew": crew, "x-saint-elmo/closed": closed}
        self.rows = rows or {}
        self.asked: list[str] = []
        self.states: dict = {}
        self.profile = {"capabilities": ["crew", "closeReopen"]}

    async def request(self, method, params, *, timeout_s=None):
        self.asked.append(method)
        await asyncio.sleep(3600 if self.after[method] is None else self.after[method])
        if method.endswith("closed"):
            return {"closed": self.rows}
        return {"status": "ok", "sections": {"managedBy": [], "managing": [
            {"partyKey": "ahp-session:/w", "role": "worker", "label": "w"}], "talkingWith": []}}


def _summary(name: str, n: int, *, archived=False) -> dict:
    return {"resource": f"ahp-session:/{name}", "title": name.title(), "status": 65 if archived else 1,
            "workingDirectories": ["file:///tmp/garden"], "_meta": {"saint-elmo/tree": {"lastActiveAt": 1000 - n}}}


def _homes(tmp_path, apps: dict[str, Client], chats=("a", "b", "c")) -> Homes:
    homes = Homes(tmp_path)
    for home_id, client in apps.items():
        homes._meet(home_id)
        home = homes.homes[home_id]
        home.state, home.entry = "connected", {"name": home_id.title(), "agent": home_id}
        home.link = SimpleNamespace(client=client, room=200, sought={}, sessions={
            f"ahp-session:/{name}": _summary(name, n) for n, name in enumerate(chats)})
    return homes


class Orca:
    """The gated Orca: its tree comes after ``after`` s; None never."""

    def __init__(self, after=0.0) -> None:
        self.after, self.reads, self.now = after, 0, "Garden"
        self.home = SimpleNamespace(on=True, quiet=lambda: False)

    async def list_tree(self, **_):
        self.reads += 1
        name = self.now
        await asyncio.sleep(3600 if self.after is None else self.after)
        return {"projects": [{"id": "p", "name": name, "workspaces": []}]}


def _owner(tmp_path, homes, orca) -> CompanionProjection:
    chat = HomesChat(SimpleNamespace(), homes)
    owner = CompanionProjection(orca=orca, homes=homes, layers=Layers(homes), chat=chat, lifecycle=ChatLifecycle(),
                                roles=SimpleNamespace(view=dict), hidden=None, heard=HeardMarks(tmp_path), allowed=None)
    owner.crew = SimpleNamespace(read=lambda **_: {"managers": {}, "coordinators": {}, "talks": {}})
    owner.usage = SimpleNamespace(view=lambda _: None, apps=None, close=lambda: asyncio.sleep(0))
    homes.tree_listeners.add(owner._home_changed)
    for home_id in homes.homes:
        owner._home_changed(home_id, True)
    return owner


async def _close(owner) -> None:
    owner.orca.home.health_listeners = set()
    await owner.close_engine()


def _rows(tree: dict, kind: str = "chats") -> list[str]:
    return [row["title"] for p in tree["projects"] for w in p["workspaces"] for row in w[kind]]


async def _until(owner, queue, done, timeout_s=3.0):
    """Every published state up to the one that satisfies ``done``."""
    seen = [await owner.projection.snapshot()]
    async with asyncio.timeout(timeout_s):
        while not done(seen[-1]):
            await queue.get()
            seen.append(await owner.projection.snapshot())
    return seen


def test_an_app_that_leaves_its_questions_unanswered_delays_no_names(tmp_path):
    """16 December: one app's unanswered crew questions held every app's names for 37 s."""
    async def scenario():
        homes = _homes(tmp_path, {"mute": Client(crew=None, closed=None), "quick": Client()})
        owner = _owner(tmp_path, homes, Orca())
        try:
            began = time.monotonic()
            first = await owner.projection.snapshot()
            assert time.monotonic() - began < 0.4
            assert {home: _rows(first["trees"][home]) for home in ("mute", "quick")} == dict.fromkeys(
                ("mute", "quick"), ["A", "B", "C"])
            assert "orca" in first["trees"]
        finally:
            await _close(owner)

    run(scenario())


def test_late_details_remove_and_move_nothing_that_is_shown(tmp_path):
    async def scenario():
        rows = {"/tmp/garden": [{"sessionId": "old", "title": "Old", "lastActiveAt": 5}]}
        homes = _homes(tmp_path, {"app": Client(crew=0.2, closed=0.1, rows=rows)})
        homes.homes["app"].link.sessions["ahp-session:/old"] = _summary("old", 1, archived=True)
        owner = _owner(tmp_path, homes, Orca())
        queue = owner.projection.listen()
        try:
            seen = await _until(owner, queue, lambda s: s["crew"] and _rows(s["trees"]["app"], "closed"))
            assert [_rows(s["trees"]["app"]) for s in seen] == [["A", "B", "C"]] * len(seen), "the open rows, all along"
            assert _rows(seen[0]["trees"]["app"], "closed") == [], "the first answer waited for neither"
            assert seen[0]["crew"] == {}
            assert _rows(seen[-1]["trees"]["app"], "closed") == ["Old"]
            # asked again after a change: what is shown stays until the new answer is here
            homes.homes["app"].link.client.after = {"x-saint-elmo/crew": None, "x-saint-elmo/closed": None}
            homes.homes["app"].link.sessions["ahp-session:/d"] = _summary("d", -1)
            owner._home_changed("app", True)
            later = await _until(owner, queue, lambda s: "D" in _rows(s["trees"]["app"]))
            assert _rows(later[-1]["trees"]["app"], "closed") == ["Old"] and later[-1]["crew"] == seen[-1]["crew"]
        finally:
            await _close(owner)

    run(scenario())


def test_a_slow_orca_holds_up_no_other_app_and_its_tree_comes_when_it_answers(tmp_path, monkeypatch):
    monkeypatch.setattr(companion_projection, "ORCA_WAIT_S", 0.05)

    async def scenario():
        homes, orca = _homes(tmp_path, {"app": Client()}), Orca(after=0.4)
        owner = _owner(tmp_path, homes, orca)
        queue = owner.projection.listen()
        try:
            began = time.monotonic()
            first = await owner.projection.snapshot()
            assert time.monotonic() - began < 0.3 and _rows(first["trees"]["app"]) == ["A", "B", "C"]
            assert "orca" not in first["trees"]
            orca.now = "Renamed"  # a change while Orca is still answering is read after it, not lost
            owner.projection.invalidate()
            await _until(owner, queue, lambda s: s["trees"].get("orca", {"projects": [{"name": ""}]})["projects"][0]["name"] == "Renamed")
            settled = orca.reads
            await asyncio.sleep(0.6)
            assert orca.reads == settled <= 3, "no reading for nothing"
        finally:
            await _close(owner)

    run(scenario())


def test_after_the_first_questions_go_unanswered_an_app_is_not_asked_again_on_that_connection(tmp_path, monkeypatch, caplog):
    from fire_engine.homes import chat as chat_module

    monkeypatch.setattr(chat_module, "CREW_TIMEOUT_S", 0.05)

    async def scenario():
        client = Client(crew=None)
        homes = _homes(tmp_path, {"mute": client}, chats=[f"c{n}" for n in range(50)])
        chat = HomesChat(SimpleNamespace(), homes)
        began = time.monotonic()
        assert await chat.home_crews("mute") == {}
        assert time.monotonic() - began < 0.5 and len(client.asked) == chat_module.CREW_AT_ONCE
        chat.invalidate_crew("mute")
        assert await chat.home_crews("mute") == {} and len(client.asked) == chat_module.CREW_AT_ONCE
        assert len([r for r in caplog.records if "who runs whom" in r.message or "crew" in r.message]) == 1
        # a new connection is asked
        again = Client()
        homes.homes["mute"].link = SimpleNamespace(client=again, room=200, sought={}, sessions=homes.homes["mute"].link.sessions)
        chat.invalidate_crew("mute")
        assert len(await chat.home_crews("mute")) == 50
        # it answered on this one: a busy moment keeps its last answer and doesn't end the questions
        again.after["x-saint-elmo/crew"] = None
        chat.invalidate_crew("mute")
        assert len(await chat.home_crews("mute")) == 50
        again.after["x-saint-elmo/crew"] = 0.0
        chat.invalidate_crew("mute")
        before = len(again.asked)
        assert len(await chat.home_crews("mute")) == 50 and len(again.asked) == before + 50

    with caplog.at_level("INFO"):
        run(scenario())


class VaultRpc:
    """Orca's listing of every chat it keeps, slow or failing."""

    def __init__(self, after=0.1) -> None:
        self.after, self.asked, self.fails, self.titles = after, 0, False, ["Old"]

    async def call(self, method, params, *, timeout_s=8.0):
        assert method == "aiVault.listSessions"
        self.asked += 1
        titles = list(self.titles)
        await asyncio.sleep(self.after)
        if self.fails:
            raise OrcaUnavailable("timed out")
        return {"ok": True, "result": {"sessions": [{"title": title, "structuredSession": {
            "sessionId": title.lower(), "workspaceId": "w"}} for title in titles]}}


def test_orcas_closed_chats_come_afterwards_and_stay_while_they_are_read_again():
    """16 December: Orca took 20 s over this listing at a start, and its open chats waited for it."""
    async def scenario():
        now, changes, rpc = [0.0], [], VaultRpc()
        lifecycle = ChatLifecycle(now=lambda: now[0])

        def closed(open_ids=frozenset()):
            return [row["title"] for row in lifecycle.closed_so_far(rpc, set(open_ids), None, lambda: changes.append(1)).get("w", [])]

        assert closed() == [] and closed() == []
        await asyncio.sleep(0.15)
        assert changes == [1] and rpc.asked == 1 and closed() == ["Old"]
        assert closed({"old"}) == [], "opened meanwhile: not in the closed fold"
        rpc.titles = ["Old", "Newer"]
        lifecycle.forget_vault()  # a tab closed in Orca
        assert closed() == ["Old"], "what is shown stays"
        await asyncio.sleep(0.15)
        assert closed() == ["Old", "Newer"] and rpc.asked == 2
        now[0], rpc.fails = 31.0, True
        assert closed() == ["Old", "Newer"]
        await asyncio.sleep(0.15)
        assert closed() == ["Old", "Newer"] and rpc.asked == 3, "a listing that failed is not asked for at every read"
        await lifecycle.close_reads()

    run(scenario())


def test_orca_that_does_not_answer_is_said_plainly_and_logged_once(tmp_path, caplog):
    class Silent(Orca):
        async def list_tree(self, **_):
            raise OrcaUnavailable("Orca runtime file not found (is Orca running?)")

    async def scenario():
        caplog.set_level("INFO")
        owner = _owner(tmp_path, _homes(tmp_path, {}), Silent())
        try:
            for _ in range(2):
                errors = (await owner._read({}))["errors"]
                assert errors["orca"]["message"] == "Orca didn’t answer. Open Orca and its chats come back here."
            assert caplog.text.count("runtime file not found") == 1
        finally:
            await _close(owner)

    run(scenario())


def test_what_the_panel_says_before_there_are_chats_is_true(tmp_path):
    async def scenario():
        homes = _homes(tmp_path, {"hermes": Client()})
        hermes = homes.homes["hermes"]
        link, hermes.link, hermes.state = hermes.link, None, "starting"
        orca = Orca(after=0.8)
        owner = _owner(tmp_path, homes, orca)
        queue = owner.projection.listen()
        try:
            errors = (await owner.projection.snapshot())["errors"]
            assert errors["orca"]["message"] == "Orca is running. Reading your chats."
            assert errors["hermes"]["message"] == "Connecting Hermes."

            homes._show(hermes, "unreachable", "silent", "Its bridge wrote no live file within 30 s")
            assert (await owner.projection.snapshot())["errors"]["hermes"]["message"] == \
                "Hermes didn’t answer. Click its icon on the rail to try again."

            hermes.link = link
            homes._show(hermes, "connected", "")
            shown = (await _until(owner, queue, lambda seen: {"orca", "hermes"} <= set(seen["trees"])))[-1]
            assert not {"orca", "hermes"} & set(shown["errors"])
        finally:
            await _close(owner)

    run(scenario())


class SlowProjects:
    """Orca with four projects; each takes ``each`` s to say which of its worktrees the sidebar hides. Its own list
    leaves those out, as the recorded answers do (packages/orca-sidebar/tests/fixtures), but their open chats are in
    the tab listing."""

    def __init__(self, each=0.1) -> None:
        self.each, self.asked, self.fails = each, [], set()

    async def call(self, method, params=None, **_):
        def ok(result):
            return {"ok": True, "result": result}

        names = ("a", "b", "c", "d")
        if method == "worktree.list":
            return ok({"worktrees": [*({"id": f"{n}::/w/{n}", "repoId": n, "projectId": f"repo:{n}", "displayName": n}
                                       for n in names),
                                     {"id": "a::/w/old", "repoId": "a", "projectId": "repo:a", "isArchived": True}]})
        if method == "repo.list":
            return ok({"repos": [{"id": n, "path": f"/w/{n}", "displayName": n} for n in names]})
        if method == "session.tabs.listAll":
            return ok({"snapshots": [{"worktree": w, "tabs": [{"type": "agent-session", "sessionId": f"codex_{w[-3:]}",
                                                               "title": w, "agent": "codex"}]}
                                     for w in ("a::/w/a", "b::/w/b", "a::/w/old", "c::/w/c/secret")]})
        if method == "worktree.detectedList":
            self.asked.append(params["repo"])
            await asyncio.sleep(self.each)
            if params["repo"] in self.fails:
                raise OrcaUnavailable("Orca did not answer in time.")
            hidden = [{"id": f"{n}::/w/{n}/{w}", "repoId": n, "projectId": f"repo:{n}", "displayName": w, "visible": False}
                      for n, w in (("c", "secret"), ("d", "empty")) if n == params["repo"]]
            return ok({"worktrees": [{"id": f"{params['repo']}::/w/{params['repo']}", "visible": True}, *hidden]})
        if method == "aiVault.listSessions":
            return ok({"sessions": []})
        return {"ok": False, "error": {"message": f"unscripted {method}"}}


def _marks(tree: dict) -> dict:
    """Every workspace's hiddenInOrca mark, its chats' marks checked to be the same."""
    out = {}

    def walk(node):
        out[node["id"]] = node.get("hiddenInOrca") is True
        assert {chat.get("hiddenInOrca") is True for chat in node["chats"]} <= {out[node["id"]]}
        for child in node["children"]:
            walk(child)

    for project in tree["projects"]:
        for node in project["workspaces"]:
            walk(node)
    return out


def test_slow_projects_hold_no_names_and_a_hidden_workspace_is_never_shown_first():
    async def scenario():
        rpc, lifecycle, changes = SlowProjects(), ChatLifecycle(), []
        chat = OrcaChat(rpc=rpc)

        async def read():
            return await chat.list_tree(lifecycle=lifecycle, later=lambda: changes.append(1))

        began = time.monotonic()
        tree = await read()
        assert time.monotonic() - began < 0.1, "the names waited for a project"
        first = _marks(tree)
        assert first == {"a::/w/a": False, "b::/w/b": False, "a::/w/old": True, "c::/w/c/secret": True}
        async with asyncio.timeout(3):
            while lifecycle._visibility_ask is not None:
                await asyncio.sleep(0.02)
                assert first.items() <= _marks(await read()).items(), "a shown workspace went, or a hidden one showed"
        assert rpc.asked == ["a", "b", "c", "d"] and changes, "one round, and it said so"
        await read()
        assert {row["id"] for row in lifecycle.hidden_worktrees()} == {"c::/w/c/secret", "d::/w/d/empty"}

        rpc.fails = {"c"}
        lifecycle.forget_visibility()
        await read()
        async with asyncio.timeout(3):
            while lifecycle._visibility_ask is not None:
                await asyncio.sleep(0.02)
        assert {row["id"] for row in lifecycle.hidden_worktrees()} == {"c::/w/c/secret", "d::/w/d/empty"}, "as last answered"
        await lifecycle.close_reads()

    run(scenario())


def test_a_change_while_the_projects_answer_asks_once_more():
    async def scenario():
        rpc, lifecycle = SlowProjects(each=0.02), ChatLifecycle()
        chat, again = OrcaChat(rpc=rpc), asyncio.Event()
        await chat.list_tree(lifecycle=lifecycle, later=again.set)
        await asyncio.sleep(0.01)
        lifecycle.forget_visibility()
        async with asyncio.timeout(2):
            while lifecycle._visibility_ask is not None:
                await asyncio.sleep(0.01)
            assert again.is_set()
            await lifecycle.hidden_workspaces(rpc, [], [{"id": "a"}])
        assert rpc.asked == ["a", "b", "c", "d", "a"]

    run(scenario())
