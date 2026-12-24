"""Whether an older release's bridge still has something of the user's to finish, asked before it is swapped.

Its list alone can't say. A turn's date there is its sender's, not the bridge's; an ACP app's turn shows in the list only
with the first word of its answer; and a message waiting in a chat's queue is not in the list at all. So the chats
themselves are asked, on a connection of their own that changes nothing in the bridge and opens no chat in its app.

A turn or a waiting message keeps the bridge, whatever its date. The one turn that doesn't is one the bridge never ran:
Codex's bridge reads the app's own chats from their files, and a file that stops halfway (its program was closed) leaves
a turn there for ever. Such a turn carries the file's own name for it and a date from before the bridge started."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from pathlib import Path

from fire_engine.homes.client import ROOT, HomeClient, HomeRpcError

logger = logging.getLogger(__name__)

#: As long as a bridge gets to answer for all its chats. Longer is no answer.
ANSWER_S = 15.0
#: Asked together; the first chat at work ends the asking.
TOGETHER = 32
#: A turn Codex's bridge read from a chat's file: Codex's own id for it, or the bridge's name for one without. A turn the
#: bridge runs is called ``me-…`` (Fire sent it) or ``t-…`` (it came from the queue).
FROM_THE_FILE = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|stored-\d+|history")


def reads_files(bridge: Path) -> bool:
    """Whether this app's bridge has chats of the app's own from their files, turns that stopped halfway included: its
    connection says it (``halfwayInFiles`` in features.json)."""
    try:
        return bool(json.loads(bridge.with_name("features.json").read_text(encoding="utf-8")).get("halfwayInFiles"))
    except (OSError, ValueError):
        return False


def keeps(state: dict, *, from_files: bool, began: int, listed_busy: bool, ms) -> bool:
    """Whether this chat, as the bridge has it, keeps the bridge."""
    if state.get("queuedMessages") or state.get("steeringMessage"):
        return True
    turn = state.get("activeTurn")
    if not turn:
        return listed_busy  # at work without a turn: something it started still runs
    started = ms(turn.get("startedAt"))
    return not (from_files and FROM_THE_FILE.fullmatch(str(turn.get("id"))) and started is not None and started < began)


def only_a_file(session: str, summary: dict) -> bool:
    """A chat of the Codex app's own that this bridge has neither read nor written in: its word is still the "idle" it was
    listed with (a chat with a turn in it is "done"). Asking after one makes the bridge read its whole file, and there can
    be thousands. Fire's own chats have an id of their own."""
    meta = summary.get("_meta") or {}
    return meta.get("saint-elmo/status") == "idle" \
        and (meta.get("saint-elmo/agentRef") or {}).get("id") == session.split(":/", 1)[-1]


async def at_work(live: dict, sessions: dict[str, dict], busy: set[str], *, from_files: bool, began: int, ms,
                  only_busy: bool = False) -> bool | None:
    """Whether any of these chats keeps the bridge; None when it can't be known. ``busy``: those its list has at work."""
    asked = [s for s in sessions if s in busy or not only_busy and not (from_files and only_a_file(s, sessions[s]))]
    asked.sort(key=lambda s: (s in busy, ms(sessions[s].get("modifiedAt")) or 0), reverse=True)
    if not asked:
        return False
    client = HomeClient(live["url"], live["token"])

    async def state_of(session: str) -> dict | None:
        channel = session.replace("ahp-session:/", "ahp-chat:/", 1)
        if "olderHistory" in ((client.profile or {}).get("capabilities") or ()):
            result = await client.request("subscribe", {"channel": channel, "view": {"turns": 0}})
            return ((result or {}).get("snapshot") or {}).get("state")
        # A subscribe opens the chat in an ACP app. A reconnect that has seen nothing gets the chat as it is.
        result = await client.request("reconnect", {"channel": ROOT, "clientId": client.client_id,
                                                    "lastSeenServerSeq": -1, "subscriptions": [channel]})
        return next((s.get("state") for s in (result or {}).get("snapshots") or [] if s.get("resource") == channel), None)

    try:
        async with asyncio.timeout(ANSWER_S):
            await client.connect(subscriptions=())
            unknown = False
            for at in range(0, len(asked), TOGETHER):
                some = asked[at:at + TOGETHER]
                states = await asyncio.gather(*(state_of(s) for s in some), return_exceptions=True)
                for session, state in zip(some, states):
                    if isinstance(state, BaseException) and not isinstance(state, HomeRpcError):
                        raise state
                    if not isinstance(state, dict):
                        unknown = True
                    elif keeps(state, from_files=from_files, began=began, listed_busy=session in busy, ms=ms):
                        return True
            return None if unknown else False
    except Exception as exc:  # noqa: BLE001 - no answer is no proof that it is idle
        logger.info("homes: an older bridge didn't say what its chats are doing: %s", exc or type(exc).__name__)
        return None
    finally:
        await client.close()
