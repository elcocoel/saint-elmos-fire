"""Who runs whom in a connected home (the contract's x-saint-elmo/crew, Orca's crew shape).

A home that offers "crew" (passed by the engine's check, under the "see" grant) answers x-saint-elmo/crew for each of
its chats with a CrewSnapshot in its own ids. The engine asks each listed chat (never the check chat), maps every id
in the rows to the panel's ``<home>~<id>``, marks rows the home sent as source "home", and GET /api/crew lays them over
Orca's and the user's: a home's own record stands for its chats. A home that doesn't offer crew is never asked."""

from __future__ import annotations

from conftest import run
from contract_support import CHECK_SESSION, served
from fire_engine.crew import crew_view, merge_home_crews
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.client import HomeClient

SESSION_A, SESSION_B = "ahp-session:/lead", "ahp-session:/w%201"


class _Client:
    def __init__(self, answers: dict) -> None:
        self.answers = answers
        self.calls: list[tuple[str, dict]] = []
        self.states: dict = {}

    async def request(self, method: str, params: dict) -> dict:
        self.calls.append((method, params))
        answer = self.answers[params["channel"]]
        if isinstance(answer, Exception):
            raise answer
        return answer


class _Link:
    def __init__(self, sessions: dict, client) -> None:
        self.sessions = sessions
        self.client = client


class _Home:
    def __init__(self, home_id: str, link) -> None:
        self.id, self.state, self.link, self.entry = home_id, "connected", link, {"name": "Acme"}


class _Homes:
    def __init__(self, homes: list[_Home], offers: dict[str, bool]) -> None:
        self.homes = {h.id: h for h in homes}
        self.offers = offers

    def connected(self, home_id: str):
        return self.homes.get(home_id)

    def allows(self, home_id: str, what: str) -> bool:
        return what == "crew" and self.offers.get(home_id, False)


class _NoOrca:
    async def list_chats(self):
        return []


def _row(uri: str, role: str, **extra) -> dict:
    return {"partyKey": uri, "role": role, "label": f"chat {uri}", "agentKind": "acme", "status": "idle",
            "sendAddress": uri, "openTarget": {"kind": "chat", "sessionId": uri}, **extra}


def _snapshot(managed_by=(), managing=(), talking=()) -> dict:
    return {"status": "ok", "sections": {"managedBy": list(managed_by), "managing": list(managing), "talkingWith": list(talking)}}


def test_a_home_s_crew_is_asked_per_chat_and_its_ids_become_the_panel_s():
    sessions = {SESSION_A: {"resource": SESSION_A}, SESSION_B: {"resource": SESSION_B},
                "ahp-session:/check": {"resource": "ahp-session:/check", "_meta": {"saint-elmo/check": True}}}
    client = _Client({
        "ahp-chat:/lead": _snapshot(managing=[_row(SESSION_B, "worker", task={"title": "Build", "state": "dispatched"})]),
        "ahp-chat:/w%201": _snapshot(managed_by=[_row(SESSION_A, "manager", source="home")]),
    })
    chat = HomesChat(_NoOrca(), _Homes([_Home("acme", _Link(sessions, client))], {"acme": True}))
    crews = run(chat.crews())
    assert sorted(c["channel"] for _, c in client.calls) == ["ahp-chat:/lead", "ahp-chat:/w%201"]  # never the check chat
    assert all(method == "x-saint-elmo/crew" for method, _ in client.calls)
    lead, worker = crews["acme~lead"], crews["acme~b64.dyUyMDE"]
    row = lead["sections"]["managing"][0]
    assert row["partyKey"] == "acme~b64.dyUyMDE" and row["sendAddress"] == "acme~b64.dyUyMDE"
    assert row["openTarget"] == {"kind": "chat", "sessionId": "acme~b64.dyUyMDE"}
    assert row["source"] == "home" and row["task"] == {"title": "Build", "state": "dispatched"}
    assert lead["role"] == "manager" and worker["role"] == "worker"
    assert worker["sections"]["managedBy"][0]["openTarget"]["sessionId"] == "acme~lead"


