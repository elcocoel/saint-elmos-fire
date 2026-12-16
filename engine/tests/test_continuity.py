"""One latest state for every app (fire_engine/continuity.py) and Orca's adapter (fire_engine/orca_landing.py): the record
is kept only at switch moments, Orca takes it with its own calls, and Fire reads Orca back once on return."""

from __future__ import annotations

import json

from conftest import run
from fire_engine import continuity as continuity_module
from fire_engine.continuity import Continuity, clean
from fire_engine.orca_landing import OrcaAdapter, selector

W = "repo::/w/voice-onboarding"
OLD = "repo::/w/auth-refactor"
X, Y = "54d17cc5", "526d2c83"


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


class Orca:
    """Answers like Orca's runtime; ``window`` is what Orca's window saved (worktree, active tab id)."""

    def __init__(self, *, refuse: set[str] = frozenset()) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.refuse = refuse
        self.window: tuple[str, str] | None = (OLD, f"agent-session:{Y}")

    async def __call__(self, method: str, params: dict) -> dict:
        self.calls.append((method, params))
        if method in self.refuse:
            return {"ok": False, "error": {"code": "tab_not_found", "message": "tab_not_found"}}
        if method == "worktree.activate":
            return {"ok": True, "result": {"worktreeId": params["worktree"].removeprefix("id:"), "hostWindow": "requested"}}
        if method == "session.tabs.activate":
            self.window = (params["worktree"].removeprefix("id:"), params["tabId"])  # the window follows and saves
            return {"ok": True, "result": {}}
        if method == "sidebarInputs.desktopFacts":
            return {"ok": True, "result": {"desktopActive": {"worktreeId": self.window and self.window[0]}}}
        if method == "session.tabs.list":
            tab = self.window[1]
            kind = "agent-session" if tab.startswith("agent-session:") else "terminal"
            return {"ok": True, "result": {"activeTabId": tab, "tabs": [
                {"id": tab, "type": kind, "sessionId": tab.removeprefix("agent-session:")}]}}
        raise AssertionError(method)


def world(tmp_path, *, closed=False, refuse=frozenset()):
    clock = Clock()
    record = Continuity(tmp_path, now=clock)
    orca = Orca(refuse=refuse)
    adapter = OrcaAdapter(record, call=orca, app_closed=lambda: closed)
    record.adapters.append(adapter)
    return record, adapter, orca, clock


def page(chat=X, workspace=W, app="orca"):
    return {"focused": {"app": app, "chat": chat, "workspace": workspace, "folder": "/w"},
            "open": [{"app": app, "chat": chat, "workspace": workspace, "pane": "g1"}],
            "panes": {"groups": {}, "layout": None, "focusedGroupId": "g1"}}


def test_the_record_keeps_only_its_fields():
    kept = clean({"focused": {"app": "orca", "chat": X, "secret": "no"}, "open": ["junk", {"chat": Y}], "extra": 1})
    assert kept["focused"] == {"app": "orca", "chat": X, "workspace": None, "folder": None, "pane": None}
    assert [row["chat"] for row in kept["open"]] == [Y] and set(kept) == {"focused", "open", "panes"}


def test_leaving_fire_saves_once_and_orca_takes_it_with_its_own_calls(tmp_path):
    record, _, orca, _ = world(tmp_path)
    answer = run(record.leave(page()))
    assert answer["apps"]["orca"]["outcome"] == "chat"
    assert orca.calls == [("worktree.activate", {"worktree": f"id:{W}", "navigation": "host"}),
                          ("session.tabs.activate", {"worktree": f"id:{W}", "tabId": f"agent-session:{X}",
                                                     "navigation": "host"})]
    saved = json.loads((tmp_path / "continuity.json").read_text())
    assert saved["record"]["focused"]["chat"] == X and saved["seen"]["orca"]["pushed"] == [W, f"agent-session:{X}"]
    writes = record.writes
    run(record.leave(page()))  # the same place again: no file written, Orca not called again
    assert record.writes == writes and len(orca.calls) == 2


