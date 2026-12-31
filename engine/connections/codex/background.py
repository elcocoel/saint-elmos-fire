"""Codex's native background terminal inventory."""
from __future__ import annotations

import asyncio
import logging

from base import now_iso

ACTIVE_REPAIR_S = 5.0  # the native list is the only signal for a detached command whose turn already ended


class Background:
    def __init__(self, bridge):
        self.bridge = bridge
        self.known = {}
        self.dirty = set()
        self.changed = asyncio.Event()
        bridge.host.spawn(self.follow())

    def invalidate(self, thread):
        if thread:
            self.dirty.add(thread)
            self.changed.set()

    async def follow(self):
        while True:
            native = self.bridge.app.native
            try:
                await asyncio.wait_for(self.changed.wait(), timeout=ACTIVE_REPAIR_S if self.known else None)
            except TimeoutError:
                self.dirty.update(native[cid] for cid in self.known if cid in native)
            pending, self.dirty = self.dirty, set()
            self.changed.clear()
            attached = {cid for cid, thread in native.items() if thread in pending}
            for live in list(self.bridge.live.values()):
                if live.chat.id in attached and not live.chat.read_only:
                    try:
                        await self.refresh(live)
                    except (KeyError, OSError, RuntimeError, TimeoutError):
                        # Closing or disposing a thread can overtake this read.
                        logging.debug("Background inventory temporarily unavailable", exc_info=True)
            self.known = {cid: rows for cid, rows in self.known.items() if "ahp-chat:/" + cid in self.bridge.live and rows}

    async def refresh(self, live):
        bridge = self.bridge
        cid = live.chat.id
        current, cursor = {}, None
        while True:
            try:
                response = await bridge.app.rpc.call("thread/backgroundTerminals/list", {
                    "threadId": bridge.app.native[cid], "limit": 100, "cursor": cursor,
                })
            except RuntimeError as exc:
                if "thread not found" not in str(exc):
                    raise
                current = {}  # let go (bridge.py, borrowed) and closed by Codex, which ends its terminals with it
                break
            current.update((term["processId"], term) for term in response["data"])
            cursor = response.get("nextCursor")
            if not cursor:
                break
        if live.channel not in bridge.live:
            return
        old = self.known.get(cid, {})
        for pid in current.keys() - old.keys():
            term = current[pid]
            work = {"id": "shell-" + pid, "kind": "shell", "label": term["command"][:100],
                    "command": term["command"], "startedAt": now_iso(),
                    "_meta": {"processId": pid, "itemId": term["itemId"]}}
            bridge.host.emit(live.channel, {"type": "chat/backgroundWorkSet", "work": work})
        for pid in old.keys() - current.keys():
            bridge.host.emit(live.channel, {"type": "chat/backgroundWorkRemoved", "id": "shell-" + pid})
        if current:
            self.known[cid] = current
        else:
            self.known.pop(cid, None)
        if old.keys() != current.keys():
            bridge._status(live)
