"""The HTTP + WebSocket surface: Fire's paths and shapes, the socket rule, the guard."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import fire_engine.app as app_module
from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack
from fire_engine.app import create_app
from fire_engine.homes.chat import NoAnswerYet
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import AppAway, OrcaCallError
from voice.speech_pipelines import speech_pipeline_catalog
from test_pipeline import APPROVAL_ID, _approval_page

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
WS = {"Origin": BASE, "Host": f"127.0.0.1:{PORT}"}  # TestClient sends Host: testserver on sockets
ENDPOINT = f"{BASE}/runtime-doors/{THROWAWAY}"
OTHER = "opencode_00000000_0000_0000_0000_000000000000"
CANCEL_TURN = Path(__file__).resolve().parents[2] / "packages/composer-voice/lift/src/usecases/cancelTurn.ts"


@pytest.fixture
def served(monkeypatch):
    """A test app on a fake Orca chat, with fake stacks for the two served Fire ids."""
    stacks = {"nemotron_pvad_candidate": FakeStack("nemotron_pvad_candidate"),
              "unavailable_box": FakeStack("unavailable_box", available=False)}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stacks.get((sid or "nemotron_pvad_candidate").lower()))
    chat = FakeOrcaChat()
    lane = ChatLane(chat, allowed={THROWAWAY})
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        yield client, chat, lane, app


def test_a_chat_whose_app_has_not_answered_yet_is_no_refusal(served, monkeypatch):
    """The page asks again for the first and never for the second."""
    client, chat, _lane, _app = served
    for error, status in ((NoAnswerYet("Goose didn't answer in time."), 504), (OrcaCallError("No key"), 503)):
        async def history(*_args, error=error, **_more):
            raise error
        monkeypatch.setattr(chat, "history", history)
        answer = client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
        assert (answer.status_code, answer.json()["error"]) == (status, str(error))


def test_a_chat_whose_app_is_away_is_only_not_known(served, monkeypatch):
    """The line over the chat says where the app stands; the page asks again while Fire connects it."""
    client, chat, _lane, _app = served
    for coming, status in ((True, 504), (False, 404)):
        async def history(*_args, coming=coming, **_more):
            raise AppAway("Mango isn’t connected. Press its icon", coming=coming)
        monkeypatch.setattr(chat, "history", history)
        answer = client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN)
        assert (answer.status_code, answer.json()["error"]) == (status, f"no Orca chat {THROWAWAY}")


def _select(client, chat_id=THROWAWAY):
    response = client.post("/api/chats/select", json={"sessionId": chat_id}, headers=ORIGIN)
    return response


def _ws_url(conversation_id, pipeline="nemotron_pvad_candidate"):
    return f"/api/ws?instance={conversation_id}&conversation_id={conversation_id}&speech_pipeline={pipeline}"


def _read_until_close(ws) -> tuple[list[dict], int | None]:
    frames = []
    try:
        while True:
            frames.append(ws.receive_json())
    except WebSocketDisconnect as exc:
        return frames, exc.code


# ── guard ───────────────────────────────────────────────────────────────────


def test_guard_refuses_foreign_host_and_origin(served):
    client, *_ = served
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/health", headers={"Host": "evil.example:8848"}).status_code == 403
    assert client.post("/api/turn", json={"text": "hi there"}).status_code == 403  # no Origin
    assert client.post("/api/turn", json={"text": "hi"}, headers={"Origin": "http://evil.example"}).status_code == 403
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(_ws_url(THROWAWAY), headers={**WS, "Origin": "http://evil.example"}) as ws:
            ws.receive_json()
    assert client.get("/", headers={"Host": f"localhost:{PORT}"}).status_code == 200


# ── Fire's configuration routes ────────────────────────────────────────────


def test_speech_pipelines_are_fires_rows_filtered(served):
    client, *_ = served
    body = client.get("/api/speech-pipelines").json()
    assert body["default"] == "kitten_unified_pvad"  # v1's ears with the light voice (tests/test_v1_ears.py)
    fire_rows = {row["id"]: row for row in speech_pipeline_catalog()}
    # v1's ears first; then the newest-ASR pipeline (tests/test_newest_asr.py), then the Chatterbox voice box
    # (tests/test_chatterbox.py)
    assert [r["id"] for r in body["pipelines"]] == [
        "unified_pvad", "chatterbox_unified_pvad", "whisper_pvad", "chatterbox_whisper_pvad",
        "parakeet_unified_pvad", "chatterbox_parakeet_pvad",
        # every new voice engine on every set of ears (tests/test_voice_engines.py)
        *[f"{engine}_{ears}_pvad" for engine in ("voxcpm2", "kitten", "fish")
          for ears in ("unified", "whisper", "parakeet")]]
    assert all(row == fire_rows[row["id"]] for row in body["pipelines"] if row["id"] in fire_rows)
    assert body["pipelines"][0]["label"] == "Nemotron Unified + pVAD"


def test_intake_config_resolves_any_fire_recipe(served):
    client, *_ = served
    body = client.get("/api/intake-config?profile=one_to_one&speech_pipeline=parakeet_kokoro").json()
    assert body["speech_pipeline"] == "parakeet_kokoro" and "capture" in body
    assert "speech_pipeline" not in client.get("/api/intake-config?speech_pipeline=nope").json()


# ── socket kinds ───────────────────────────────────────────────────────────


def test_conversation_socket_for_unselected_chat_faults(served):
    client, *_ = served
    with client.websocket_connect(_ws_url(THROWAWAY), headers=WS) as ws:  # nothing selected yet
        frames, code = _read_until_close(ws)
    assert frames == [{"event": "pipeline_fault", "stage": "speech_provider",
                       "detail": "This chat isn’t open any more", "recoverable": False}]
    assert code == 1000
    assert _select(client).status_code == 200
    with client.websocket_connect(_ws_url(OTHER), headers=WS) as ws:
        frames, code = _read_until_close(ws)
    assert frames[0]["detail"] == "This chat isn’t open any more" and code == 1000


def test_unserved_or_unavailable_pipeline_faults_never_falls_back(served):
    client, *_ = served
    _select(client)
    with client.websocket_connect(_ws_url(THROWAWAY, "parakeet_kokoro"), headers=WS) as ws:
        frames, code = _read_until_close(ws)
    assert frames[0]["event"] == "pipeline_fault" and "Pick another voice" in frames[0]["detail"] and code == 1000
    with client.websocket_connect(_ws_url(THROWAWAY, "unavailable_box"), headers=WS) as ws:
        frames, code = _read_until_close(ws)
    assert frames == [{"event": "pipeline_fault", "stage": "speech_provider",
                       "detail": "fake stack is unavailable", "recoverable": False}]


def test_newer_conversation_socket_replaces_older_enrolment_coexists(served):
    client, _, _, app = served
    _select(client)
    with client.websocket_connect(_ws_url(THROWAWAY), headers=WS, subprotocols=["bearer", "x"]) as first:
        assert first.accepted_subprotocol == "bearer"
        assert first.receive_json()["event"] == "state"
        enrol_url = "/api/ws?instance=x&conversation_id=new:voice-id-setup:1234&speech_pipeline=parakeet_kokoro"
        with client.websocket_connect(enrol_url, headers=WS) as enrol:
            assert enrol.receive_json()["event"] == "state"
            enrol.send_json({"event": "dispatch", "mode": "auto"})
            assert enrol.receive_json() == {"event": "dispatch_state", "mode": "auto"}
            first_pipeline = app.state.voice.pipeline
            assert first_pipeline is not None and first_pipeline.conversation_id == THROWAWAY
            assert first_pipeline.speech_log is app.state.speech_log  # replay identity is on
            assert len(app.state.voice.enrolment) == 1
            with client.websocket_connect(_ws_url(THROWAWAY), headers=WS) as second:
                assert second.receive_json()["event"] == "state"
                _, code = _read_until_close(first)
                assert code == 1000
                assert app.state.voice.pipeline is not first_pipeline
                enrol.send_json({"event": "start"})
                names = {enrol.receive_json()["event"] for _ in range(2)}
                assert names == {"state", "voice_id"}  # the setup socket still answers
                assert len(app.state.voice.enrolment) == 1


# ── /api/cancel (Fire's body, decoded by Fire's readCancelDispatch) ──────────


def _read_cancel_dispatch(status: int, body) -> dict:
    script = (
        f'const m = await import({json.dumps(CANCEL_TURN.as_uri())});'
        f"console.log(JSON.stringify(m.readCancelDispatch({status}, {json.dumps(body)})));"
    )
    out = subprocess.run(["node", "--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script],
                         capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


@pytest.mark.skipif(shutil.which("node") is None, reason="needs node")
def test_cancel_statuses_read_by_fires_decoder(served):
    client, chat, lane, app = served
    _select(client)
    body = {"endpoint": ENDPOINT, "conversationId": OTHER, "turnId": "turn-x"}
    stale = client.post("/api/cancel", json=body, headers=ORIGIN)
    assert stale.status_code == 409 and stale.json()["code"] == "stale_turn_address"
    assert _read_cancel_dispatch(409, stale.json())["kind"] == "no_live_turn"

    body["conversationId"] = THROWAWAY
    idle = client.post("/api/cancel", json=body, headers=ORIGIN)
    assert (idle.status_code, idle.json()) == (404, {"error": "no live turn"})
    assert _read_cancel_dispatch(404, idle.json()) == {"kind": "no_live_turn", "detail": "no live turn", "ended": True}
    assert chat.cancels == []

    chat.pages[0]["working"] = True
    with client.websocket_connect(_ws_url(THROWAWAY), headers=WS) as ws:
        ws.receive_json()
        live = client.post("/api/cancel", json=body, headers=ORIGIN)
        frames = [ws.receive_json() for _ in range(1)]
    assert (live.status_code, live.json()) == (200, {"cancelled": True})
    assert _read_cancel_dispatch(200, live.json()) == {"kind": "accepted"}
    assert chat.cancels == [THROWAWAY]
    assert frames == [{"event": "stop", "target": "playback"}]


# ── /api/consent (Fire's body) ─────────────────────────────────────────────


def test_consent_takes_the_requests_own_option_ids(served):
    client, chat, *_ = served
    chat.pages[0] = _approval_page()
    _select(client)
    body = {"endpoint": ENDPOINT, "requestId": APPROVAL_ID, "choice": "deny", "canonicalSessionId": THROWAWAY}
    assert client.post("/api/consent", json=body, headers=ORIGIN).status_code == 400
    body["choice"] = "always"  # only the tap can choose "always"
    ok = client.post("/api/consent", json=body, headers=ORIGIN)
    assert (ok.status_code, ok.json()) == (200, {"ok": True})
    assert chat.approvals == [(THROWAWAY, APPROVAL_ID, 1, "always")]
    gone = client.post("/api/consent", json={**body, "requestId": "nope"}, headers=ORIGIN)
    assert gone.status_code == 409


# ── /api/turn ──────────────────────────────────────────────────────────────


def test_typed_turn_consent_then_steer_then_send(served):
    client, chat, lane, _ = served
    chat.queue_setting = False  # Fire's steer: Orca's follow-up setting off (on, the words queue: test_queue.py)
    chat.pages[0] = _approval_page()
    _select(client)
    consent = client.post("/api/turn", json={"text": "yes"}, headers=ORIGIN).json()
    assert consent["notice"]["text"] == "Approved." and chat.sent == []
    chat.pages[0] = {"items": [], "working": True, "fence": 4, "actionablePromptIds": []}
    lane.apply_page(chat.pages[0])
    steer = client.post("/api/turn", json={"text": "also this"}, headers=ORIGIN).json()
    assert steer["notice"]["text"] == "Sent to the running turn: also this"
    chat.pages[0]["working"] = False
    lane.apply_page(chat.pages[0])
    sent = client.post("/api/turn", json={"text": "a new question"}, headers=ORIGIN).json()
    assert sent["ok"] is True and sent["userItemId"].startswith("orca:")
    assert [t for _, t in chat.sent] == ["also this", "a new question"]


def test_select_refuses_outside_allowlist(served):
    client, chat, *_ = served
    refused = _select(client, OTHER)
    assert refused.status_code == 403
    assert client.get("/api/chats").json()["selected"] is None
    assert chat.sent == []


def test_static_index_and_api_404(served):
    client, *_ = served
    assert client.get("/").status_code == 200
    assert client.get("/api/nope").status_code == 404
    assert client.get("/../../etc/passwd").status_code == 404


# ── The panel's tree and the composer's model trigger (read-only) ──


def test_tree_lists_projects_and_marks_the_allowlist(served):
    client, chat, *_ = served
    _select(client)
    tree = client.get("/api/tree", headers=ORIGIN).json()
    assert tree["selected"] == THROWAWAY
    chats = [c for p in tree["projects"] for w in p["workspaces"] for c in w["chats"]]
    assert [c["sessionId"] for c in chats] == [THROWAWAY] and chats[0]["selectable"] is True
    assert chat.sent == []


def test_chat_options_reads_model_effort_and_context(served):
    client, chat, *_ = served
    view = client.get(f"/api/chats/{THROWAWAY}/options", headers=ORIGIN).json()
    assert (view["model"], view["effort"]) == ("opus", "high")
    assert view["context"]["usedTokens"] == 70708 and view["context"]["windowTokens"] == 1000000
    refused = client.get(f"/api/chats/{OTHER}/options", headers=ORIGIN)
    assert refused.status_code == 403 and chat.options_calls == [THROWAWAY]

