"""Notifications on a paired iPhone or iPad with Fire closed there: what is worth one, and when.

Nothing here runs, and nothing is kept, until the person turns notifications on in Fire on the phone. The phone then
gives its Apple address to this computer, with every session it opens (``NOTIFY_HEADER``, fire_engine/phone_door.py); a
session without one means off, and the address goes at once. It is kept with the paired phone, so Remove and Forget take
it along. This computer decides everything; only then the address, a random number and ``finished`` or ``needs-you`` go to
Fire's own server (``services/notify/``), which passes them to Apple and keeps nothing. No words, no names.

**What is sent**

- *Needs you*: a chat has a question or an approval open, or the work in a chat the person wrote in stopped on an error.
- *Finished*: the answer to what the person wrote or spoke themselves, once for each time, when that chat has stopped
  working. What agents write to each other, helpers and automations never set it off (``wrote``).
- Only to somebody who is away: no key, mouse or voice at the computer since before it happened, for ``AWAY_S``, or for
  ``LOCKED_S`` once the screen is locked. These are Slack's own defaults for its phone notifications (ten minutes, one
  minute: https://slack.com/help/articles/201355156). Somebody who comes back has seen it: nothing is sent.
- Nothing while that phone shows the chat; while it is in a voice conversation it waits.
- One for each chat, a newer one in place of the older. What comes within ``GATHER_S`` is one notification, and a
  *Finished* comes at most every ``GAP_S``.
- The switches in Settings, Notifications (finished, needs input, error, hidden workspaces, machines, apps) count here too.
- After ``EXPIRES_S`` it is too late. A send that fails is not tried again; an address Apple calls dead is forgotten.

Pressing a notification opens its chat: only this computer knows which chat a number stands for (``open``).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path

from fire_engine.at_computer import Used, last_used
from fire_engine.desktop_platform import download_tls_context
from fire_engine.paired_device import paired_device
from fire_engine.phone_cert import write_private

logger = logging.getLogger(__name__)

#: Fire's server (services/notify). ``FIRE_NOTIFY_URL``: another, for tests; "" is none, and then no phone is offered any.
SERVER = "https://fire-notify.saint-elmo.workers.dev/"
AWAY_S, LOCKED_S = 600.0, 60.0
GATHER_S, GAP_S = 30.0, 300.0
EXPIRES_S = 4 * 3600.0
LOOK_S = 5.0
#: A notification may lie on the phone for days; its number is known this long.
NUMBERS_S = 7 * 86400.0
ADDRESS = re.compile(r"[0-9a-f]{64,200}")
NUMBER = re.compile(r"[0-9a-f]{32}")
KINDS = ("needsInput", "finished", "error")


def server() -> str:
    return os.environ.get("FIRE_NOTIFY_URL", SERVER)


@dataclass
class Waiting:
    """One chat's news: which of KINDS and since when. ``ready``: when it could first have gone."""

    home: str
    chat: str
    kind: str
    at: float
    event: dict = field(default_factory=dict)
    ready: float | None = None


def wanted(settings: dict, event: dict, hidden: bool) -> bool:
    """The switches of Settings, Notifications, as the page reads them (acceptsNotice in notifications/rules.ts). Not
    ``enabled``, which is the computer's own: the phone has its own switch."""
    host = event.get("host") or "local"
    nested = re.fullmatch(r"nested:([^/]+)/[^/]+", host)
    hosts = settings.get("hosts") or {}
    return (settings.get(event["kind"]) is not False and (settings.get("apps") or {}).get(event["home"]) is not False
            and hosts.get(host) is not False and not (nested and hosts.get(f"runtime:{nested[1]}") is False)
            and (bool(settings.get("notifyHidden")) or not hidden))


