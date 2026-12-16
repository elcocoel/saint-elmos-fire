"""Words while the agent works queue like Orca's.

Orca's composer sends a plain message with ``delivery: 'queue-if-active'`` when its setting ``nativeChatQueueFollowUps``
is on (its default; "only explicit OFF disables", native-chat-follow-up-behavior.ts). Orca holds the message as a
queued card while a turn runs and sends it as the next prompt once the turn ends. The alternate (Cmd/Ctrl+Enter) sends
at once, a steer. Source: stablyai/orca @ ccd4592.
"""

from __future__ import annotations

import pytest

from conftest import THROWAWAY, run
from fire_engine.orca_chat import OrcaChat
from test_pipeline import Harness


class FakeRpc:
    """Orca's runtime socket, answering per method; records every call."""

    def __init__(self, *, settings: dict | None = None, send_value: dict | None = None,
                 settings_error: bool = False) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.settings = settings if settings is not None else {"nativeChatQueueFollowUps": True}
        self.send_value = send_value or {"clientMessageId": "x"}
        self.settings_error = settings_error

    async def call(self, method: str, params: dict, *, timeout_s: float = 8.0) -> dict:
        self.calls.append((method, params))
        if method == "settings.get":
            if self.settings_error:
                return {"ok": False, "error": {"message": "no such method"}}
            return {"ok": True, "result": self.settings}
        if method == "agentSession.history":
            return {"ok": True, "result": {"page": {"fence": 4, "items": []}}}
        if method == "agentSession.send":
            # Orca holds only a send that asked for it (and only while a turn runs).
            value = self.send_value if params.get("delivery") == "queue-if-active" else {"clientMessageId": "x"}
            return {"ok": True, "result": {"ok": True, "replayed": False, "fence": 5, "value": value}}
        raise AssertionError(f"unexpected call {method}")

    def sends(self) -> list[dict]:
        return [params for method, params in self.calls if method == "agentSession.send"]


# ── OrcaChat: Orca's setting and the send ───────────────────────────────────


@pytest.mark.parametrize("settings,queues", [
    ({"nativeChatQueueFollowUps": True}, True),
    ({}, True),                                   # never set: Orca's default is to queue
    ({"nativeChatQueueFollowUps": False}, False),  # only an explicit off steers
])
def test_the_follow_up_setting_is_orca_s_own(settings, queues):
    assert run(OrcaChat(FakeRpc(settings=settings)).queue_follow_ups()) is queues


def test_the_setting_is_read_once_per_half_minute_and_defaults_on_when_unreadable():
    async def scenario():
        rpc = FakeRpc()
        chat = OrcaChat(rpc)
        await chat.queue_follow_ups()
        await chat.queue_follow_ups()
        unreadable = await OrcaChat(FakeRpc(settings_error=True)).queue_follow_ups()
        return [m for m, _ in rpc.calls].count("settings.get"), unreadable

    assert run(scenario()) == (1, True)


def test_a_queued_send_carries_orca_s_delivery_and_returns_its_card():
    async def scenario():
        rpc = FakeRpc(send_value={"clientMessageId": "c1", "queued": {"messageId": "m1", "position": 0, "state": "waiting"}})
        chat = OrcaChat(rpc)
        queued = await chat.send(THROWAWAY, "and the docs", queue=True)
        plain = await chat.send(THROWAWAY, "now", queue=False)
        return rpc.sends(), queued, plain

    sends, queued, plain = run(scenario())
    assert sends[0]["delivery"] == "queue-if-active" and "delivery" not in sends[1]
    assert queued.ok and queued.queued == {"messageId": "m1", "position": 0, "state": "waiting"}
    assert plain.queued is None


# ── the pipeline: spoken and typed words while the chat works ───────────────

WORKING = {"items": [], "working": True, "fence": 2}


def test_speech_while_working_queues_through_the_ordinary_path():
    async def scenario():
        async with Harness(page=WORKING) as h:
            await h.say("also check the tests")
            await h.say("Yeah.")  # noise: the ordinary path's filters apply, nothing is queued
            return h

    h = run(scenario())
    assert h.chat.sent == [(THROWAWAY, "also check the tests")]
    assert h.chat.deliveries == ["queue"]
    assert not [n for n in h.notices() if n.get("code") == "steer"], "no steer notice: Orca's card shows the words"
    finals = [f["text"] for f in h.frames if f.get("event") == "text" and f.get("complete")]
    assert finals == ["also check the tests", "Yeah."]
    # The word is held back, not lost: its row stays Not sent (voice-input fix).
    assert [(f["outcome"], f.get("reason")) for f in h.events("utterance")] == [("sent", None), ("unsent", "One word")]


