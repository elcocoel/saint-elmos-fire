"""Every layer for any app: each Orca route works for a connected home's chat
through the capability it declares, with no Orca. The home is the contract's fixture home (full mode) over its own
unix socket, so every request crosses a real AHP wire; the routes are the door's own (create_app), driven over HTTP.
Orca here is a stand-in that records every call: none may reach it for the home's chats."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import re

import httpx
import pytest

from conftest import FakeResources
from contract_support import served
from fire_engine.app import create_app
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Home, HomeLink, Homes
from fire_engine.lane import ChatLane
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.usage_routes import UsageFeed
from saint_elmo_kit import usage as shape

PORT = 8873
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
GRANTS = ["see", "drive", "answer", "settings", "manage", "files", "edit"]
ALL = ("start", "closeReopen", "handoff", "files", "attachments", "attachmentUpload", "accountUsage", "rename",
       "reveal", "outline")
HISTORY = "fx~fixture-history"
CHECK = "fx~fixture-check"
WORKSPACE = "fx~fixture"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")


class _Rpc:
    def __init__(self, calls: list) -> None:
        self.calls = calls

    async def call(self, method, params=None, *, timeout_s=8.0):
        self.calls.append(method)
        raise OrcaUnavailable("Orca isn't on this Mac.")


class _NoOrca:
    """Orca away: every call is recorded and refused."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.rpc = _Rpc(self.calls)

    async def list_chats(self):
        self.calls.append("list_chats")
        raise OrcaUnavailable("Orca isn't on this Mac.")

    async def _result(self, method, params, *, timeout_s=8.0):
        return await self.rpc.call(method, params)

    async def _lists(self):
        self.calls.append("_lists")
        raise OrcaUnavailable("Orca isn't on this Mac.")

    async def chat_worktree(self, session_id):
        self.calls.append("chat_worktree")
        raise OrcaUnavailable("Orca isn't on this Mac.")

    async def upload_start(self, *args):
        self.calls.append("upload_start")
        raise OrcaUnavailable("Orca isn't on this Mac.")


@contextlib.asynccontextmanager
async def fixture_door(tmp_path, capabilities=ALL):
    """A door whose lane has the fixture home connected (its check passed ``capabilities``, every line granted)."""
    async with served("full") as (_host, fixture, url, token):
        homes = Homes(tmp_path, tmp_path / "state")
        link = HomeLink("fx", {"url": url, "token": token}, on_usage=homes._usage_changed)
        await link.open()
        home = Home("fx", entry={"id": "fx", "name": "Fixture", "agent": "fixture", "grants": GRANTS}, state="connected")
        home.link = link
        homes.homes["fx"] = home
        if hasattr(homes, "saved"):  # before the connection cut: check records switched things on
            homes.saved["fx"] = {"core": dict.fromkeys(("safe", "shown", "live", "driven"), True),
                                 "capabilities": dict.fromkeys(capabilities, "passed")}
        # Zero rules: what's on is what the bridge declares in its handshake profile.
        link.client.profile = {**(link.client.profile or {}), "capabilities": list(capabilities)}
        orca = _NoOrca()
        lane = ChatLane(HomesChat(orca, homes), allowed=None)
        lane.layers = Layers(homes)
        lane._chat.layers = lane.layers  # as doors.py wires it: a send's attachments know this engine's uploads
        guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
        # As companion_projection.py wires the one feed that every door reads.
        feed = app.state.usage_feed = UsageFeed(orca, lane.layers, lambda: None)
        homes.usage_listeners.add(feed.apps.heard)
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=guard), base_url=BASE) as client:
                yield client, lane, fixture, homes, orca
        finally:
            await feed.close()
            await lane.close()
            await link.close()


def run(coro):
    return asyncio.run(asyncio.wait_for(coro, 60))


async def _until(predicate, what: str, timeout_s: float = 10.0):
    deadline = asyncio.get_running_loop().time() + timeout_s
    while asyncio.get_running_loop().time() < deadline:
        value = predicate()
        if value:
            return value
        await asyncio.sleep(0.05)
    raise AssertionError(f"timed out waiting for {what}")


