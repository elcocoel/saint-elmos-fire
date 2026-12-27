"""ChatLane on recorded Orca history (fixtures recorded against the OpenCode throwaway)."""

from __future__ import annotations

import pytest

from conftest import THROWAWAY, FakeOrcaChat, load_fixture, run
from fire_engine.lane import (
    ApprovalCleared,
    ApprovalPending,
    AssistantItemDone,
    AssistantText,
    ChatLane,
    ChatNotAllowed,
    ChatSelected,
    ChatState,
    ItemChanged,
    TurnEnded,
    TurnStarted,
)


def _drain(queue) -> list:
    out = []
    while not queue.empty():
        out.append(queue.get_nowait())
    return out


async def _replay(name: str, *, submit_origin: str | None = None):
    """Select on the recording's baseline page, then apply every later page in order."""
    record = load_fixture(name)
    pages = [p["page"] for p in record["pages"]]
    chat = FakeOrcaChat(pages[:1])
    lane = ChatLane(chat, allowed={THROWAWAY})
    queue = lane.subscribe()
    await lane.select(THROWAWAY)
    await lane.close()  # tests drive the pages themselves
    baseline = _drain(queue)
    first_user = None
    if submit_origin is not None:
        base_ids = {i["itemId"] for i in pages[0]["items"]}
        first_user = next(
            i["itemId"] for p in pages[1:] for i in p["items"]
            if i["itemId"] not in base_ids and (i["body"] or {}).get("role") == "user"
        )
        chat.next_user_item_id = first_user
        receipt = await lane.submit(record["prompt"], origin=submit_origin)
        assert receipt.ok
    events = []
    states = []
    for t, page in enumerate(pages[1:], start=1):
        lane.apply_page(page, now=float(t))
        states.append(lane.current_turn_item_id())
        events.extend(_drain(queue))
    return lane, baseline, events, states, first_user


def test_baseline_is_shown_never_spoken():
    lane, baseline, events, _, _ = run(_replay("pages-plain.json"))
    selected = [e for e in baseline if isinstance(e, ChatSelected)]
    assert len(selected) == 1 and len(selected[0].items) == 16  # the history, shown
    assert not [e for e in baseline if isinstance(e, (TurnStarted, AssistantText))]
    started = [e for e in events if isinstance(e, TurnStarted)]
    assert len(started) == 1  # only the turn that began after selection


def test_plain_turn_lifecycle_and_text():
    lane, _, events, states, _ = run(_replay("pages-plain.json"))
    kinds = [type(e).__name__ for e in events if isinstance(e, (TurnStarted, AssistantText, AssistantItemDone, TurnEnded))]
    assert kinds[0] == "TurnStarted" and kinds[-1] == "TurnEnded"
    assert "AssistantText" in kinds and "AssistantItemDone" in kinds
    assert kinds.index("AssistantItemDone") < kinds.index("TurnEnded")
    deltas = "".join(e.delta for e in events if isinstance(e, AssistantText))
    done = [e for e in events if isinstance(e, AssistantItemDone)][-1]
    assert deltas == done.text and "mutex" in deltas.lower()
    ended = [e for e in events if isinstance(e, TurnEnded)][0]
    assert (ended.state, ended.outcome) == ("completed", "success")
    started = [e for e in events if isinstance(e, TurnStarted)][0]
    assert started.turn_item_id in states  # current_turn_item_id names the open turn
    assert states[-1] is None  # idle after the turn ended
    assert any(isinstance(e, ChatState) and e.working for e in events)


def test_approval_pending_then_cleared():
    lane, _, events, _, _ = run(_replay("pages-approval.json"))
    pending = [e for e in events if isinstance(e, ApprovalPending)]
    cleared = [e for e in events if isinstance(e, ApprovalCleared)]
    assert len(pending) == 1 and len(cleared) == 1
    view = pending[0].view
    assert [o["id"] for o in view.options] == ["once", "always", "reject"]
    assert view.turn_item_id is not None
    assert cleared[0].item_id == view.item_id and cleared[0].selected_option_id == "once"
    assert lane.pending_approval() is None
    ended = [e for e in events if isinstance(e, TurnEnded)]
    assert [(e.state, e.outcome) for e in ended] == [("completed", "success")]
    # Approval items are never assistant speech.
    assert not [e for e in events if isinstance(e, AssistantText) and "request_permission" in e.item_id]


