"""The mic lease across doors ("The mic lease").

Inside one door, Fire's lifted ``useTabAudioFocus`` elects the most recently activated
visible tab over a BroadcastChannel. That channel only reaches pages on the same origin,
so two doors on two ports can't see each other: the engine holds the lease between them.

- **The lease** is ``{door, tab, epoch}``: the door's name, the claiming page's tab id, and a
  number that grows on every change.
- **Claim.** A page posts a claim (``POST /api/lease``) when its window becomes the focused,
  visible one. The latest claim wins.
- **Release.** Every page keeps a lease stream open (``GET /api/lease?tab=…``). When the
  holder's last stream drops (its tab closed), the lease passes back to the most recent
  earlier claimant whose stream is still open, else to nobody.
- **Nobody holds it** before the first claim, and after the last claimant is gone. Then every
  door may use the mic and speak, as before the lease existed: a lone Fire page (or one built
  before the lease) behaves exactly as it always did.
- **Enforcement** (fire_engine/app.py): while another door holds the lease, a door's voice socket
  ignores mic frames and holds back speech.
- **A message being spoken keeps the mic**. A claim from another door while a door is in the middle of a
  message (its pipeline is ``hearing``) is recorded, the latest claim still wins, but the speaking door keeps the mic,
  its page the answer ``yours``, until that message ends: sent, held or discarded, or its socket gone. Then the claim
  takes effect. Clicking onto another door mid-sentence never cuts the message off; the words finish in the chat they
  began in, as a click on another pane does inside a door.
- **The HUD keeps it while it is open**. Its page claims with ``keep``: it holds the lease from that claim
  until its own stream drops (the HUD closed). Claims from other pages meanwhile, of any door, are recorded and the
  latest of them takes effect when the HUD closes. The HUD floats over other windows and is never the focused one,
  so a click on another Fire window (another door's, say) used to take the lease the moment the user's message was
  sent, and the reply was held back, unheard.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True)
class Holder:
    door: str
    tab: str


class MicLease:
    """One per engine, shared by every door."""

    def __init__(self) -> None:
        self.holder: Holder | None = None
        self.epoch = 0
        self._claims: list[Holder] = []  # every claimant, oldest first; the last one with an open stream holds it
        self._streams: dict[Holder, int] = {}  # open lease streams per (door, tab)
        self._subscribers: dict[asyncio.Queue, Holder] = {}
        self._hearing: dict[str, Callable[[], bool]] = {}  # per door: is its voice in the middle of a message?
        # The door (and its holding tab, None for any) that keeps the mic until its message ends, while a claim waits.
        self._speaking: tuple[str, str | None] | None = None
        self._kept: Holder | None = None  # the page (the HUD) that keeps the lease while its stream is open

    # ── who may use the mic ─────────────────────────────────────────────────

    def allows(self, door: str) -> bool:
        """May this door's voice socket take mic frames and speak? Yes unless another door holds the lease, or another
        door is finishing the message it was speaking when the lease was claimed."""
        if self._speaking is not None:
            return door == self._speaking[0]
        return self.holder is None or self.holder.door == door

    def frame(self, door: str, tab: str) -> dict:
        """The lease as one page sees it: ``yours`` is that page's answer."""
        holder = self.holder
        if self._speaking is not None:
            speaking, speaking_tab = self._speaking
            yours = door == speaking and speaking_tab in (None, tab)
        else:
            yours = holder is None or holder == Holder(door, tab)
        return {
            "event": "lease",
            "door": holder.door if holder else None,
            "tab": holder.tab if holder else None,
            "epoch": self.epoch,
            "yours": yours,
        }

    # ── a message being spoken ──────────────────────────────────────────────

    def hears(self, door: str, hearing: Callable[[], bool]) -> None:
        """A door's voice says here whether it is in the middle of a message (``MiniVoicePipeline.hearing``)."""
        self._hearing[door] = hearing

    def _mid_message(self, door: str) -> bool:
        hearing = self._hearing.get(door)
        return bool(hearing is not None and hearing())

    def settle(self) -> None:
        """After each frame a door's voice took, and as its socket closes: once the message that kept the mic has
        ended, the claim that waited for it takes effect, and every page is told."""
        if self._speaking is None or self._mid_message(self._speaking[0]):
            return
        self._speaking = None
        self._publish()

    # ── claims and streams ──────────────────────────────────────────────────

    def claim(self, door: str, tab: str, *, keep: bool = False) -> dict:
        """The latest claim wins. A claim from the holder itself changes nothing. ``keep``: the page keeps the lease
        while its stream is open; other claims wait for that stream to drop."""
        claimant = Holder(door, tab)
        if keep and claimant in self._streams:
            self._kept = claimant
        elif self._kept is not None and self._kept != claimant and self._kept in self._streams:
            self._claims = [c for c in self._claims if c != claimant] + [claimant]
            return self.frame(door, tab)
        if self.holder != claimant:
            if self._speaking is None:
                # Another door that may use the mic is in the middle of a message: it keeps the mic until it ends.
                speaking = next((d for d in self._hearing if d != door and self.allows(d) and self._mid_message(d)), None)
                if speaking is not None:
                    holder = self.holder
                    self._speaking = (speaking, holder.tab if holder is not None and holder.door == speaking else None)
            self._claims = [c for c in self._claims if c != claimant] + [claimant]
            self._set(claimant)
        return self.frame(door, tab)

    def open_stream(self, door: str, tab: str) -> asyncio.Queue:
        holder = Holder(door, tab)
        self._streams[holder] = self._streams.get(holder, 0) + 1
        queue: asyncio.Queue = asyncio.Queue()
        self._subscribers[queue] = holder
        return queue

    def close_stream(self, queue: asyncio.Queue) -> None:
        holder = self._subscribers.pop(queue, None)
        if holder is None:
            return
        left = self._streams.get(holder, 0) - 1
        if left > 0:
            self._streams[holder] = left
            return
        self._streams.pop(holder, None)
        self._claims = [c for c in self._claims if c != holder]
        if self._kept == holder:
            self._kept = None
        if self.holder == holder:
            successor = next((c for c in reversed(self._claims) if c in self._streams), None)
            self._set(successor)

    def _set(self, holder: Holder | None) -> None:
        self.holder = holder
        self._publish()

    def _publish(self) -> None:
        self.epoch += 1
        for queue, page in list(self._subscribers.items()):
            queue.put_nowait(self.frame(page.door, page.tab))


__all__ = ["Holder", "MicLease"]