def test_input_mode_changes_preserve_the_working_turn_and_route_only_the_next_input():
    from voice.pipeline import PipelineEvent

    async def scenario():
        async with Harness(page=WORKING) as h:
            pipe = h.pipeline
            await pipe.handle_message({"event": "dispatch", "mode": "manual"})
            await h.say("words for my draft")
            assert not h.chat.sent

            await pipe.handle_message({"event": "dispatch", "mode": "release"})
            pipe._accumulated_text = "words from the hold"
            pipe._is_accumulating = True
            pipe.detector.segment_count += 1
            await pipe._handle_events([PipelineEvent.RESPOND])  # The user's pause before releasing the orb.
            assert not h.chat.sent
            await pipe.handle_message({"event": "flush", "id": "fixture-hold"})

            await pipe.handle_message({"event": "dispatch", "mode": "auto"})
            await h.say("words from conversation")
            assert h.lane.working
            assert h.chat.deliveries == ["queue", "queue"]
            assert h.chat.sent == [(THROWAWAY, "words from the hold"), (THROWAWAY, "words from conversation")]
            assert [f["text"] for f in h.events("text") if f.get("complete")] == [
                "words for my draft", "words from the hold", "words from conversation"]

    run(scenario())


def test_speech_while_working_steers_when_orca_s_setting_is_off():
    async def scenario():
        async with Harness(page=WORKING) as h:
            h.chat.queue_setting = False
            await h.say("also check the tests")
            return h

    h = run(scenario())
    assert h.chat.deliveries == ["now"]
    assert h.notices()[0]["text"] == "Sent to the running turn: also check the tests"


def test_typed_words_queue_and_the_alternate_steers_at_once():
    async def scenario():
        async with Harness(page=WORKING) as h:
            h.chat.queue_reply = {"messageId": "m1", "position": 0, "state": "waiting"}
            queued = await h.pipeline._handle_text_input("and the docs")
            steered = await h.pipeline._handle_text_input("stop and fix it", steer=True)
            return h, queued, steered

    h, queued, steered = run(scenario())
    assert h.chat.deliveries == ["queue", "now"]
    assert queued == {"ok": True, "userItemId": queued["userItemId"], "queued": {"messageId": "m1", "position": 0, "state": "waiting"}}
    assert steered["ok"] is True and steered["notice"]["code"] == "steer"


# ── POST /api/turn with no voice socket ─────────────────────────────────────

from test_app import ORIGIN, _select, served  # noqa: E402,F401 - the app fixture


def test_a_typed_turn_without_a_voice_socket_queues_and_the_alternate_steers(served):
    client, chat, lane, _ = served
    _select(client)
    chat.pages[0] = {"items": [], "working": True, "fence": 4, "actionablePromptIds": []}
    lane.apply_page(chat.pages[0])
    chat.queue_reply = {"messageId": "m1", "position": 0, "state": "waiting"}
    queued = client.post("/api/turn", json={"text": "and the docs"}, headers=ORIGIN).json()
    steered = client.post("/api/turn", json={"text": "fix it now", "steer": True}, headers=ORIGIN).json()
    assert chat.deliveries == ["queue", "now"]
    assert queued["ok"] is True and queued["queued"] == chat.queue_reply and "notice" not in queued
    assert steered["notice"]["text"] == "Sent to the running turn: fix it now"


# ── Orca's queue on the wire ──────────────────────────────────────────

from fire_engine.app import _sse_frame  # noqa: E402
from fire_engine.lane import ChatLane, QueueChanged  # noqa: E402
from conftest import FakeOrcaChat  # noqa: E402