def _orca_free(orca: _NoOrca) -> None:
    assert [c for c in orca.calls if c != "list_chats"] == [], f"Orca was asked: {orca.calls}"


# ── start ───────────────────────────────────────────────────────────────────


def test_start_a_chat_in_another_apps_workspace(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, fixture, homes, orca):
            agents = (await client.get("/api/workspaces/agents", params={"worktree": WORKSPACE})).json()
            assert agents["agents"] == ["fixture"]
            models = (await client.get("/api/workspaces/models", params={"worktree": WORKSPACE, "agent": "fixture"})).json()
            assert [m["id"] for m in models["models"]] == ["fixture-small", "fixture-large"] and models["models"][0]["isDefault"]
            started = (await client.post("/api/workspaces/start", headers=ORIGIN, json={
                "worktree": WORKSPACE, "agent": "fixture", "model": "fixture-large", "prompt": "hello there"})).json()
            assert started["ok"] and started["sessionId"].startswith("fx~me-") and started["worktreeId"] == WORKSPACE
            await _until(lambda: "hello there" in fixture.prompts, "the first message to reach the app")
            rows = [c["sessionId"] for p in homes.tree("fx")["projects"] for w in p["workspaces"] for c in w["chats"]]
            assert started["sessionId"] in rows, "the new chat is in the app's tree"
            _orca_free(orca)

    run(scenario())


def test_a_layer_held_back_is_refused_in_words_and_nothing_is_sent(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path, capabilities=("files",)) as (client, _lane, fixture, homes, orca):
            before = len(homes.homes["fx"].link.sessions)
            refused = await client.post("/api/workspaces/start", headers=ORIGIN, json={"worktree": WORKSPACE, "agent": "fixture"})
            assert refused.status_code == 503 and "doesn't offer new chats" in refused.json()["error"]
            closing = await client.post(f"/api/chats/{HISTORY}/close", headers=ORIGIN, json={})
            assert closing.status_code == 503 and "doesn't offer close and reopen" in closing.json()["error"]
            renamed = await client.post(f"/api/chats/{HISTORY}/rename", headers=ORIGIN, json={"title": "No"})
            assert renamed.status_code != 200
            await asyncio.sleep(0.3)
            assert len(homes.homes["fx"].link.sessions) == before and fixture.prompts == []
            _orca_free(orca)

    run(scenario())


# ── close and reopen ────────────────────────────────────────────────────────


def test_close_and_reopen_with_the_closed_fold(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, lane, _fixture, homes, orca):
            closed = (await client.post(f"/api/chats/{HISTORY}/close", headers=ORIGIN, json={})).json()
            assert closed == {"ok": True, "sessionId": HISTORY, "stopped": False}
            tree = await lane.layers.fill_tree("fx", homes.tree("fx"))
            workspace = next(w for p in tree["projects"] for w in p["workspaces"] if w["id"] == WORKSPACE)
            assert [c["sessionId"] for c in workspace["closed"]] == [HISTORY], "in its workspace's closed fold"
            assert HISTORY not in [c["sessionId"] for c in workspace["chats"]], "and out of the open rows"
            reopened = (await client.post(f"/api/chats/{HISTORY}/reopen", headers=ORIGIN)).json()
            assert reopened == {"ok": True, "sessionId": HISTORY}
            tree = await lane.layers.fill_tree("fx", homes.tree("fx"))
            workspace = next(w for p in tree["projects"] for w in p["workspaces"] if w["id"] == WORKSPACE)
            assert workspace["closed"] == [] and HISTORY in [c["sessionId"] for c in workspace["chats"]]
            _orca_free(orca)

    run(scenario())


# ── hand-off ────────────────────────────────────────────────────────────────


def test_hand_off_reads_the_context_and_launches_a_chat_in_the_same_folder(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, fixture, _homes, orca):
            context = (await client.get(f"/api/chats/{HISTORY}/handoff")).json()
            assert context["sessionId"] == HISTORY and context["status"] == "current"
            assert context["worktreeId"] == WORKSPACE and context["agents"] == ["fixture"]
            assert "[user]" in context["capturedText"] and context["workingDirectory"] == str(fixture.folder)
            launched = (await client.post(f"/api/chats/{HISTORY}/handoff", headers=ORIGIN,
                                          json={"agent": "fixture", "prompt": "Carry on from here."})).json()
            assert launched["ok"] and launched["sessionId"].startswith("fx~me-") and launched["sessionId"] != HISTORY
            await _until(lambda: "Carry on from here." in fixture.prompts, "the hand-off prompt to reach the new chat")
            _orca_free(orca)

    run(scenario())


