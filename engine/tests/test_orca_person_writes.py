"""What Orca takes only from a person: an approval's answer, a question's answer and a chat's permission mode
(OrcaChat._as_the_person). They go over Fire's paired window; an agent's call never does. The frames are what scratch
Orcas 1.4.274, 1.4.315 and 1.4.322 answered. Against those Orcas themselves: apps/fire/tests/e2e/test_orca_person_writes.py."""

from __future__ import annotations

import asyncio
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import orca_live, orca_requests
from fire_engine.homes.client import HomeWriteRefused, agent_request
from fire_engine.orca_chat import OrcaCallError, OrcaChat, RequestMoved, payload_fingerprint
from fire_engine.orca_rpc import OrcaUnavailable

CHAT = "codex_scratch"
ONLY_A_PERSON = {"ok": False, "error": {"code": "invalid_argument",
                                        "message": "Only a person using Orca desktop or mobile can answer agent session prompts."}}
DONE = {"ok": True, "result": {"ok": True, "replayed": False, "fence": 7, "value": {}}}


def refusal(code: str, message: str, reason: str) -> dict:
    return {"ok": True, "result": {"ok": False, "refusal": {"code": code, "message": message, "details": {"reason": reason}}}}


class Orca:
    """One Orca and its two ways in: ``socket`` (its command line's) and ``window`` (Fire's paired one). Each is the
    frame it answers a write with, or the exception it ends in; ``window`` None: no paired connection."""

    def __init__(self, socket=DONE, window=DONE):
        self.answers = {"socket": socket, "window": window}
        self.writes: list[tuple[str, str]] = []

    async def call(self, method, params=None, *, timeout_s=8.0):
        reads = {"agentSession.history": {"page": {"fence": 7}}, "agentSession.options": {"current": {"permissionMode": "ask"}},
                 "session.tabs.listAll": {"snapshots": [{"worktree": "r::/w", "tabs": [
                     {"type": "agent-session", "sessionId": CHAT, "agent": "codex"}]}]}}
        return {"ok": True, "result": reads[method]} if method in reads else self.write("socket", method)

    async def person_write(self, method, params):
        if self.answers["window"] is None:
            raise orca_live.NotPaired("Orca isn’t connected")
        return self.write("window", method)

    def write(self, way, method):
        self.writes.append((way, method))
        answer = self.answers[way]
        if isinstance(answer, Exception):
            raise answer
        return answer


@pytest.fixture
def world(monkeypatch):
    def make(**answers):
        orca = Orca(**answers)
        live = SimpleNamespace(person_write=orca.person_write, state=SimpleNamespace(
            runtime_id="r", status={CHAT: {"agent": "codex"}}, worker_approvals={},
            chats={CHAT: {"requestItems": [{"itemId": "q", "revision": 1, "body": {"kind": "question"}}]}}))
        monkeypatch.setattr(orca_live, "hub", lambda: live)
        return orca, OrcaChat(orca)
    return make


def approve(chat):
    return chat.respond_approval(CHAT, "ap", 1, "accept")


def ask_less(chat):
    return chat.set_chat_option(CHAT, "permissionMode", "full-access")


def answer(chat, **how):
    app = FastAPI()
    orca_requests.mount(app, SimpleNamespace(_chat=chat, _require_allowed=lambda _chat: None))
    return TestClient(app).post(f"/api/chats/{CHAT}/requests/q/answer", json={
        "expectedRevision": 1, "answers": [{"questionId": "q1", "optionIds": [], "other": "Tuesday"}]}, **how)


@pytest.mark.parametrize("press, method", [(approve, "agentSession.respondToApproval"), (ask_less, "agentSession.setOption")])
def test_the_users_press_goes_over_the_paired_window(world, press, method):
    orca, chat = world(socket=ONLY_A_PERSON)
    asyncio.run(press(chat))
    assert orca.writes == [("window", method)]


def test_a_plans_words_are_part_of_the_press_orca_checks(world, monkeypatch):
    orca, chat = world()
    sent = []
    monkeypatch.setattr(orca_live.hub(), "person_write", lambda method, params: sent.append(params) or orca.person_write(method, params))
    asyncio.run(chat.respond_approval(CHAT, "ap", 1, "deny", words="Dig less"))
    [params] = sent
    fields = {"itemId": "ap", "expectedRevision": 1, "optionId": "deny", "feedback": "Dig less"}
    assert {key: params[key] for key in fields} == fields
    assert params["envelope"]["payloadFingerprint"] == payload_fingerprint("agentSession.respondTo:approval", CHAT, fields)