@pytest.mark.parametrize("live", [False, True])
def test_of_two_approvals_the_oldest_is_on_the_card_and_the_other_follows(live):
    def page(*waiting):
        return {"items": [{"itemId": i, "sequence": n, "revision": 0, "body": {
            "kind": "approval", "title": f"Run {i}?", "options": [{"id": "accept", "label": "Accept"}],
            "resolution": {"state": "pending" if i in waiting else "resolved"}}} for n, i in enumerate(("first", "second"))],
            "working": True, "actionablePromptIds": list(waiting), "liveRequests": live}

    def cards(events):
        return [e.view.item_id for e in events if isinstance(e, ApprovalPending)]

    async def go():
        lane = ChatLane(FakeOrcaChat([page()]), allowed={THROWAWAY})
        queue = lane.subscribe()
        await lane.select(THROWAWAY)
        await lane.close()
        _drain(queue)
        lane.apply_page(page("first"), now=1.0)
        lane.apply_page(page("first", "second"), now=2.0)
        assert cards(_drain(queue)) == ["first"], "a card never changes under the pointer"
        assert lane.pending_approval().item_id == "first", "what a spoken yes answers"
        lane.apply_page(page("second"), now=3.0)
        events = _drain(queue)
        assert cards(events) == ["second"]
        kinds = [type(e) for e in events]
        assert kinds.index(ChatState) < kinds.index(ApprovalPending), "the page takes the answered card away first"
        lane.apply_page(page(), now=4.0)
        assert not cards(_drain(queue)) and lane.pending_approval() is None

        lane = ChatLane(FakeOrcaChat([page("first", "second")]), allowed={THROWAWAY})
        queue = lane.subscribe()
        await lane.select(THROWAWAY)
        await lane.close()
        assert cards(_drain(queue)) == ["first"], "also when the chat is opened with both waiting"

    run(go())


def test_cancelled_turn_ends_interrupted():
    _, _, events, _, _ = run(_replay("pages-cancel.json"))
    ended = [e for e in events if isinstance(e, TurnEnded)]
    assert [(e.state, e.outcome) for e in ended] == [("interrupted", "cancellation")]


@pytest.mark.parametrize("origin", ["voice", "typed"])
def test_user_items_this_lane_sent_carry_origin(origin):
    lane, _, events, _, user_id = run(_replay("pages-approval.json", submit_origin=origin))
    views = [e.item for e in events if isinstance(e, ItemChanged) and e.item["itemId"] == user_id]
    assert views and all(v.get("origin") == origin for v in views)
    snapshot = {v["itemId"]: v for v in lane.snapshot_items()}
    assert snapshot[user_id]["origin"] == origin
    others = [v for v in snapshot.values() if v.get("role") == "user" and v["itemId"] != user_id]
    assert others and not any("origin" in v for v in others)  # baseline / Orca-typed: no origin


def test_origin_by_appearance_order_when_orca_renames_the_item():
    async def scenario():
        record = load_fixture("pages-approval.json")
        pages = [p["page"] for p in record["pages"]]
        chat = FakeOrcaChat(pages[:1])
        chat.next_user_item_id = "orca:some-other-id"
        lane = ChatLane(chat, allowed=None)
        await lane.select(THROWAWAY)
        await lane.close()
        await lane.submit("hello there", origin="voice")
        lane.apply_page(pages[1], now=1.0)
        users = [v for v in lane.snapshot_items() if v.get("role") == "user" and v.get("origin")]
        return users

    users = run(scenario())
    assert len(users) == 1 and users[0]["origin"] == "voice"


def test_allowlist_refuses_other_chats():
    async def scenario():
        lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
        with pytest.raises(ChatNotAllowed):
            await lane.select("claude_00000000_0000_0000_0000_000000000000")
        assert lane.selected is None

    run(scenario())


def test_cancel_only_when_working():
    async def scenario():
        chat = FakeOrcaChat([{"items": [], "working": False, "fence": 1}])
        lane = ChatLane(chat, allowed=None)
        await lane.select(THROWAWAY)
        await lane.close()
        idle = await lane.cancel()
        chat.pages[0]["working"] = True
        busy = await lane.cancel()
        return idle, busy, chat.cancels

    idle, busy, cancels = run(scenario())
    assert idle == {"cancelled": False, "reason": "idle"}
    assert busy == {"cancelled": True} and cancels == [THROWAWAY]


def test_letting_go_right_after_selecting_never_starves_the_engine():
    """A chat selected and let go at once (the keyboard put back into a composer as its chat is hidden): the poller,
    with no chat, used to wait on a wake already set, which returns without yielding, so it spun and the engine served
    nothing again. The other tasks keep running now."""
    import asyncio
    import threading

    ticks: list[int] = []

    async def scenario():
        lane = ChatLane(FakeOrcaChat([{"items": [], "working": False, "fence": 1}]), allowed=None)
        await lane.select(THROWAWAY)
        await lane.deselect()
        for n in range(10):
            await asyncio.sleep(0.02)
            ticks.append(n)
        await lane.close()

    done = threading.Thread(target=lambda: asyncio.run(scenario()), daemon=True)
    done.start()
    done.join(timeout=5)
    assert not done.is_alive() and ticks == list(range(10)), f"the event loop was starved after {ticks}"
