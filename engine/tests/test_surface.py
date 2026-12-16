"""An agent operates the open page the way the original Fire's ``surface_action`` did: it asks what the page offers
(discover), invokes one action (invoke), and reads the page's own answer back. The engine relays: a command goes down
the page's stream under a request id, the page answers under the same id, and the caller gets that answer. The door is
the named one, else the current door (the one holding the mic lease), else the door the call came in on.
A command the page never answers has an unknown outcome and is not sent again."""

from __future__ import annotations

import asyncio

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources, run
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.lease import MicLease
from fire_engine.surface import SurfaceRelay

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}
WS = {"Origin": BASE, "Host": "127.0.0.1:8848"}  # TestClient sends Host: testserver on sockets


def _app(relay: SurfaceRelay | None = None, *, name: str = "fire"):
    lane = ChatLane(_NoOrca(), allowed={THROWAWAY})
    guard, app = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False, name=name, surface=relay)
    return guard, app


class _NoOrca:
    async def list_chats(self):
        return []

    async def close(self):
        return None


# ── the relay ───────────────────────────────────────────────────────────────


def test_a_command_reaches_the_open_page_and_its_answer_comes_back():
    async def scenario():
        relay = SurfaceRelay(MicLease(), doors=["fire"])
        page = relay.open("fire", "tab-1")

        async def the_page():
            frame = await page.queue.get()
            assert frame["event"] == "surface_command"
            assert frame["request"] == {"operation": "invoke", "action": "chats.hide", "arguments": {"chats": ["a"]}}
            assert relay.answer(frame["id"], {"ok": True, "code": "ok", "message": "", "result": {"hidden": ["a"]}})

        answering = asyncio.create_task(the_page())
        answer = await relay.command(None, {"operation": "invoke", "action": "chats.hide", "arguments": {"chats": ["a"]}},
                                     arrived="fire")
        await answering
        assert answer == {"ok": True, "code": "ok", "message": "", "result": {"hidden": ["a"]}, "door": "fire"}

    run(scenario())


def test_no_open_page_is_said_plainly():
    async def scenario():
        relay = SurfaceRelay(MicLease(), doors=["fire"])
        answer = await relay.command(None, {"operation": "discover"}, arrived="fire")
        assert answer["ok"] is False and answer["code"] == "surface_unavailable"
        assert "fire" in answer["message"]

    run(scenario())


def test_an_unanswered_command_has_an_unknown_outcome_and_is_not_sent_again():
    async def scenario():
        relay = SurfaceRelay(MicLease(), doors=["fire"], timeout_s=0.05)
        page = relay.open("fire", "tab-1")
        answer = await relay.command(None, {"operation": "discover"}, arrived="fire")
        assert answer["ok"] is False and answer["code"] == "surface_timeout"
        assert "unknown" in answer["message"]
        assert page.queue.qsize() == 1  # sent once, never re-sent
        frame = page.queue.get_nowait()
        assert relay.answer(frame["id"], {"ok": True, "code": "ok", "message": ""}) is False  # too late: nobody waits

    run(scenario())


def test_the_current_door_is_the_one_holding_the_mic():
    async def scenario():
        lease = MicLease()
        relay = SurfaceRelay(lease, doors=["fire", "myapp"])
        fire = relay.open("fire", "f1")
        myapp = relay.open("myapp", "b1")
        lease.claim("myapp", "b1")
        assert relay.door_for(None, arrived="fire") == "myapp"  # where the user talks
        assert relay.door_for("fire", arrived="myapp") == "fire"  # a named door wins
        lease.claim("fire", "f1")
        assert relay.door_for(None, arrived="myapp") == "fire"
        relay.close(fire)
        relay.close(myapp)
        assert relay.door_for(None, arrived="myapp") == "fire"  # the lease still names fire; no page there is said later

    run(scenario())


def test_in_a_door_the_page_the_user_looked_at_last_gets_the_command():
    async def scenario():
        relay = SurfaceRelay(MicLease(), doors=["fire"])
        first = relay.open("fire", "t1")
        second = relay.open("fire", "t2")
        assert relay.page_for("fire") is second
        relay.claim("fire", "t1")
        assert relay.page_for("fire") is first
        relay.close(first)
        assert relay.page_for("fire") is second

    run(scenario())


def test_a_page_answer_that_is_not_an_answer_is_refused():
    async def scenario():
        relay = SurfaceRelay(MicLease(), doors=["fire"])
        page = relay.open("fire", "t1")

        async def the_page():
            frame = await page.queue.get()
            relay.answer(frame["id"], "clicked")

        answering = asyncio.create_task(the_page())
        answer = await relay.command(None, {"operation": "discover"}, arrived="fire")
        await answering
        assert answer["ok"] is False and answer["code"] == "surface_bad_answer"

    run(scenario())


# ── the routes ──────────────────────────────────────────────────────────────


def test_the_agent_route_checks_its_request():
    guard, _ = _app()
    with TestClient(guard, base_url=BASE) as client:
        assert client.post("/api/surface", json={"operation": "click"}, headers=ORIGIN).status_code == 400
        assert client.post("/api/surface", json={"operation": "invoke"}, headers=ORIGIN).status_code == 400
        assert client.post("/api/surface", json={"operation": "invoke", "action": "x", "arguments": []},
                           headers=ORIGIN).status_code == 400
        unknown = client.post("/api/surface", json={"operation": "discover", "door": "attic"}, headers=ORIGIN)
        assert unknown.status_code == 404 and "fire" in unknown.json()["message"]
        none_open = client.post("/api/surface", json={"operation": "discover"}, headers=ORIGIN)
        assert none_open.status_code == 503 and none_open.json()["code"] == "surface_unavailable"
        # Only this server's own origin may drive it (the guard): a web page elsewhere cannot.
        assert client.post("/api/surface", json={"operation": "discover"},
                           headers={"Origin": "http://evil.example"}).status_code == 403