def test_a_home_that_doesn_t_offer_crew_is_never_asked_and_a_failing_chat_is_left_out():
    client = _Client({"ahp-chat:/lead": RuntimeError("busy"), "ahp-chat:/w%201": _snapshot()})
    sessions = {SESSION_A: {"resource": SESSION_A}, SESSION_B: {"resource": SESSION_B}}
    quiet = HomesChat(_NoOrca(), _Homes([_Home("acme", _Link(sessions, client))], {"acme": False}))
    assert run(quiet.crews()) == {} and client.calls == []
    chat = HomesChat(_NoOrca(), _Homes([_Home("acme", _Link(sessions, client))], {"acme": True}))
    crews = run(chat.crews())
    assert "acme~lead" not in crews  # its answer failed: no crew rather than a wrong one
    assert crews["acme~b64.dyUyMDE"]["role"] is None


def test_the_home_s_record_stands_over_the_user_s_words_for_its_chats():
    orca = {"managers": {}, "coordinators": {}, "talks": {}}
    view = crew_view(orca, {"acme~x": {"role": "worker", "coordinator": "acme~lead"}})
    home = {"acme~x": {"status": "ok", "role": "manager",
                       "sections": {"managedBy": [], "managing": [_row("acme~y", "worker", source="home")], "talkingWith": []}},
            "acme~quiet": {"status": "ok", "role": None, "sections": {"managedBy": [], "managing": [], "talkingWith": []}}}
    merged = merge_home_crews(view, home)
    assert merged["acme~x"]["role"] == "manager"  # the home says so; the user's "worker" gives way
    assert "acme~quiet" not in merged  # an empty snapshot adds nothing to the view


def test_the_fixture_home_answers_its_crew_through_the_engine_client():
    async def scenario():
        async with served("full") as (_host, _home, url, token):
            client = HomeClient(url, token)
            await client.connect()
            try:
                listed = await client.request("listSessions", {"channel": "ahp-root://"})
                sessions = {s["resource"]: s for s in listed["items"]}
                chat = HomesChat(_NoOrca(), _Homes([_Home("fixture", _Link(sessions, client))], {"fixture": True}))
                return sessions, await chat.crews()
            finally:
                await client.close()

    sessions, crews = run(scenario())
    expected = {f"fixture~{uri.split(':/', 1)[1]}" for uri, s in sessions.items()
                if not (s.get("_meta") or {}).get("saint-elmo/check") and uri != CHECK_SESSION}
    assert expected and set(crews) == expected
    for snap in crews.values():  # the fixture's chats run on their own: a valid, empty snapshot each
        assert snap["status"] == "ok" and snap["role"] is None
        assert snap["sections"] == {"managedBy": [], "managing": [], "talkingWith": []}


def test_the_route_lays_a_home_s_crew_over_orca_s(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from conftest import FakeResources
    from fire_engine.app import create_app
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.lane import ChatLane

    monkeypatch.setenv("FIRE_ORCA_ORCHESTRATION_DB", str(tmp_path / "no-orca.db"))
    sessions = {SESSION_A: {"resource": SESSION_A}, SESSION_B: {"resource": SESSION_B}}
    client = _Client({"ahp-chat:/lead": _snapshot(managing=[_row(SESSION_B, "worker")]),
                      "ahp-chat:/w%201": _snapshot(managed_by=[_row(SESSION_A, "manager")])})
    lane = ChatLane(HomesChat(_NoOrca(), _Homes([_Home("acme", _Link(sessions, client))], {"acme": True})), allowed=None)
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False,
                          chat_voices=ChatVoices(state_root=tmp_path))
    with TestClient(guard, base_url="http://127.0.0.1:8848") as http:
        chats = http.get("/api/crew").json()["chats"]
    assert chats["acme~lead"]["role"] == "manager"
    assert chats["acme~b64.dyUyMDE"]["sections"]["managedBy"][0]["openTarget"]["sessionId"] == "acme~lead"