# ── rename, open in the app, hide, outline ──────────────────────────────────


def test_rename_reveal_hide_and_the_apps_own_outline(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, _fixture, homes, orca):
            renamed = await client.post(f"/api/chats/{HISTORY}/rename", headers=ORIGIN, json={"title": "Renamed by voice"})
            assert renamed.status_code == 200, renamed.text
            link = homes.homes["fx"].link
            await _until(lambda: link.sessions["ahp-session:/fixture-history"]["title"] == "Renamed by voice", "the new title")
            revealed = (await client.post("/api/orca/open", headers=ORIGIN, json={"action": "show", "sessionId": HISTORY})).json()
            assert revealed["ok"] and revealed["selected"] == "chat" and "nothing came forward" in revealed["hint"]
            hidden = (await client.post(f"/api/chats/{HISTORY}/hide", headers=ORIGIN, json={})).json()
            assert hidden["ok"] and hidden["sessionId"] == HISTORY
            outline = (await client.get(f"/api/chats/{HISTORY}/outline")).json()
            assert [e["preview"] for e in outline["entries"]][:2] == ["Old question 0", "Old question 1"]
            _orca_free(orca)

    run(scenario())


# ── usage ───────────────────────────────────────────────────────────────────


def test_the_usage_meter_shows_every_app_with_limits_and_says_when_they_change(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, fixture, _homes, _orca):
            limits = lambda used: shape.account(shape.limits("fixture", name="Fixture", weekly=shape.window(used, shape.WEEK_MINUTES)))

            async def answer(_conn, _params):
                return limits(20)

            fixture.host.requests["x-saint-elmo/accountUsage"] = answer
            usage = (await client.post("/api/usage/refresh", headers=ORIGIN, json={})).json()
            assert usage["ok"] is True and usage["orcaOff"] is True and usage["apps"] == {"fixture": "fx"}
            assert usage["rateLimits"]["fixture"]["name"] == "Fixture" and usage["rateLimits"]["fixture"]["weekly"]["usedPercent"] == 20
            fixture.host.notify("x-saint-elmo/usageChanged", {"channel": "ahp-root://", "usage": limits(30)})
            async with asyncio.timeout(3):
                while (await client.get("/api/usage")).json()["rateLimits"]["fixture"]["weekly"]["usedPercent"] != 30:
                    await asyncio.sleep(0.01)

    run(scenario())


def test_without_orca_and_without_an_app_meter_usage_is_off(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path, capabilities=("files",)) as (client, _lane, _fixture, _homes, _orca):
            answer = await client.get("/api/usage")
            assert answer.status_code == 503  # Orca is unreachable here, and no app offers a meter: as before

    run(scenario())


# ── files ───────────────────────────────────────────────────────────────────


def test_files_in_another_apps_chat_folder_are_read_through_the_app(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, fixture, _homes, orca):
            note = fixture.folder / "notes.md"
            note.write_text("# Notes\nsome words\n")
            stat = await client.get(f"/api/chats/{HISTORY}/files/stat", params={"path": str(note)})
            assert stat.status_code == 200, stat.text
            assert stat.json()["size"] == len("# Notes\nsome words\n") and stat.json()["kind"] == "markdown"
            raw = await client.get(f"/api/chats/{HISTORY}/files/raw", params={"path": str(note)})
            assert raw.status_code == 200 and raw.content == b"# Notes\nsome words\n"
            resolved = (await client.get(f"/api/chats/{HISTORY}/files/resolve", params={"path": "notes.md"}))
            assert resolved.status_code in (200, 404)  # a link the chat doesn't name is refused, as for Orca's chats
            _orca_free(orca)

    run(scenario())


# ── attachments ─────────────────────────────────────────────────────────────