CARD = {"messageId": "m1", "position": 0, "state": "waiting",
        "body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "and the docs"}]}}


def _queue_page(cards: list, *, working: bool = True) -> dict:
    return {"items": [], "working": working, "fence": 3, "queuedMessages": cards, "queuePause": None,
            "nextQueuedMessageId": cards[0]["messageId"] if cards else None}


def test_the_lane_forwards_orca_s_queue_once_per_change():
    async def scenario():
        chat = FakeOrcaChat([_queue_page([CARD])])
        lane = ChatLane(chat, allowed=None)
        events = lane.subscribe()
        await lane.select(THROWAWAY)
        await lane.close()
        lane.apply_page(_queue_page([CARD]))          # the same queue: nothing new
        lane.apply_page(_queue_page([]))              # the card left (its turn started)
        seen = []
        while not events.empty():
            event = events.get_nowait()
            if isinstance(event, QueueChanged):
                seen.append(event)
        return seen, lane.queue

    seen, queue = run(scenario())
    assert [[c["messageId"] for c in e.queue["queuedMessages"]] for e in seen] == [["m1"], []]
    assert queue == {"queuedMessages": [], "queuePause": None, "nextQueuedMessageId": None}
    frame = _sse_frame(seen[0])
    assert frame == {"event": "chat_queue", "sessionId": THROWAWAY, "queuedMessages": [CARD], "queuePause": None,
                     "nextQueuedMessageId": "m1"}


def test_a_queued_card_is_sent_now_or_deleted_through_orca(served):
    client, chat, lane, _ = served
    chat.pages[0] = _queue_page([CARD])
    _select(client)
    sent = client.post(f"/api/chats/{THROWAWAY}/queue/m1/send", headers=ORIGIN)
    deleted = client.delete(f"/api/chats/{THROWAWAY}/queue/m1", headers=ORIGIN)
    unknown = client.post(f"/api/chats/{THROWAWAY}/queue/nope/send", headers=ORIGIN)
    other = client.post("/api/chats/opencode_00000000_0000_0000_0000_000000000000/queue/m1/send", headers=ORIGIN)
    assert (sent.status_code, deleted.status_code) == (200, 200)
    assert chat.queued_actions == [(THROWAWAY, "send", "m1"), (THROWAWAY, "delete", "m1")]
    # A11: any chat this door may show acts (a pane that isn't selected); one outside the allowlist, never.
    assert unknown.status_code == 404 and other.status_code == 403
    assert client.post(f"/api/chats/{THROWAWAY}/queue/m1/send").status_code == 403  # Fire's origin guard


def test_a_paused_queue_resumes_through_orca(served):
    """Orca's paused header (after a Stop or a failure) offers Resume; it lifts the pause for the selected chat."""
    client, chat, lane, _ = served
    chat.pages[0] = _queue_page([CARD])
    _select(client)
    resumed = client.post(f"/api/chats/{THROWAWAY}/queue/resume", headers=ORIGIN)
    other = client.post("/api/chats/opencode_00000000_0000_0000_0000_000000000000/queue/resume", headers=ORIGIN)
    assert resumed.status_code == 200 and resumed.json() == {"ok": True}
    assert other.status_code == 403  # outside the allowlist (A11: not "not selected")
    assert chat.queued_actions == [(THROWAWAY, "resume", "")]
    assert client.post(f"/api/chats/{THROWAWAY}/queue/resume").status_code == 403  # Fire's origin guard


def test_resume_is_orca_s_own_method_with_no_message():
    rpc = FakeRpc()
    rpc_call = rpc.call

    async def call(method: str, params: dict, *, timeout_s: float = 8.0) -> dict:
        if method == "agentSession.queuedMessagesResume":
            rpc.calls.append((method, params))
            return {"ok": True, "result": {"ok": True, "replayed": False, "fence": 5, "value": {"resumed": True}}}
        return await rpc_call(method, params, timeout_s=timeout_s)

    rpc.call = call  # type: ignore[method-assign]
    chat = OrcaChat(rpc)  # type: ignore[arg-type]
    result = run(chat.queued_message(THROWAWAY, "resume", ""))
    method, params = rpc.calls[-1]
    assert method == "agentSession.queuedMessagesResume"
    assert set(params) == {"envelope"}  # Orca's QueuedMessagesResumeParams: the envelope only (strict)
    assert params["envelope"]["sessionId"] == THROWAWAY
    assert result["value"] == {"resumed": True}


# ── old turns never show frozen "Working for 0s" bars ──────
# The poller reads a 30-item tail. A long turn's own turn item scrolls out of it while the turn runs, so its
# final revision (completed) never reached the page, which kept drawing it as running. Ended turns are read again.

from fire_engine.lane import ItemChanged  # noqa: E402


def _turn(item_id: str, sequence: int, state: str, revision: int, outcome: str | None = None) -> dict:
    body = {"kind": "turn", "state": state, "startedAt": 1795000000000 + sequence}
    if outcome:
        body.update(outcome=outcome, completedAt=1795000009000 + sequence)
    return {"itemId": item_id, "sequence": sequence, "revision": revision, "body": body}


def test_a_turn_that_ended_outside_the_tail_window_is_read_again():
    async def scenario():
        running = _turn("t1", 10, "running", 1)
        chat = FakeOrcaChat([{"items": [], "working": False, "fence": 1}])
        chat.items_at[10] = _turn("t1", 10, "completed", 2, "success")
        lane = ChatLane(chat, allowed=None)
        await lane.select(THROWAWAY)
        await lane.close()
        events = lane.subscribe()
        lane.apply_page({"items": [running], "working": True, "fence": 2, "latestTurn": {"itemId": "t1", "turn": running["body"]}})
        lane.apply_page({"items": [], "working": True, "fence": 3,   # t1 scrolled out; t2 is running now
                         "latestTurn": {"itemId": "t2", "turn": {"state": "running"}}})
        await lane.refresh_stale_turns()
        await lane.refresh_stale_turns()                              # once is enough: nothing read twice
        changed = []
        while not events.empty():
            event = events.get_nowait()
            if isinstance(event, ItemChanged) and event.item.get("itemId") == "t1":
                changed.append(event.item)
        snapshot = {i["itemId"]: i for i in lane.snapshot_items()}
        return changed, snapshot, chat.item_reads

    changed, snapshot, reads = run(scenario())
    assert reads == [10]
    assert [c["turn"]["state"] for c in changed] == ["running", "completed"]
    assert snapshot["t1"]["turn"]["state"] == "completed", "a reload gets the ended turn too"


def test_the_turn_that_is_running_is_not_read_again():
    async def scenario():
        running = _turn("t1", 10, "running", 1)
        chat = FakeOrcaChat([{"items": [], "working": False, "fence": 1}])
        lane = ChatLane(chat, allowed=None)
        await lane.select(THROWAWAY)
        await lane.close()
        lane.apply_page({"items": [running], "working": True, "fence": 2})
        lane.apply_page({"items": [], "working": True, "fence": 3, "latestTurn": {"itemId": "t1", "turn": running["body"]}})
        await lane.refresh_stale_turns()
        return chat.item_reads

    assert run(scenario()) == []


# ── Orca's reorder and edit in place ──────────────────────────────────

CARD2 = {"messageId": "m2", "position": 1, "state": "waiting",
         "body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "then the tests"}],
                  "from": {"kind": "agent"}}}


