"""Fire's notification preferences and live feed, shared across connected apps."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import os
import re
import tempfile
import time
import uuid
from collections import deque
from pathlib import Path
from threading import Lock

from fastapi import Request, WebSocket
from fastapi.responses import JSONResponse, Response
from starlette.requests import HTTPConnection

from fire_engine import orca_live, voice_engines
from fire_engine.home_sections import orca_paired_environments
from fire_engine.notify_away import KIND
from fire_engine.orca_rpc import runtime_json_path
from saint_elmo_kit.registry import write_private_text

DEFAULTS = {
    "enabled": True, "finished": True, "needsInput": True, "error": True, "terminalBell": False, "terminalAttention": False,
    "alert": True,
    "system": True, "sound": True, "voice": True, "marks": True, "notifyHidden": False,
    "suppressFocused": True, "suppressInView": True, "preset": "system", "volume": 100, "apps": {}, "hosts": {},
    "away": {},  # alert kind (``<door>.<what>``) -> sent away from this machine (fire_engine/notify_away.py)
}
PRESETS = ("system", "two-tone", "bong", "thump", "blip", "sonar", "blop", "ding", "clack", "beep", "custom")
VOICE_LINES = {
    "finished": "An agent finished its task.", "needsInput": "An agent needs your input.",
    "error": "An agent ran into an error.", "test": "This is a test notification from Fire.",
}
SOUND_TYPES = {"audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/ogg", "audio/aiff", "audio/x-aiff"}
MAX_SOUND = 4 * 1024 * 1024
_LOCK = Lock()
SWITCHES = ("apps", "hosts", "away")


_MACHINE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}")
_NESTED_MACHINE = re.compile(r"nested:[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}/[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}")
_APP_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,31}")


def valid_host(value: object) -> bool:
    return isinstance(value, str) and bool(_MACHINE_ID.fullmatch(value) or _NESTED_MACHINE.fullmatch(value))


def valid_switches(key: str, value: object) -> bool:
    if not isinstance(value, dict) or len(value) > 256:
        return False
    return all(isinstance(name, str) and type(on) is bool and (
        bool(_APP_ID.fullmatch(name)) if key == "apps" else bool(KIND.match(name)) if key == "away" else valid_host(name)
    ) for name, on in value.items())


def paired_machines(runtime_file: Path) -> list[dict]:
    machines = []
    for row in orca_paired_environments(runtime_file):
        identity = "runtime:" + row["id"]
        if not row["id"] or not valid_host(identity):
            continue
        ssh = row["sshTargetId"]
        machines.append({"id": identity, "label": row["name"],
                         "aliases": [f"ssh:{ssh}"] if ssh and valid_host(f"ssh:{ssh}") else []})
    return machines


def validate(patch: dict) -> None:
    if not isinstance(patch, dict):
        raise ValueError()
    for key, value in patch.items():
        if key not in DEFAULTS:
            raise ValueError()
        if (type(DEFAULTS[key]) is bool and type(value) is not bool
                or key == "volume" and (type(value) is not int or not 0 <= value <= 100)
                or key == "preset" and value not in PRESETS
                or key in SWITCHES and not valid_switches(key, value)):
            raise ValueError()


class Preferences:
    def __init__(self, state_root: Path) -> None:
        self.path = state_root / "notification-preferences.json"
        self.sounds = state_root / "notification-sounds"

    def read(self) -> dict:
        try:
            saved = json.loads(self.path.read_text())
        except FileNotFoundError:
            return {**DEFAULTS, "apps": {}, "hosts": {}, "away": {}}
        if not isinstance(saved, dict) or saved.get("version") != 1:
            raise ValueError()
        values = saved["settings"]
        validate(values)
        return {**DEFAULTS, **values, "apps": dict(values.get("apps", {})), "hosts": dict(values.get("hosts", {})),
                "away": dict(values.get("away", {})),
                **({"customSound": saved["customSound"]} if "customSound" in saved else {})}

    def update(self, patch: dict, *, custom: dict | None = None) -> dict:
        validate(patch)
        with _LOCK:
            current = self.read()
            switches = {key: {**current[key], **patch.get(key, {})} for key in SWITCHES}
            current = {**current, **patch, **switches}
            validate(switches)
            metadata = custom or current.pop("customSound", None)
            current.pop("customSound", None)
            if current["preset"] == "custom" and not metadata:
                raise ValueError()
            saved = {"version": 1, "settings": current}
            if metadata:
                saved["customSound"] = metadata
            self.path.parent.mkdir(parents=True, exist_ok=True)
            write_private_text(self.path, json.dumps(saved) + "\n")
            return self.read()


class Feed:
    def __init__(self) -> None:
        self.epoch = uuid.uuid4().hex
        self.sequence = 0
        self.recent: deque[tuple[int, dict]] = deque(maxlen=128)
        self.listeners: set[asyncio.Event] = set()

    def publish(self, event: dict) -> None:
        if any(row["id"] == event["id"] for _, row in self.recent):
            return
        self.sequence += 1
        self.recent.append((self.sequence, event))
        self.wake()

    def wake(self) -> None:
        for reader in self.listeners:
            reader.set()

    def since(self, cursor: str | None) -> list[tuple[int, dict]]:
        if not cursor or not cursor.startswith(self.epoch + ":"):
            return []
        _, _, number = cursor.partition(":")
        if not 0 < len(number) <= 20 or not number.isascii() or not number.isdecimal():
            return []
        after = int(number)
        return [(seq, event) for seq, event in self.recent if seq > after]


def make_event(home: str, kind: str, native: str, at: int, source: str, **facts) -> dict:
    identity = hashlib.sha256(f"{home}\0{kind}\0{native}".encode()).hexdigest()
    return {"home": home, "id": identity, "kind": kind, "at": at, "source": source, **facts}


def event_host(event: dict) -> str:
    scope = event.get("scope") or {}
    execution = event.get("executionHost") or {}
    props = scope if isinstance(scope, dict) else {}
    metadata = execution if isinstance(execution, dict) else {}
    for host in (event.get("notificationSourceId"), event.get("workspaceExecutionHostId"), props.get("executionHostId"),
                 props.get("notificationSourceId"), metadata.get("id"), execution):
        if valid_host(host):
            return host
    return "local"


def orca_event(frame: dict, runtime: str | None) -> dict | None:
    if frame["type"] == "terminalBell":
        event = frame["frame"]
        native = event.get("notificationId")
        if isinstance(native, str) and type(event.get("emittedAt")) is int:
            return make_event("orca", "terminalBell", f"{runtime}:{native}", event["emittedAt"],
                              "notifications.subscribe", hidden=False, workspace=event.get("worktreeId") or "",
                              host=event_host(event),
                              **({"title": event["title"][:100]} if isinstance(event.get("title"), str) else {}))
        return None
    if frame["type"] != "turnCompletion":
        return None
    raw = frame["frame"]
    prompt = raw["type"] == "prompt"
    event = raw.get("prompt" if prompt else "completion") or {}
    kind = "needsInput" if prompt else {"success": "finished", "failure": "error"}.get(event.get("outcome"))
    chat, native = event.get("sessionId"), event.get("promptId" if prompt else "turnId")
    at = event.get("raisedAt" if prompt else "completedAt")
    if not kind or not isinstance(chat, str) or not isinstance(native, str) or type(at) not in (int, float):
        return None
    workspace = (event.get("scope") or {}).get("workspaceId")
    return make_event("orca", kind, f"{runtime}:{chat}:{native}", int(at),
                      "agentSession.subscribeTurnCompletions", chat=chat, hidden=False, host=event_host(event),
                      **({"workspace": workspace} if isinstance(workspace, str) else {}))


#: Orca's NOTIFICATION_MARKDOWN_SCAN_LIMIT (notification-options.ts): the page's body reads no further.
QUESTION_SCAN_LIMIT = 4096


def pending_question(status: object) -> str | None:
    """The question an Orca chat waits on, from its status record, as Orca's alert reads it
    (agent-turn-notification-fields.ts agentSessionPendingQuestionFields: ``awaitsBlockingQuestion.text``). An approval
    adds nothing, as in Orca. The page turns it into Orca's body (@elmo/orca-chat pendingQuestionNotificationBody)."""
    awaits = status.get("awaitsBlockingQuestion") if isinstance(status, dict) else None
    text = awaits.get("text") if isinstance(awaits, dict) else None
    return text[:QUESTION_SCAN_LIMIT] if isinstance(text, str) and text.strip() else None


