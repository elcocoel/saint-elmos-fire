"""A chat's state in a pane that isn't selected (queued messages "and anything related
to the state of that chat" show in every pane of a split, selected or not).

Orca (stablyai/orca @ ccd4592, the build of 1.4.255) draws every split pane's whole chat, and a press on a control in an
unfocused pane acts on that pane's own chat (RetainedPaneHost focuses the pane on pointer-down; the press goes on to the
control). So a watched pane needs its chat's queue and approvals, and the card routes take any chat the door may show:

* the watch feed carries Orca's queue fields (``watch_queue`` frames, and ``queue`` in the snapshot);
* ``/api/chats/{chat}/queue/...`` acts on any allowed chat, not only the selected one (403 outside the allowlist);
* ``POST /api/chats/{chat}/approvals/{itemId}`` ``{optionId}`` answers a chat's parked approval with its own revision.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import fire_engine.app as app_module
from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack, run
from fire_engine.app import create_app
from fire_engine.lane import EMPTY_QUEUE, ChatLane
from fire_engine.watch import ChatWatch
from test_app import BASE, ORIGIN, OTHER, PORT, _select

#: A second chat this door may show (beside THROWAWAY), never selected in these tests.
SECOND = "codex_11111111_2222_3333_4444_555555555555"

CARD = {"messageId": "m1", "position": 0, "state": "queued", "createdAt": 1794785437000,
        "body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "then the tests"}]}}
APPROVAL = {"itemId": "ap1", "sequence": 7, "revision": 3, "turnScope": {"kind": "turn", "turnItemId": "t1"},
            "body": {"kind": "approval", "title": "Run a command?", "detail": "touch /tmp/x",
                     "options": [{"id": "accept", "label": "Allow"}, {"id": "decline", "label": "Deny"}]}}


def _page(*, cards=(), items=(), actionable=(), working=True, pause=None) -> dict:
    cards = list(cards)
    return {"items": list(items), "working": working, "fence": 3, "actionablePromptIds": list(actionable),
            "queuedMessages": cards, "queuePause": pause, "nextQueuedMessageId": cards[0]["messageId"] if cards else None}


@pytest.fixture
def two(monkeypatch):
    """A test app whose door may show two chats; THROWAWAY is selected, SECOND sits in another pane."""
    stacks = {"nemotron_pvad_candidate": FakeStack("nemotron_pvad_candidate")}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stacks.get((sid or "nemotron_pvad_candidate").lower()))
    chat = FakeOrcaChat()
    lane = ChatLane(chat, allowed={THROWAWAY, SECOND})
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        yield client, chat, lane


# ── the watch feed carries the queue ────────────────────────────────────────


class Pages:
    def __init__(self, *pages):
        self.pages, self.calls = list(pages), 0

    async def __call__(self, session_id, limit):
        self.calls += 1
        return self.pages[min(self.calls - 1, len(self.pages) - 1)]


def test_the_watch_carries_orca_s_queue_once_per_change():
    queued = _page(cards=[CARD])
    watch = ChatWatch(SECOND, Pages(_page(), queued, queued, _page(working=False)))
    first = run(watch.poll_once())
    assert "watch_queue" not in [f["event"] for f in first], "an empty queue at first says nothing new"
    assert watch.snapshot()["queue"] == EMPTY_QUEUE
    came = [f for f in run(watch.poll_once()) if f["event"] == "watch_queue"]
    assert came == [{"event": "watch_queue", "sessionId": SECOND, "queuedMessages": [CARD], "queuePause": None,
                     "nextQueuedMessageId": "m1"}]
    assert [f for f in run(watch.poll_once()) if f["event"] == "watch_queue"] == [], "the same queue: nothing"
    left = [f for f in run(watch.poll_once()) if f["event"] == "watch_queue"]
    assert left == [{"event": "watch_queue", "sessionId": SECOND, **EMPTY_QUEUE}]
    assert watch.snapshot()["queue"] == EMPTY_QUEUE


def test_the_snapshot_carries_the_queue_and_the_approvals_waiting():
    watch = ChatWatch(SECOND, Pages(_page(cards=[CARD], items=[APPROVAL], actionable=["ap1"])))
    run(watch.poll_once())
    snap = watch.snapshot()
    assert snap["queue"]["queuedMessages"] == [CARD] and snap["queue"]["nextQueuedMessageId"] == "m1"
    assert snap["actionablePromptIds"] == ["ap1"]
    assert [i["itemId"] for i in snap["items"]] == ["ap1"] and snap["items"][0]["approval"]["options"][0]["id"] == "accept"


# ── a card in a pane that isn't selected acts on its own chat ───────────────


def test_a_card_in_an_unselected_pane_steers_and_deletes_its_own_chat_s_card(two):
    client, chat, lane = two
    _select(client)
    chat.pages[0] = _page(cards=[CARD])
    sent = client.post(f"/api/chats/{SECOND}/queue/m1/send", headers=ORIGIN)
    deleted = client.delete(f"/api/chats/{SECOND}/queue/m1", headers=ORIGIN)
    resumed = client.post(f"/api/chats/{SECOND}/queue/resume", headers=ORIGIN)
    assert (sent.status_code, deleted.status_code, resumed.status_code) == (200, 200, 200)
    assert chat.queued_actions == [(SECOND, "send", "m1"), (SECOND, "delete", "m1"), (SECOND, "resume", "")]
    assert lane.selected.session_id == THROWAWAY, "acting on a card does not move the voice"


def test_a_card_no_longer_queued_in_an_unselected_chat_is_gone(two):
    client, chat, _lane = two
    _select(client)
    chat.pages[0] = _page(cards=[CARD])
    gone = client.post(f"/api/chats/{SECOND}/queue/nope/send", headers=ORIGIN)
    moved = client.post(f"/api/chats/{SECOND}/queue/nope/move", json={"beforeMessageId": None}, headers=ORIGIN)
    assert gone.status_code == 404 and gone.json()["error"] == "No longer queued"
    assert moved.status_code == 404 and chat.queued_actions == []


def test_reorder_and_edit_in_an_unselected_pane_use_that_chat_s_own_queue(two):
    from fire_engine.queue_routes import body_fingerprint

    client, chat, _lane = two
    _select(client)
    chat.pages[0] = _page(cards=[CARD])
    moved = client.post(f"/api/chats/{SECOND}/queue/m1/move", json={"beforeMessageId": None}, headers=ORIGIN)
    held = client.post(f"/api/chats/{SECOND}/queue/m1/edit", json={"action": "acquire", "editId": "e1"}, headers=ORIGIN)
    assert moved.status_code == 200 and held.status_code == 200
    assert chat.queued_actions == [(SECOND, "move", "m1"), (SECOND, "edit-hold", "m1")]
    assert chat.queued_fields[1]["expectedBodyFingerprint"] == body_fingerprint(SECOND, CARD["body"])


def test_the_card_routes_still_refuse_a_chat_outside_the_allowlist_and_a_foreign_origin(two):
    client, chat, _lane = two
    chat.pages[0] = _page(cards=[CARD])
    outside = client.post(f"/api/chats/{OTHER}/queue/m1/send", headers=ORIGIN)
    assert outside.status_code == 403 and "outside" in outside.json()["error"]
    assert client.delete(f"/api/chats/{OTHER}/queue/m1", headers=ORIGIN).status_code == 403
    assert client.post(f"/api/chats/{OTHER}/queue/resume", headers=ORIGIN).status_code == 403
    assert client.post(f"/api/chats/{SECOND}/queue/m1/send").status_code == 403  # Fire's origin guard
    assert chat.queued_actions == []


# ── an approval waiting in a pane that isn't selected ───────────────────────


def test_an_approval_in_an_unselected_pane_is_answered_with_its_own_revision(two):
    client, chat, lane = two
    _select(client)
    chat.pages[0] = _page(items=[APPROVAL], actionable=["ap1"])
    answered = client.post(f"/api/chats/{SECOND}/approvals/ap1", json={"optionId": "accept"}, headers=ORIGIN)
    assert (answered.status_code, answered.json()) == (200, {"ok": True})
    assert chat.approvals == [(SECOND, "ap1", 3, "accept")]
    assert lane.selected.session_id == THROWAWAY


def test_an_approval_answer_is_refused_when_it_is_not_waiting_or_not_one_of_its_choices(two):
    client, chat, _lane = two
    _select(client)
    chat.pages[0] = _page(items=[APPROVAL], actionable=["ap1"])
    wrong = client.post(f"/api/chats/{SECOND}/approvals/ap1", json={"optionId": "always"}, headers=ORIGIN)
    empty = client.post(f"/api/chats/{SECOND}/approvals/ap1", json={}, headers=ORIGIN)
    assert wrong.status_code == 400 and "'always'" in wrong.json()["error"]
    assert empty.status_code == 400
    chat.pages[0] = _page(items=[APPROVAL], actionable=[])
    late = client.post(f"/api/chats/{SECOND}/approvals/ap1", json={"optionId": "accept"}, headers=ORIGIN)
    assert late.status_code == 409 and late.json()["error"] == "That request is no longer waiting."
    outside = client.post(f"/api/chats/{OTHER}/approvals/ap1", json={"optionId": "accept"}, headers=ORIGIN)
    assert outside.status_code == 403
    assert client.post(f"/api/chats/{SECOND}/approvals/ap1", json={"optionId": "accept"}).status_code == 403
    assert chat.approvals == []


def _plan(**body):
    return {**APPROVAL, "body": {"kind": "approval", "title": "Finish planning?", "detail": "1. Dig.", "resolution": {"state": "pending"},
                                 "subject": {"kind": "plan", "text": "1. Dig."}, "options": [
                                     {"id": "allow", "label": "Approve"}, {"id": "deny", "label": "Keep planning", "intent": "reject_once"}], **body}}


@pytest.mark.parametrize("which", [SECOND, THROWAWAY])
def test_a_plans_words_go_inside_the_answer_of_an_app_that_takes_them(two, which):
    client, chat, _lane = two
    chat.pages[0] = _page(items=[_plan(declineFeedback=True)], actionable=["ap1"])
    _select(client)
    told = client.post(f"/api/chats/{which}/approvals/ap1", json={"optionId": "deny", "words": " Dig less\n"}, headers=ORIGIN)
    assert (told.status_code, told.json()) == (200, {"ok": True})
    assert chat.approvals == [(which, "ap1", 3, "deny", "Dig less")] and chat.sent == []


def test_a_plans_words_follow_the_answer_of_an_app_that_takes_none(two):
    client, chat, _lane = two
    _select(client)
    chat.pages[0] = _page(items=[_plan()], actionable=["ap1"])
    told = client.post(f"/api/chats/{SECOND}/approvals/ap1", json={"optionId": "deny", "words": "Dig less"}, headers=ORIGIN)
    assert told.json() == {"ok": True} and chat.approvals == [(SECOND, "ap1", 3, "deny")] and chat.sent == [(SECOND, "Dig less")]
    chat.send_error = "Orca is busy."
    unsent = client.post(f"/api/chats/{SECOND}/approvals/ap1", json={"optionId": "deny", "words": "Dig less"}, headers=ORIGIN)
    assert (unsent.status_code, unsent.json()) == (200, {"ok": True, "unsent": "Orca is busy."}), "answered all the same"


def test_words_go_only_with_the_choice_that_says_no(two):
    client, chat, _lane = two
    _select(client)
    chat.pages[0] = _page(items=[_plan(declineFeedback=True)], actionable=["ap1"])
    for body in ({"optionId": "allow", "words": "Dig less"}, {"optionId": "deny", "words": ["Dig"]}, {"optionId": "deny", "words": "x" * (16 * 1024 + 1)}):
        assert client.post(f"/api/chats/{SECOND}/approvals/ap1", json=body, headers=ORIGIN).status_code == 400
    assert chat.approvals == [] and chat.sent == []


def test_the_selected_chat_s_approval_answers_through_the_same_route(two):
    client, chat, _lane = two
    chat.pages[0] = _page(items=[APPROVAL], actionable=["ap1"])
    _select(client)
    answered = client.post(f"/api/chats/{THROWAWAY}/approvals/ap1", json={"optionId": "decline"}, headers=ORIGIN)
    assert answered.status_code == 200 and chat.approvals == [(THROWAWAY, "ap1", 3, "decline")]
