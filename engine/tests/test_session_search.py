import asyncio
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import session_search


def test_search_is_opt_in_scoped_and_clears_only_the_index(tmp_path):
    rows = [
        session_search.Record("orca", "local", "a", "Local conversation", "The blue umbrella is in the car."),
        session_search.Record("codex", "local", "b", "Codex conversation", "Look for an umbrella in the closet."),
        session_search.Record("orca", "host:remote", "c", "Remote conversation", "The spare umbrella is upstairs."),
    ]

    async def batches():
        for row in rows:
            yield [row]

    async def read(_app, row):
        return row

    def client():
        app = FastAPI()
        app.state.lane = SimpleNamespace(allowed=None)
        session_search.mount(app, tmp_path, sources=lambda _app: [batches()], read=read)
        return TestClient(app)

    route = "/api/settings/session-search"
    connection = client()

    def scope(name):
        return connection.post(route + "/query", json={"query": "umbrella", "scope": name})

    def change(action, **kwargs):
        state = connection.get(route).json()
        return connection.post(route, json={"action": action, "revision": state["revision"]}, **kwargs)

    assert connection.get(route).json()["enabled"] is False
    assert scope("all").status_code == 409
    assert change("enable", headers={"Authorization": "Bearer agent"}).status_code == 403
    assert change("enable").json()["enabled"] is True
    assert connection.post(route + "/refresh").json()["sessions"] == 3

    connection = client()
    local = scope("local").json()["hits"]
    assert {row["home"] for row in local} == {"orca", "codex"}
    assert len(local) == 2 and all("umbrella" in row["snippet"] for row in local)
    assert {row["id"] for row in scope("all").json()["hits"]} == {"a", "b", "c"}

    disabled = change("disable").json()
    assert disabled["enabled"] is False and disabled["sessions"] == 3
    assert disabled["indexedAt"] is not None
    assert scope("all").status_code == 409

    assert change("clear", headers={"Authorization": "Bearer agent"}).status_code == 403
    cleared = change("clear").json()
    assert cleared["enabled"] is False and cleared["sessions"] == 0
    assert scope("all").status_code == 409
    assert len(rows) == 3


def test_stale_index_cannot_return_after_clear(tmp_path):
    index = session_search.SearchIndex(tmp_path)
    enabled = index.update(index.status()["revision"], "enable")
    cleared = index.update(enabled["revision"], "clear")
    stale = [session_search.Record("orca", "local", "old", "Stale", "This must not be reinserted.")]
    assert index.put(enabled["revision"], stale) == cleared


def test_search_reads_older_normalized_conversation_and_skips_tool_text():
    async def history(_session, _limit):
        return {"items": [{"sequence": 3, "body": {"kind": "message", "role": "assistant",
                "blocks": [{"type": "text", "text": "new reply"}]}}], "hasOlder": True}

    async def older(_session, before, _limit):
        assert before == 3
        return {"items": ["malformed", {"sequence": 1, "kind": "message", "role": "user", "text": "old question"},
                          {"sequence": 2, "kind": "tool-call", "text": "private tool output"}], "hasOlder": False}

    lane = SimpleNamespace(history=history, older_history=older)
    assert asyncio.run(session_search.chat_text(lane, "scratch")) == "old question\n\nnew reply"
