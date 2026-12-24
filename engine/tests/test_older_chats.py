"""What the engine holds of an app's chats, and how the user comes to the older ones (``homes/supervisor.py``,
``orca_saved.py``): the bridges' own side is ``test_chat_list.py``."""
from __future__ import annotations

import asyncio

import pytest

from fire_engine.chat_lifecycle import VAULT_CACHE_S, ChatLifecycle
from fire_engine.homes.supervisor import HomeLink
from fire_engine.orca_rpc import OrcaUnavailable
from saint_elmo_kit.chat_list import FIND, OLDER, page


def run(work):
    return asyncio.run(asyncio.wait_for(work, 20))


class Bridge:
    """A bridge with chats of its own (begun in Fire), and an app's list it reads further when it is asked to."""

    def __init__(self, own, older=0):
        self.sessions = {f"ahp-session:/{n}": self.row(n) for n in range(own)}
        self.older, self.asked = older, []

    @staticmethod
    def row(n):
        return {"resource": f"ahp-session:/{n}", "title": f"Chat {n}", "modifiedAt": f"{9_999_999 - n:07d}"}

    async def request(self, _method, params):
        self.asked.append(params)
        meta = params.get("_meta") or {}
        if OLDER in meta:
            found = [self.row(n) for n in range(len(self.sessions), len(self.sessions) + min(50, self.older))]
            self.older -= len(found)
            self.sessions.update({row["resource"]: row for row in found})
            return {"items": found, **({"nextCursor": "older"} if self.older else {})}
        if FIND in meta:
            return {"items": [self.row(70_000)], "_meta": {FIND: True}}
        return page(self.sessions, params.get("limit"), params.get("cursor"))


def link(bridge):
    made = HomeLink.__new__(HomeLink)
    HomeLink.__init__(made, "claude-code", {"url": "ws://127.0.0.1:1", "token": "t"})
    made.client = bridge
    return made


async def opened(bridge):
    made = link(bridge)
    bridge.listeners = []
    async def connect():
        pass
    bridge.connect = connect
    await made.open()
    if made._rest is not None:
        await made._rest
    return made


def newest(made):
    return sorted(made.sessions, key=lambda key: made.sessions[key]["modifiedAt"], reverse=True)[:made.room]


def test_scrolling_reaches_every_chat_however_many_were_begun_in_fire():
    async def go():
        made = await opened(Bridge(own=5000))
        assert len(newest(made)) == 200 and len(made.sessions) < 5000, "connecting doesn't read them all"
        for _ in range(200):
            if not await made.look_further():
                break
        assert newest(made) == [f"ahp-session:/{n}" for n in range(5000)]
    run(go())


def test_scrolling_goes_on_in_the_apps_own_list():
    async def go():
        made = await opened(Bridge(own=200, older=120))
        assert [await made.look_further() for _ in range(3)][-1] is False
        assert len(newest(made)) == 320
        assert await made.find("chat") == ["ahp-session:/70000"] and "ahp-session:/70000" in made.sought
    run(go())


def test_orcas_saved_chats_are_all_there_after_one_question():
    """0.2.102's question, and one answer: a workspace whose chats are all old has them as the busy one has."""
    async def go():
        entries = [{"structuredSession": {"sessionId": f"s{n}", "workspaceId": "busy" if n < 900 else "quiet"},
                    "title": f"Chat {n}", "modifiedAt": 9_999_999 - n} for n in range(1000)] + [{"title": "a terminal's"}]
        asked = []

        class Rpc:
            async def call(self, method, params=None, **_):
                asked.append((method, params))
                if not entries:
                    raise OrcaUnavailable("Orca is away")
                return {"ok": True, "result": {"sessions": list(entries)}}

        clock = [100.0]
        life, rpc = ChatLifecycle(now=lambda: clock[0]), Rpc()
        closed = await life.closed_by_workspace(rpc, {"s1", "s950"}, None)
        assert {name: len(chats) for name, chats in closed.items()} == {"busy": 899, "quiet": 99}
        assert (await life.saved_chat(rpc, "s999"))["title"] == "Chat 999"
        assert asked == [("aiVault.listSessions", {"unlimited": True})]
        version, clock[0] = life.saved.version, 100.0 + VAULT_CACHE_S + 1
        await life.closed_by_workspace(rpc, set(), None)
        assert life.saved.version == version and len(asked) == 2, "the same list is no news"
        del entries[5]
        life.forget_vault()
        assert "s5" not in {chat["sessionId"] for chat in (await life.closed_by_workspace(rpc, set(), None))["busy"]}
        entries.clear()
        life.forget_vault()
        with pytest.raises(OrcaUnavailable):
            await life.closed_by_workspace(rpc, set(), None)
        assert len(life.saved.rows) == 999, "what was read stays"
    run(go())
