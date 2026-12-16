"""A subagent's items never open a turn of their own.

On a Claude chat an Explore subagent can write a hundred thread-scoped items (``turnScope.kind == "thread"``,
``agentId`` set, ``producerKind: "agent"``). ``_turn_of`` took each burst for a runtime without turn items and opened
a "synthetic" turn every ~2 s (85 in the live log). Each phantom ``TurnStarted`` opened a new playback generation
while the real reply's phrases still went out in the old one, so the page dropped them: replies went missing.

Orca: the producer linkage sits on the item; its absence "positively identifies the session root"
(stablyai/orca @ ccd4592, ``agent-session-journal-types.ts`` AgentJournalProducerLinkage). A synthetic turn is only
for a runtime that really has no turn items.
"""

from __future__ import annotations

import copy

from conftest import THROWAWAY, FakeOrcaChat, load_fixture, run
from fire_engine.lane import AssistantText, ChatLane, TurnEnded, TurnStarted

PAGES = [p["page"] for p in load_fixture("pages-plain.json")["pages"]]
REAL_TURN = PAGES[7]["latestTurn"]["itemId"]


def subagent_item(n: int, text: str, *, seq: int) -> dict:
    return {
        "itemId": f"explore-{n}", "revision": 1, "sequence": seq,
        "turnScope": {"kind": "thread"}, "agentId": "explore-1", "parentAgentId": None, "producerKind": "agent",
        "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": text}]},
    }


def with_subagent(pages: list[dict]) -> list[dict]:
    """The recorded turn, with a subagent writing a new item on every page while the reply is written."""
    out = []
    for k, page in enumerate(pages):
        page = copy.deepcopy(page)
        if k >= 2:
            page["items"] = page["items"] + [subagent_item(k, f"Searching the tree, step {k}.", seq=900 + k)]
        out.append(page)
    return out


async def replay(pages: list[dict]) -> list:
    lane = ChatLane(FakeOrcaChat([pages[1]]), allowed={THROWAWAY})
    await lane.select(THROWAWAY)
    await lane.close()
    queue = lane.subscribe()
    for t in range(2, len(pages)):
        lane.apply_page(pages[t], now=float(t) * 3)  # ~3 s apart: past the synthetic quiet window
    events = []
    while not queue.empty():
        events.append(queue.get_nowait())
    return events


def test_a_subagents_items_open_no_turn():
    events = run(replay(with_subagent(PAGES)))
    started = [e.turn_item_id for e in events if isinstance(e, TurnStarted)]
    assert started == [REAL_TURN], f"phantom turns opened: {started}"
    spoken = "".join(e.delta for e in events if isinstance(e, AssistantText))
    assert "Searching the tree" not in spoken  # the subagent's words are not the reply
    assert [e.turn_item_id for e in events if isinstance(e, TurnEnded)] == [REAL_TURN]


def test_a_subagent_item_with_only_its_kind_opens_no_turn_either():
    pages = with_subagent(PAGES)
    for page in pages:
        for item in page["items"]:
            if item["itemId"].startswith("explore-"):
                item.pop("agentId")
                item.pop("parentAgentId")
    events = run(replay(pages))
    assert [e.turn_item_id for e in events if isinstance(e, TurnStarted)] == [REAL_TURN]


def test_a_runtime_without_turn_items_still_gets_its_synthetic_turn():
    # No turn items, no latestTurn, no producer linkage: the root agent's own messages, as before.
    pages = [{"items": [], "working": False, "fence": 1}]
    for k in range(1, 4):
        pages.append({"items": [{"itemId": "a1", "revision": k, "sequence": 5, "turnScope": {"kind": "thread"},
                                 "body": {"kind": "message", "role": "assistant",
                                          "blocks": [{"type": "text", "text": "Hello there."[: 4 * k]}]}}],
                      "working": k < 3, "fence": 1 + k})

    async def go():
        lane = ChatLane(FakeOrcaChat([pages[0]]), allowed={THROWAWAY})
        await lane.select(THROWAWAY)
        await lane.close()
        queue = lane.subscribe()
        for t in range(1, len(pages)):
            lane.apply_page(pages[t], now=float(t))
        events = []
        while not queue.empty():
            events.append(queue.get_nowait())
        return events

    started = [e.turn_item_id for e in run(go()) if isinstance(e, TurnStarted)]
    assert started == ["synthetic:1"]
