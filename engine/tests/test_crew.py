"""The coordinator relationship ("the most interesting possible thing"; find a TRUE marker, not a guess).

Orca records who runs whom in its orchestration store: a Run's coordinator chat, and for every dispatch the chat that
started it and the chat that does it (Orca fills the creator from the dispatching chat's own injected session id). Its
mail between chats is a true "talks with". Launches through `orca agent launch` record no launcher, so those chats have
no Orca marker; for them the user's own words (chat_roles) are the last fallback. Every relationship says its source.
"""

from __future__ import annotations

import sqlite3

from fastapi.testclient import TestClient

from conftest import FakeResources
from fire_engine.app import create_app
from fire_engine.chat_roles import ChatRoles
from fire_engine.crew import OrcaCrew, crew_view
from fire_engine.lane import ChatLane

COORD, WORKER, WORKER_2, PEER, NAMED, LEAD = "claude_coord", "w-uuid-1", "w-uuid-2", "codex_peer", "claude_named", "claude_lead"


def _orca_db(path):
    db = sqlite3.connect(path)
    db.executescript("""
        create table runs (id text, objective text, coordinator_orca_session_id text, updated_at text);
        create table tasks (id text, run_id text, task_title text);
        create table dispatch_contexts (id text, run_id text, task_id text, status text, assignee_handle text,
            creator_orca_session_id text, assignee_orca_session_id text, created_at text);
        create table messages (id text, from_handle text, to_handle text, type text, created_at text);
    """)
    db.execute("insert into runs values ('run_1', 'Ship the panel', ?, '2026-11-19 10:00:00')", (COORD,))
    db.execute("insert into tasks values ('task_1', 'run_1', 'Build the rows')")
    db.execute("insert into tasks values ('task_2', 'run_1', 'Write the tests')")
    db.execute("insert into dispatch_contexts values ('ctx_1', 'run_1', 'task_1', 'completed', 'structworker_a', ?, ?, '2026-11-19 10:01:00')",
               (COORD, WORKER))
    db.execute("insert into dispatch_contexts values ('ctx_2', 'run_1', 'task_2', 'dispatched', 'structworker_b', ?, ?, '2026-11-19 10:02:00')",
               (COORD, WORKER_2))
    db.execute("insert into dispatch_contexts values ('ctx_3', 'run_1', 'task_2', 'dispatched', 'term_x', ?, null, '2026-11-19 10:03:00')",
               (COORD,))  # a terminal worker: no chat, so no row in the chat crew
    db.execute("insert into messages values ('m1', ?, ?, 'status', '2026-11-19 10:05:00')", (f"orca_session_id:{COORD}", f"orca_session_id:{PEER}"))
    db.execute("insert into messages values ('m2', ?, ?, 'handoff', '2026-11-19 10:06:00')", (f"orca_session_id:{PEER}", f"orca_session_id:{COORD}"))
    db.execute("insert into messages values ('m3', 'structworker_b', 'run:run_1', 'worker_done', '2026-11-19 10:07:00')")
    db.commit()
    db.close()


def test_orca_dispatches_say_who_manages_whom(tmp_path):
    _orca_db(tmp_path / "orchestration.db")
    crew = OrcaCrew(tmp_path / "orchestration.db").read()
    assert crew["managers"][WORKER] == {"manager": COORD, "source": "orca", "run": "run_1", "task": "Build the rows",
                                        "state": "completed"}
    assert crew["managers"][WORKER_2]["task"] == "Write the tests"
    assert crew["coordinators"][COORD] == {"source": "orca", "runs": [{"id": "run_1", "title": "Ship the panel"}]}
    assert crew["talks"][COORD] == [PEER] and crew["talks"][PEER] == [COORD]  # mail both ways: peers, not a hierarchy


def test_no_orca_store_means_no_orca_crew(tmp_path):
    assert OrcaCrew(tmp_path / "missing.db").read() == {"managers": {}, "coordinators": {}, "talks": {}, "dispatches": {}}


def test_the_store_is_only_read(tmp_path):
    path = tmp_path / "orchestration.db"
    _orca_db(path)
    before = path.read_bytes()
    OrcaCrew(path).read()
    assert path.read_bytes() == before