def test_another_apps_chat_and_a_closed_orca_are_skipped(tmp_path):
    record, _, orca, _ = world(tmp_path)
    assert run(record.leave(page(app="claude-code")))["apps"]["orca"]["taken"] is False
    closed, _, orca_closed, _ = world(tmp_path / "closed", closed=True)
    assert run(closed.leave(page()))["apps"]["orca"]["taken"] is False
    assert run(closed.come_back()) == {"ok": True, "show": None}  # a first read is a baseline
    # Closed, Orca's window is only read (what it saved before it closed), never moved.
    assert {m for m, _ in orca_closed.calls} <= {"sidebarInputs.desktopFacts", "session.tabs.list"} and orca.calls == []


def test_coming_back_shows_what_the_user_did_in_orca_and_nothing_else(tmp_path):
    record, _, orca, _ = world(tmp_path)
    assert run(record.come_back())["show"] is None  # the first read is a baseline: Orca's weeks-old spot changes nothing
    run(record.leave(page()))  # Fire hands Orca X; Orca's window follows
    assert run(record.come_back())["show"] is None  # Orca shows what Fire gave it: nothing to show back
    orca.window = (OLD, f"agent-session:{Y}")  # the user picks Y in Orca
    assert run(record.come_back())["show"] == {"app": "orca", "chat": Y, "workspace": OLD}
    assert run(record.come_back())["show"] is None  # once
    orca.window = (OLD, "terminal:1")  # a terminal in front: Fire has nothing to show for it
    assert run(record.come_back())["show"] is None


def test_staying_in_fire_costs_nothing(tmp_path):
    record, adapter, _, _ = world(tmp_path)
    # Nothing in the engine runs between switch moments: no timer, no read, no write.
    assert adapter.calls == 0 and record.writes == 0 and not (tmp_path / "continuity.json").exists()


def test_orca_opening_lands_on_the_record_only_when_it_is_newer(tmp_path):
    record, adapter, _, _ = world(tmp_path, closed=True)
    orca = Orca()
    assert run(adapter.land(orca, since=0.0)) == "none"
    run(record.leave(page()))  # at 1000
    assert run(adapter.land(orca, since=1001.0)) == "stale"  # the user worked in Orca after that
    assert run(adapter.land(orca, since=None)) == "stale"
    assert orca.calls == []
    assert run(adapter.land(orca, since=999.0)) == "chat"
    assert [m for m, _ in orca.calls] == ["worktree.activate", "session.tabs.activate"]
    assert all(p["navigation"] == "host" for _, p in orca.calls)
    assert record.seen("orca")["pushed"] == [W, f"agent-session:{X}"]


def test_a_closed_chat_and_a_refused_workspace(tmp_path):
    record, _, _, _ = world(tmp_path, refuse={"session.tabs.activate"})
    assert run(record.leave(page()))["apps"]["orca"]["outcome"] == "workspace"
    refused, _, orca, _ = world(tmp_path / "r", refuse={"worktree.activate"})
    assert run(refused.leave(page()))["apps"]["orca"]["taken"] is False
    assert [m for m, _ in orca.calls] == ["worktree.activate"]


def test_selectors():
    assert selector(W) == f"id:{W}" and selector("folder:abc") == "id:folder:abc" and selector("/w") == "path:/w"


def test_the_record_survives_a_restart(tmp_path):
    record, _, _, _ = world(tmp_path)
    run(record.leave(page()))
    again = Continuity(tmp_path)
    assert again.focused("orca")["chat"] == X and again.seen("orca")["pushed"] == [W, f"agent-session:{X}"]