def test_an_attachment_goes_into_the_apps_store_and_reads_back(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, _fixture, _homes, orca):
            start = (await client.post(f"/api/chats/{CHECK}/attachments/start", headers=ORIGIN,
                                       json={"name": "dot.png", "byteLength": len(PNG)})).json()
            assert start["ok"], start
            appended = (await client.post(f"/api/chats/{CHECK}/attachments/append", headers=ORIGIN, json={
                "uploadId": start["uploadId"], "offset": 0, "contentBase64": base64.b64encode(PNG).decode()})).json()
            assert appended["ok"], appended
            committed = (await client.post(f"/api/chats/{CHECK}/attachments/commit", headers=ORIGIN,
                                           json={"uploadId": start["uploadId"]})).json()
            assert committed["ok"] and committed["path"].endswith("dot.png") and committed["byteLength"] == len(PNG)
            image = await client.get(f"/api/chats/{CHECK}/image", params={"path": committed["path"]})
            assert image.status_code == 200 and image.content == PNG and image.headers["content-type"] == "image/png"
            other = await client.get(f"/api/chats/{CHECK}/image", params={"path": "/etc/hosts.png"})
            assert other.status_code == 404, "only what this chat's app stored is read back"
            _orca_free(orca)

    run(scenario())


# ── Orca's own chats are untouched ──────────────────────────────────────────


def test_no_message_names_orca_for_another_apps_chat_or_for_no_chat(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, lane, _fixture, _homes, orca):
            none = await client.post("/api/turn", headers=ORIGIN, json={"text": "hi"})
            assert none.status_code == 409 and none.json()["error"] == "No chat selected"
            assert (await lane.submit("hi", origin="typed")).error == "No chat selected"
            await lane.select(HISTORY)
            name = lane.app_name(HISTORY)
            assert name and "Orca" not in name and lane.app_name("a-chat-of-orcas") == "Orca"
            other = await client.post("/api/turn", headers=ORIGIN, json={"text": "hi", "sessionId": "elsewhere"})
            assert other.status_code == 409 and "Orca" not in other.json()["error"]

            async def silent(*_args, **_fields):
                return {"cancelled": False, "reason": "error"}

            lane.cancel = silent
            stopped = await client.post("/api/cancel", headers=ORIGIN, json={"conversationId": HISTORY})
            assert stopped.status_code == 502 and stopped.json()["error"] == f"{name} did not take the cancel"

            async def empty(*_args, **_fields):
                return {}

            lane.layers.upload = empty
            started = await client.post(f"/api/chats/{HISTORY}/attachments/start", headers=ORIGIN, json={"name": "a.png", "byteLength": 1})
            assert started.json()["error"] == f"{name} gave no upload id."
            _orca_free(orca)

    run(scenario())


def test_orca_ids_still_go_to_orca(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, _fixture, _homes, orca):
            answer = await client.get("/api/workspaces/agents", params={"worktree": "r1::/tmp/somewhere"})
            assert answer.status_code == 503 and "agentSession.agents" in orca.calls

    run(scenario())


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(pytest.main([__file__, "-q"]))


# ── replay reads another app's whole chat (the mirror), not its newest page ────


def test_speech_replay_reads_another_apps_whole_chat(tmp_path):
    from test_homes import _fake_connected

    from fire_engine.speech_replay import PAGE_LIMIT, ChatHistory

    turns = [{"id": f"t{i}", "state": "complete", "startedAt": 1_795_000_000_000 + i, "message": {"text": f"q{i}"},
              "responseParts": [{"kind": "markdown", "id": "p", "content": f"a{i}"}]} for i in range(PAGE_LIMIT)]
    homes = Homes(tmp_path, tmp_path / "state")
    _fake_connected(homes, "app", {"ahp-session:/t1": {"resource": "ahp-session:/t1", "provider": "x", "status": 1,
                                                       "title": "Long", "workingDirectories": ["file:///x"]}},
                    profile={"profile": "saint-elmo/1.0", "dialect": {"otherWriters": "none"}},
                    states={"ahp-session:/t1": {"defaultChat": "ahp-chat:/t1"},
                            "ahp-chat:/t1": {"interactivity": "full", "turns": turns, "status": 1}})
    history = ChatHistory(HomesChat(_NoOrca(), homes))
    items = asyncio.run(history.items("app~t1"))
    assert len(items) == 3 * PAGE_LIMIT, "every turn, user message and reply, not only the newest page"