def test_the_route_returns_the_answer_of_the_page_on_the_socket():
    guard, app = _app()
    with TestClient(guard, base_url=BASE) as client:
        with client.websocket_connect("/api/surface/socket?tab=t1", headers=WS) as page:
            assert page.receive_json() == {"event": "surface_ready", "door": "fire", "tab": "t1"}
            assert client.get("/api/surface").json()["doors"] == {"fire": 1}
            page.send_json({"type": "claim"})
            # The agent's call blocks until the page answers, so it runs beside the page here.
            import threading

            out: dict = {}
            caller = threading.Thread(target=lambda: out.setdefault(
                "response", client.post("/api/surface", json={"operation": "invoke", "action": "view.read"}, headers=ORIGIN)))
            caller.start()
            frame = page.receive_json()
            assert frame["event"] == "surface_command"
            assert frame["request"] == {"operation": "invoke", "action": "view.read", "arguments": {}}
            page.send_json({"type": "result", "id": frame["id"], "answer": {"ok": True, "code": "ok", "message": "", "result": {"panes": []}}})
            caller.join(5)
            response = out["response"]
            assert response.status_code == 200, response.text
            assert response.json() == {"ok": True, "code": "ok", "message": "", "result": {"panes": []}, "door": "fire"}
        # The page went away: the door has no page again.
        assert client.get("/api/surface").json()["doors"] == {}


def test_the_page_socket_needs_a_tab_and_this_server_s_origin():
    guard, _ = _app()
    with TestClient(guard, base_url=BASE) as client:
        import pytest
        from starlette.websockets import WebSocketDisconnect

        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/api/surface/socket", headers=WS) as page:
                page.receive_json()
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/api/surface/socket?tab=t", headers={**WS, "Origin": "http://evil.example"}) as page:
                page.receive_json()


def test_rename_goes_to_orca_and_refuses_an_empty_title():
    calls: list[tuple[str, dict]] = []

    class _Rpc:
        async def call(self, method, params, timeout_s=None):
            calls.append((method, params))
            return {"ok": True, "result": {"ok": True}}

    class _Orca(_NoOrca):
        rpc = _Rpc()

    lane = ChatLane(_Orca(), allowed={THROWAWAY})
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        assert client.post(f"/api/chats/{THROWAWAY}/rename", json={"title": "  "}, headers=ORIGIN).status_code == 400
        assert client.post("/api/chats/claude_other/rename", json={"title": "x"}, headers=ORIGIN).status_code == 403
        ok = client.post(f"/api/chats/{THROWAWAY}/rename", json={"title": " Coordinator "}, headers=ORIGIN)
        assert ok.status_code == 200, ok.text
        assert ok.json() == {"ok": True, "sessionId": THROWAWAY, "title": "Coordinator"}
    assert calls == [("agentSession.rename", {"sessionId": THROWAWAY, "name": "Coordinator"})]


# ── a page still on it ─────────────────


def test_a_page_that_says_it_is_working_keeps_the_wait_open():
    """A long action ("start a hundred chats") or one queued behind others: the page says "working" every few
    seconds, and the engine waits on; the answer comes back however long it took."""

    async def scenario():
        relay = SurfaceRelay(MicLease(), doors=["fire"], timeout_s=0.05)
        page = relay.open("fire", "tab-1")

        async def the_page():
            frame = await page.queue.get()
            for _ in range(6):  # 0.15 s: three times the quiet timeout
                assert relay.working(frame["id"]) is True
                await asyncio.sleep(0.025)
            relay.answer(frame["id"], {"ok": True, "code": "ok", "message": "", "result": {"started": 100}})

        worker = asyncio.create_task(the_page())
        answer = await relay.command(None, {"operation": "invoke", "action": "chats.start"}, arrived="fire")
        await worker
        assert answer["ok"] is True and answer["result"] == {"started": 100}
        assert relay.working("gone") is False  # nobody waits for that one

    run(scenario())


def test_a_page_that_goes_quiet_still_times_out_and_the_longest_wait_holds(monkeypatch):
    import fire_engine.surface as surface

    async def scenario():
        relay = SurfaceRelay(MicLease(), doors=["fire"], timeout_s=0.05)
        page = relay.open("fire", "tab-1")

        async def one_beat():
            frame = await page.queue.get()
            relay.working(frame["id"])  # then nothing

        worker = asyncio.create_task(one_beat())
        answer = await relay.command(None, {"operation": "discover"}, arrived="fire")
        await worker
        assert answer["code"] == "surface_timeout"

        monkeypatch.setattr(surface, "MAX_WAIT_S", 0.1)

        async def beats_forever():
            frame = await page.queue.get()
            while relay.working(frame["id"]):
                await asyncio.sleep(0.02)

        worker = asyncio.create_task(beats_forever())
        answer = await relay.command(None, {"operation": "discover"}, arrived="fire")
        await worker
        assert answer["code"] == "surface_timeout"  # past the longest wait, even while it still beats

    run(scenario())