def test_the_hand_over_lands_orca_only_when_no_spot_was_asked_for(tmp_path, monkeypatch):
    from fire_engine import orca_landing, orca_live

    class Keeper:
        runtime_json = tmp_path / "orca-runtime.json"
        held_since = 999.0

        async def settle(self):
            return True

        async def wake(self):
            return True

    landed: list[float | None] = []

    class Adapter:
        async def land(self, call, *, since):
            landed.append(since)
            return "chat"

    monkeypatch.setattr(orca_landing, "adapter", lambda: Adapter())

    async def nothing():
        return None

    async def go():
        live = orca_live.OrcaLive(tmp_path / "serve.out", keeper=Keeper())
        live.reconnect = nothing
        await live._settle(True)  # the Dock: no spot asked for
        await live._settle(True, select=nothing)  # Open in Orca on a chat: that spot wins
        await live._settle(False)  # Orca's app was open already (brought forward): it stays where it is
    run(go())
    assert landed == [999.0]


def test_a_refused_app_reopened_by_fire_keeps_when_fire_had_the_profile(tmp_path, monkeypatch):
    """The Dock opened Orca while Fire's server held the profile; the app refused it, Fire stopped its server and
    opens the app itself. The second hand-over can't read the lock any more, so it keeps the first reading."""
    from fire_engine.orca_keeper import OrcaKeeper
    from fire_engine.orca_rpc import OrcaUnavailable

    keeper = OrcaKeeper(tmp_path / "serve.out", runtime_json=tmp_path / "orca-runtime.json")
    keeper.held_since = 500.0
    monkeypatch.setattr(keeper, "own_since", lambda: None)

    async def no_server():
        raise OrcaUnavailable("stopped")

    async def nothing_serves():
        return False

    async def launch():
        return None

    monkeypatch.setattr(keeper, "_restart_pid", no_server)
    monkeypatch.setattr(keeper, "answers", nothing_serves)
    assert run(keeper.hand_over(launch)) is True
    assert keeper.held_since == 500.0


def test_a_bot_link_keeps_its_own_spot(monkeypatch):
    from types import SimpleNamespace

    from fire_engine import orca_open
    from fire_engine.chat_lifecycle import ChatLifecycle

    seen = {}

    async def open_orca(launch, *, select=None):
        seen["select"] = select
        return True

    monkeypatch.setattr(orca_open, "open_orca", open_orca)
    run(ChatLifecycle.open_bot_in_orca(SimpleNamespace(_open_link=None), "a" * 32))
    assert seen["select"] is not None


def test_the_routes(tmp_path, monkeypatch):
    record, _, _, _ = world(tmp_path)
    monkeypatch.setattr(continuity_module, "_continuity", record)
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    continuity_module.mount(app)
    with TestClient(app) as client:
        assert client.post("/api/continuity/leave", json=page()).json()["apps"]["orca"]["taken"] is True
        assert client.post("/api/continuity/return").json() == {"ok": True, "show": None}


def _store(tmp_path, *, worktree, groups, active_group, parts=True):
    """Orca's store as 1.4.301 keeps it: the session split into one row per entry, plus the whole-document row."""
    import sqlite3

    path = tmp_path / "profile-state.db"
    db = sqlite3.connect(path)
    db.executescript("""
      create table profile_state_documents (domain text primary key, payload text, domain_version int, revision int,
        updated_at int, content_hash text);
      create table profile_state_document_parts_meta (domain text primary key, domain_version int, revision int,
        updated_at int, content_hash text, legacy_revision int);
      create table profile_state_document_parts (domain text, part_key text, ordinal int, payload text,
        content_hash text, primary key (domain, part_key));""")
    stale = {"activeWorktreeId": "repo::/w/stale", "tabGroups": {}, "activeGroupIdByWorktree": {}}
    whole = {"activeWorktreeId": worktree, "tabGroups": {worktree: groups}, "activeGroupIdByWorktree": {worktree: active_group}}
    db.execute("insert into profile_state_documents values ('workspaceSession', ?, 1, 5, 0, '')",
               (json.dumps(stale if parts else whole),))
    if parts:
        db.execute("insert into profile_state_document_parts_meta values ('workspaceSession', 1, 9, 0, '', 5)")
        for key, value in ((["activeWorktreeId"], worktree), (["tabGroups", worktree], groups),
                           (["activeGroupIdByWorktree", worktree], active_group)):
            db.execute("insert into profile_state_document_parts values ('workspaceSession', ?, 0, ?, '')",
                       (json.dumps(key, separators=(",", ":")), json.dumps(value)))
    db.commit()
    db.close()
    return path


