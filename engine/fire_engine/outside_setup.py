"""Fire set up from outside, so the person's own AI does it and they never see setup's page: the engine half of the
``setup`` command in Fire's connect folder (``setup_command.py``).

    GET  /api/first-run/outside          where it stands; the command and the page both read this
    POST /api/first-run/outside          {"app", "voice", "addOn"?}  the command's one press, and every look again after it
    GET  /api/first-run/outside/voices   each voice and everything it would download here; changes nothing

It does what pressing Connect in setup does, through the same code: the voice's downloads start (listening, Light, then
Better), and that one built-in app connects (``ConnectionSetup.connect``). Setup's page stays away, and the page takes the
voice (OutsideSetup.tsx). Nothing more: no chat, no message, no microphone; those are the person's, whenever they like.

**Only on a Fire nobody has set up.** One record (``<state>/outside_setup.json``) says which app and voice this first
setup is for, so the same command carries on where it was, after a cut or a restart. Once that app is connected, or when
an app was connected or a voice brought any other way, a call changes nothing and says so.

**Claude Code.** ``/api/homes/claude-code/connect`` refuses an agent since the day connecting began to send a message
on the person's Claude account: an agent must not spend it, or bring Claude Code in, unasked. That stays.
This path alone connects it for an agent, because the person asked for this setup by giving their AI the line, it names
the app, and it works once.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import time
from pathlib import Path
from typing import Callable

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine.boxes.said import why
from fire_engine import acp_agents, box_catalog, desktop_platform, first_run, language_addon
from fire_engine.connection_setup import FINISHED_IN_APP, NAMES, REASONS, SIGNING_WINDOW, ConnectionSetup, own_words, sign_in, signing_delay
from fire_engine.connections import rescan

logger = logging.getLogger(__name__)

#: A page that opens within this of the app connecting may have been told to show setup just before: it closes it.
RECENT_S = 30.0
#: The steps Fire is busy with itself; any other step waits for the person.
WORKING = ("joining", "checking-access", "installing", "updating")


class Refused(Exception):
    def __init__(self, status: int, code: str, **more) -> None:
        super().__init__(code)
        self.status, self.body = status, {"ok": False, "code": code, **more}


# ── the voices ──────────────────────────────────────────────────────────────


def voice_parts() -> list[dict]:
    mac = first_run.sense_mac()
    return first_run.alpha_parts(float(mac.get("memoryGb") or 0), box_catalog.CATALOG)


def voice_plan(choice: str, chosen_language: str | None = None, add_on: bool | None = None) -> dict:
    """What setup's page brings for Light or Better on this machine (``first_run.setup_pick``, the same answer).
    ``add_on``: with the language add-on or without; None: as the page ticks it. ``bytes`` is everything still to
    download, the Python packages included."""
    voices = [part for part in voice_parts() if part["kind"] == "voice"]
    part = next((item for item in voices if item["id"] == choice), None)
    if part is None:
        raise Refused(400, "unknown-voice", voices=[item["id"] for item in voices])
    if not part["canRun"]:
        raise Refused(409, "voice-too-big", voice=choice, label=part["label"])
    mac = first_run.sense_mac()
    add_on = language_addon.ticked(mac.get("languages")) if add_on is None else add_on and bool(language_addon.codes())
    with language_addon.as_if(add_on):
        answer = first_run.setup_pick(choice, mac, chosen_language=chosen_language)
    plan = answer["installation"]
    return {"id": part["id"], "label": part["label"], "box": part["box"], "boxes": answer["boxes"], "models": answer["picked"],
            "need": answer["need"], "pipeline": answer["choice"]["pipeline"], "addOn": add_on,
            "bytes": plan.get("totalBytes", 0), "error": plan.get("error")}


def voices_here(chosen_language: str | None = None) -> list[dict]:
    """Each voice with everything it would download here: ``bytes`` without the language add-on, ``addOnBytes`` what that
    adds to it."""
    out = []
    for part in voice_parts():
        if part["kind"] != "voice":
            continue
        try:
            alone, whole = (voice_plan(part["id"], chosen_language, add_on) for add_on in (False, True))
            out.append({**{key: alone[key] for key in ("id", "label", "bytes", "error")}, "addOnBytes": whole["bytes"] - alone["bytes"]})
        except Refused as refused:
            out.append({"id": part["id"], "label": part["label"], "bytes": 0, "addOnBytes": 0, "error": refused.body["code"]})
    return out


# ── the record ──────────────────────────────────────────────────────────────


class OutsideSetup:
    """The engine's one setup from outside, shared by every door. ``changed`` tells the pages to read it again."""

    def __init__(self, state_root: Path, setup: ConnectionSetup, *, changed: Callable[[], None] = lambda: None) -> None:
        self.path = Path(state_root) / "outside_setup.json"
        self.setup, self.changed = setup, changed
        self.record = self._read()
        self.asked = False  # the command ran since this engine started
        self.task: asyncio.Task | None = None
        self.error: str | None = None
        self.lock = asyncio.Lock()
        self.app = None  # Fire's own app, once mounted: its chats' language

    def _read(self) -> dict | None:
        try:
            body = json.loads(self.path.read_text())
        except (OSError, ValueError):
            return None
        return body if isinstance(body, dict) and body.get("app") in NAMES else None

    def _keep(self, **changes) -> None:
        self.record = {**(self.record or {}), **changes}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.path.with_name(self.path.name + ".tmp")
        temp.write_text(json.dumps(self.record, indent=1) + "\n")
        os.replace(temp, self.path)
        self.changed()

    def _linked(self) -> bool:
        """Whether the record's app has been connected (its entry is here, or Orca's switch is on)."""
        app = self.record["app"]
        if app == "orca":
            home = self.setup.homes.orca_home
            return home is not None and home.on
        return bool(self.setup._owned(app))

    def holds(self) -> bool:
        """Whether setup's page stays away: this setup is under way. One left unfinished before this engine started,
        with nothing connected, gives the page back."""
        return self.record is not None and (bool(self.record.get("done")) or self.asked or self._linked())

    # ── what stands in the way ──

    @staticmethod
    def _app(app: str, rows: list[dict]) -> str:
        key = app.strip().lower()
        if key in NAMES and acp_agents.shown(key):
            return key
        here = [{"id": row["id"], "name": row["name"]} for row in rows if row["id"] in NAMES and row.get("action") not in ("install", "retry-install")]
        raise Refused(404, "unknown-app", app=app, here=here)

    def _refuse_if_set_up(self, rows: list[dict]) -> None:
        own = self.record["app"] if self.record else None
        taken = next((row["name"] for row in rows if row["state"] != "available" and row["id"] != own), None)
        if taken or (self.record is None and not first_run.is_fresh(rows, saved_before=False)):
            raise Refused(409, "already-set-up", connected=taken)

    async def _refuse_if_missing(self, key: str) -> None:
        """An app that isn't on this machine, or whose own first step comes before Fire can reach it."""
        setup = self.setup
        if key == "orca":
            home = setup.homes.orca_home
            if home is not None:
                await home.refresh(force=True)
            if home is None or home.status() == "absent":
                raise Refused(409, "app-missing", app=key, name=NAMES[key], action="install")
        elif not await asyncio.to_thread(setup._program, key):
            library = setup.homes.library
            shipped = library.shipped.get(key) if library else None
            action = setup._missing_action(key, bool(shipped and await asyncio.to_thread(shipped.here)))
            raise Refused(409, "app-missing", app=key, name=NAMES[key], action=action,
                          reason=shipped.missing if shipped else REASONS.get(action, ""))

    # ── the press ──

    async def press(self, app: str, voice: str, start_boxes, chosen_language: str | None = None,
                    add_on: bool | None = None) -> None:
        """Start it, or carry on where it was. Refused, with nothing changed, unless this is Fire's first setup."""
        async with self.lock:
            rescan()
            rows = await self.setup.listing()
            key = self._app(app, rows)
            was = self.record
            if was and was.get("done"):
                if key != was["app"]:
                    raise Refused(409, "already-set-up", connected=NAMES[was["app"]])
                return
            self._refuse_if_set_up(rows)
            if was and key != was["app"] and self._linked():
                raise Refused(409, "already-set-up", connected=NAMES[was["app"]])
            await self._refuse_if_missing(key)
            # The voice and the add-on asked for first stay: their downloads are under way.
            plan = await asyncio.to_thread(voice_plan, was["voice"] if was else voice, chosen_language,
                                           was.get("addOn") if was else add_on)
            if plan["error"]:
                raise Refused(409, "voice-blocked", voice=plan["id"], label=plan["label"], reason=plan["error"])
            if was and key != was["app"]:  # the first one needed a step; the person goes with another
                if self.task is not None:
                    self.task.cancel()
                await self.setup.cancel(was["app"])
            self.asked, self.error = True, None
            self._keep(app=key, voice=plan["id"], label=plan["label"], box=plan["box"], boxes=plan["boxes"],
                       models=plan["models"], need=plan["need"], pipeline=plan["pipeline"], addOn=plan["addOn"],
                       bytes=was["bytes"] if was else plan["bytes"], at=was["at"] if was else int(time.time()))
            if language_addon.codes():  # before the first boxes are picked
                language_addon.keep(plan["addOn"], on=plan["addOn"])
            if start_boxes is not None:
                for row in await start_boxes(plan["boxes"]):
                    if row.get("error"):
                        logger.warning("outside setup: %s didn't start: %s", row["id"], row["error"])
            if not self._linked() and (self.task is None or self.task.done()):
                self.task = asyncio.create_task(self._connect(key), name="fire-outside-setup")

    async def _connect(self, key: str) -> None:
        """Setup's own Connect. An app that asked for a step is looked at again; one Fire is busy with is left to it."""
        setup = self.setup
        try:
            if key in setup.pending and key not in setup.jobs:
                await setup.resume(key)
            elif key not in setup.jobs:
                status, body = await setup.connect(key)
                if status != 200:
                    self.error = str(body.get("error") or "It didn’t connect.")
            if setup.pending.get(key, (None,))[0] in FINISHED_IN_APP:
                # Fire connects it by itself once the person is done: looked at every second or two for a while.
                setup.signing[key] = time.monotonic() + SIGNING_WINDOW
                setup.next_check[key] = min(setup.next_check.get(key, float("inf")), time.monotonic() + signing_delay(key))
                setup._schedule()
        except (OSError, TimeoutError, RuntimeError, ValueError) as exc:
            logger.exception("outside setup: %s didn't connect", key)
            self.error = why(exc, "It didn’t connect")
        finally:
            setup.changed()
            self.changed()

    # ── where it stands ──

    def _connection(self, rows: list[dict]) -> dict:
        key = self.record["app"]
        if self.task is not None and not self.task.done():
            return {"state": "connecting"}
        row = next((r for r in rows if r["id"] == key), None) or {}
        action, reason = row.get("action"), row.get("reason") or ""
        if action in WORKING:
            return {"state": "connecting"}
        if row.get("state") == "connected" and not action:
            return {"state": "connected"}
        if action and action not in ("connect", "reconnect"):
            return {"state": "step", "action": action, "reason": reason, **({"details": row["details"]} if row.get("details") else {}),
                    **({"command": self._sign_in(key), "how": own_words(key, action, "reason") or ""}
                       if action == "sign-in" else {})}
        if row.get("state") in ("starting", "waiting", "reconnecting"):  # with why, while Fire tries again after a failure
            return {"state": "connecting", **({"reason": reason} if row.get("cause") else {})}
        if row.get("state") == "unreachable":
            return {"state": "failed", "reason": reason, **({"details": row["details"]} if row.get("details") else {})}
        return {"state": "failed", "reason": self.error or ""} if self.error or self.asked else {"state": "stopped"}

    def _sign_in(self, key: str) -> str | None:
        """The app's own sign-in as a terminal line, for the person; the program by its path where its name won't do."""
        program = self.setup._program(key)
        login = {"codex": ["login"], "claude-code": ["auth", "login"]}.get(key)
        if login is None:
            login = (sign_in(key).get("login") or {}).get("args")
        if not program or login is None:
            return None
        name = Path(program).name
        return desktop_platform.command_line([name if shutil.which(name) == program else program, *login])

    def _download(self) -> dict:
        """The voice on its way: ``coming`` (with its percent, or none once every byte is in: ``step`` says what is
        left), ``ready`` or ``failed``, and whether Fire listens and speaks with Light meanwhile. The one answer every
        place reads (``voice_ready.py``), for the voice they chose."""
        from fire_engine import voice_ready
        from fire_engine.boxes import tiers

        speech = getattr(self.app.state, "chat_speech", None) if self.app is not None else None
        now = voice_ready.answer(self.record["pipeline"], speech.default_language() if speech is not None else None)
        if now["state"] in ("failed", "missing"):
            return {"state": "failed", "error": now["error"] or "It was stopped.", "percent": None, "step": None, "talks": False}
        ready = now["state"] == "ready"
        return {"state": "ready" if ready else "coming", "error": None, "percent": now["percent"],
                "step": None if ready else now["state"], "talks": (now["works"] or {}).get("id") == tiers.data()["light"]}

    def _finish(self) -> None:
        """The app is connected: this setup is over, and kept as setup's own page keeps its pick."""
        first_run.remember(self.record["need"], [], models=self.record["models"])
        self._keep(done=int(time.time()))
        logger.info("outside setup: done; %s is connected", self.record["app"])

    async def status(self) -> dict:
        if self.record is None:
            return {"state": "none"}
        connection = self._connection(await self.setup.listing())
        if connection["state"] == "connected" and not self.record.get("done"):
            self._finish()
        was = self.record
        return {"state": "done" if was.get("done") else "going" if self.holds() else "left",
                "recent": 0 <= time.time() - (was.get("done") or 0) < RECENT_S, "at": was["at"],
                "app": {"id": was["app"], "name": NAMES[was["app"]]}, "voice": was["voice"], "label": was["label"], "addOn": bool(was.get("addOn")),
                "bytes": was["bytes"], "pipeline": was["pipeline"], "connection": connection,
                "tools": self.setup.tools(was["app"]) if connection["state"] == "connected" else None,
                "download": await asyncio.to_thread(self._download)}

    async def close(self) -> None:
        if self.task is not None:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)

    # ── the routes ──

    def mount(self, app) -> None:
        self.app = app

        def refused(request: Request) -> bool:
            origin = request.headers.get("origin")
            return (request.headers.get("x-fire-action") != "1"
                    or request.url.hostname not in ("127.0.0.1", "localhost", "::1", "testserver")
                    or bool(origin and origin != str(request.base_url).rstrip("/")))

        def language(request: Request) -> str | None:
            return first_run._chosen_language(getattr(request.app.state, "chat_speech", None))

        async def body_of(request: Request) -> dict:
            try:
                body = await request.json()
            except ValueError:
                body = None
            return body if isinstance(body, dict) else {}

        @app.get("/api/first-run/outside")
        async def outside_status():
            return await self.status()

        @app.get("/api/first-run/outside/voices")
        async def outside_voices(request: Request):
            here = await asyncio.to_thread(voices_here, language(request))
            machine = await asyncio.to_thread(first_run.sense_mac)
            return {"voices": here, "languageAddOn": language_addon.view(machine.get("languages"))}

        @app.post("/api/first-run/outside")
        async def outside_press(request: Request):
            if refused(request):
                return JSONResponse({"ok": False, "code": "forbidden"}, status_code=403)
            body = await body_of(request)
            add_on = body.get("addOn")
            if not isinstance(body.get("app"), str) or not isinstance(body.get("voice"), str) or not (add_on is None or type(add_on) is bool):
                return JSONResponse({"ok": False, "code": "bad-request"}, status_code=400)
            try:
                await self.press(body["app"], body["voice"], getattr(request.app.state, "start_voice_boxes", None),
                                 language(request), add_on)
            except Refused as no:
                return JSONResponse(no.body, status_code=no.status)
            return {"ok": True, **await self.status()}


__all__ = ["OutsideSetup", "Refused", "voice_plan", "voices_here"]