def test_a_queued_card_moves_through_orca_with_its_anchor(served):
    client, chat, lane, _ = served
    chat.pages[0] = _queue_page([CARD, CARD2])
    _select(client)
    chat.queued_reply = {"messageId": "m2", "status": "moved"}
    moved = client.post(f"/api/chats/{THROWAWAY}/queue/m2/move", json={"beforeMessageId": "m1"}, headers=ORIGIN)
    to_end = client.post(f"/api/chats/{THROWAWAY}/queue/m1/move", json={"beforeMessageId": None}, headers=ORIGIN)
    after = client.post(f"/api/chats/{THROWAWAY}/queue/m1/move", json={"afterMessageId": "m2"}, headers=ORIGIN)
    assert (moved.status_code, moved.json()) == (200, {"ok": True, "messageId": "m2", "status": "moved"})
    assert to_end.status_code == 200 and after.status_code == 200
    assert chat.queued_actions == [(THROWAWAY, "move", "m2"), (THROWAWAY, "move", "m1"), (THROWAWAY, "move", "m1")]
    assert chat.queued_fields == [{"beforeMessageId": "m1"}, {"beforeMessageId": None}, {"afterMessageId": "m2"}]
    for bad in ({}, {"beforeMessageId": "m1", "afterMessageId": "m2"}, {"afterMessageId": None}, {"to": 3}):
        assert client.post(f"/api/chats/{THROWAWAY}/queue/m1/move", json=bad, headers=ORIGIN).status_code == 400
    assert client.post(f"/api/chats/{THROWAWAY}/queue/nope/move", json={"beforeMessageId": None}, headers=ORIGIN).status_code == 404
    other = "opencode_00000000_0000_0000_0000_000000000000"
    assert client.post(f"/api/chats/{other}/queue/m1/move", json={"beforeMessageId": None}, headers=ORIGIN).status_code == 403
    assert client.post(f"/api/chats/{THROWAWAY}/queue/m1/move", json={"beforeMessageId": None}).status_code == 403