# ── a send carries the app's stored attachment; Resume after a Stop ─────────


def test_a_send_carries_an_attachment_the_app_stored(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, lane, fixture, homes, orca):
            start = (await client.post(f"/api/chats/{CHECK}/attachments/start", headers=ORIGIN,
                                       json={"name": "dot.png", "byteLength": len(PNG)})).json()
            await client.post(f"/api/chats/{CHECK}/attachments/append", headers=ORIGIN, json={
                "uploadId": start["uploadId"], "offset": 0, "contentBase64": base64.b64encode(PNG).decode()})
            committed = (await client.post(f"/api/chats/{CHECK}/attachments/commit", headers=ORIGIN,
                                           json={"uploadId": start["uploadId"]})).json()
            receipt = await lane._chat.send(CHECK, "look at this", attachments=[{"path": committed["path"], "name": "dot.png"},
                                                                                {"path": "/etc/hosts", "name": "hosts"}])
            assert receipt.ok, receipt.error
            chat = homes.homes["fx"].link.client.states
            def answered():
                turns = (chat.get("ahp-chat:/fixture-check") or {}).get("turns") or []
                return next((t for t in turns if t["message"]["text"] == "look at this"), None)
            turn = await _until(answered, "the turn with its attachment")
            assert [a["label"] for a in turn["message"].get("attachments") or []] == ["dot.png"], "only the app's own upload"
            # Its bytes read as the page's preview takes them: a piece names its file's version, the same for each.
            pieces = [(await client.get(f"/api/chats/{CHECK}/attachment-text", params={
                "path": committed["path"], "offset": offset, "length": 8})).json() for offset in (0, 8)]
            assert [base64.b64decode(piece["contentBase64"]) for piece in pieces] == [PNG[:8], PNG[8:16]]
            assert re.fullmatch("[a-f0-9]{64}", pieces[0]["snapshot"]) and pieces[0]["snapshot"] == pieces[1]["snapshot"]
            lane.layers.stored.clear()  # Fire started again since
            image = await client.get(f"/api/chats/{CHECK}/image", params={"path": committed["path"]})
            assert image.status_code == 200 and image.content == PNG, "a sent picture still shows"
            _orca_free(orca)

    run(scenario())


def test_resume_after_a_stop_goes_to_the_app(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path, capabilities=ALL + ("queuePause",)) as (_client, lane, _fixture, _homes, orca):
            answer = await lane._chat.queued_message(CHECK, "resume", "")
            assert answer == {"value": {"ok": True}}
            _orca_free(orca)

    run(scenario())


def test_closing_a_working_chat_asks_first_as_for_orcas(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, lane, fixture, homes, orca):
            assert (await lane._chat.send(HISTORY, "please run the shell command date +%s once")).ok  # waits on approval
            await _until(lambda: (homes.homes["fx"].link.client.states.get("ahp-chat:/fixture-history") or {}).get("activeTurn"),
                         "the turn to start")
            asked = await client.post(f"/api/chats/{HISTORY}/close", headers=ORIGIN, json={})
            assert asked.status_code == 409 and asked.json()["needsConfirm"] is True
            stopped = (await client.post(f"/api/chats/{HISTORY}/close", headers=ORIGIN, json={"stop": True})).json()
            assert stopped == {"ok": True, "sessionId": HISTORY, "stopped": True}
            _orca_free(orca)

    run(scenario())


# ── a new chat's model choice is core (models): its models and efforts, and the choice reaching the app ──


def test_new_chat_models_come_with_their_efforts_and_the_choice_reaches_the_app(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path, capabilities=ALL + ("models",)) as (client, _lane, _fixture, homes, orca):
            models = (await client.get("/api/workspaces/models", params={"worktree": WORKSPACE, "agent": "fixture"})).json()
            first = models["models"][0]
            assert first["id"] == "fixture-small" and [e["value"] for e in first["efforts"]] == ["low", "high"]
            assert first["defaultEffort"] == "low", "the agent's own default effort"
            started = (await client.post("/api/workspaces/start", headers=ORIGIN, json={
                "worktree": WORKSPACE, "agent": "fixture", "model": "fixture-large", "effort": "high"})).json()
            assert started["ok"], started
            link = homes.homes["fx"].link
            session = "ahp-session:/" + started["sessionId"].split("~", 1)[1]
            await link.client.subscribe(session)
            chat = (link.client.states.get(session) or {}).get("defaultChat")
            await link.client.subscribe(chat)
            values = ((link.client.states.get(chat) or {}).get("config") or {}).get("values") or {}
            assert values.get("model") == "fixture-large" and values.get("effort") == "high"
            _orca_free(orca)

    run(scenario())