def workspace_hidden(tree: dict | None, chat: str) -> bool:
    """Whether the chat's workspace is out of the list, by the app's own word or the sidebar's choices (the page's
    notificationLocations and workspaceVisibility)."""
    prefs = ((tree or {}).get("sidebar") or {}).get("preferences") or {}

    def visit(row: dict, project: dict, above: bool) -> bool | None:
        gone = above or row.get("archived") is True or row.get("hiddenInOrca") is True
        if any(one.get("sessionId") == chat for one in [*(row.get("chats") or []), *(row.get("hidden") or [])]):
            picked = prefs.get("filterRepoIds") or []
            return bool(gone or any(one.get("sessionId") == chat for one in row.get("hidden") or [])
                        or any(prefs.get(choice) and row.get(fact) for choice, fact in (
                            ("hideDefaultBranchWorkspace", "defaultBranch"), ("hideDetachedHeadWorkspaces", "detached"),
                            ("hideCliCreatedWorkspaces", "cli"), ("hideAutomationGeneratedWorkspaces", "automation"),
                            ("hideWorkspacesFromOtherDevices", "otherClient")))
                        or picked and (row.get("repo") or project.get("repo")) not in picked)
        return next((said for child in row.get("children") or []
                     if (said := visit(child, project, gone)) is not None), None)

    for project in (tree or {}).get("projects") or []:
        for row in project.get("workspaces") or []:
            if (said := visit(row, project, False)) is not None:
                return said
    return False


class Policy:
    """What goes to one phone, and when. No clock, no network and no chat's words in here: times come in, kinds go out."""

    def __init__(self) -> None:
        self.waiting: dict[str, Waiting] = {}
        self.sent_at = float("-inf")

    def news(self, item: Waiting) -> None:
        before = self.waiting.get(item.chat)
        item.ready = before.ready if before and before.kind == item.kind else None
        self.waiting[item.chat] = item

    def due(self, now: float, used: float, away: float, *, state: Callable[[Waiting], str | None],
            on_screen: set[str], talking: bool, settled: Callable[[Waiting], None] = lambda item: None) -> Waiting | None:
        """The one notification to send now, if any. ``used``: when the computer was last used; ``away``: how long
        without that counts as away; ``state``: working, blocked, idle or None for a chat; ``settled``: this news needs
        no notification any more, or has had its one."""
        ready = []
        for chat, item in list(self.waiting.items()):
            now_is = state(item)
            if used > item.at or now - item.at > EXPIRES_S or chat in on_screen:  # seen, or too late
                del self.waiting[chat]
                settled(item)
            elif (item.kind == "needsInput" and now_is not in ("blocked", None)
                  or item.kind == "error" and now_is == "working"):  # answered, or it went on by itself
                del self.waiting[chat]
            elif talking or now - used < away or item.kind == "finished" and now_is in ("working", "blocked"):
                item.ready = None
            else:
                item.ready = now if item.ready is None else item.ready
                ready.append(item)
        urgent = [item for item in ready if item.kind != "finished"]
        if not ready or now - min(item.ready for item in urgent or ready) < GATHER_S:
            return None
        if not urgent and now - self.sent_at < GAP_S:
            return None
        for item in ready:
            del self.waiting[item.chat]
            settled(item)
        self.sent_at = now
        return max(urgent or ready, key=lambda item: item.at)