def test_the_users_answer_goes_over_the_paired_window(world):
    orca, chat = world(socket=ONLY_A_PERSON)
    assert answer(chat).status_code == 200
    assert orca.writes == [("window", "agentSession.respondToQuestion")]


def test_the_other_settings_stay_on_the_socket(world):
    orca, chat = world()
    asyncio.run(chat.set_chat_option(CHAT, "interactionMode", "plan"))
    assert orca.writes == [("socket", "agentSession.setOption")]


@pytest.mark.parametrize("window", [
    None,
    {"ok": False, "error": {"code": "person_writes_unavailable", "message": "This Orca does not take these from Fire."}},
    {"ok": False, "error": {"code": "method_not_found", "message": "Unknown method"}},
    {"ok": False, "error": {"code": "forbidden", "message": "forbidden"}},
])
def test_without_the_paired_window_the_socket_is_the_way(world, window):
    orca, chat = world(window=window)
    asyncio.run(approve(chat))
    asyncio.run(ask_less(chat))
    assert answer(chat).status_code == 200
    assert [method for way, method in orca.writes if way == "socket"] == [
        "agentSession.respondToApproval", "agentSession.setOption", "agentSession.respondToQuestion"]


def test_an_orca_that_wants_a_person_says_so_when_the_window_is_down(world):
    _orca, chat = world(window=None, socket=ONLY_A_PERSON)
    said = ONLY_A_PERSON["error"]["message"]
    for press in (approve, ask_less):
        with pytest.raises(OrcaCallError, match=re.escape(said)):
            asyncio.run(press(chat))
    refused = answer(chat)
    assert refused.status_code == 409 and refused.json() == {"ok": False, "error": said}


def test_a_press_orca_did_not_answer_is_not_sent_again(world):
    orca, chat = world(window=OrcaUnavailable("Orca didn’t answer"))
    with pytest.raises(OrcaUnavailable):
        asyncio.run(approve(chat))
    assert answer(chat).status_code == 502
    assert [way for way, _method in orca.writes] == ["window", "window"]


def test_orcas_own_reason_is_shown_and_only_a_moved_request_is_out_of_date(world):
    said = "The answers do not match the questions on item q."
    _orca, chat = world(window=refusal("agent_session_operation_invalid", said, "optionRejected"))
    refused = answer(chat)
    assert refused.status_code == 409 and refused.json() == {"ok": False, "error": said}
    with pytest.raises(OrcaCallError, match=re.escape(said)):
        asyncio.run(approve(chat))
    for moved in (refusal("agent_session_item_revision_stale", "Item q has moved on.", "promptMoved"),
                  refusal("agent_session_operation_invalid", "No item q in session.", "promptGone")):
        _orca, chat = world(window=moved)
        assert answer(chat).json()["code"] == "stale_request"
        with pytest.raises(RequestMoved):
            asyncio.run(approve(chat))


def test_an_agents_call_reaches_neither_way(world):
    """The routes and the lane refuse it first (test_approvals_are_the_users.py); this holds where the way is chosen."""
    orca, chat = world()
    assert answer(chat, headers={"Authorization": "Bearer agent-token"}).status_code == 403

    async def as_an_agent(press):
        agent_request.set(True)
        await press(chat)

    for press in (approve, ask_less):
        with pytest.raises(HomeWriteRefused):
            asyncio.run(as_an_agent(press))
    assert orca.writes == []


def test_the_sidecar_sends_only_these_chat_writes_as_the_person():
    sidecar = (Path(orca_live.__file__).parent / "orca_live_sidecar.cjs").read_text()
    listed = re.search(r"const PERSON_CHAT_WRITES = new Set\(\[(.*?)\]\)", sidecar, re.S)[1]
    assert re.findall(r"'([^']+)'", listed) == ["agentSession.respondToApproval", "agentSession.respondToQuestion"]
    assert "method === 'agentSession.setOption' && params?.key === 'permissionMode'" in sidecar