def test_without_the_models_layer_a_new_chat_takes_the_apps_default_model(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, _fixture, homes, orca):  # start, but not models
            started = (await client.post("/api/workspaces/start", headers=ORIGIN, json={
                "worktree": WORKSPACE, "agent": "fixture", "model": "fixture-large", "effort": "high"})).json()
            assert started["ok"], started
            link = homes.homes["fx"].link
            session = "ahp-session:/" + started["sessionId"].split("~", 1)[1]
            await link.client.subscribe(session)
            chat = (link.client.states.get(session) or {}).get("defaultChat")
            await link.client.subscribe(chat)
            values = ((link.client.states.get(chat) or {}).get("config") or {}).get("values") or {}
            assert values.get("model") != "fixture-large", "the choice isn't sent without the models layer"
            _orca_free(orca)

    run(scenario())


# ── read-only chats carry on here (x-saint-elmo/continue): a send continues the chat in a live copy ──


def _read_only(fixture, sid: str = "fixture-history") -> None:
    """Make one of the fixture's chats read-only (as a chat another program runs), before the engine subscribes to it."""
    fixture.state(fixture.chats[f"ahp-chat:/{sid}"])["interactivity"] = "read-only"


@pytest.mark.parametrize("offered", [False, True])
def test_home_footer_uses_folder_name_when_location_is_absent_or_unavailable(tmp_path, offered):
    async def scenario():
        caps = ("where",) if offered else ()
        async with fixture_door(tmp_path, capabilities=caps) as (client, _lane, fixture, homes, orca):
            fixture.host.requests.pop("x-saint-elmo/where", None)
            link = homes.homes["fx"].link
            summary = link.sessions["ahp-session:/fixture-history"]
            summary["workingDirectories"] = ["file:///scratch/My%20Project/"]
            result = (await client.get(f"/api/chats/{HISTORY}/where")).json()
            assert (result["checkout"], result["path"], result["branch"]) == ("My Project", "/scratch/My Project/", None)
            _orca_free(orca)
    run(scenario())


def test_a_send_into_a_read_only_chat_carries_it_on_in_a_live_copy(tmp_path):
    from fire_engine.lane import ChatSelected, LaneNotice

    async def scenario():
        async with fixture_door(tmp_path, capabilities=ALL + ("continue",)) as (client, lane, fixture, homes, orca):
            _read_only(fixture)
            before = len(fixture.state(fixture.chats["ahp-chat:/fixture-history"])["turns"])
            where = (await client.get(f"/api/chats/{HISTORY}/where")).json()
            assert where["readOnly"] and where["carriesOn"] is True
            await lane.select(HISTORY)
            events = lane.subscribe()
            receipt = await lane.submit("carry on from here, please", origin="typed")
            assert receipt.ok, receipt.error
            copy = lane.selected.session_id
            assert copy.startswith("fx~cont-") and copy != HISTORY, "the lane moved to the copy"
            await _until(lambda: "carry on from here, please" in fixture.prompts, "the words to reach the copy")
            seen = [events.get_nowait() for _ in range(events.qsize())]
            notices = [e for e in seen if isinstance(e, LaneNotice) and e.code == "continued"]
            assert notices and "carried on" in notices[0].text.lower() and "untouched" in notices[0].text
            assert any(isinstance(e, ChatSelected) and e.chat and e.chat.session_id == copy for e in seen)
            assert len(fixture.state(fixture.chats["ahp-chat:/fixture-history"])["turns"]) == before, "the app's own chat untouched"
            copy_turns = (await lane._chat.history(copy, 0))["items"]
            assert sum(1 for i in copy_turns if i["body"].get("kind") == "turn") >= before + 1, "the whole history, then the new turn"
            tree = await lane.layers.fill_tree("fx", homes.tree("fx"))
            row = next(c for p in tree["projects"] for w in p["workspaces"] for c in w["chats"] if c["sessionId"] == copy)
            assert row["continues"] == HISTORY, "the panel knows where the copy came from"
            where = (await client.get(f"/api/chats/{copy}/where")).json()
            source_title = homes.homes["fx"].link.sessions["ahp-session:/fixture-history"]["title"]
            assert where["continues"] == {"sessionId": HISTORY, "title": source_title, "app": "Fixture"}, \
                "the copy's own line says where it came from, for as long as it's open"
            assert (await client.get(f"/api/chats/{HISTORY}/where")).json()["continues"] is None
            _orca_free(orca)

    run(scenario())


