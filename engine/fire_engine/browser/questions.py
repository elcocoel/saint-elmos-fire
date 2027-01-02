"""What a page asks the person: its own dialogs, a name and a password, and the use of a camera, a place or notifications.

One form for all of them, as Orca has it (main/browser page prompts): one question at a time, held until it is answered in
the page's tab. A question nobody answers ends by itself, and after one the person put away the page asks no more until
they do something on it. A password goes from the pane to Chromium and is kept nowhere.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable
from urllib.parse import urlsplit

from fire_engine.browser.cdp import Refused

FIRST_ASK = Path(__file__).with_name("first_ask.js").read_text(encoding="utf-8")
ASKS = "fireAsks"
#: As long as Orca holds a question nobody answers.
WAIT_S = 120.0
#: What a page may ask to use, by Chromium's name for it (Browser.setPermission).
USES = ("camera", "microphone", "geolocation", "notifications")
#: Only documents are held for a name and a password: a picture or a script of another site never asks.
HELD = {"patterns": [{"urlPattern": "*", "resourceType": "Document"}], "handleAuthRequests": True}


def origin_of(url: str) -> str:
    """The site an address is of, without a name or password in it; nothing for a page that has none."""
    parts = urlsplit(url or "")
    return f"{parts.scheme}://{parts.netloc.rpartition('@')[2]}" if parts.scheme in ("http", "https", "file") else ""


def without_password(url: str) -> str:
    """The address as it is shown and kept: a name and a password in it are not."""
    parts = urlsplit(url or "")
    return parts._replace(netloc=parts.netloc.rpartition("@")[2]).geturl() if "@" in parts.netloc else url


@dataclass(eq=False)
class Question:
    session: str
    said: dict                                # what the pane hears
    done: Callable[[dict], None]              # gets the pane's answer; {} when nobody gave one
    same: object = None                       # two of the same are one question
    id: str = field(default_factory=lambda: secrets.token_hex(6))
    clock: asyncio.TimerHandle | None = None


class Questions:
    def __init__(self, page) -> None:
        self.page = page
        self.rows: list[Question] = []
        self.quiet = False                    # the person put one away: no more until they do something on the page

    @property
    def now(self) -> dict | None:
        """The question the pane shows."""
        return {"t": "asks", "id": self.rows[0].id, **self.rows[0].said} if self.rows else None

    def _tell(self) -> None:
        self.page.say(**(self.now or {"t": "answered"}))
        self.page.browser.waits(self.page.chat, bool(self.rows))

    def add(self, question: Question, *, first: bool = False) -> None:
        shown = self.rows[0] if self.rows else None
        self.rows.insert(0 if first else len(self.rows), question)
        if not first:
            question.clock = asyncio.get_running_loop().call_later(WAIT_S, self.end, question, {})
        if self.rows[0] is not shown:
            self._tell()

    def end(self, question: Question, answer: dict) -> None:
        if question not in self.rows:
            return
        shown = self.rows[0] is question
        self.rows.remove(question)
        if question.clock:
            question.clock.cancel()
        question.done(answer)
        if shown:
            self._tell()

    def answer(self, said: dict) -> None:
        """The pane's answer, to the question it was given for."""
        if self.rows and self.rows[0].id == said.get("id"):
            if self.rows[0].said["kind"] in ("auth", "use") and said.get("yes") is None:
                self.quiet = True
            self.end(self.rows[0], said)

    def drop(self, session: str | None = None) -> None:
        """The page went on or is gone. Its dialog is Chromium's to end."""
        for question in list(self.rows):
            if (session is None or question.session == session) and question.clock:
                self.end(question, {})

    # ── the page's own dialogs ──

    def dialog(self, params: dict, session: str) -> None:
        def done(answer: dict) -> None:
            if "yes" in answer:
                self.page.browser.cdp.send("Page.handleJavaScriptDialog", {
                    "accept": bool(answer["yes"]), **({"promptText": str(answer["text"])} if answer.get("text") is not None else {})}, session)

        self.add(Question(session, {"kind": params["type"], "text": params["message"], "said": params.get("defaultPrompt") or "",
                                    "from": origin_of(params.get("url") or "")}, done, same="dialog"), first=True)

    def dialog_over(self, session: str) -> None:
        for question in list(self.rows):
            if question.same == "dialog" and question.session == session:
                self.end(question, {})

    # ── a name and a password ──

    def auth(self, params: dict, session: str) -> None:
        challenge, number = params["authChallenge"], params["requestId"]
        send = self.page.browser.cdp.send

        def give(answer: dict) -> None:
            how = ({"response": "ProvideCredentials", "username": str(answer.get("name") or ""), "password": str(answer.get("password") or "")}
                   if answer.get("yes") else {"response": "CancelAuth"})
            send("Fetch.continueWithAuth", {"requestId": number, "authChallengeResponse": how}, session)

        if challenge.get("source") == "Proxy":
            send("Fetch.continueWithAuth", {"requestId": number, "authChallengeResponse": {"response": "Default"}}, session)
            return
        if self.quiet:
            give({})
            return
        again = number in self.page.tried     # the same request asks anew: what was typed didn't work
        self.page.tried = {number}
        self.add(Question(session, {"kind": "auth", "from": origin_of(challenge.get("origin") or ""), "again": again}, give))

    # ── what a page may use ──

    async def use(self, payload: str, context: int, session: str) -> None:
        """A page wants a camera, a place or notifications: the person is asked once a site, while the browser runs."""
        try:
            said = json.loads(payload)
            key, asked = str(said["key"]), list(said["wanted"])
        except (ValueError, KeyError, TypeError):
            return
        wanted = [name for name in USES if name in asked]
        browser = self.page.browser
        if not asked:  # the passkey came, or the page gave it up
            for row in [row for row in self.rows if row.same == key]:
                self.end(row, {})
            return

        def go_on() -> None:
            browser.cdp.send("Runtime.evaluate", {"expression": f"dispatchEvent(new Event({json.dumps(key)}))", "contextId": context}, session)

        tree = await browser.cdp.command("Page.getFrameTree", {}, session, timeout=5)
        site = origin_of(tree["frameTree"]["frame"].get("url") or "")
        if asked == ["passkey"]:  # given up, in Fire or for another browser: the page hears no. Put away: it waits on
            self.add(Question(session, {"kind": "passkey", "from": site}, lambda answer: go_on() if "yes" in answer else None, same=key))
            return
        wanted = [name for name in wanted if (site, name) not in browser.uses]
        if not wanted or not site or self.quiet:
            go_on()
            return
        same = (site, tuple(wanted))

        def done(answer: dict) -> None:
            browser.task(settle(answer.get("yes")))

        async def settle(yes) -> None:
            if yes is not None:
                for name in wanted:
                    with contextlib.suppress(Refused):
                        await browser.cdp.command("Browser.setPermission", {
                            "permission": {"name": name}, "setting": "granted" if yes else "denied", "origin": site}, timeout=5)
                        browser.uses[site, name] = bool(yes)
            go_on()

        if (held := next((row for row in self.rows if row.same == same), None)) is not None:
            first = held.done
            held.done = lambda answer: (first(answer), done(answer))
            return
        self.add(Question(session, {"kind": "use", "from": site, "wants": wanted}, done, same=same))