def home_event(home: str, resource: str, before: dict | None, summary: dict, sequence: str | int) -> dict | None:
    from fire_engine.homes.supervisor import _folder, chat_id, short_title, tree_state

    meta = summary.get("_meta") or {}
    if before is None or meta.get("saint-elmo/check"):
        return None
    was, _ = tree_state(before)
    now, outcome = tree_state(summary)
    ending = meta.get("saint-elmo/lastTurn")
    identity = sequence
    if now == "blocked" and was != "blocked":
        kind = "needsInput"
    elif now == "done" and (was in ("working", "blocked", "waiting") or was != "done" and outcome == "failure"):
        if isinstance(ending, dict) and ending != (before.get("_meta") or {}).get("saint-elmo/lastTurn"):
            kind = {"complete": "finished", "error": "error"}.get(ending.get("state"))
            identity = ending.get("id") or sequence
            if not kind:
                return None
        else:
            kind = "error" if outcome == "failure" else "finished"
    else:
        return None
    tree = meta.get("saint-elmo/tree")
    workspace = (tree.get("workspace") if isinstance(tree, dict) else None) or _folder(summary)
    return make_event(home, kind, f"{resource}:{identity}", time.time_ns() // 1_000_000,
                      "root/sessionSummaryChanged", chat=chat_id(home, resource),
                      title=short_title(summary.get("title")), hidden=False, host=event_host(summary),
                      **({"workspace": f"{home}~{workspace}"} if workspace else {}))