class PhoneNotify:
    """One per engine. ``door``: the phone door, which keeps the addresses. ``state``, ``tree``, ``settings``,
    ``on_screen`` and ``talking`` read the engine as it is now (fire_engine/doors.py)."""

    name = "phone-notify"

    def __init__(self, door, *, state: Callable[[Waiting], str | None], tree: Callable[[str], Awaitable[dict | None]],
                 settings: Callable[[], dict], on_screen: Callable[[], set[str]], talking: Callable[[], bool],
                 clock: Callable[[], float] = time.time, used: Callable[[], Used] = last_used,
                 post: Callable[[dict], int] | None = None) -> None:
        self.door, self.state, self.tree, self.settings = door, state, tree, settings
        self.on_screen, self.talking, self.clock, self.used = on_screen, talking, clock, used
        self.post = post or _post
        self.path = Path(door.folder) / "notify.json"
        self.policies: dict[str, Policy] = {}
        self.here = float("-inf")  # the person last wrote or spoke in Fire at the computer itself
        self.put_away: set[str] = set()  # phones whose Fire isn't in front: their line may stay open a while
        self._task: asyncio.Task | None = None
        self.asked: dict[str, float] = {}  # chat -> when the person last wrote there, until that has its answer
        self.numbers: dict[str, dict] = {}  # number -> {"device", "home", "chat", "at"}
        if self.addresses():
            self._load()
        else:
            self.path.unlink(missing_ok=True)
        door.notify = self

    # ── on and off ──────────────────────────────────────────────────────────

    def addresses(self) -> dict[str, str]:
        return {d["id"]: d["notify"] for d in self.door.devices.values() if d.get("notify")}

    def changed(self) -> None:
        """A phone turned notifications on or off, or was removed: what was kept for one that is off goes."""
        on = self.addresses()
        self.policies = {device: policy for device, policy in self.policies.items() if device in on}
        self.numbers = {number: row for number, row in self.numbers.items() if row["device"] in on}
        self.put_away &= set(on)
        if on:
            return self._save()
        self.asked, self.here = {}, float("-inf")
        self.path.unlink(missing_ok=True)

    def _load(self) -> None:
        try:
            saved = json.loads(self.path.read_text())
            self.asked = {str(chat): float(at) for chat, at in saved["asked"].items()}
            self.numbers = {number: {"device": str(row["device"]), "home": str(row["home"]), "chat": str(row["chat"]),
                                     "at": float(row["at"])} for number, row in saved["numbers"].items()}
        except FileNotFoundError:
            pass
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            self.asked, self.numbers = {}, {}

    def _save(self) -> None:
        now = self.clock()
        self.numbers = {n: row for n, row in self.numbers.items() if now - row["at"] < NUMBERS_S}
        self.asked = {chat: at for chat, at in self.asked.items() if now - at < NUMBERS_S}
        try:
            write_private(self.path, json.dumps({"asked": self.asked, "numbers": self.numbers}) + "\n")
        except OSError:
            logger.warning("phone notify: could not save %s", self.path)

    # ── what happens on the computer ────────────────────────────────────────

    def wrote(self, chat: str, door: str) -> None:
        """The person sent a message themselves, typed or spoken, through this door (ChatLane.person_wrote)."""
        if not self.addresses():
            return
        now = self.clock()
        if door != "phone":
            self.here = now
        self.asked[chat] = now
        for policy in self.policies.values():
            policy.waiting.pop(chat, None)
        self._save()

    def happened(self, event: dict) -> None:
        """A chat finished, needs the person or failed (fire_engine/fire_notifications.py). Its words are not read."""
        on, chat = self.addresses(), event.get("chat")
        if not on or event["kind"] not in KINDS or not chat:
            return
        at = event["at"] / 1000
        if event["kind"] != "needsInput" and at < self.asked.get(chat, float("inf")):
            return  # not an answer to the person
        for device in on:
            facts = {key: event.get(key) for key in ("kind", "home", "host", "hidden")}
            self.policies.setdefault(device, Policy()).news(Waiting(event["home"], chat, event["kind"], at, facts))
        if self._task is None or self._task.done():
            self._task = asyncio.get_running_loop().create_task(self._follow(), name="fire-phone-notify")

    async def _follow(self) -> None:
        """Only while something waits."""
        while any(policy.waiting for policy in self.policies.values()):
            await asyncio.sleep(LOOK_S)
            try:
                await self.look()
            except Exception:  # the next look goes on; the trace has no address in it
                logger.exception("phone notify: a look failed")
                await asyncio.sleep(60)

    async def look(self) -> None:
        settings = self.settings()
        for policy in list(self.policies.values()):
            for chat, item in list(policy.waiting.items()):
                if not item.event["hidden"] and "looked" not in item.event and not settings.get("notifyHidden"):
                    item.event["hidden"] = workspace_hidden(await self.tree(item.home), chat)
                    item.event["looked"] = True
                if not wanted(settings, item.event, bool(item.event["hidden"])) and policy.waiting.get(chat) is item:
                    del policy.waiting[chat]
        idle, locked = await asyncio.to_thread(self.used)
        now = self.clock()
        # A computer that doesn't say when it was last used: the person is at it, until its screen is locked.
        used = max(self.here, now - idle if idle is not None else float("-inf") if locked else now)
        screen, talking = self.on_screen(), self.talking()
        answered: set[str] = set()
        for device, policy in list(self.policies.items()):
            open_here = device in self.door.connected()
            item = policy.due(now, used, LOCKED_S if locked else AWAY_S, state=self.state,
                              on_screen=screen if open_here and device not in self.put_away else set(), talking=talking and open_here,
                              settled=lambda item: answered.add(item.chat) if item.kind != "needsInput" else None)
            address = self.addresses().get(device)  # as it is now: it may have gone while another phone's was sent
            if item is not None and address:
                await self._send(device, address, item)
        if answered:
            for chat in answered:
                self.asked.pop(chat, None)
            if self.addresses():
                self._save()

    async def _send(self, device: str, address: str, item: Waiting) -> None:
        number = next((n for n, row in self.numbers.items() if (row["device"], row["chat"]) == (device, item.chat)),
                      None) or secrets.token_hex(16)
        self.numbers[number] = {"device": device, "home": item.home, "chat": item.chat, "at": self.clock()}
        self._save()
        kind = "finished" if item.kind == "finished" else "needs-you"
        status = await asyncio.to_thread(self.post, {"to": address, "number": number, "kind": kind})
        logger.info("phone notify: %s, answer %s", kind, status)
        if status == 410:
            self.door.set_notify(device, None, only=address)

    def open(self, number: str, device: str) -> dict | None:
        """The chat a pressed notification is about, for the phone it went to."""
        row = self.numbers.get(number)
        return {"home": row["home"], "chat": row["chat"]} if row and row["device"] == device else None

    async def close(self) -> None:
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)

    # ── the phone door's routes ─────────────────────────────────────────────

    def mount(self, app) -> None:
        from fastapi.responses import JSONResponse

        @app.get("/api/phone-notify")
        async def offered():
            """Whether this computer can send any: the page then shows the switch, if the app can take them."""
            return {"offered": bool(server())}

        @app.post("/api/phone-notify/{where}")
        async def front(where: str):
            """``front`` or ``away``: whether the phone's Fire is in front, from its page. Kept only while it is on."""
            device = paired_device.get()
            if device is None or where not in ("front", "away"):
                return JSONResponse({"error": "unknown"}, status_code=404)
            if where == "away" and device.id in self.addresses():
                self.put_away.add(device.id)
            else:
                self.put_away.discard(device.id)
            return {"ok": True}

        @app.get("/api/phone-notify/{number}")
        async def pressed(number: str):
            device = paired_device.get()
            found = self.open(number, device.id) if device and NUMBER.fullmatch(number) else None
            return found or JSONResponse({"error": "unknown"}, status_code=404)


def _post(body: dict) -> int:
    """Once, to Fire's server. Its status, or 0 when it could not be reached."""
    import urllib.error
    import urllib.request

    url = server()
    if not url:
        return 0
    request = urllib.request.Request(url, json.dumps(body).encode(),
                                     {"Content-Type": "application/json", "User-Agent": "Fire"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=15,
                                    context=download_tls_context() if url.startswith("https:") else None) as response:
            return response.status
    except urllib.error.HTTPError as exc:
        return exc.code
    except (urllib.error.URLError, OSError, ValueError):
        return 0


__all__ = ["ADDRESS", "PhoneNotify", "Policy", "Waiting", "server", "wanted", "workspace_hidden"]
