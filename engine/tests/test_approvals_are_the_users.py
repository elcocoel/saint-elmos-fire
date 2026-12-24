"""An approval is the user's to answer (fire_engine/lane.py): an agent's call is refused on every way in, and the user
still answers from the window, by voice and from a paired phone. The whole of it with a page and the real window tool:
apps/fire/tests/e2e/test_approvals_are_yours.py."""

from __future__ import annotations

import http.client
import json

import pytest
from fastapi.testclient import TestClient

import test_phone_door
from conftest import THROWAWAY, FakeOrcaChat, FakeResources
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.homes import chat as homes_chat
from fire_engine.lane import ChatLane
from fire_engine.voice_pipeline import consume_pending_control_interaction, voice_option
from test_app import ENDPOINT
from test_phone_door import client as phone, stacks  # noqa: F401

APPROVAL_ID = "ap1"
SECRET = "the-shell-secret"
TOKEN = "agent-token"
AGENT = {"Authorization": f"Bearer {TOKEN}"}
ORIGIN = {"Origin": "http://127.0.0.1:8848"}
#: Every route that answers an approval, with a body that says yes.
WAYS = [
    ("/api/consent", {"endpoint": ENDPOINT, "requestId": APPROVAL_ID, "choice": "always", "canonicalSessionId": THROWAWAY}),
    (f"/api/chats/{THROWAWAY}/approvals/{APPROVAL_ID}", {"optionId": "always"}),
    ("/api/turn", {"text": "yes"}),
]


def _waiting() -> dict:
    options = [{"id": "once", "label": "Allow once"}, {"id": "always", "label": "Always allow"}, {"id": "reject", "label": "Reject"}]
    return {"items": [{"itemId": APPROVAL_ID, "revision": 1, "sequence": 5,
                       "body": {"kind": "approval", "title": "date", "detail": "Run date", "options": options},
                       "turnScope": {"kind": "turn", "turnItemId": "turn-1"}}],
            "working": True, "actionablePromptIds": [APPROVAL_ID], "fence": 3}


@pytest.fixture
def installed(tmp_path, monkeypatch):
    """An engine as the shell starts it: the page has the session cookie, an agent the token. One approval waits."""
    monkeypatch.setenv("FIRE_SESSION_SECRET", SECRET)
    chat = FakeOrcaChat()
    chat.pages[0] = _waiting()
    lane = ChatLane(chat, allowed={THROWAWAY})
    guard, _app = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False, name="fire",
                             chat_voices=ChatVoices(tmp_path))
    guard.agent_token = TOKEN.encode()
    with TestClient(guard, base_url="http://127.0.0.1:8848") as client:
        page = {**ORIGIN, "Cookie": f"fire_session={SECRET}"}
        assert client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=page).status_code == 200
        yield client, chat, lane, page


@pytest.mark.parametrize("path, body", WAYS)
def test_an_agent_answers_no_approval_and_the_user_does(installed, path, body):
    client, chat, _lane, page = installed
    refused = client.post(path, json=body, headers=AGENT)
    assert refused.status_code in (403, 409) and "Only the user answers an approval" in refused.text, refused.text
    assert chat.approvals == []
    assert client.post(path, json=body, headers=page).status_code == 200
    assert [a[:2] for a in chat.approvals] == [(THROWAWAY, APPROVAL_ID)]


def test_an_agent_is_refused_through_the_window_tools_door_without_a_token_too(installed):
    """The agents' door marks its calls itself, so the rule holds on an engine without a token (world_routes.call_route)."""
    from fire_engine import world_routes

    client, chat, _lane, _page = installed
    path, body = WAYS[1]
    status, answer = client.portal.call(lambda: world_routes.call_route(client.app.app, None, "POST", path, body=body, agent=True))
    assert status == 403 and answer["ok"] is False and chat.approvals == []