def test_each_chat_gets_orca_s_crew_shape_home_first_user_last(tmp_path):
    _orca_db(tmp_path / "orchestration.db")
    roles = ChatRoles(tmp_path)
    roles.name([NAMED], "worker", coordinator=LEAD)
    roles.name([WORKER], "worker", coordinator=LEAD)  # the user said otherwise; the home's record stands
    chats = {COORD: {"title": "The coordinator", "agent": "claude", "state": "working"},
             WORKER: {"title": "Rows", "agent": "codex", "state": "done"}}
    view = crew_view(OrcaCrew(tmp_path / "orchestration.db").read(), roles.view(), chats)
    worker = view[WORKER]
    assert worker["status"] == "ok" and worker["role"] == "worker"
    assert worker["sections"]["managedBy"] == [{
        "partyKey": f"orca_session_id:{COORD}", "role": "manager", "label": "The coordinator", "agentKind": "claude",
        "status": "working", "sendAddress": f"orca_session_id:{COORD}", "openTarget": {"kind": "chat", "sessionId": COORD},
        "source": "home", "task": {"title": "Build the rows", "state": "completed"}}]
    lead = view[COORD]
    assert lead["role"] == "manager"
    assert [r["openTarget"]["sessionId"] for r in lead["sections"]["managing"]] == [WORKER, WORKER_2]
    assert lead["sections"]["managing"][0]["task"] == {"title": "Build the rows", "state": "completed"}
    assert lead["sections"]["managing"][0]["role"] == "worker" and lead["sections"]["managing"][0]["label"] == "Rows"
    assert [r["partyKey"] for r in lead["sections"]["talkingWith"]] == [f"orca_session_id:{PEER}"]
    assert view[PEER]["role"] is None and view[PEER]["sections"]["talkingWith"][0]["role"] == "peer"
    named = view[NAMED]
    assert named["role"] == "worker" and named["sections"]["managedBy"][0]["source"] == "user"
    assert named["sections"]["managedBy"][0]["label"] == LEAD  # no title known: the id stands in
    assert view[LEAD]["role"] == "manager" and view[LEAD]["sections"]["managing"][0]["openTarget"]["sessionId"] == NAMED


def test_a_named_coordinator_without_workers_is_still_a_manager(tmp_path):
    roles = ChatRoles(tmp_path)
    roles.name([LEAD], "coordinator")
    view = crew_view({"managers": {}, "coordinators": {}, "talks": {}}, roles.view())
    assert view[LEAD]["role"] == "manager" and view[LEAD]["sections"]["managing"] == []


def test_the_route_answers_the_crew(tmp_path, monkeypatch):
    from fire_engine.chat_voices import ChatVoices

    _orca_db(tmp_path / "orchestration.db")
    monkeypatch.setenv("FIRE_ORCA_ORCHESTRATION_DB", str(tmp_path / "orchestration.db"))
    lane = ChatLane(_NoOrca(), allowed=None)
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False,
                          chat_voices=ChatVoices(state_root=tmp_path))
    with TestClient(guard, base_url="http://127.0.0.1:8848") as client:
        crew = client.get("/api/crew").json()
        assert crew["ok"] is True
        assert crew["chats"][WORKER_2]["sections"]["managedBy"][0]["openTarget"]["sessionId"] == COORD
        assert [r["openTarget"]["sessionId"] for r in crew["chats"][COORD]["sections"]["managing"]] == [WORKER, WORKER_2]


class _NoOrca:
    async def list_chats(self):
        return []

    async def close(self):
        return None


def _dock(revision, *rows):
    """An Orca 1.4.301 worker dock snapshot (orchestration.workerDockSubscribe), as a scratch 1.4.301 sends it."""
    return {"revision": revision, "expired": False, "identities": [], "anchor": None, "rows": [
        {"kind": "worker", "id": f'["home","{COORD}","worker","{dispatch}"]', "dispatchId": dispatch, "source": COORD,
         "name": name, "title": name, "agent": "codex", "model": None, "state": state, "changedAt": 1, "startedAt": 1,
         "reason": None, "settlement": None, "resultId": None, "stoppable": True, "ownerActionsAvailable": True}
        for dispatch, name, state in rows]}