def test_zero_rules_a_read_only_chat_carries_on_even_when_its_app_declares_nothing(tmp_path):
    """CONNECT-V1-CUT: Fire decides nothing on the app's behalf; a read-only chat always asks, and the app's
    answer is what counts (here the fixture carries it on, though its declared capabilities don't name continue)."""
    async def scenario():
        async with fixture_door(tmp_path) as (client, lane, fixture, _homes, orca):  # "continue" not declared
            _read_only(fixture)
            where = (await client.get(f"/api/chats/{HISTORY}/where")).json()
            assert where["readOnly"] and where["carriesOn"] is False
            await lane.select(HISTORY)
            receipt = await lane.submit("carry on anyway", origin="voice")
            assert receipt.ok, receipt.error
            assert lane.selected.session_id.startswith("fx~cont-")
            await _until(lambda: "carry on anyway" in fixture.prompts, "the words to reach the copy")
            _orca_free(orca)

    run(scenario())


def test_when_the_app_refuses_to_carry_on_the_send_says_so_and_nothing_is_sent(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (_client, lane, fixture, _homes, orca):
            _read_only(fixture)

            async def refuse(conn, params):
                from saint_elmo_kit.host import extension_error
                raise extension_error(-32010, "This chat's history isn't on this Mac.", "saint-elmo/refused")

            fixture.host.requests["x-saint-elmo/continue"] = refuse
            await lane.select(HISTORY)
            receipt = await lane.submit("try anyway", origin="typed")
            assert not receipt.ok and "couldn't be carried on" in receipt.error and "isn't on this Mac" in receipt.error, receipt.error
            assert lane.selected.session_id == HISTORY and "try anyway" not in fixture.prompts
            _orca_free(orca)

    run(scenario())


def test_a_chat_left_open_after_disconnect_writes_one_line_in_the_log_not_one_a_second(tmp_path, monkeypatch, caplog):
    from fire_engine import lane as lane_module
    monkeypatch.setattr(lane_module, "POLL_RETRY_S", 0.01)

    async def scenario():
        async with fixture_door(tmp_path) as (_client, lane, _fixture, homes, orca):
            await lane.select(HISTORY)
            asked = []
            homes.connected = lambda _home: asked.append(1)  # None: not connected
            monkeypatch.setattr(lane, "_has_owner", lambda: True)
            lane._wake.set()
            await _until(lambda: len(asked) > 5, "the lane to ask again")
            _orca_free(orca)

    run(scenario())
    said = [r for r in caplog.records if "history read" in r.getMessage()]
    assert len(said) == 1 and not said[0].exc_info, [r.getMessage() for r in said]


def test_words_for_a_chat_whose_app_was_disconnected_come_back_as_not_sent(tmp_path):
    """The chat stays on screen after Disconnect. What is written there was lost: the refusal escaped as an exception
    and ended the voice connection the words came in on, so no page ever heard they were not sent."""
    async def scenario():
        async with fixture_door(tmp_path) as (_client, lane, fixture, homes, orca):
            await lane.select(HISTORY)
            homes.connected = lambda _home: None
            for origin in ("typed", "voice"):
                receipt = await lane.submit("are you still there", origin=origin)
                assert not receipt.ok and receipt.worded and receipt.error == homes.away("fx")
            assert "are you still there" not in fixture.prompts
            _orca_free(orca)

    run(scenario())
