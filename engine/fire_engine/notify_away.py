"""Alerts that reach the user away from this machine: the kinds the user picks in Fire's notification settings, sent
to the user's own Telegram bot, from the engine, whether or not a Fire window is open.

A door's alert (``Engine.notify``, fire_engine/doors.py) has a kind, ``<door>.<what>``: what its door file declares
under ``"alerts"`` (each with a label, and whether it goes away by default), and ``<door>.process`` for its programs
(fire_engine/door_processes.py). The user turns each kind on or off (``away`` in the notification preferences); a kind
the user has not set follows its door's default. Nothing leaves the machine until the user sets up a channel.

The channel is a Telegram bot the user owns (made with Telegram's @BotFather) and the chat it writes to (the user's
own numeric id, which the bot can message once the user has started a chat with it). Its token is kept in
``<state>/notification-away.json`` (owner-only) and never shown, logged or sent anywhere but Telegram. ``FIRE_TELEGRAM_API``
points the sender elsewhere (a test's fake Telegram).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import time
from collections import deque
from pathlib import Path

from fire_engine.desktop_platform import download_tls_context
from saint_elmo_kit.registry import write_private_text

logger = logging.getLogger(__name__)

TOKEN = re.compile(r"^\d{5,15}:[A-Za-z0-9_-]{30,80}$")   # Telegram's bot token form
CHAT = re.compile(r"^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$")
KIND = re.compile(r"^[a-z][a-z0-9_-]{0,31}\.[a-z][a-z0-9_]{0,31}$")
PER_MINUTE = 20          # at most this many messages a minute; more are dropped, and the drop is said in the next one
FILE = "notification-away.json"


def api_base() -> str:
    return (os.environ.get("FIRE_TELEGRAM_API") or "https://api.telegram.org").rstrip("/")


class Away:
    def __init__(self, state_root: Path) -> None:
        self.path = Path(state_root) / FILE
        self.sent: deque[float] = deque()
        self.dropped = 0
        self.last: dict | None = None    # the last send's outcome, for the settings page: {"at", "ok", "error"?}

    # ── the channel ──

    def _read(self) -> dict:
        try:
            saved = json.loads(self.path.read_text())
        except (OSError, ValueError):
            return {}
        return saved if isinstance(saved, dict) else {}

    def telegram(self) -> dict | None:
        tg = self._read().get("telegram")
        if isinstance(tg, dict) and TOKEN.match(str(tg.get("token", ""))) and CHAT.match(str(tg.get("chat", ""))):
            return tg
        return None

    def public(self) -> dict:
        """What the page may see: whether it is set and the chat, never the token."""
        tg = self.telegram()
        return {"telegram": {"set": tg is not None, **({"chat": tg["chat"]} if tg else {})}, "last": self.last}

    def set_telegram(self, value: dict | None) -> None:
        """``{"token", "chat"}`` to set, None to remove. ValueError on a malformed token or chat."""
        saved = self._read()
        if value is None:
            saved.pop("telegram", None)
        else:
            token, chat = str(value.get("token", "")).strip(), str(value.get("chat", "")).strip()
            if not token and (old := self.telegram()):
                token = old["token"]          # the chat changed, the token kept
            if not TOKEN.match(token) or not CHAT.match(chat):
                raise ValueError("token or chat")
            saved["telegram"] = {"token": token, "chat": chat}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        write_private_text(self.path, json.dumps(saved) + "\n")

    # ── sending ──

    def _post(self, tg: dict, text: str) -> tuple[bool, str | None]:
        import urllib.error
        import urllib.request

        body = json.dumps({"chat_id": tg["chat"], "text": text[:4000], "disable_web_page_preview": True}).encode()
        request = urllib.request.Request(f"{api_base()}/bot{tg['token']}/sendMessage", body,
                                         {"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=10, context=download_tls_context()) as response:
                answer = json.loads(response.read() or b"{}")
            return bool(answer.get("ok")), None if answer.get("ok") else str(answer.get("description", "refused"))[:200]
        except urllib.error.HTTPError as exc:   # Telegram's own words, never the URL (it holds the token)
            try:
                said = json.loads(exc.read() or b"{}").get("description")
            except ValueError:
                said = None
            return False, str(said or f"HTTP {exc.code}")[:200]
        except (urllib.error.URLError, OSError, ValueError) as exc:
            return False, type(exc).__name__

    async def send(self, text: str) -> tuple[bool, str | None]:
        tg = self.telegram()
        if tg is None:
            return False, "not set up"
        now = time.monotonic()
        while self.sent and now - self.sent[0] > 60:
            self.sent.popleft()
        if len(self.sent) >= PER_MINUTE:
            self.dropped += 1
            return False, "too many this minute"
        self.sent.append(now)
        if self.dropped:
            text = f"{text}\n({self.dropped} more not sent: too many in a minute)"
            self.dropped = 0
        ok, error = await asyncio.to_thread(self._post, tg, text)
        self.last = {"at": time.time(), "ok": ok, **({"error": error} if error else {})}
        if not ok:
            logger.warning("notify away: Telegram did not take it (%s)", error)
        return ok, error

    def wants(self, kind: str, chosen: dict, default: bool) -> bool:
        return self.telegram() is not None and bool(chosen.get(kind, default))


def kinds_of(door: str, title: str | None, declared: dict | None, has_processes: bool) -> list[dict]:
    """A door's alert kinds for the settings page: its declared ones, then its programs'."""
    out = []
    for what, spec in (declared or {}).items():
        out.append({"key": f"{door}.{what}", "door": title or door, "label": spec["label"], "away": spec["away"]})
    if has_processes:
        out.append({"key": f"{door}.process", "door": title or door, "label": "Its programs stopped or keep failing",
                    "away": True})
    return out


def parse_alerts(raw) -> dict | None:
    """A door file's ``alerts``: {what: {"label", "away"}}; None when not valid (the door file is skipped)."""
    if not isinstance(raw, dict) or len(raw) > 32:
        return None
    out = {}
    for what, spec in raw.items():
        if not (isinstance(what, str) and KIND.match(f"x.{what}") and isinstance(spec, dict)
                and isinstance(spec.get("label"), str) and 0 < len(spec["label"]) <= 80
                and isinstance(spec.get("away", False), bool)):
            return None
        out[what] = {"label": spec["label"], "away": spec.get("away", False)}
    return out


__all__ = ["Away", "KIND", "kinds_of", "parse_alerts"]