def test_a_coordinators_live_crew_takes_its_workers_from_orcas_dock_and_the_rest_from_the_store(tmp_path):
    from fire_engine.crew import live_crew

    _orca_db(tmp_path / "orchestration.db")
    store = OrcaCrew(tmp_path / "orchestration.db").read()
    assert store["dispatches"]["ctx_3"] == {"chat": None, "handle": "term_x"}
    dock = _dock(4, ("ctx_2", "Write the tests", "running"), ("ctx_3", "Tidy", "needs-you"))
    dock["rows"].append({**dock["rows"][0], "kind": "command", "dispatchId": "bg_1"})  # background work: not a worker
    snap = live_crew(COORD, dock, store, {WORKER_2: {"title": "Tests chat", "agent": "codex", "state": "working"}})
    worker, terminal = snap["sections"]["managing"]
    assert worker == {"role": "worker", "label": "Tests chat", "agentKind": "codex", "status": "working",
                      "task": {"title": "Write the tests", "state": "running"}, "source": "home", "dispatchId": "ctx_2",
                      "partyKey": f"orca_session_id:{WORKER_2}", "sendAddress": f"orca_session_id:{WORKER_2}",
                      "openTarget": {"kind": "chat", "sessionId": WORKER_2}}
    assert terminal["status"] == "permission" and terminal["openTarget"] == {"kind": "terminal", "handle": "term_x"}
    # What the dock does not carry stays as the store says: whom the coordinator talks with.
    assert [row["openTarget"]["sessionId"] for row in snap["sections"]["talkingWith"]] == [PEER]
    assert snap["sections"]["managedBy"] == []
    failed = live_crew(COORD, _dock(5, ("ctx_2", "Write the tests", "unexpected")), store)["sections"]["managing"][0]
    assert failed["status"] == "done" and failed["task"]["state"] == "failed"


def test_the_live_state_turns_dock_frames_into_crew_frames(tmp_path, monkeypatch):
    from fire_engine.orca_live import LiveState

    _orca_db(tmp_path / "orchestration.db")
    monkeypatch.setenv("FIRE_ORCA_ORCHESTRATION_DB", str(tmp_path / "orchestration.db"))
    state = LiveState()
    frame = {"t": "frame", "stream": "orchestration.workerDockSubscribe", "key": f"dock:{COORD}", "runtimeId": "r1"}
    out = state.apply({**frame, "result": _dock(2, ("ctx_2", "Write the tests", "starting"))})
    assert [f["type"] for f in out] == ["runtime", "workerDock", "crew"]
    assert out[1] == {"type": "workerDock", "sessionId": COORD, "dock": _dock(2, ("ctx_2", "Write the tests", "starting")), "live": True}
    assert out[2]["sessionId"] == COORD and out[2]["snapshot"]["sections"]["managing"][0]["status"] == "working"
    assert state.view()["crew"][COORD] == out[2]["snapshot"]
    out = state.apply({**frame, "result": _dock(3, ("ctx_2", "Write the tests", "saving"))})
    assert out[1]["snapshot"]["sections"]["managing"][0]["status"] == "done"  # the worker's light changes state
    assert state.apply({**frame, "result": _dock(1, ("ctx_2", "Write the tests", "running"))}) == []  # older revision
    assert state.apply({**frame, "result": _dock(3, ("ctx_2", "Write the tests", "saving"))}) == []  # nothing new
    # The stream ends: the crew panel drops it; the worker chip keeps its rows, not live (Orca's feed.available false).
    assert state.apply({**frame, "result": {"type": "end"}}) == [
        {"type": "workerDock", "sessionId": COORD, "dock": _dock(3, ("ctx_2", "Write the tests", "saving")), "live": False},
        {"type": "crew", "sessionId": COORD, "snapshot": None}]
    assert state.view()["crew"] == {}
    assert state.view()["docks"][COORD]["live"] is False


def test_the_live_state_passes_worker_approvals_on_complete():
    from fire_engine.orca_live import LiveState

    state = LiveState()
    frame = {"t": "frame", "stream": "orchestration.workerApprovalsSubscribe", "key": f"asks:{COORD}", "runtimeId": "r1"}
    entry = {"approval": {"approvalId": "p1", "state": "open"}, "worker": {"label": "Worker a"}, "at": "2026-12-13T00:00:00Z"}
    assert state.apply({**frame, "result": {"type": "begin"}}) == [{"type": "runtime", "runtimeId": "r1", "restarted": False}]
    assert state.apply({**frame, "result": {"type": "approval", "entry": entry}}) == []
    assert state.apply({**frame, "result": {"type": "complete"}}) == [
        {"type": "workerApprovals", "sessionId": COORD, "approvals": [entry]}]
    assert state.view()["workerApprovals"] == {COORD: [entry]}
    # The same list again changes nothing; a lost stream keeps the cards it has.
    state.apply({**frame, "result": {"type": "begin"}})
    assert state.apply({**frame, "result": {"type": "complete"}}) == [
        {"type": "workerApprovals", "sessionId": COORD, "approvals": []}]
    assert state.apply({"t": "down", "key": f"asks:{COORD}"}) == [{"type": "stream", "key": f"asks:{COORD}", "state": "down"}]
    assert state.drop_chat(COORD) == [{"type": "workerApprovals", "sessionId": COORD, "approvals": None}]
