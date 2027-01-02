"""The browser, and each chat's page in it.

One Chromium runs for all chats, with Fire's own profile, so a sign-in is there in every chat. Each chat has its page in a
window of its own (a page behind another is not drawn). The pane gets pictures of it and sends the person's mouse and keys.

A place is always a part of the picture, 0 to 1 across and down: a picture shows the page's whole window, whatever its own
size is.
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import time
import urllib.parse
from pathlib import Path

from fire_engine import desktop_platform as desktop
from fire_engine.browser.cdp import Cdp, Refused
from fire_engine.browser.film import FILMS, FLAGS, Films, piece
from fire_engine.browser.programs import Programs, data
from fire_engine.browser.questions import ASKS, FIRST_ASK, HELD, Questions, without_password

logger = logging.getLogger(__name__)

IN_PAGE = Path(__file__).with_name("in_page.js").read_text(encoding="utf-8")
ORCA_PICK = Path(__file__).with_name("orca_pick.js").read_text(encoding="utf-8")
WORLD, TELL = "fire", "fireTell"
HELPERS = "fire"  # the name the agents' helpers run under (browser_mcp.py)
#: Chromium draws every page at this many dots a point, whatever the screen: sharp on a Retina one, and made smaller for
#: others. One number, the one it was started with: at any other it moves the page for a moment while a screenshot is taken.
SHARP = 2
#: Every pane can show this; one that shows others too says so (``can``), for a picture larger than this one goes.
H264 = "avc1.640034"
#: So many pictures behind, a pane gets none until it has drawn what it was sent, and then a whole one.
BEHIND = 8
LATE_SOUND = 50
#: A screenshot of the agent's holds a press of the person's back this long at most.
SHOT_S = 10.0
#: The agent counts as at work this long after its last act: Orca's AGENT_PAGE_ACTIVITY_IDLE_MS.
AGENT_S = 20.0
START_S = 40.0
#: A file dialog or a list the agent's own click opened is not put before the person.
THEIRS_S = 3.0
#: A page that says nothing this long while the person leaves it, loads it again or stops it hangs: what it runs is ended.
HANGS_S = 1.5
#: A page that fell over comes back by itself, but not again this soon.
FELL_S = 30.0
#: How long an agent's call waits for a file it began; a longer one is told with its next call.
FILE_S = 15.0
#: How long it waits for what a field suggests.
OFFERS_S = 0.8
#: The longest text of a new page that comes with the call that went there; a longer one is asked for.
READS = 3000
SCHEMES = ("http", "https", "file")
FIRST_SIZE = (1100, 800, 1.0, 1.0)
#: What the Mac's keys do in a text field is said by the system, not by the key.
MAC_KEYS = {
    "Meta+KeyA": "selectAll", "Meta+KeyC": "copy", "Meta+KeyX": "cut", "Meta+KeyV": "paste", "Meta+KeyZ": "undo",
    "Shift+Meta+KeyZ": "redo", "Meta+ArrowLeft": "moveToLeftEndOfLine", "Meta+ArrowRight": "moveToRightEndOfLine",
    "Meta+ArrowUp": "moveToBeginningOfDocument", "Meta+ArrowDown": "moveToEndOfDocument",
    "Shift+Meta+ArrowLeft": "moveToLeftEndOfLineAndModifySelection", "Shift+Meta+ArrowRight": "moveToRightEndOfLineAndModifySelection",
    "Shift+Meta+ArrowUp": "moveToBeginningOfDocumentAndModifySelection", "Shift+Meta+ArrowDown": "moveToEndOfDocumentAndModifySelection",
    "Alt+ArrowLeft": "moveWordLeft", "Alt+ArrowRight": "moveWordRight", "Shift+Alt+ArrowLeft": "moveWordLeftAndModifySelection",
    "Shift+Alt+ArrowRight": "moveWordRightAndModifySelection", "Meta+Backspace": "deleteToBeginningOfLine", "Alt+Backspace": "deleteWordBackward",
    "ArrowLeft": "moveLeft", "ArrowRight": "moveRight", "ArrowUp": "moveUp", "ArrowDown": "moveDown",
    "Shift+ArrowLeft": "moveLeftAndModifySelection", "Shift+ArrowRight": "moveRightAndModifySelection",
    "Shift+ArrowUp": "moveUpAndModifySelection", "Shift+ArrowDown": "moveDownAndModifySelection",
    "Backspace": "deleteBackward", "Delete": "deleteForward", "Enter": "insertNewline", "Shift+Enter": "insertNewline",
}
PASTED = """new Promise((done) => {
  addEventListener('paste', ({ clipboardData: held }) => done({ text: held.getData('text/plain'), html: held.getData('text/html') }), { once: true });
  setTimeout(() => done(null), 1000);
})"""
def address(typed: str) -> str | None:
    """What the person or a link asks for, as an address: a site, this machine's own, a file; other words are looked up."""
    typed = typed.strip()
    if not typed:
        return None
    if re.match(r"^[a-z][a-z0-9+.-]*://", typed, re.I) or typed == "about:blank":
        return typed if typed == "about:blank" or typed.split(":", 1)[0].lower() in SCHEMES else None
    if Path(typed).is_absolute() and Path(typed).exists():
        return desktop.file_uri(typed)
    host = re.split(r"[/?#]", typed, maxsplit=1)[0]
    if re.fullmatch(r"(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?", host, re.I) or re.fullmatch(r"[\w-]+:\d+", host):
        return "http://" + typed
    if " " not in typed and re.fullmatch(r"([\w-]+\.)+[^\W\d_][\w-]+(:\d+)?", host):
        return "https://" + typed
    return "https://www.google.com/search?q=" + urllib.parse.quote_plus(typed)


class Viewer:
    """One pane that shows a chat's page: its words, and the film's pieces, each in order."""

    def __init__(self, *, far: bool = False) -> None:
        self.words: list[dict] = []
        self.pieces: list[bytes] = []
        self.can = [H264]        # what it can show, the best first
        self.far = far           # a phone: not the computer the page's sound comes out of by itself
        self.away = False        # its window is hidden
        self.size: tuple | None = None  # width, height, dots a point, zoom
        self.lost = True         # it can't go on from the last picture: the next it gets is a whole one
        self.sent = self.seen = 0  # the last picture sent, the last drawn
        self.owed = 0
        self.wake = asyncio.Event()

    def say(self, **what) -> None:
        self.words.append(what)
        self.wake.set()

    def show(self, number: int, whole: bool, picture: bytes) -> None:
        if whole:
            self.lost = False
        if not self.lost and self.owed >= BEHIND:
            self.lost = True
        if self.lost:
            return
        self.sent, self.owed = number, self.owed + 1
        self.pieces.append(picture)
        self.wake.set()

    def hear(self, sound: bytes) -> None:
        if len(self.pieces) < LATE_SOUND:
            self.pieces.append(sound)
            self.wake.set()

    def drawn(self, number: int) -> None:
        self.seen, self.owed = number, 0 if number >= self.sent else max(0, self.owed - 1)

    async def next(self):
        """The next thing for the pane: words (a dict) or a piece of the film (bytes)."""
        while True:
            if self.words:
                return self.words.pop(0)
            if self.pieces:
                return self.pieces.pop(0)
            self.wake.clear()
            await self.wake.wait()


