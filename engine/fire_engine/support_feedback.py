"""The one report a person can choose to send. It reaches the makers as a mail; nothing of it is kept.

An agent, and the page, may read the facts (``GET /api/help/facts``). Only the person's own window opens and sends a
report: opening freezes the text it shows (support_text.py), and Send sends that, the person's words and, if they gave one,
the address to answer at. Nothing else, and never twice."""
from __future__ import annotations

import asyncio
from collections import OrderedDict
import json
import os
import re
import time
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, HTTPSHandler, Request as OutboundRequest
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request

from fire_engine import desktop_platform, speech_numbers, support_facts, support_text

#: Where an installed release sends, and the file only a release has. A checkout and a test have neither, so no address.
RELEASED = "https://www.elementarycomplexity.com/api/fire/report"
RELEASE = support_facts.ENGINE.parent / "web" / "release.json"


def endpoint(value: str | None) -> str | None:
    if not value or any(character.isspace() for character in value):
        return None
    try:
        address = urlsplit(value)
        if (address.scheme == "https" and address.hostname and not address.username and not address.password
                and not address.query and not address.fragment and address.path
                and (address.port is None or 1 <= address.port <= 65535) and len(value) <= 1024):
            return value
    except ValueError:
        pass
    return None


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def inbox(env=os.environ) -> str | None:
    """Where a report goes: ``FIRE_FEEDBACK_URL`` when set, else ``RELEASED`` in an installed release, else nowhere."""
    return endpoint(env.get("FIRE_FEEDBACK_URL", RELEASED if env.get("FIRE_PAYLOAD_VERSION", "").strip() and RELEASE.is_file() else None))


def send_feedback(destination: str, payload: dict) -> None:
    """A 200 is sent; anything else is an OSError."""
    data = json.dumps(payload, ensure_ascii=False).encode()
    request = OutboundRequest(destination, data=data, headers={"Content-Type": "application/json"})
    secure = HTTPSHandler(context=desktop_platform.download_tls_context())
    with build_opener(NoRedirect(), secure).open(request, timeout=15) as result:
        if result.status != 200:
            raise OSError(f"the inbox answered {result.status}")


MESSAGE_MAX, ADDRESS_MAX = 8000, 254
#: How long an opened report can be sent as it was shown, and how many are kept open.
OPEN_S, OPEN_MOST = 3600, 8


def written(body: dict) -> dict:
    """What the person wrote, checked: what happened, and where to answer them when they filled that in."""
    message, address = body.get("message"), body.get("answerTo", "")
    if not isinstance(message, str) or not message.strip() or len(message) > MESSAGE_MAX or "\x00" in message:
        raise ValueError("Say what happened")
    if not isinstance(address, str) or len(address) > ADDRESS_MAX or address.strip() and not re.fullmatch(r"[^\s@]+@[^\s@]+", address.strip()):
        raise ValueError("Check the email")
    return {"message": message, **({"answerTo": address.strip()} if address.strip() else {})}


class Reports:
    def __init__(self, destination: str | None, transport=send_feedback):
        self.destination = destination
        self.transport = transport
        self.lock = asyncio.Lock()
        self.opened: OrderedDict[str, tuple[float, str]] = OrderedDict()

    def open(self, facts: dict) -> dict:
        now = time.monotonic()
        self.opened = OrderedDict((key, one) for key, one in self.opened.items() if one[0] > now)
        while len(self.opened) >= OPEN_MOST:
            self.opened.popitem(last=False)
        identifier = uuid4().hex
        shown = support_text.report(facts)
        self.opened[identifier] = (now + OPEN_S, shown)
        return {"id": identifier, "destination": self.destination, "report": shown}

    async def send(self, body: dict) -> None:
        words = written(body)
        if self.destination is None:
            raise ValueError("Can’t be sent from here")
        until, shown = self.opened.get(body["id"], (0.0, ""))
        if until <= time.monotonic():
            raise ValueError("Open the report again")
        del self.opened[body["id"]]  # one try: after an answer that never came, the person decides again
        # The inbox makes the mail of ``message``, with the address and ``facts`` under it: the whole text goes in the first.
        await asyncio.to_thread(self.transport, self.destination, {
            **words, "message": f"{words['message'].strip()}\n\n{shown}", "facts": {"format": support_facts.FORMAT}})


def mount(app: FastAPI, *, destination=None, transport=send_feedback, facts=support_facts.report):
    speech_numbers.keep_in(app.state.chat_voices.state_root)
    surface = lambda: getattr(app.state, "surface", None)  # noqa: E731 - mounted after this
    speech_numbers.in_front = lambda: surface().in_front() if surface() is not None else None

    def owner(request: Request) -> Reports:
        if "authorization" in request.headers or getattr(app.state.lane, "allowed", None) is not None:
            raise HTTPException(403, "Only the user can, in Fire’s own window.")
        store = getattr(app.state, "support_reports", None)
        if store is None:
            store = Reports(endpoint(destination) or inbox(), transport)
            app.state.support_reports = store
        return store

    @app.get("/api/help/facts")
    async def read_facts():
        return {"facts": await facts(app)}

    @app.post("/api/help/report")
    async def open_report(request: Request, body: dict | None = None):
        """``microphone``: what the browser says of its permission, from a page that isn't in the desktop app."""
        store = owner(request)
        browser = (body or {}).get("microphone")
        return store.open(await facts(app, browser if isinstance(browser, str) else None))

    @app.post("/api/help/report/send")
    async def send_report(request: Request, body: dict):
        store = owner(request)
        if set(body) - {"id", "message", "answerTo", "confirmed"} or not isinstance(body.get("id"), str) or body.get("confirmed") is not True:
            raise HTTPException(422, "Confirm the report.")
        async with store.lock:
            try:
                await store.send(body)
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from None
            except OSError:
                raise HTTPException(502, "Maybe not sent") from None
        return {"sent": True}