def test_an_edit_holds_orca_s_lease_on_the_body_it_began_from_and_saves_against_it(served):
    from fire_engine.orca_chat import payload_fingerprint
    from fire_engine.queue_routes import body_fingerprint

    client, chat, lane, _ = served
    chat.pages[0] = _queue_page([CARD, CARD2])
    _select(client)
    held = client.post(f"/api/chats/{THROWAWAY}/queue/m2/edit", json={"action": "acquire", "editId": "e1"}, headers=ORIGIN)
    renewed = client.post(f"/api/chats/{THROWAWAY}/queue/m2/edit", json={"action": "renew", "editId": "e1"}, headers=ORIGIN)
    assert held.status_code == 200 and held.json()["status"] == "held" and held.json()["ok"] is True
    assert renewed.status_code == 200
    # Orca's agentSessionSendBodyFingerprint: the body without its sender, hashed as a send's.
    expected = payload_fingerprint("agentSession.send", THROWAWAY, {"body": {k: v for k, v in CARD2["body"].items() if k != "from"}})
    assert body_fingerprint(THROWAWAY, CARD2["body"]) == expected
    # Nor its routing: a 1.4.291 card carries such fields (itemOwner is new there), and the lease saw "changed".
    routed = {**CARD2["body"], "typedBy": {"kind": "user"}, "origin": "desktop", "itemOwner": {"kind": "bot"}, "triggeredBy": "x"}
    assert body_fingerprint(THROWAWAY, routed) == expected
    # Any other kind of body is hashed whole, its sender too, as Orca does.
    command = {"kind": "command", "name": "compact", "from": {"kind": "agent"}}
    assert body_fingerprint(THROWAWAY, command) == payload_fingerprint("agentSession.send", THROWAWAY, {"body": command})
    assert chat.queued_fields[:2] == [{"editId": "e1", "action": "acquire", "expectedBodyFingerprint": expected},
                                      {"editId": "e1", "action": "renew"}]
    chat.queued_reply = {"status": "updated", "messageId": "m2", "fingerprint": "a" * 64}
    saved = client.put(f"/api/chats/{THROWAWAY}/queue/m2", json={"text": "then the docs", "expectedBodyFingerprint": expected},
                       headers=ORIGIN)
    assert (saved.status_code, saved.json()) == (200, {"ok": True, "status": "updated", "messageId": "m2", "fingerprint": "a" * 64})
    assert chat.queued_actions[-1] == (THROWAWAY, "update", "m2")
    assert chat.queued_fields[-1] == {"expectedBodyFingerprint": expected, "text": "then the docs"}
    for bad in ({"text": "x"}, {"text": 3, "expectedBodyFingerprint": expected}, {"text": "x", "expectedBodyFingerprint": "short"}):
        assert client.put(f"/api/chats/{THROWAWAY}/queue/m2", json=bad, headers=ORIGIN).status_code == 400
    for bad in ({"action": "steal", "editId": "e1"}, {"action": "renew"}, {"action": "renew", "editId": " e1"}):
        assert client.post(f"/api/chats/{THROWAWAY}/queue/m2/edit", json=bad, headers=ORIGIN).status_code == 400
    assert client.put(f"/api/chats/{THROWAWAY}/queue/m2", json={"text": "x", "expectedBodyFingerprint": expected}).status_code == 403


def test_move_update_and_the_edit_hold_are_orca_s_own_calls():
    rpc = FakeRpc()
    rpc_call = rpc.call

    async def call(method: str, params: dict, *, timeout_s: float = 8.0) -> dict:
        if method in ("agentSession.queuedMessageMove", "agentSession.queuedMessageUpdate"):
            rpc.calls.append((method, params))
            return {"ok": True, "result": {"ok": True, "replayed": False, "fence": 5, "value": {"status": "moved"}}}
        if method == "agentSession.queuedMessageEditHold":
            rpc.calls.append((method, params))
            return {"ok": True, "result": {"status": "held", "fingerprint": "b" * 64, "leaseDurationMs": 60000, "remainingMs": 60000}}
        return await rpc_call(method, params, timeout_s=timeout_s)

    rpc.call = call  # type: ignore[method-assign]
    chat = OrcaChat(rpc)  # type: ignore[arg-type]
    run(chat.queued_message(THROWAWAY, "move", "m1", {"afterMessageId": "m2"}))
    method, params = rpc.calls[-1]
    assert method == "agentSession.queuedMessageMove" and set(params) == {"envelope", "messageId", "afterMessageId"}
    run(chat.queued_message(THROWAWAY, "update", "m1", {"expectedBodyFingerprint": "c" * 64, "text": "x"}))
    method, params = rpc.calls[-1]
    assert method == "agentSession.queuedMessageUpdate" and set(params) == {"envelope", "messageId", "expectedBodyFingerprint", "text"}
    held = run(chat.queued_message(THROWAWAY, "edit-hold", "m1", {"editId": "e1", "action": "renew"}))
    method, params = rpc.calls[-1]
    assert method == "agentSession.queuedMessageEditHold"
    assert params == {"sessionId": THROWAWAY, "messageId": "m1", "editId": "e1", "action": "renew"}  # no envelope (strict)
    assert held["status"] == "held"