class NoSandbox(Refused):
    """This system gives a browser of Fire's no sandbox, and without one it isn't started. Nothing was fetched."""


class ChatPage:
    def __init__(self, browser: "Browser", chat: str) -> None:
        self.browser, self.chat = browser, chat
        self.targets: list[str] = []          # this chat's pages, the one on screen last
        self.sessions: dict[str, str] = {}    # target -> Fire's own session in it
        self.titles: dict[str, tuple[str, str]] = {}
        self.viewers: list[Viewer] = []
        self.size = FIRST_SIZE                # the pane: width, height, dots a point, zoom
        self.frames: set[str] = set()
        self.loading = False
        self.questions = Questions(self)
        self.tried: set[str] = set()          # the request a name and a password were given for
        self.casting: tuple | None = None     # what is filmed for the panes: the page, its size, how
        self.over = asyncio.Event()           # set once its last page closed: an agent's line ends, and its next call opens one
        self.used = 0.0                       # when the person last pressed something here
        self.fell = -FELL_S                   # when it last fell over
        self.down = False                     # it fell over again at once: it waits for the person's Retry
        self._anew = False                    # it fell over, and is being loaded again
        self._worlds: dict[str, int] = {}
        self._told: list[str] = []            # what the page said when its agent last heard of it
        self._read = ""                       # the address whose text its agent has
        # A screenshot moves a zoomed page for a moment: a press then lands beside what was seen, and a new size is
        # forgotten with it. So one of the three at a time: a screenshot, a press, a size.
        self._steady = asyncio.Lock()
        self._pressing: set[asyncio.Future] = set()
        self._lock = asyncio.Lock()
        self._chooser: tuple[str, dict] | None = None
        self.agent: dict | None = None        # its agent is at work here: where it last was, as a part of the picture
        self._rests: asyncio.TimerHandle | None = None
        self._pointing = asyncio.Lock()       # the page keeps one thing pointed at: a press is done with it before the next move

    # ── the page itself ──

    @property
    def target(self) -> str | None:
        return self.targets[-1] if self.targets else None

    @property
    def session(self) -> str | None:
        return self.sessions.get(self.target or "")

    def send(self, method: str, params: dict | None = None):
        return self.browser.cdp.send(method, params, self.session)

    async def command(self, method: str, params: dict | None = None, **more) -> dict:
        return await self.browser.cdp.command(method, params, self.session, **more)

    async def open(self) -> None:
        """This chat's page is there, empty at first."""
        async with self._lock:
            if self.targets:
                return
            made = await self.browser.cdp.command("Target.createTarget", {"url": "about:blank", "newWindow": True})
            await self.take(made["targetId"])
            if (kept := self.browser.kept.get(self.chat)) and address(kept):  # the tab was open when Fire last quit
                self.send("Page.navigate", {"url": kept})

    async def take(self, target: str) -> None:
        """A page of this chat's: its first, or one its page opened. It is the one on screen now."""
        if target in self.targets:
            return
        self.targets.append(target)
        self.browser.owner[target] = self
        cdp = self.browser.cdp
        session = (await cdp.command("Target.attachToTarget", {"targetId": target, "flatten": True}))["sessionId"]
        self.sessions[target] = session
        self.browser.by_session[session] = self
        for method, params in (
            ("Page.enable", {}), ("Runtime.enable", {}), ("Inspector.enable", {}),
            ("Page.setInterceptFileChooserDialog", {"enabled": True}),
            ("Emulation.setFocusEmulationEnabled", {"enabled": True}),
            ("Runtime.addBinding", {"name": TELL, "executionContextName": WORLD}),
            ("Page.addScriptToEvaluateOnNewDocument", {"source": IN_PAGE, "worldName": WORLD, "runImmediately": True}),
            ("Runtime.addBinding", {"name": ASKS}),
            ("Page.addScriptToEvaluateOnNewDocument", {"source": FIRST_ASK, "runImmediately": True}),
            ("Fetch.enable", HELD),
            # On Linux Chromium has nobody to ask where the machine is, and leaves the site waiting for ever: told so, it says no.
            *desktop.for_system(mac=(), windows=(), linux=(("Emulation.setGeolocationOverride", {}),)),
        ):
            cdp.send(method, params, session)
        await self.on_screen()

    async def show(self, target: str) -> None:
        """The agent turned to another page of this chat's."""
        if target in self.targets and target != self.target:
            self.targets.remove(target)
            self.targets.append(target)
            await self.on_screen()

    async def on_screen(self) -> None:
        """The newest page is drawn, at the pane's size, and filmed while a pane looks."""
        with contextlib.suppress(Refused):
            await self.command("Page.bringToFront")
        await self.resize(*self.size)
        await self.tell_state()

    async def resize(self, width: float, height: float, dots: float, zoom: float) -> None:
        width, height = max(50, round(width)), max(50, round(height))
        dots, zoom = min(4.0, max(0.5, dots)), min(5.0, max(0.25, zoom))
        self.size = (width, height, dots, zoom)
        if self.session is None:
            return
        wide, high = self.window()
        async with self._steady:
            await self.command("Emulation.setDeviceMetricsOverride", {"width": wide, "height": high,
                                                                   "deviceScaleFactor": SHARP * zoom, "mobile": False})
        await self.cast()

    async def cast(self, *, hush: bool = False) -> None:
        """Filmed while a pane looks, not while none does."""
        looking = [viewer for viewer in self.viewers if not viewer.away]
        wanted = None
        if looking and self.target and not self._anew:
            width, height, screen, _zoom = self.size
            sizes = [(round(width * dots) // 2 * 2, round(height * dots) // 2 * 2, dots) for dots in (SHARP, min(screen, SHARP))]  # a video's sides are even
            wanted = (self.target, *sizes, [one for one in looking[-1].can if all(one in viewer.can for viewer in looking)] or [H264])
        if wanted == self.casting:
            return
        before, self.casting = self.casting, wanted
        if before and before[0] != self.target or not wanted:
            self.browser.films.stop(before[0], hush)
        if wanted:
            await self.browser.films.start(*wanted)

    def filmed(self, head: dict, data: bytes) -> None:
        if head["t"] == "sound":
            # Once, where the person is: the pane that came or was used last.
            if looking := [viewer for viewer in self.viewers if not viewer.away]:
                looking[-1].hear(piece(head, data))
            return
        picture = piece(head, data)
        for viewer in self.viewers:
            if not viewer.away:
                viewer.show(head["n"], head["key"], picture)

    def drawn(self, viewer: Viewer, number: int) -> None:
        viewer.drawn(number)
        if self.casting is None:
            return
        if viewer.lost and not viewer.owed:
            self.browser.films.begin(self.casting[0])
        else:
            self.browser.films.seen(self.casting[0], number)

    def used_by(self, viewer: Viewer) -> None:
        if self.viewers[-1:] != [viewer] and viewer in self.viewers:
            self.viewers.remove(viewer)
            self.viewers.append(viewer)

    async def look(self, viewer: Viewer, away: bool) -> None:
        """The pane's window was hidden, or is seen again."""
        viewer.away, viewer.lost, viewer.owed = away, True, 0
        before = self.casting
        await self._fit(viewer)
        if not away and self.casting and self.casting == before:
            self.browser.films.begin(self.casting[0])

    async def close(self) -> None:
        for target in list(self.targets):
            with contextlib.suppress(Refused):
                await self.browser.cdp.command("Target.closeTarget", {"targetId": target})

    def gone(self, target: str) -> None:
        session = self.sessions.pop(target, None)
        self.browser.by_session.pop(session, None)
        self.browser.owner.pop(target, None)
        self.titles.pop(target, None)
        self.questions.drop(session)
        self.questions.dialog_over(session)
        self.browser.films.gone(target)
        if self.casting and self.casting[0] == target:
            self.casting = None
        shown = target == self.target
        if target in self.targets:
            self.targets.remove(target)
        if shown and self.targets:  # a window its page had opened closed: the one before is back
            self.browser.task(self.on_screen())
        elif not self.targets:
            self.rests()
            self.over.set()
            self.over = asyncio.Event()
            for viewer in self.viewers:
                viewer.say(t="closed")

    # ── what the pane hears ──

    def say(self, **what) -> None:
        for viewer in self.viewers:
            viewer.say(**what)

    async def state(self) -> dict:
        url, title = self.titles.get(self.target or "", ("", ""))
        back = forward = False
        with contextlib.suppress(Refused):
            held = await self.command("Page.getNavigationHistory", timeout=3)
            at, rows = held["currentIndex"], held["entries"]
            back = len(self.targets) > 1 or any(row["url"] != "about:blank" for row in rows[:at])
            forward = at + 1 < len(rows)
            url, title = rows[at].get("url") or url, rows[at].get("title") or title
        url = without_password(url)
        return {"t": "page", "url": "" if url == "about:blank" else url, "title": "" if url == "about:blank" else title,
                "back": back, "forward": forward, "loading": self.loading}

    async def site(self) -> str | None:
        """The site its page is on, as Chromium counts sites (example.co.uk); the host where that isn't one (an IP address)."""
        if self.session is None:
            return None
        frame = (await self.command("Page.getFrameTree"))["frameTree"]["frame"]
        return frame.get("domainAndRegistry") or urllib.parse.urlsplit(frame["url"]).hostname

    async def said(self, seconds: float, every: bool) -> dict:
        """What an agent's call brought that the helper doesn't say: the page's own messages (``every``: those it heard before
        too), the text of a page it is new on, and the files it began in these last seconds, or was told were still coming."""
        before, self._told, now, reads = self._told, [], {}, {}
        if self.session and not any(question.same == "dialog" for question in self.questions.rows):  # one holds the page still
            until = time.monotonic() + OFFERS_S
            with contextlib.suppress(Refused, asyncio.TimeoutError):
                while True:
                    now = await asyncio.wait_for(self.ask("said()"), 2) or {}
                    self._told = now.get("words") or []
                    if now.get("offers") != [] or time.monotonic() > until:  # an empty list: it may still be coming
                        break
                    await asyncio.sleep(0.1)
                reads = await asyncio.wait_for(self.ask(f"reads({READS})"), 2) or {}
        new, self._read = reads.get("at") != self._read, reads.get("at") or self._read
        since = time.monotonic() - seconds
        files = [held for held in self.browser.downloads.values() if held["page"] is self and (held["began"] >= since or held.get("awaited"))]
        until = time.monotonic() + FILE_S
        while any(held["state"] == "inProgress" for held in files) and time.monotonic() < until:
            await asyncio.sleep(0.05)
        for held in files:
            held["awaited"] = held["state"] == "inProgress"
        return {"words": [words for words in self._told if every or words not in before], "offers": now.get("offers") or [], "holds": now.get("holds"),
                **({"text": reads["text"], "size": reads["size"]} if reads and new else {}),
                "asks": any(question.same != "dialog" for question in self.questions.rows),
                "files": [{"name": held["name"], "path": held.get("path")} for held in files if held["state"] != "canceled"]}

    async def tell_state(self) -> None:
        now = await self.state()
        self.say(**now)
        if now["url"]:
            await self.browser.keep(self.chat, now["url"])

    async def join(self, viewer: Viewer) -> None:
        await self.open()
        self.viewers.append(viewer)
        if self.down:
            await self.again()
        viewer.say(**await self.state())
        if asked := self.questions.now:
            viewer.say(**asked)
        if self.agent is not None:
            viewer.say(t="agent", on=True, **self.agent)
        await self.look(viewer, False)

    async def again(self) -> None:
        """The page that fell over, loaded anew."""
        self.down = False
        # Filmed before it has the pane's size, it would stay at its window's.
        self._anew = True
        await self.cast()
        await self.command("Page.reload")

    async def _sized_anew(self) -> None:
        """Chromium gives a page that fell over no size of its own, until its window (that nobody sees) changes by a dot."""
        with contextlib.suppress(Refused):
            window = await self.command("Browser.getWindowForTarget")
            await self.browser.cdp.command("Browser.setWindowBounds", {"windowId": window["windowId"], "bounds": {"height": window["bounds"]["height"] + 1}})
            await asyncio.sleep(0.3)  # until it has: Chromium doesn't say when
            await self.command("Emulation.clearDeviceMetricsOverride")
        self._anew = False
        await self.on_screen()

    async def loosen(self) -> None:
        """Ends what a page that hangs is running. One that asks the person something waits for them, and doesn't hang."""
        session = self.session
        try:
            await self.command("Runtime.evaluate", {"expression": "1"}, timeout=HANGS_S)
        except Refused:
            if session == self.session and not self.questions.now:
                with contextlib.suppress(Refused):
                    await self.command("Runtime.terminateExecution", timeout=HANGS_S)

    async def leave(self, viewer: Viewer) -> None:
        if viewer in self.viewers:
            self.viewers.remove(viewer)
        with contextlib.suppress(Refused):
            await self._fit(viewer)

    async def _fit(self, viewer: Viewer) -> None:
        """One came or went: the page is the size of the pane that came or was used last, of those that look."""
        looking = [one for one in self.viewers if not one.away]
        if looking and looking[-1].size not in (None, self.size):
            await self.resize(*looking[-1].size)
        else:
            await self.cast(hush=viewer.far)

    # ── Chromium's events ──

    def event(self, method: str, params: dict, session: str) -> None:
        if method == "Page.frameNavigated":
            frame = params["frame"]
            self.frames.add(frame["id"])
            if not frame.get("parentId"):
                self._worlds.pop(session, None)
                self.questions.drop(session)
                self.frames = {frame["id"]}
                if self._anew and session == self.session:
                    self.browser.task(self._sized_anew())
        elif method == "Page.frameAttached":
            self.frames.add(params["frameId"])
            return
        elif method == "Runtime.executionContextCreated":
            context = params["context"]
            aux = context.get("auxData") or {}
            if context.get("name") == WORLD and aux.get("frameId") in self.targets:  # a page's main frame has its id
                self._worlds[session] = context["id"]
            return
        elif method == "Runtime.executionContextsCleared":
            self._worlds.pop(session, None)
            return
        elif method == "Runtime.bindingCalled" and params.get("name") == TELL:
            if session == self.session:
                with contextlib.suppress(ValueError, TypeError):
                    told = json.loads(params["payload"])
                    if told["t"] == "clip":  # an agent's own click leaves the person's clipboard alone
                        if time.monotonic() - self.used < THEIRS_S:
                            self.browser.task(self.copied())
                        return
                    if told["t"] == "title":
                        self.browser.task(self.tell_state())
                        return
                    self.say(**(self.in_picture(told) if "x" in told else told))
            return
        elif method == "Runtime.bindingCalled" and params.get("name") == ASKS:
            self.browser.task(self.questions.use(params["payload"], params["executionContextId"], session))
            return
        elif method == "Fetch.requestPaused":
            self.browser.cdp.send("Fetch.continueRequest", {"requestId": params["requestId"]}, session)
            return
        elif method == "Fetch.authRequired":
            self.questions.auth(params, session)
            return
        elif method == "Inspector.targetCrashed":
            self._worlds.pop(session, None)
            self.questions.drop(session)
            self.questions.dialog_over(session)
            self.loading = False
            if session == self.session:
                self.down, self.fell = time.monotonic() - self.fell < FELL_S, time.monotonic()
                if self.down:
                    self.say(t="failed")
                else:
                    self.browser.task(self.again())
            return
        elif method == "Page.fileChooserOpened":
            if session == self.session and time.monotonic() - self.used < THEIRS_S:
                number = secrets.token_hex(6)
                self._chooser = (number, params)
                self.say(t="files", id=number, many=params.get("mode") == "selectMultiple")
            return
        elif method == "Page.javascriptDialogOpening":
            self.questions.dialog(params, session)
            return
        elif method == "Page.javascriptDialogClosed":
            self.questions.dialog_over(session)
            return
        elif method == "Page.frameStartedLoading" and params["frameId"] == self.target:
            self.loading = True
        elif method == "Page.frameStoppedLoading" and params["frameId"] == self.target:
            self.loading = False
        elif method != "Page.navigatedWithinDocument":
            return
        if session == self.session:
            self.browser.task(self.tell_state())

    def window(self) -> tuple[int, int]:
        """The page's window, in its own points."""
        width, height, _dots, zoom = self.size
        return round(width / zoom), round(height / zoom)

    def on_page(self, said: dict) -> tuple[float, float]:
        wide, high = self.window()
        return float(said["x"]) * wide, float(said["y"]) * high

    def in_picture(self, box: dict | None) -> dict | None:
        """A box of the page as a part of the picture."""
        if not box:
            return None
        wide, high = self.window()
        return {**box, "x": box["x"] / wide, "y": box["y"] / high, "w": box.get("w", 0) / wide, "h": box["h"] / high}

    async def shot(self, taking) -> None:
        """Runs ``taking``, a screenshot, while nothing is pressed."""
        async with self._steady:
            if self._pressing:
                await asyncio.wait(self._pressing, timeout=2)
            await taking
            if self.size[3] != 1:
                await asyncio.sleep(0.08)  # a frame of another site's is back in its place a moment later

    # ── the agent's hands ──

    def acts(self, method: str = "", params: dict | None = None) -> None:
        """The agent does something here, or hears what came of it: the pane shows it, and where, until it stops (as Orca)."""
        if self._rests is not None:
            self._rests.cancel()
        self._rests = asyncio.get_running_loop().call_later(AGENT_S, self.rests)
        if (began := self.agent is None):
            self.agent = {}
            self.browser.works(self.chat, True)
        press = (params or {}).get("type") == "mousePressed"
        moved = method == "Input.dispatchMouseEvent" and (press or params.get("type") == "mouseMoved")
        if moved:
            wide, high = self.window()
            self.agent = {"x": params["x"] / wide, "y": params["y"] / high}
        if began or moved:
            self.say(t="agent", on=True, **self.agent, **({"press": True} if press else {}))

    def rests(self) -> None:
        if self._rests is not None:
            self._rests.cancel()
            self._rests = None
        if self.agent is not None:
            self.agent = None
            self.say(t="agent", on=False)
            self.browser.works(self.chat, False)

    # ── the person's hands ──

    async def hear(self, said: dict) -> dict | None:
        """One thing the pane says. An answer goes to that pane alone."""
        kind = said.get("t")
        if kind in ("go", "back", "forward", "reload", "stop"):
            self.questions.quiet = False
            self.questions.drop()
            await self.loosen()  # first: once it is on its way to another page, Chromium holds back all else
        if kind == "mouse":
            async with self._steady:
                self.mouse(said)
        elif kind == "key":
            self.key(said)
        elif kind == "text":
            self.used = time.monotonic()
            self.send("Input.insertText", {"text": str(said["text"])})
        elif kind == "compose":
            text = str(said["text"])
            self.send("Input.imeSetComposition", {"text": text, "selectionStart": len(text), "selectionEnd": len(text)})
        elif kind == "size":
            await self.resize(said["w"], said["h"], said["dots"], said["zoom"])
        elif kind == "go":
            return await self.go(str(said["to"]))
        elif kind in ("back", "forward"):
            await self.step(-1 if kind == "back" else 1)
        elif kind == "reload":
            await self.command("Page.reload", {"ignoreCache": bool(said.get("anew"))})
        elif kind == "stop":
            await self.command("Page.stopLoading")
        elif kind == "at":
            async with self._pointing:
                found = await self._under(*self.on_page(said))
            return {"t": "at", "n": said.get("n"), "box": self.in_picture(found and found[0])}
        elif kind == "caret":
            return {"t": "caret", "box": self.in_picture(await self.ask("caret()"))}
        elif kind == "copy":
            self.used = time.monotonic()
            return {"t": "copied", "n": said.get("n"), **(await self.ask(f"copy({json.dumps(bool(said.get('cut')))})", gesture=True) or {})}
        elif kind == "paste":
            await self.paste(said)
        elif kind == "edit" and said.get("what") in ("undo", "redo", "selectAll"):
            self.used = time.monotonic()
            await self.ask(f"edit({json.dumps(said['what'])})", gesture=True)
        elif kind == "find":
            return {"t": "found", "n": said.get("n"), **(await self.ask(f"find({json.dumps(str(said['text']))}, {int(said['by'])})") or {})}
        elif kind == "fill":
            await self.ask(f"fill({json.dumps(str(said['value']))})", gesture=True)
        elif kind == "choose":
            await self.ask(f"choose({int(said['row'])})", gesture=True)
        elif kind == "answer":
            self.questions.answer(said)
        elif kind == "rested":
            self.rests()
        return None

    def mouse(self, said: dict) -> None:
        kind = {"down": "mousePressed", "up": "mouseReleased", "move": "mouseMoved", "wheel": "mouseWheel"}[said["k"]]
        x, y = self.on_page(said)
        event = {"type": kind, "x": x, "y": y, "modifiers": said.get("m", 0), "buttons": said.get("held", 0),
                 "button": said.get("b", "none"), "pointerType": "mouse"}
        if kind == "mouseWheel":
            zoom = self.size[3]
            event |= {"deltaX": said["dx"] / zoom, "deltaY": said["dy"] / zoom}
        elif kind == "mouseMoved":
            if event["buttons"] & 1:
                event["button"] = "left"  # else nothing on the page can be dragged
        else:
            event["clickCount"] = said.get("n", 1)
            self.used, self.questions.quiet = time.monotonic(), False
        going = self.send("Input.dispatchMouseEvent", event)
        if kind != "mouseWheel":
            self._pressing.add(going)
            going.add_done_callback(self._pressing.discard)

    def key(self, said: dict) -> None:
        modifiers, code, text = said.get("m", 0), said.get("code") or "", said.get("text") or ""
        self.used, self.questions.quiet = time.monotonic(), False
        event = {"type": "keyUp" if said["k"] == "up" else "keyDown" if text else "rawKeyDown", "key": said["key"], "code": code,
                 "modifiers": modifiers, "windowsVirtualKeyCode": said.get("n", 0), "location": said.get("at", 0),
                 "autoRepeat": bool(said.get("again"))}
        if text and said["k"] != "up":
            event |= {"text": text, "unmodifiedText": text}
        if said["k"] != "up":
            held = "+".join([name for bit, name in ((8, "Shift"), (2, "Control"), (1, "Alt"), (4, "Meta")) if modifiers & bit] + [code])
            if command := desktop.for_system(mac=MAC_KEYS, windows={}, linux={}).get(held):
                event["commands"] = [command]
        self.send("Input.dispatchKeyEvent", event)

    async def go(self, typed: str) -> dict | None:
        url = address(typed)
        if url is None:
            return None
        self.used = time.monotonic()
        with contextlib.suppress(Refused):  # a site that isn't there: Chromium's own page says so
            await self.command("Page.navigate", {"url": url, "transitionType": "typed"})
        return None

    async def step(self, by: int) -> None:
        held = await self.command("Page.getNavigationHistory")
        at, rows = held["currentIndex"] + by, held["entries"]
        if 0 <= at < len(rows) and not (by < 0 and rows[at]["url"] == "about:blank"):
            await self.command("Page.navigateToHistoryEntry", {"entryId": rows[at]["id"]})
        elif by < 0 and len(self.targets) > 1:  # a page another opened: back is that one
            await self.browser.cdp.command("Target.closeTarget", {"targetId": self.target})

    async def paste(self, said: dict) -> None:
        self.used = time.monotonic()
        for file in said.get("files") or ():
            await self.ask(f"pasteFile({json.dumps(file['name'])}, {json.dumps(file['type'])}, {json.dumps(file['data'])})", gesture=True)
        if said.get("files"):
            return
        if await self.ask(f"hold({json.dumps(str(said.get('text') or ''))}, {json.dumps(str(said.get('html') or ''))})", gesture=True):
            bit = desktop.for_system(mac=4, windows=2, linux=2)
            for kind in ("rawKeyDown", "keyUp"):
                self.send("Input.dispatchKeyEvent", {"type": kind, "key": "v", "code": "KeyV", "modifiers": bit, "windowsVirtualKeyCode": 86,
                                                     **({"commands": ["paste"]} if kind == "rawKeyDown" else {})})
        else:
            self.send("Input.insertText", {"text": str(said.get("text") or "")})

    async def copied(self) -> None:
        """The page put something on the clipboard: the person's own gets it."""
        what = await self.browser.clipboard()
        if what.get("text") or what.get("html"):
            self.say(t="clip", **what)

    async def image(self, url: str) -> bytes | None:
        """A picture of the page's, as the site sent it; one only the page has is taken as it is drawn."""
        for frame in [self.target, *self.frames] if url.startswith(("http:", "https:")) else ():
            with contextlib.suppress(Refused):
                held = await self.command("Page.getResourceContent", {"frameId": frame, "url": url}, timeout=10)
                return base64.b64decode(held["content"]) if held["base64Encoded"] else held["content"].encode()
        drawn = await self.ask("drawn()")
        return base64.b64decode(drawn.partition(",")[2]) if drawn else None

    async def chosen(self, number: str, paths: list[str]) -> bool:
        """The files the person picked, given to the page that asked."""
        if self._chooser is None or self._chooser[0] != number:
            return False
        (_number, asked), self._chooser = self._chooser, None
        await self.command("DOM.setFileInputFiles", {"files": paths, "backendNodeId": asked["backendNodeId"]})
        return True

    async def dropped(self, x: float, y: float, paths: list[str]) -> bool:
        """Files the person let go over the page."""
        self.used, self.questions.quiet = time.monotonic(), False
        x, y = self.on_page({"x": x, "y": y})
        for kind in ("dragEnter", "dragOver", "drop"):
            await self.command("Input.dispatchDragEvent", {"type": kind, "x": x, "y": y, "data": {"items": [], "files": paths, "dragOperationsMask": 1}})
        return True

    # ── pointing ──

    async def _world(self, session: str, frame: str) -> int:
        if session not in self._worlds:
            made = await self.browser.cdp.command("Page.createIsolatedWorld", {"frameId": frame, "worldName": WORLD}, session, timeout=5)
            self._worlds[session] = made["executionContextId"]
            await self.browser.cdp.command("Runtime.evaluate", {"expression": IN_PAGE, "contextId": self._worlds[session]}, session, timeout=5)
        return self._worlds[session]

    async def ask(self, words: str, *, gesture=False, by_value=True, later=False, session: str | None = None, frame: str | None = None):
        session, frame = session or self.session, frame or self.target
        for again in (True, False):
            world = await self._world(session, frame)
            try:
                got = await self.browser.cdp.command("Runtime.evaluate", {
                    "expression": f"__fire.{words}", "contextId": world, "returnByValue": by_value, "awaitPromise": later, "userGesture": gesture}, session, timeout=5)
            except Refused:  # the page went on to another in between
                self._worlds.pop(session, None)
                if not again:
                    raise
                continue
            if "exceptionDetails" in got and again:  # a world made before the script was in it
                self._worlds.pop(session, None)
                continue
            result = got.get("result") or {}
            return result.get("value") if by_value else result
        return None

    async def _under(self, x: float, y: float, session: str | None = None, frame: str | None = None, depth: int = 0):
        """What is drawn at a point of the page, also inside another site's frame: its box, and the frames it is in with
        itself last, each as (session, frame)."""
        where = {"session": session, "frame": frame}
        found = await self.ask(f"at({x}, {y})", **where)
        if found == "no picker":
            await self.ask(f"point({ORCA_PICK})", **where)
            found = await self.ask(f"at({x}, {y})", **where)
        if not found:
            return None
        here = found, [(session, frame)]
        if found["tag"] not in ("iframe", "frame") or depth > 4:
            return here
        node = await self.ask("picked()", by_value=False, **where)
        child = (await self.browser.cdp.command("DOM.describeNode", {"objectId": node["objectId"]}, session or self.session))["node"].get("frameId")
        inner = await self.browser.inside(child) if child else None
        size = inner and await self.ask("size()", **where)
        place = size and await self.ask(f"within({size['w']}, {size['h']})", **where)
        if not place:
            return here
        wide, high = place["scaleX"], place["scaleY"]
        deeper = await self._under((x - place["x"]) / wide, (y - place["y"]) / high, inner, child, depth + 1)
        if deeper is None:
            return here
        box, frames = deeper
        box = _within(box, size["w"], size["h"])
        return ({"x": place["x"] + box["x"] * wide, "y": place["y"] + box["y"] * high, "w": box["w"] * wide, "h": box["h"] * high,
                 "tag": box["tag"]}, here[1] + frames)

    async def pick(self, said: dict) -> tuple[str, str, bytes] | None:
        """What the person pointed at: its kind, Orca's note of it for the agent, and its picture, a PNG."""
        async with self._pointing:
            found = await self._under(*self.on_page(said))
            if found is None:
                return None
            box, frames = found
            told = [await self.ask("about()", session=session, frame=frame) for session, frame in frames]
            about, thing = told[0], told[-1]["target"]
            for path in ("elementPath", "fullPath"):  # as Orca writes a way through frames it can look into itself
                thing[path] = " \u2192 ".join(one["target"][path] for one in told)
            thing |= await self._react(*frames[-1])
            words = await self.ask(f"note({json.dumps({**about, 'target': thing, 'nearbyText': told[-1]['nearbyText'], 'ancestorPath': told[-1]['ancestorPath']})})")
        (wide, high), taken = self.window(), {}

        async def taking() -> None:  # the whole window: for a part of it Chromium draws that part alone, and the pane would show it
            taken.update(await self.command("Page.captureScreenshot", {"format": "png", "optimizeForSpeed": True}, timeout=SHOT_S))

        await self.shot(taking())
        part = {**_within(box, wide, high), "across": wide, "down": high}
        return box["tag"], words, base64.b64decode(await self.ask(f"crop('{taken['data']}', {json.dumps(part)})", later=True))

    async def _react(self, session: str | None, frame: str | None) -> dict:
        """The part of the app it comes from, when the page is a React app: that is known in the page's own world alone."""
        use, cdp = session or self.session, self.browser.cdp
        with contextlib.suppress(Refused, KeyError):
            node = await self.ask("picked()", by_value=False, session=session, frame=frame)
            number = (await cdp.command("DOM.describeNode", {"objectId": node["objectId"]}, use))["node"]["backendNodeId"]
            own = (await cdp.command("DOM.resolveNode", {"backendNodeId": number}, use))["object"]["objectId"]
            said = await cdp.command("Runtime.callFunctionOn", {"objectId": own, "returnByValue": True,
                                                                "functionDeclaration": f"function () {{ return ({ORCA_PICK}).react(this); }}"}, use)
            return said["result"].get("value") or {}
        return {}


def _within(box: dict, width: float, height: float) -> dict:
    """The part of a box that a window of this size shows."""
    left, top = max(0, box["x"]), max(0, box["y"])
    return {**box, "x": left, "y": top, "w": max(0, min(width, box["x"] + box["w"]) - left), "h": max(0, min(height, box["y"] + box["h"]) - top)}


class Browser:
    """The one Chromium of this Fire, started when a pane or an agent first needs it."""

    def __init__(self, folder: Path) -> None:
        self.folder = Path(folder)
        self.programs = Programs(self.folder)
        # The helpers' sockets: in the engine's own temporary folder, as an app may give its servers one of its own, whose
        # path is longer than a socket's may be (Copilot).
        self.sockets = Path(tempfile.gettempdir()) / ("fire-ab-" + hashlib.sha256(str(self.folder).encode()).hexdigest()[:8])
        self.cdp: Cdp | None = None
        self.films = Films(self)
        self.process: subprocess.Popen | None = None
        self.chats: dict[str, ChatPage] = {}
        self.owner: dict[str, ChatPage] = {}
        self.by_session: dict[str, ChatPage] = {}
        self.downloads: dict[str, dict] = {}
        self.address = ""
        self._frames: dict[str, str] = {}  # another site's frame in a page -> Fire's session in it
        self.uses: dict[tuple[str, str], bool] = {}  # (site, what it may use) -> the person's answer, while the browser runs
        self.waiting = []                  # who hears that a chat's page waits for an answer, or has its agent at work (chat, waits= or agent=)
        self.kept: dict[str, str] = {}     # chat -> the address its open tab is at
        with contextlib.suppress(OSError, ValueError, TypeError):
            self.kept = dict(json.loads((self.folder / "open.json").read_text(encoding="utf-8")))
        self._keeping = asyncio.Lock()
        self.ended = -FELL_S              # when the browser itself last ended unasked
        self._starting = asyncio.Lock()
        self._reader: str | None = None    # the empty page that reads the clipboard: Fire's session in it
        self._reading = asyncio.Lock()
        self._tasks: set[asyncio.Task] = set()

    async def keep(self, chat: str, url: str | None) -> None:
        """Where each open tab is, for after Fire was quit (as Orca keeps its own); None: the tab was closed."""
        if self.kept.get(chat) == url:
            return
        self.kept.pop(chat, None)
        if url:
            self.kept[chat] = url
        async with self._keeping:
            await asyncio.to_thread(self._write, json.dumps(self.kept))

    def _write(self, words: str) -> None:
        self.folder.mkdir(parents=True, exist_ok=True)
        written = self.folder / "open.json.tmp"
        written.write_text(words, encoding="utf-8")
        desktop.replace(written, self.folder / "open.json")

    def waits(self, chat: str, whether: bool) -> None:
        for hear in self.waiting:
            hear(chat, waits=whether)

    def works(self, chat: str, whether: bool) -> None:
        for hear in self.waiting:
            hear(chat, agent=whether)

    def task(self, work) -> asyncio.Task:
        async def quietly():
            with contextlib.suppress(Refused):
                await work

        task = asyncio.get_running_loop().create_task(quietly())
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    async def chat(self, chat: str) -> ChatPage:
        await self.start()
        page = self.chats.get(chat)
        if page is None:
            page = self.chats[chat] = ChatPage(self, chat)
        await page.open()
        return page

    async def start(self) -> None:
        async with self._starting:
            if self.cdp is not None and not self.cdp.closed.is_set():
                return
            if not await self.can_run():
                raise NoSandbox
            await asyncio.to_thread(self.programs.bring)
            self.chats, self.owner, self.by_session, self._frames, self.uses, self._reader = {}, {}, {}, {}, {}, None
            self.films.forget()
            profile = self.folder / "profile"
            profile.mkdir(parents=True, exist_ok=True)
            self.address = await self._left_running(profile) or await self._launch(profile)
            self.cdp = await Cdp.open(self.address)
            self.cdp.listener = self._event
            self.task(self._watch(self.cdp))
            left = [row["targetId"] for row in (await self.cdp.command("Target.getTargets"))["targetInfos"] if row["type"] == "page"]
            if len(left) > 1:  # one taken over (``_left_running``) still has the pages of the engine before: nobody sees or ends them
                await self.cdp.command("Target.createTarget", {"url": "about:blank"})
                for target in left:
                    self.cdp.send("Target.closeTarget", {"targetId": target})
            await self.cdp.command("Target.setDiscoverTargets", {"discover": True})
            downloads, picked = self.folder / "downloads", self.folder / "picked"
            await asyncio.to_thread(lambda: [shutil.rmtree(held, ignore_errors=True) for held in (downloads, picked)])
            downloads.mkdir()
            await self.cdp.command("Browser.setDownloadBehavior", {"behavior": "allowAndName", "downloadPath": str(downloads), "eventsEnabled": True})

    async def can_run(self) -> bool:
        return "--no-sandbox" in (os.environ.get("FIRE_BROWSER_FLAGS") or "") or await asyncio.to_thread(desktop.chromium_runs)

    async def _watch(self, cdp: Cdp) -> None:
        """The browser itself ended, and not by Fire: its panes' lines end, and as they come back it starts again. Ended
        again at once, it waits for the person's Retry."""
        await cdp.closed.wait()
        again, self.ended = time.monotonic() - self.ended > FELL_S, time.monotonic()
        logger.warning("browser: it ended by itself%s", "" if again else ", again")
        for page in self.chats.values():
            for viewer in page.viewers:
                viewer.say(t="ended" if again else "failed")

    async def _left_running(self, profile: Path) -> str | None:
        """The Chromium of an engine that ended without a goodbye: one profile runs once, so it is taken over."""
        with contextlib.suppress(OSError, ValueError, asyncio.TimeoutError, Exception):
            port, path = (profile / "DevToolsActivePort").read_text().split("\n")[:2]
            url = f"ws://127.0.0.1:{int(port)}{path}"
            probe = await asyncio.wait_for(Cdp.open(url), 2)
            await probe.command("Browser.getVersion", timeout=2)
            await probe.close()
            return url
        return None

    async def _launch(self, profile: Path) -> str:
        said = profile / "DevToolsActivePort"
        said.unlink(missing_ok=True)
        # A site that signs in until the browser ends would ask again after each quit of Fire. Chromium keeps such a sign-in
        # when it goes on where it was (--restore-last-session), as Orca does for its own. Only the sign-ins: which pages
        # were open is Fire's to know (``kept``).
        shutil.rmtree(profile / "Default" / "Sessions", ignore_errors=True)
        version = data()["versions"]["chromium"].split(".")[0]
        system = desktop.for_system(mac="Macintosh; Intel Mac OS X 10_15_7", windows="Windows NT 10.0; Win64; x64", linux="X11; Linux x86_64")
        argv = [str(self.programs.path("chromium")), "--headless=new", "--remote-debugging-port=0", f"--user-data-dir={profile}",
                f"--force-device-scale-factor={SHARP}", "--no-first-run", "--no-default-browser-check", "--disable-smooth-scrolling",
                "--disable-backgrounding-occluded-windows", "--hide-crash-restore-bubble", "--restore-last-session", *FLAGS,
                # A file window of this kind opens nowhere without a window, and tells the site nothing. Without it sites use the
                # plain file field and a plain download, as they do in Firefox and Safari.
                "--disable-blink-features=FileSystemAccessLocal",
                # A page is looked at by a person here, so it is served as in any Chromium (sites turn "HeadlessChrome" away).
                f"--user-agent=Mozilla/5.0 ({system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{version}.0.0.0 Safari/537.36",
                # Its own store for sign-ins: the system's asks the person for a password each time a new build runs.
                *desktop.for_system(mac=["--use-mock-keychain"], windows=[], linux=["--password-store=basic"]),
                *(os.environ.get("FIRE_BROWSER_FLAGS") or "").split(), "about:blank"]
        env = {name: value for name, value in os.environ.items() if not name.startswith("FIRE_")} | desktop.chromium_sandbox()
        with (self.folder / "chromium.log").open("wb") as log:
            self.process = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=log, stderr=log, env=env, cwd=self.folder)
        until = time.monotonic() + START_S
        while time.monotonic() < until:
            with contextlib.suppress(OSError, ValueError):
                port, path = said.read_text().split("\n")[:2]
                return f"ws://127.0.0.1:{int(port)}{path}"
            if self.process.poll() is not None:
                break
            await asyncio.sleep(0.05)
        raise Refused("the browser didn't start: " + (self.folder / "chromium.log").read_text(errors="replace")[-400:])

    async def clipboard(self) -> dict:
        """What this browser's clipboard holds, read by a paste into an empty page of Fire's own: no site gets to read it."""
        async with self._reading:
            if self._reader is None:
                target = (await self.cdp.command("Target.createTarget", {"url": "about:blank", "newWindow": True, "background": True}))["targetId"]
                self._reader = (await self.cdp.command("Target.attachToTarget", {"targetId": target, "flatten": True}))["sessionId"]
                await self.cdp.command("Emulation.setFocusEmulationEnabled", {"enabled": True}, self._reader)
            taken = self.cdp.send("Runtime.evaluate", {"expression": PASTED, "awaitPromise": True, "returnByValue": True}, self._reader)
            bit = desktop.for_system(mac=4, windows=2, linux=2)
            for kind in ("rawKeyDown", "keyUp"):
                self.cdp.send("Input.dispatchKeyEvent", {"type": kind, "key": "v", "code": "KeyV", "modifiers": bit, "windowsVirtualKeyCode": 86,
                                                         **({"commands": ["paste"]} if kind == "rawKeyDown" else {})}, self._reader)
            return (await taken)["result"].get("value") or {}

    async def inside(self, frame: str) -> str | None:
        """Fire's session in another site's frame (Chromium runs it apart); None when it has no part of its own."""
        if frame not in self._frames:
            try:
                got = await self.cdp.command("Target.attachToTarget", {"targetId": frame, "flatten": True}, timeout=5)
            except Refused:
                return None
            self._frames[frame] = got["sessionId"]
        return self._frames[frame]

    def _event(self, method: str, params: dict, session: str | None) -> None:
        if session is not None:
            if session == self.films.session:
                self.films.event(method, params)
            elif (page := self.by_session.get(session)) is not None:
                page.event(method, params, session)
            return
        if method in ("Target.targetCreated", "Target.targetInfoChanged"):
            info = params["targetInfo"]
            if info["type"] != "page":
                return
            target = info["targetId"]
            if (page := self.owner.get(target)) is not None:
                page.titles[target] = (info.get("url") or "", info.get("title") or "")
                if method == "Target.targetInfoChanged" and target == page.target:
                    self.task(page.tell_state())
            elif (opener := self.owner.get(info.get("openerId") or "")) is not None:
                self.task(opener.take(target))
            elif method == "Target.targetCreated" and info.get("url") != "about:blank" and not info["url"].startswith(FILMS):
                self.task(self.unnamed(target))
        elif method == "Target.targetDestroyed":
            self._frames.pop(params["targetId"], None)
            if (page := self.owner.get(params["targetId"])) is not None:
                page.gone(params["targetId"])
        elif method == "Browser.downloadWillBegin":
            page = next((page for page in self.chats.values() if params["frameId"] in page.frames or params["frameId"] in page.targets), None)
            self.downloads[params["guid"]] = {"name": Path(params["suggestedFilename"]).name or "download", "page": page,
                                              "began": time.monotonic(), "state": "inProgress"}
        elif method == "Browser.downloadProgress" and params["state"] != "inProgress" and (held := self.downloads.get(params["guid"])):
            held["state"] = params["state"]
            if params["state"] != "completed":
                return
            held["path"] = str(self._by_name(params["guid"], held["name"]))
            if held["page"] and (viewer := next(reversed(held["page"].viewers), None)):
                viewer.say(t="download", id=params["guid"], name=held["name"])

    async def unnamed(self, target: str) -> None:
        """A link pressed with the middle button or a key held opens a page, and Chromium doesn't say from which: it is the
        chat's whose page the person pressed just now."""
        page = max(self.chats.values(), key=lambda page: page.used, default=None)
        if page is None or time.monotonic() - page.used > THEIRS_S:
            return
        await asyncio.sleep(0.3)  # one that Fire or an agent opened has its owner by then
        if target not in self.owner:
            await page.take(target)

    def _by_name(self, guid: str, name: str) -> Path:
        """A file that came, under its own name: an agent reads it there, and its ending says what it is."""
        came = self.folder / "downloads" / guid
        place = self.folder / "downloads" / guid[:8] / name
        try:
            place.parent.mkdir(exist_ok=True)
            os.replace(came, place)
        except OSError:
            return came
        return place

    def downloaded(self, guid: str) -> tuple[Path, str] | None:
        held = self.downloads.get(guid)
        return (Path(held["path"]), held["name"]) if held and held.get("path") else None

    async def end_helpers(self) -> None:
        """Each chat's agent leaves a helper waiting for its next call: told to end, by its own word for it."""
        def end(name: str) -> None:
            env = {key: value for key, value in os.environ.items() if not key.startswith(("AGENT_BROWSER_", "FIRE_"))} | {
                "AGENT_BROWSER_CONFIG": str(self.folder / "helper.json"), "AGENT_BROWSER_NAMESPACE": HELPERS,
                "AGENT_BROWSER_SESSION": name, "AGENT_BROWSER_SOCKET_DIR": str(self.sockets)}
            with contextlib.suppress(OSError, subprocess.SubprocessError):
                subprocess.run([str(self.programs.path("helper")), "close"], env=env, timeout=5, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

        waiting = [kept.stem for kept in (self.sockets / "namespaces" / HELPERS / "run").glob("*.pid")]
        await asyncio.gather(*(asyncio.to_thread(end, name) for name in waiting))

    async def close(self) -> None:
        self.programs.stop()
        await self.end_helpers()
        for task in list(self._tasks):
            task.cancel()
        if self.cdp is not None and not self.cdp.closed.is_set():
            with contextlib.suppress(Refused):
                await self.cdp.command("Browser.close", timeout=5)
            await self.cdp.close()
        if self.process is not None:
            with contextlib.suppress(subprocess.TimeoutExpired):
                await asyncio.to_thread(self.process.wait, 10)
            if self.process.poll() is None:
                self.process.kill()