class Module:
    name = "fire-notifications"

    def __init__(self, happened=lambda event: None) -> None:
        self.feed = Feed()
        self.happened = happened  # every event of a chat, for the phones too (fire_engine/phone_notify.py)
        self.homes = None
        self.lane = None

    def _orca(self, live, frame: dict) -> None:
        event = orca_event(frame, live.state.runtime_id)
        if event is not None:
            status = live.state.status.get(event.get("chat")) if event["kind"] == "needsInput" else None
            if question := pending_question(status):
                event["question"] = question
                if isinstance(status.get("agent"), str):
                    event["agent"] = status["agent"]
            chat_id = event.get("chat")
            hidden_chats = getattr(self.lane, "hidden_chats", None)
            event["hidden"] = bool(chat_id and hidden_chats and chat_id in hidden_chats.hidden_in("fire"))
            self.feed.publish(event)
            self.happened(event)

    def _home(self, home: str, resource: str, before: dict, summary: dict, sequence: str) -> None:
        event = home_event(home, resource, before, summary, sequence)
        if event is not None:
            self.feed.publish(event)
            self.happened(event)

    def start(self, app) -> None:
        orca_live.add_hook(self._orca)
        self.lane = app.state.lane
        self.homes = getattr(app.state, "world_homes", None)
        if self.homes is not None:
            self.homes.summary_listeners.add(self._home)

    async def close(self) -> None:
        orca_live.remove_hook(self._orca)
        if self.homes is not None:
            self.homes.summary_listeners.discard(self._home)

    def mount(self, app) -> None:
        preferences = Preferences(app.state.chat_voices.state_root)
        app.state.notification_feed = self.feed

        def can_use_notifications(request: HTTPConnection) -> bool:
            return "authorization" not in request.headers and app.state.lane.allowed is None

        app.state.can_use_notifications = can_use_notifications

        def refused(request: Request):
            if not can_use_notifications(request):
                return JSONResponse({"error": "Notification controls are for the person using Fire."}, status_code=403)
            return None

        @app.get("/api/notifications")
        async def read(request: Request):
            if (denied := refused(request)) is not None:
                return denied
            try:
                return preferences.read()
            except (KeyError, ValueError, OSError):
                return JSONResponse({"error": "Notification settings didn’t load"}, status_code=500)

        @app.post("/api/notifications")
        async def save(request: Request):
            if (denied := refused(request)) is not None:
                return denied
            try:
                settings = preferences.update(await request.json())
            except (KeyError, ValueError):
                return JSONResponse({"error": "Invalid notification settings."}, status_code=400)
            except OSError:
                return JSONResponse({"error": "Not saved"}, status_code=500)
            self.feed.wake()
            return settings

        @app.get("/api/notifications/away")
        async def away_read(request: Request):
            """Away from this machine: the channel (never its token), the last send, and the alert kinds of the doors
            open now, each with whether it goes away (the user's choice, else its door's suggestion)."""
            if (denied := refused(request)) is not None:
                return denied
            away = getattr(app.state, "away", None)
            if away is None:
                return JSONResponse({"error": "Not offered here."}, status_code=404)
            chosen = preferences.read().get("away") or {}
            kinds = [{**kind, "on": bool(chosen.get(kind["key"], kind["away"]))}
                     for rows in (getattr(app.state, "door_alerts", None) or {}).values() for kind in rows]
            return {**away.public(), "kinds": kinds}

        @app.post("/api/notifications/away")
        async def away_save(request: Request):
            """``{"telegram": {"token", "chat"}}`` sets the channel (an empty token keeps the one saved);
            ``{"telegram": null}`` removes it."""
            if (denied := refused(request)) is not None:
                return denied
            away = getattr(app.state, "away", None)
            try:
                body = await request.json()
                if away is None or not isinstance(body, dict) or "telegram" not in body:
                    raise ValueError()
                away.set_telegram(body["telegram"] if isinstance(body["telegram"], dict) else None)
            except (ValueError, KeyError):
                return JSONResponse({"error": "Check the token and chat ID"}, status_code=400)
            except OSError:
                return JSONResponse({"error": "Not saved"}, status_code=500)
            return await away_read(request)

        @app.post("/api/notifications/away/test")
        async def away_test(request: Request):
            if (denied := refused(request)) is not None:
                return denied
            try:
                body = await request.json()
            except ValueError:
                body = None
            away = getattr(app.state, "away", None)
            if away is None or not isinstance(body, dict) or body.get("confirmed") is not True:
                return JSONResponse({"error": "Confirm the test message."}, status_code=400)
            ok, error = await away.send("A test from Fire")
            return {"ok": ok, **({"error": error} if error else {})}

        @app.get("/api/notifications/machines")
        async def machines(request: Request):
            if (denied := refused(request)) is not None:
                return denied
            rpc = getattr(app.state.lane._chat, "rpc", None)
            path = getattr(rpc, "runtime_json", None) or runtime_json_path()
            return {"machines": await asyncio.to_thread(paired_machines, path)}

        @app.get("/api/notifications/history")
        async def history(request: Request):
            if (denied := refused(request)) is not None:
                return denied
            return {"notices": [event for _, event in reversed(self.feed.recent)]}

        @app.post("/api/notifications/test")
        async def test(request: Request):
            if (denied := refused(request)) is not None:
                return denied
            try:
                body = await request.json()
            except ValueError:
                body = None
            if not isinstance(body, dict) or body.get("confirmed") is not True:
                return JSONResponse({"error": "Confirm the test notification."}, status_code=400)
            return make_event("fire", "test", uuid.uuid4().hex, time.time_ns() // 1_000_000, "settings", hidden=False)

        @app.websocket("/api/notifications/socket")
        async def socket(websocket: WebSocket):
            """The settings, then every notice after the page's cursor. A WebSocket, not another event stream: each
            Fire page already holds two of the browser's six connections per host (its lease and chat streams)."""
            if not can_use_notifications(websocket):
                await websocket.close(code=1008, reason="Notification controls are for the person using Fire.")
                return
            await websocket.accept()
            cursor = websocket.query_params.get("after")
            last = cursor if cursor and cursor.startswith(self.feed.epoch + ":") else f"{self.feed.epoch}:{self.feed.sequence}"
            reader = asyncio.Event()
            self.feed.listeners.add(reader)

            async def down(last: str):
                settings = None
                try:
                    while True:
                        reader.clear()
                        current = preferences.read()
                        if current != settings:
                            settings = current
                            await websocket.send_text(json.dumps({"type": "settings", "settings": settings}))
                        for sequence, event in self.feed.since(last):
                            last = f"{self.feed.epoch}:{sequence}"
                            await websocket.send_text(json.dumps({"type": "notice", "cursor": last, "notice": event}))
                        try:
                            await asyncio.wait_for(reader.wait(), 15)
                        except TimeoutError:
                            pass
                except Exception:  # unreadable settings or a failed send: close, and the page reconnects
                    with contextlib.suppress(Exception):
                        await websocket.close(code=1011)

            sender = asyncio.create_task(down(last), name="fire-notifications")
            try:
                while (await websocket.receive())["type"] != "websocket.disconnect":
                    pass  # the page sends nothing; this notices it leaving
            finally:
                sender.cancel()
                self.feed.listeners.discard(reader)

        @app.post("/api/notifications/sound")
        async def upload_sound(request: Request):
            if (denied := refused(request)) is not None:
                return denied
            if request.query_params.get("confirmed") != "true":
                return JSONResponse({"error": "Confirm the custom sound."}, status_code=400)
            mime = request.headers.get("content-type")
            name = request.query_params.get("name", "").strip()
            if mime not in SOUND_TYPES or not name or len(name) > 160 or "/" in name or "\\" in name:
                return JSONResponse({"error": "Choose an audio file"}, status_code=400)
            data = bytearray()
            async for chunk in request.stream():
                data.extend(chunk)
                if len(data) > MAX_SOUND:
                    return JSONResponse({"error": "Choose one under 4 MB"}, status_code=413)
            if not data:
                return JSONResponse({"error": "This file is empty"}, status_code=400)
            digest = hashlib.sha256(data).hexdigest()
            try:
                preferences.sounds.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=preferences.sounds, delete=False) as upload:
                    try:
                        upload.write(data)
                        upload.close()
                        os.replace(upload.name, preferences.sounds / digest)
                    finally:
                        Path(upload.name).unlink(missing_ok=True)
                settings = preferences.update({"preset": "custom"}, custom={"name": name, "mime": mime, "id": digest})
            except OSError:
                return JSONResponse({"error": "Sound not saved"}, status_code=500)
            self.feed.wake()
            return settings

        @app.get("/api/notifications/sound")
        async def custom_sound(request: Request):
            if (denied := refused(request)) is not None:
                return denied
            metadata = preferences.read().get("customSound") or {}
            key = metadata.get("id", "")
            if not re.fullmatch(r"[0-9a-f]{64}", key):
                return Response(status_code=404)
            try:
                data = (preferences.sounds / key).read_bytes()
            except FileNotFoundError:
                return Response(status_code=404)
            return Response(data, media_type=metadata["mime"], headers={"Cache-Control": "no-store"})

        voice_cache: dict[tuple[str, str, str], bytes] = {}

        @app.get("/api/notifications/voice/{kind}")
        async def voice(request: Request, kind: str):
            if (denied := refused(request)) is not None:
                return denied
            line = VOICE_LINES.get(kind)
            if kind == "alert":  # a door's alert says its own words (Engine.notify in fire_engine/doors.py)
                wanted = request.query_params.get("id")
                line = next((event.get("message") for _, event in self.feed.recent
                             if event["id"] == wanted and event["kind"] == "alert"), None)
            if not line or not preferences.read()["voice"]:
                return Response(status_code=404)
            speech = app.state.chat_speech
            # The line is English, whatever the chats speak.
            voice_id = speech.voice_for(None, None) or speech.default_voice("en", None)[0]
            if not voice_id:
                return Response(status_code=404)
            key = (line if kind == "alert" else kind, voice_id, voice_engines.ref_stamp(voice_id))
            audio = voice_cache.get(key)
            if audio is None:
                audio = await voice_engines.render_bytes(app.state.resources, line, voice_id, language="en")
                if not audio:
                    return Response(status_code=503)
                if len(voice_cache) >= 16:
                    voice_cache.pop(next(iter(voice_cache)))
                voice_cache[key] = audio
            return Response(audio, media_type="audio/ogg", headers={"Cache-Control": "no-store"})