@pytest.mark.parametrize("key", ["permissionMode", "permissions", "mode"])
def test_an_agent_never_changes_whether_its_app_asks_and_the_user_does(installed, key):
    client, _chat, lane, page = installed
    changed = []

    async def set_chat_option(chat_id, name, value):
        changed.append((chat_id, name, value))
        return {"ok": True}

    lane._chat.set_chat_option = set_chat_option
    path, body = f"/api/chats/{THROWAWAY}/options", {"key": key, "value": "full-access"}
    refused = client.post(path, json=body, headers=AGENT)
    assert refused.status_code == 403 and "Only the user changes" in refused.json()["error"] and changed == []
    assert client.post(path, json=body, headers=page).status_code == 200 and changed == [(THROWAWAY, key, "full-access")]
    assert client.post(path, json={"key": "effort", "value": "high"}, headers=AGENT).status_code == 200  # still an agent's


def test_the_user_answers_by_voice(installed):
    client, chat, lane, _page = installed
    notice = client.portal.call(consume_pending_control_interaction, lane, "yes")
    assert notice["delivered"] is True and chat.approvals[0][:2] == (THROWAWAY, APPROVAL_ID)


def _choices(*said):
    return [{"id": ident, "label": ident, **({"acpKind": kind} if kind else {})} for ident, kind in said]


@pytest.mark.parametrize("options, yes, no", [
    (_choices(("proceed_always", "allow_always"), ("proceed_once", "allow_once"), ("cancel", "reject_once")), "proceed_once", "cancel"),
    # An id that sounds right says nothing when the app says what it is.
    (_choices(("once", "allow_always"), ("allow", "allow_once"), ("deny", "reject_always"), ("not-now", "reject_once")), "allow", "not-now"),
    # Only choices that hold for longer, and two that fit: nothing is chosen.
    (_choices(("allow", "allow_always"), ("deny", "reject_always")), None, None),
    (_choices(("a", "allow_once"), ("b", "allow_once"), ("c", "reject_once"), ("d", "reject_once")), None, None),
    # A choice without a kind is never chosen beside those that have one; with none at all, the ids Fire knows are.
    (_choices(("allow", None), ("deny", "reject_once")), None, "deny"),
    (_choices(("allow", None), ("allowSession", None), ("deny", None), ("denyStop", None)), "allow", "deny"),
    (_choices(("approve", None), ("nope", None)), None, None),
])
def test_a_spoken_yes_allows_once_and_a_spoken_no_refuses_once(options, yes, no):
    assert (voice_option(options, "once"), voice_option(options, "deny")) == (yes, no)


@pytest.mark.parametrize("card, task", [({"title": "Send the mail"}, False), ({"title": "Cancel the trip"}, False),
                                        ({"title": "Book it", "fields": []}, True), ({"title": "Go on with step 2"}, True)])
def test_nods_cards_have_one_yes_and_one_no_by_voice(card, task):
    """Nod's "Stop the task" is a third button, never a spoken no."""
    from connections.nod.projection import approval_options

    options = [homes_chat._approval_choice(option) for option in approval_options(card, task)]
    assert (voice_option(options, "once"), voice_option(options, "deny")) == ("approve", "decline")


@pytest.mark.parametrize("path, body", WAYS)
def test_the_user_answers_from_the_phone(tmp_path, stacks, monkeypatch, path, body):  # noqa: F811
    monkeypatch.setenv("FIRE_SESSION_SECRET", SECRET)
    chat = FakeOrcaChat()
    chat.pages[0] = _waiting()
    monkeypatch.setattr(test_phone_door, "FakeOrcaChat", lambda: chat)
    # Pairing is the window's, with its cookie (test_phone_door.py's own runs have no secret).
    with test_phone_door.Running(tmp_path) as running:
        opened = http.client.HTTPConnection("127.0.0.1", running.fire_port, timeout=10)
        opened.request("POST", "/api/phone/pair", body="{}", headers={
            "Content-Type": "application/json", "Origin": running.base, "Cookie": f"fire_session={SECRET}"})
        code = phone.parse(json.loads(opened.getresponse().read())["url"])
        opened.close()
        token = phone.pair(code)[1]["token"]
        page = {"Cookie": f"fire_phone={token}", "Origin": f"https://127.0.0.1:{running.phone_port}"}
        assert phone.request(code, "POST", "/api/chats/select", body={"sessionId": THROWAWAY}, headers=page)[0] == 200
        status, _headers, answer = phone.request(code, "POST", path, body=body, headers=page)
    assert status == 200, answer
    assert [a[:2] for a in chat.approvals] == [(THROWAWAY, APPROVAL_ID)]