def test_the_window_spot_is_read_from_orcas_store_when_orca_offers_no_call(tmp_path):
    from fire_engine.orca_landing import window_spot

    groups = [{"id": "g0", "activeTabId": "term-1"}, {"id": "g1", "activeTabId": f"structured-agent-session-{Y}"}]
    split = _store(tmp_path, worktree=OLD, groups=groups, active_group="g1")
    assert window_spot(split) == {"workspace": OLD, "tab": f"agent-session:{Y}", "chat": Y}
    (tmp_path / "w").mkdir()
    whole = _store(tmp_path / "w", worktree=OLD, groups=groups, active_group="g0", parts=False)
    assert window_spot(whole) == {"workspace": OLD, "tab": "term-1", "chat": None}
    assert window_spot(tmp_path / "missing.db") is None


def test_an_orca_without_the_call_is_asked_once_then_read_from_its_store(tmp_path):
    record = Continuity(tmp_path)
    calls = []

    async def call(method, params):
        calls.append(method)
        return {"ok": False, "error": {"code": "method_not_found"}}

    groups = [{"id": "g1", "activeTabId": f"structured-agent-session-{Y}"}]
    store = _store(tmp_path, worktree=OLD, groups=groups, active_group="g1")
    adapter = OrcaAdapter(record, call=call, app_closed=lambda: False, store=lambda: store)
    record.adapters.append(adapter)
    assert run(adapter.give())["chat"] == Y
    assert run(adapter.give())["chat"] == Y
    assert calls == ["sidebarInputs.desktopFacts"]


def test_an_unknown_store_or_a_locked_one_does_nothing_with_one_log_line(tmp_path, caplog):
    import logging
    import sqlite3

    from fire_engine import orca_landing
    from fire_engine.orca_landing import window_spot

    caplog.set_level(logging.INFO, logger="fire_engine.orca_landing")
    cases = {
        "a number for the workspace": dict(worktree=7, groups=[], active_group="g1"),
        "groups as a map": dict(worktree=OLD, groups={"g1": {}}, active_group="g1"),
        "a number for the tab": dict(worktree=OLD, groups=[{"id": "g1", "activeTabId": 3}], active_group="g1"),
    }
    for n, (name, shape) in enumerate(cases.items()):
        (tmp_path / str(n)).mkdir()
        assert window_spot(_store(tmp_path / str(n), **shape)) is None, name
    (tmp_path / "garbage.db").write_bytes(b"not a database" * 100)
    assert window_spot(tmp_path / "garbage.db") is None
    empty = tmp_path / "empty.db"
    sqlite3.connect(empty).close()
    assert window_spot(empty) is None  # no such table

    (tmp_path / "locked").mkdir()
    locked = _store(tmp_path / "locked", worktree=OLD, groups=[], active_group="g1")
    holder = sqlite3.connect(locked, isolation_level=None)
    holder.execute("pragma locking_mode=exclusive")
    holder.execute("begin exclusive")
    try:
        orca_landing._said = None
        caplog.clear()
        assert window_spot(locked) is None
        assert window_spot(locked) is None  # asked again: still nothing, and no second line
        lines = [r.getMessage() for r in caplog.records]
        assert len(lines) == 1 and "locked" in lines[0] and "Fire stays as it is" in lines[0]
    finally:
        holder.execute("rollback")
        holder.close()


def test_coming_back_with_an_unreadable_store_shows_nothing_and_raises_nothing(tmp_path):
    record = Continuity(tmp_path)

    async def no_call(method, params):
        return {"ok": False, "error": {"code": "method_not_found"}}

    (tmp_path / "junk.db").write_bytes(b"junk" * 100)
    record.adapters.append(OrcaAdapter(record, call=no_call, app_closed=lambda: False, store=lambda: tmp_path / "junk.db"))
    assert run(record.come_back()) == {"ok": True, "show": None}
