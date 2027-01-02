"""Fire HTTP + WebSocket app (FastAPI on uvicorn, 127.0.0.1 only).

Fire's voice WebSocket (/api/ws) and the subset of Fire's /api/* routes the
lifted web UI calls, on Fire's paths and body shapes, plus the
engine's own chat selection and event stream.

Host/Origin guard: the Host header must name this server on 127.0.0.1/localhost,
and WebSocket/POST/PUT must come from this server's own origin. No CORS headers.
Without this any web page could drive the user's tool-using agents.

Voice sockets: one *conversation* socket at a time (a newer one replaces the
older), addressed to the selected chat; Fire's Voice ID setup dialog opens its
own socket (``conversation_id`` ``new:voice-id-setup:*``), which coexists.

Doors (fire_engine/doors.py): the engine builds one app per door, each with its own page,
guard, lane, voice socket and watch feeds, plus the door's modules. It then warms and
closes the shared resources itself (``owns_resources=False``). Called the old way,
``create_app(port=...)`` builds exactly the one-door app it always did.

The mic lease (fire_engine/lease.py): ``GET /api/lease`` streams it and ``POST /api/lease`` claims it,
on every door. While another door holds it, this door's voice sockets ignore mic frames and hold
back speech. Fire's ``/api/events`` frames don't change.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import os
from contextlib import asynccontextmanager
from copy import deepcopy
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, Response, StreamingResponse

from fire_engine.desktop_platform import for_system
from fire_engine.homes.chat import NoAnswerYet
from fire_engine.boxes.said import why
from fire_engine.homes.client import HomeWriteRefused, agent_request
from fire_engine.lane import (
    ANOTHER_CHAT,
    NO_CHAT,
    ApprovalPending,
    ChatLane,
    ChatNotAllowed,
    ChatNotFound,
    ChatSelected,
    ChatState,
    ItemChanged,
    LaneNotice,
    QueueChanged,
)
from fire_engine.attachments import AttachmentRefused, attachment_paths
from fire_engine.orca_chat import OptionRefused, OrcaCallError
from fire_engine import orca_connection
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.chat_speech import SpeechVoices
from fire_engine.chat_voices import ChatVoices, UnknownVoice, preview_text_for, voice_catalog
from fire_engine.resources import Resources, load_turn_detection
from fire_engine.stacks import (
    DEFAULT, STACKS, catalog, fire_recipe_for, resolve_stack, served_pipeline_catalog, voice_engine_of,
)
from fire_engine.voice_helpers import _json_text
from fire_engine.voice_held import HeldWords
from fire_engine import models_on_machine, orca_live, work_kind
from fire_engine import terminal_agents
from fire_engine.voice_id_controller import LOCAL_PRINCIPAL, VoiceIdController, encoder_offered, voice_id_state_root
from fire_engine.handoff import HandoffChatMissing, HandoffRefused
from fire_engine.chat_lifecycle import CloseNeedsConfirm, LifecycleRefused, PinnedCloseNeedsConfirm
from fire_engine.lease import MicLease
from fire_engine.watch import TooManyWatches, WatchHub
from fire_engine.voice_pipeline import (
    ENROLMENT_CONVERSATION_PREFIX,
    NOT_SELECTED,
    LateSend,
    MiniVoicePipeline,
    consume_pending_control_interaction,
    deliver_into_the_running_turn,
)
from voice.speech_pipelines import resolve_speech_pipeline

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2]  # the fire repo root (engine/ is one level below)
# The built page. FIRE_WEB_DIST (absolute, or relative to the repo root) lets a test instance
# serve another build without touching the web/dist that a
# running companion serves.
_WEB_DIST_ENV = os.environ.get("FIRE_WEB_DIST", "").strip()
WEB_DIST = (Path(_WEB_DIST_ENV) if Path(_WEB_DIST_ENV).is_absolute() else ROOT / _WEB_DIST_ENV) if _WEB_DIST_ENV else ROOT / "apps" / "fire" / "dist"
SSE_KEEPALIVE_S = 15.0
REPLACED_REASON = "replaced by a newer voice session"
#: E: how long an utterance a socket closed in the middle of waits for its chat's next socket (a redial, a reload).
UNSENT_KEPT_S = 120.0
#: How many outcomes a closed socket could not carry wait for the next one (the newest kept).
OUTCOMES_KEPT = 20
MIC_FRAMES = frozenset({"media"})  # page -> engine: microphone audio
SPEECH_FRAMES = frozenset({"media", "media_start", "media_chunk", "media_end"})  # engine -> page: speech audio
UNBUILT_PAGE = (
    "<!doctype html><meta charset=utf-8><title>Fire</title>"
    "<body style='font:16px system-ui;margin:2rem'>"
    "<h1>Fire</h1><p>The web client is not built yet "
    "(apps/fire/dist/index.html is missing). Run <code>setup.sh</code> at the repo root.</p>"
)


# ── guard ───────────────────────────────────────────────────────────────────


class HostOriginGuard:
    """Pure ASGI guard so it covers HTTP and WebSocket scopes alike."""

    def __init__(self, app, *, port: int, browser: bool = False) -> None:
        self.app = app
        # ``browser``: a dev-only door (doors.json) that checks Host and Origin alone, never the shell's session cookie.
        self.secret = None if browser else os.environ.get("FIRE_SESSION_SECRET")
        self.agent_token: bytes | None = None
        self.canonical = f"127.0.0.1:{port}"
        self.hosts = {self.canonical, f"localhost:{port}"}
        self.origins = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers") or []}
        host_ok = headers.get("host") in self.hosts
        needs_origin = scope["type"] == "websocket" or scope.get("method") in ("POST", "PUT", "PATCH", "DELETE")
        origin_ok = (not needs_origin) or headers.get("origin") in self.origins
        if self.secret is not None:
            from hmac import compare_digest
            from http.cookies import CookieError, SimpleCookie

            host_ok = headers.get("host") == self.canonical
            if "origin" in headers:
                origin_ok = headers["origin"] == f"http://{self.canonical}"
            # Reject ambiguous headers before downstream libraries choose their own value.
            unique = all(sum(k.lower() == name for k, _ in scope["headers"]) <= 1
                         for name in (b"host", b"origin", b"cookie", b"authorization"))
            scheme, _, credential = headers.get("authorization", "").partition(" ")
            bearer_ok = (self.agent_token is not None and scheme.lower() == "bearer"
                         and compare_digest(credential.encode("latin-1"), self.agent_token))
            if bearer_ok:
                origin_ok = "origin" not in headers or origin_ok
            else:
                cookie = SimpleCookie()
                try:
                    cookie.load(headers.get("cookie", ""))
                except CookieError:
                    pass
                session = cookie.get("fire_session")
                host_ok = host_ok and bool(self.secret) and session is not None and compare_digest(
                    session.value.encode(), self.secret.encode())
            host_ok = host_ok and unique
        if host_ok and origin_ok:
            context = agent_request.set("authorization" in headers)
            try:
                return await self.app(scope, receive, send)
            finally:
                agent_request.reset(context)
        logger.warning(
            "guard: refused %s %s (host_ok=%s origin_ok=%s)",
            scope["type"], scope.get("path"), host_ok, origin_ok,
        )
        if scope["type"] == "websocket":
            await receive()  # websocket.connect
            await send({"type": "websocket.close", "code": 1008, "reason": "forbidden"})  # pre-accept close -> HTTP 403
            return
        response = PlainTextResponse("Forbidden", status_code=403)
        await response(scope, receive, send)


# ── app ─────────────────────────────────────────────────────────────────────


def _mark_chosen(resources, chat_speech, conversation_id: str, requested: str | None, stack_id: str) -> None:
    """This socket's voice is now the chosen one: idle unload never closes its ears or its voice engine
    (fire_engine/models_on_machine.py)."""
    mark = getattr(resources, "voice_opened", None)
    if mark is None:
        return
    try:
        engine = chat_speech.effective(conversation_id, requested).engine
    except Exception:
        engine = voice_engine_of(stack_id)
    mark(engine=engine)


class _Voice:
    """The one live conversation socket and its pipeline, plus any Voice ID setup sockets."""

    def __init__(self) -> None:
        self.ws: WebSocket | None = None
        self.pipeline: MiniVoicePipeline | None = None
        self.enrolment: set[MiniVoicePipeline] = set()
        self.lock = asyncio.Lock()
        #: audio replay R2: (chat, turn id, deadline) to speak when that chat's voice socket opens
        self.speak_on_open: tuple[str, str, float] | None = None
        #: The voice engine of this door's latest conversation socket ("kokoro" until one opens on the
        #: Chatterbox box): replay speaks a phrase that was never spoken in that engine's chat voice.
        self.engine = "kokoro"
        #: The box the page asked for on its latest conversation socket (Voice settings' choice, under "Advanced"):
        #: the base the chat's language and voice derive the box from (fire_engine/chat_speech.py).
        self.base: str | None = None
        #: E: an utterance a conversation socket closed in the middle of, per chat: (correlationKey, words, dictated,
        #: deadline). That chat's next socket gets it as a Not sent row, never half of it sent early.
        self.unsent: dict[str, tuple[str, str, bool, float]] = {}
        #: Utterance outcomes a closed socket could not carry, for the next conversation socket: (frame, deadline).
        self.outcomes: list[tuple[dict, float]] = []
        #: One-word replies held back, per chat, waiting for its next spoken message (``voice_held.py``).
        self.held = HeldWords()

    def relay_outcome(self, frame: dict, source: MiniVoicePipeline | None = None) -> None:
        """An utterance's outcome its own socket (``source``) closed before it could carry it (the page moved the voice
        to another chat as the utterance ended): the door's other open conversation socket carries it now, or the next
        one to open. The page resolves the row by the frame's ``chat``, whichever socket brings it."""
        current = self.pipeline
        if current is not None and current is not source and not current.shut_down:
            asyncio.get_running_loop().create_task(current._send_json(frame), name="fire-relay-outcome")
            return
        now = time.monotonic()
        self.outcomes = [(held, deadline) for held, deadline in self.outcomes if deadline >= now][-OUTCOMES_KEPT:]
        self.outcomes.append((frame, now + UNSENT_KEPT_S))

    def take_outcomes(self) -> list[dict]:
        now = time.monotonic()
        held, self.outcomes = [frame for frame, deadline in self.outcomes if deadline >= now], []
        return held

    def keep_unsent(self, pipeline: MiniVoicePipeline) -> None:
        held, pipeline.unsent_at_close = pipeline.unsent_at_close, None
        if held is not None and pipeline.conversation_id:
            key, text, dictated = held
            self.unsent[pipeline.conversation_id] = (key, text, dictated, time.monotonic() + UNSENT_KEPT_S)

    def take_unsent(self, conversation_id: str) -> tuple[str, str, bool] | None:
        now = time.monotonic()
        for chat in [c for c, held in self.unsent.items() if held[3] < now]:
            del self.unsent[chat]
        held = self.unsent.pop(conversation_id, None)
        return held[:3] if held is not None else None


#: How long a selected unheard reply waits for its chat's voice socket (the page restarts the
#: voice session on a chat change, decision D3, which takes about a second).
SPEAK_ON_SELECT_S = 15.0


def _sse(payload: dict) -> bytes:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")


def _consent_card(view) -> dict:
    """Fire's consent chunk (the lifted web code's lib/agents/types.ts) for one Orca approval."""
    return {
        "event": "hermes",
        "data": {
            "type": "consent",
            "requestId": view.item_id,
            "command": view.title,
            "description": view.detail or view.title,
            "options": [{"value": o["id"], "label": o["label"]} for o in view.options],
        },
    }


def _notice_frame(notice: dict) -> dict:
    return {"event": "hermes", "data": notice}


def _sse_frame(event) -> dict | None:
    if isinstance(event, ChatSelected):
        return {"event": "chat_selected", "chat": event.chat.as_json() if event.chat else None, "items": event.items}
    if isinstance(event, ItemChanged):
        return {"event": "chat_item", "sessionId": event.session_id, "item": event.item}
    if isinstance(event, ChatState):
        return {
            "event": "chat_state", "sessionId": event.session_id,
            "working": event.working, "actionablePromptIds": list(event.actionable),
            "turnItemId": event.turn_item_id,
        }
    if isinstance(event, ApprovalPending):
        return _consent_card(event.view)
    if isinstance(event, LaneNotice):
        return _notice_frame({"type": "notice", "level": event.level, "code": event.code, "text": event.text})
    if isinstance(event, QueueChanged):
        return _queue_frame(event.session_id, event.queue)
    return None


def _queue_frame(session_id: str | None, queue: dict) -> dict:
    """Orca's queued cards for the page, the history page's own fields."""
    return {"event": "chat_queue", "sessionId": session_id, **queue}


async def _json_body(request: Request) -> dict:
    try:
        body = await request.json()
    except Exception:
        return {}
    return body if isinstance(body, dict) else {}


def _unbuilt_page(name: str, folder: Path) -> str:
    try:
        shown = folder.relative_to(ROOT)
    except ValueError:
        shown = folder
    return (
        f"<!doctype html><meta charset=utf-8><title>{name}</title>"
        "<body style='font:16px system-ui;margin:2rem'>"
        f"<h1>{name}</h1><p>This door's page is not built yet "
        f"({shown}/index.html is missing).</p>"
    )


def create_app(*, port: int, lane: ChatLane | None = None, resources: Resources | None = None, warm: bool = True,
               chat_voices: ChatVoices | None = None, web_dist: Path | None = None, modules=(),
               owns_resources: bool = True, name: str | None = None, lease: MicLease | None = None,
               speech_log=None, heard=None, chatterbox_voices=None, chat_speech=None, surface=None,
               browser: bool = False, view_changes=None, models=None, boxes=None):
    """One door's app. ``web_dist``: the page folder (default: Fire's, WEB_DIST). ``modules``: extra
    routes, mounted before the page routes. ``owns_resources=False``: the engine, not this app, warms
    and closes the shared resources. ``name``: the door's name, for the log. ``lease``: the engine's
    mic lease, shared by every door (default: this app's own). ``speech_log``: the engine's speech
    log for replay (``fire_engine.speech_log``), shared by every door (default: this app's own). ``heard``:
    the engine's unheard marks (``fire_engine.heard``), shared by every door (default: this app's own).
    ``chatterbox_voices``: the Chatterbox box's per-chat voices (``fire_engine.chatterbox``), shared by every
    door (default: this app's own, beside ``chat_voices``' file). ``chat_speech``: each chat's language and voice
    engine, for the voice picker (``fire_engine.chat_speech``), shared by every door (default: this app's own). ``surface``:
    the engine's relay (``fire_engine.surface``): agents operate the open page, shared by every door (default:
    this app's own). ``boxes``: what waits in the message boxes (``fire_engine.voice_staging``), shared by every door
    (default: this app's own)."""
    lane = lane or ChatLane()
    lease = lease if lease is not None else MicLease()
    door_id = name or "fire"
    resources = resources or Resources()
    chat_voices = chat_voices or ChatVoices()
    if chatterbox_voices is None:
        from fire_engine.chatterbox import ChatterboxVoices

        chatterbox_voices = ChatterboxVoices(chat_voices.state_root)
    from fire_engine import voice_engines

    if chat_speech is None:
        from fire_engine.chat_speech import ChatSpeech

        # Every voice engine's store (fire_engine/voice_engines.py): VoxCPM2, KittenTTS 2 mini and Fish beside these two.
        voice_stores = voice_engines.stores(chat_voices.state_root, kokoro=chat_voices, chatterbox_voices=chatterbox_voices)
        chat_speech = ChatSpeech(voice_stores, chat_voices.state_root)
    else:
        # The engine's shared stores, one per file (fire_engine/doors.py makes every engine's).
        voice_stores = {"kokoro": chat_voices, "chatterbox": chatterbox_voices, **chat_speech.stores}

    def voices_for(pipeline_id: str | None):
        """The per-chat voice store of a pipeline's voice engine (Kokoro's for every pipeline but Chatterbox)."""
        return voice_stores[voice_engine_of(pipeline_id)]
    if speech_log is None:
        from fire_engine.speech_log import SpeechLog

        speech_log = SpeechLog()
    if heard is None:
        from fire_engine.heard import HeardMarks

        heard = HeardMarks()
    heard.watch(lane)
    voice_previews: dict[str, bytes] = {}
    voice = _Voice()
    # a message this door's voice is in the middle of keeps the mic lease from another door until it ends.
    lease.hears(door_id, lambda: voice.pipeline is not None and voice.pipeline.hearing)
    from fire_engine.view_changes import ViewChanges

    view_changes = view_changes or ViewChanges()
    watches = WatchHub(lane.history)
    warm_task: dict = {}

    modules = [*modules, *orca_live.modules()]  # Orca's streams, live, when asked (fire_engine/orca_live.py, a dev path)

    @asynccontextmanager
    async def lifespan(_app):
        if owns_resources:
            if warm:
                warm_task["task"] = asyncio.create_task(resources.warm(), name="fire-warm")
            # Fire's idle unload (fire_engine/models_on_machine.py) and the model strip's shared sample: only the
            # engine that owns its workers runs them.
            warm_task["models"] = asyncio.create_task(
                models_on_machine.policy_loop(app.state.models, changes=view_changes, unload=warm),
                name="fire-models",
            )
        logger.info("Fire listening on http://127.0.0.1:%d/ (%sallowed chats: %s)",
                    port, f"door {name}, " if name else "",
                    ",".join(sorted(lane.allowed)) if lane.allowed else "any")
        for module in modules:  # a module that watches something (the missions' request logs) starts with the engine
            start = getattr(module, "start", None)
            if start is not None:
                try:
                    start(app)
                except Exception:  # one module that can't start never stops the engine booting
                    logger.exception("module %s did not start", getattr(module, "name", module))
        try:
            async with view_changes.running(chat_voices.state_root, chat_speech):
                yield
        finally:
            for task in (warm_task.get("task"), warm_task.get("models")):
                if task is not None and not task.done():
                    task.cancel()
            for pipeline in [voice.pipeline, *voice.enrolment]:
                if pipeline is not None:
                    await pipeline.shutdown()
            await watches.close()
            await lane.close()
            for module in modules:
                close = getattr(module, "close", None)
                if close is not None:
                    try:
                        await close()
                    except Exception:
                        logger.exception("module %s did not close", getattr(module, "name", module))
            if owns_resources:
                await asyncio.get_running_loop().run_in_executor(None, resources.close)

    app = FastAPI(title="Fire", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.exception_handler(HomeWriteRefused)
    async def home_write_refused(_request: Request, exc: HomeWriteRefused):
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)

    @app.exception_handler(Exception)
    async def unforeseen(_request: Request, exc: Exception):  # the log has it whole (uvicorn's own error line)
        from fire_engine.boxes.said import for_a_request

        own = os.environ.get("FIRE_DIR", "").strip()
        return JSONResponse({"ok": False, "error": for_a_request(exc, Path(own) if own else None)}, status_code=500)

    app.state.lane = lane
    app.state.resources = resources
    app.state.voice = voice
    app.state.watches = watches
    app.state.chat_voices = chat_voices
    app.state.chatterbox_voices = chatterbox_voices
    app.state.chat_speech = chat_speech
    app.state.modules = modules
    app.state.lease = lease
    app.state.speech_log = speech_log
    app.state.heard = heard
    app.state.view_changes = view_changes
    view_changes.mount(app, door_id)
    from fire_engine.browser import routes as browser_routes

    browser_routes.mount(app, chat_voices.state_root, view_changes)  # the browser beside a chat (fire_engine/browser)
    lane.told = browser_routes.Pointed(chat_voices.state_root).told

    # ── replay: Fire's speech list and audio (fire_engine/speech_replay.py) ──
    from fire_engine import speech_replay
    from fire_engine.speech_log import history_turns

    speech_history = speech_replay.ChatHistory(lane._chat)
    # Replay speaks in the chat's voice now, by the picker's rules (fire_engine/chat_speech.py), and in its language.
    speech_replay.mount(app, lane=lane, speech_log=speech_log, chat_voices=chat_voices, resources=resources,
                        history=speech_history,
                        current_voice=lambda session_id: chat_speech.voice_for(session_id, voice.base),
                        current_language=chat_speech.language_for, voice_pipeline=lambda: voice.pipeline)
    # The voice picker: the chat's language and voice (fire_engine/chat_speech_routes.py).
    from fire_engine import chat_speech_routes
    chat_speech_routes.mount(app, lane=lane, speech=chat_speech, voice=voice, resources=resources)
    # A queued card's Steer/Send and Delete (fire_engine/queue_routes.py).
    from fire_engine import queue_routes
    queue_routes.mount(app, lane)
    # A question's answer and an item's whole text, in any app's chat; the rest of orca_requests comes only with Orca.
    from fire_engine import orca_composer, orca_requests
    orca_requests.mount(app, lane, orca=orca_live.offer_path() is not None)
    orca_composer.mount_item(app, lane)
    __import__("fire_engine.world_routes").world_routes.mount(app)  # GET /api/world, /api/commands (world_routes.py)
    # Attachments: Orca's store through the engine, and images and text read back
    # (fire_engine/attachment_routes.py); a local path outside the store only if this chat's history names it.
    from fire_engine import attachment_routes
    app.state.named_paths = attachment_routes.mount(app, lane, speech_history, boxes=boxes, door=door_id,
                                                        here=lambda: view_changes.here(door_id))
    # Orca's usage meter: its cached rate limits and its refresh (fire_engine/usage_routes.py).
    from fire_engine import usage_routes
    usage_routes.mount(app, lane)
    # Every local model on this machine, its real memory, unload, and Fire's idle unload (fire_engine/models_on_machine.py).
    models_on_machine.mount(app, resources, lambda: chat_voices.state_root, models=models)
    # The themes the user made: their files, per user (fire_engine/theme_routes.py).
    from fire_engine import theme_routes
    theme_routes.mount(app, lambda: theme_routes.themes_folder(chat_voices.state_root))
    # The window's layouts the user made: their files, per user (fire_engine/layout_routes.py).
    from fire_engine import layout_routes
    layout_routes.mount(app, lambda: layout_routes.layouts_folder(chat_voices.state_root))
    # The user's own voices: their recordings, per user (fire_engine/own_voices.py).
    from fire_engine import own_voices
    own_voices.mount(app, door=door_id)

    async def _speak_unheard(pipeline: MiniVoicePipeline, session_id: str, turn_id: str) -> None:
        """R2: the selected chat's unheard reply, spoken as a live turn on its new voice socket."""
        try:
            items = await speech_history.items(session_id)
        except (OrcaUnavailable, OrcaCallError) as exc:
            logger.warning("speak on select: Orca did not answer (%s)", exc)
            return
        turn = next((t for t in history_turns(items) if t.turn_id == turn_id and t.ended), None)
        if turn is None or pipeline.turn_speaker is None or voice.pipeline is not pipeline:
            return
        pipeline.turn_speaker.speak_turn(turn)

    # ── Fire's voice configuration routes ─────────────────────────────────

    @app.get("/api/intake-config")
    async def intake_config(profile: str = "base", speech_pipeline: str | None = None):
        from voice.config import VALID_INTAKE_PROFILES, resolve_intake
        from fire_engine import platform_data

        # The browser's audio processing differs by platform (Apple's on the Mac, Chromium's on Windows and Linux):
        # what the page asks it for is platform data (``capture`` in platform_data.json), over the recipe's.
        here = platform_data.capture()
        if profile not in VALID_INTAKE_PROFILES:
            profile = "base"
        if speech_pipeline:
            try:
                # A Fire pipeline (newest ASR) captures exactly as the Fire recipe it runs.
                stack = resolve_speech_pipeline(fire_recipe_for(speech_pipeline))
                served = resolve_stack(speech_pipeline)
                return {
                    "profile": profile,
                    "speech_pipeline": served.id if served is not None else stack.id,
                    "capture": {**deepcopy(stack.intake["capture"]), **here},
                }
            except ValueError:
                pass
        return {"profile": profile, "capture": {**resolve_intake(profile)["capture"], **here}}

    @app.get("/api/speech-pipelines")
    async def speech_pipelines():
        return {"default": DEFAULT, "pipelines": served_pipeline_catalog()}

    # ── Fire's Voice ID settings (one local state root) ──────────────────

    @app.get("/api/voice-id")
    async def get_voice_id():
        from voice import voice_id as _vid

        return _vid.status(voice_id_state_root(), LOCAL_PRINCIPAL, encoder=encoder_offered())  # it can come

    @app.put("/api/voice-id")
    async def set_voice_id(request: Request):
        from voice import voice_id as _vid

        body = await request.json()
        if not isinstance(body, dict):
            return JSONResponse(
                {"error": "Voice ID settings must be an object"},
                status_code=400,
            )
        enabled = body.get("enabled")
        threshold = body.get("threshold")
        if enabled is None and threshold is None:
            return JSONResponse(
                {"error": "enabled or threshold is required"},
                status_code=400,
            )
        if enabled is not None and not isinstance(enabled, bool):
            return JSONResponse(
                {"error": "enabled must be a boolean"},
                status_code=400,
            )
        if threshold is not None and (
            isinstance(threshold, bool) or not isinstance(threshold, (int, float))
        ):
            return JSONResponse(
                {"error": "threshold must be a number"},
                status_code=400,
            )
        state_root = voice_id_state_root()
        if enabled is not None:
            _vid.set_enabled(state_root, LOCAL_PRINCIPAL, enabled)
        if threshold is not None:
            try:
                _vid.set_threshold(state_root, LOCAL_PRINCIPAL, threshold)
            except ValueError as exc:
                return JSONResponse({"error": str(exc)}, status_code=400)
        if enabled is not None and voice.pipeline is not None:
            await voice.pipeline.voice_id_changed()  # the open conversation goes on, with the new setting
        return _vid.status(state_root, LOCAL_PRINCIPAL, encoder=encoder_offered())

    # ── the selected Orca chat ─────────────────────────────────────────────

    @app.get("/api/chats")
    async def chats():
        try:
            listed = await lane.list_chats()
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc), "chats": [], "selected": None}, status_code=503)
        selected, layers = lane.selected, getattr(lane, "layers", None)
        if layers is not None:
            listed = [c for c in listed if not layers.is_helper(c.session_id)]
        return {"chats": [c.as_json() for c in listed], "selected": selected.session_id if selected else None}

    @app.get("/api/tree")
    async def tree():
        """The panel's Orca tree: projects › workspaces › chats with status and last activity (read-only)."""
        try:
            return heard.annotate(await lane.list_tree())  # audio replay R2: `unheard` on each chat row
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc), "projects": [], "selected": None}, status_code=503)

    @app.get("/api/chats/{session_id}/options")
    async def chat_options(session_id: str, request: Request):
        """One chat's model, effort and context usage from agentSession.options (read-only)."""
        try:
            return await lane.chat_options(session_id, summary=request.headers.get("X-Fire-Chat-Options") == "summary")
        except ChatNotAllowed as exc:
            return JSONResponse({"error": str(exc)}, status_code=403)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.post("/api/chats/{session_id}/options")
    async def set_chat_option(session_id: str, request: Request):
        """Change one chat setting through Orca's agentSession.setOption (a write): permission mode,
        model, effort or plan mode. Answers the chat's options as they read after the change."""
        body = await _json_body(request)
        key, value = str(body.get("key") or ""), body.get("value")
        if not isinstance(value, str):
            return JSONResponse({"ok": False, "error": "value must be a string."}, status_code=400)
        try:
            return await lane.set_chat_option(session_id, key, value)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        except OptionRefused as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=409 if exc.by_orca else 400)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    @app.get("/api/chats/{session_id}/where")
    async def chat_where(session_id: str):
        """Where one chat works, as Orca's composer footer: machine · checkout · kind · branch (read-only)."""
        try:
            return await lane.chat_where(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"error": str(exc)}, status_code=403)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.get("/api/chats/{session_id}/handoff")
    async def chat_handoff(session_id: str):
        """What a hand-off to another agent needs (read-only): Orca's continuation context (recent
        context plus the path of the transcript Orca saves), the chat's checkout, and the agents
        installed there that can take over."""
        try:
            return await lane.handoff_context(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"error": str(exc)}, status_code=403)
        except HandoffChatMissing as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.post("/api/chats/{session_id}/handoff")
    async def launch_chat_handoff(session_id: str, request: Request):
        """Hand the chat off: a NEW Orca chat for the chosen agent in the same checkout, given the
        continuation prompt (agent.launch, a write that creates a chat). The source chat is untouched."""
        body = await _json_body(request)
        agent, prompt = str(body.get("agent") or "").strip(), body.get("prompt")
        if not agent or not isinstance(prompt, str):
            return JSONResponse({"ok": False, "error": "agent and prompt are required."}, status_code=400)
        try:
            model, effort = body.get("model"), body.get("effort")
            if any(value is not None and not isinstance(value, str) for value in (model, effort)):
                raise HandoffRefused("Model and effort must be strings.")
            result = await lane.launch_handoff(session_id, agent, prompt, model=model, effort=effort)
            try:
                chat_speech.copy_chat_voice(session_id, result["sessionId"])
            except (OSError, UnknownVoice) as exc:
                # The new chat already exists. Returning a launch failure would invite a duplicate.
                logger.warning("hand-off: could not copy voice to %s: %s", result["sessionId"], exc)
                result["warning"] = " ".join(filter(None, [result.get("warning"), "The chat's voice could not be copied."]))
            return result
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        except HandoffChatMissing as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=404)
        except (HandoffRefused, LifecycleRefused) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    # ── The chat navigator (fire_engine/navigator.py), read-only ──

    @app.get("/api/chats/{session_id}/outline")
    async def chat_outline(session_id: str):
        """Every user message of the chat, oldest first, with a preview and its reply's opening
        (agentSession.conversationOutline): the message rail's ticks, older history included."""
        try:
            return await lane.chat_outline(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"error": str(exc)}, status_code=403)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.get("/api/chats/{session_id}/history")
    async def chat_history(session_id: str, before: int | None = None, limit: int = 200):
        """The latest chat items or the page before a sequence, oldest first."""
        try:
            if before is not None:
                return await lane.older_history(session_id, before, limit)
            from fire_engine.orca_chat import normalize_item

            lane._require_allowed(session_id)
            limit = max(1, min(limit, 200))
            page = await lane.history(session_id, min(200, limit + 1))
            items = sorted((item for item in page.get("items") or [] if isinstance(item.get("sequence"), int)),
                           key=lambda item: item["sequence"])
            chunk = items[-limit:]
            return {"sessionId": session_id, "items": [normalize_item(item) for item in chunk],
                    "hasOlder": bool(page.get("hasOlder")) or len(items) > limit,
                    "oldestSequence": chunk[0].get("sequence") if chunk else None}
        except ChatNotAllowed as exc:
            return JSONResponse({"error": str(exc)}, status_code=403)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    # ── Close, reopen, start, open in Orca (fire_engine/chat_lifecycle.py) ──

    @app.post("/api/chats/{session_id}/close")
    async def close_chat(session_id: str, request: Request):
        """Close the chat in Orca, as Orca's own close does (agentSession.close + session.tabs.close).
        History stays; the chat moves to its workspace's closed fold. A working chat answers 409
        (needsConfirm) unless the body says ``stop: true``: closing it stops the agent."""
        body = await _json_body(request)
        try:
            pin = body.get("pin")
            if pin in ("protect", "force"):
                return await lane.close_chat(session_id, stop=body.get("stop") is True, pin=pin)
            return await lane.close_chat(session_id, stop=body.get("stop") is True)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        except PinnedCloseNeedsConfirm as exc:
            return JSONResponse({"ok": False, "needsPinConfirm": True, "error": str(exc)}, status_code=409)
        except CloseNeedsConfirm as exc:
            return JSONResponse({"ok": False, "needsConfirm": True, "error": str(exc)}, status_code=409)
        except HandoffChatMissing as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=404)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    @app.post("/api/chats/{session_id}/reopen")
    async def reopen_chat(session_id: str):
        """Reopen a closed chat (agentSession.reveal): its tab comes back with its history; nothing runs."""
        try:
            return await lane.reopen_chat(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    # The x hides a chat and leaves it running; GET /api/hidden, POST .../hide and .../show
    # (fire_engine/hidden_chats.py). "Stop and close" is the close above.
    from fire_engine import hidden_chats

    hidden_chats.mount(app, lane, door=name)
    from fire_engine import user_turns  # HUD v1: the chats the user talks in

    user_turns.mount(app, lane.user_turns)
    if (name or "fire") == "fire":  # one latest state for every app, kept at switch moments (fire_engine/continuity.py)
        from fire_engine import continuity

        continuity.mount(app)
    from fire_engine import workspace_sidebar

    workspace_sidebar.mount(app)

    # Updates (fire_engine/update_routes.py): the update link's hand-off before a restart, and its restart for apps
    # without a restart command of their own.
    from fire_engine import update_routes

    update_routes.mount(app)
    from fire_engine import window_actions

    window_actions.mount(app)
    from fire_engine import connected_updates

    connected_updates.mount(app)

    # An agent discovers and invokes what the open page offers, and reads
    # the page's answer back (fire_engine/surface.py); with Orca's rename, which the page's rename action uses.
    from fire_engine import surface as surface_routes

    if surface is None:
        surface = surface_routes.SurfaceRelay(lease, doors=[door_id])
    app.state.surface = surface
    app.state.voice_pipeline = lambda: voice.pipeline  # the report reads whether sound comes in (support_facts.py)
    surface_routes.mount(app, surface, lane, door=door_id)
    # Fire's own settings, the same on every device Fire is open on (fire_engine/fire_settings.py): Fire's doors only
    # (the window, the phone door), not another app's.
    if door_id in ("fire", "phone") or door_id.startswith("fire@"):
        from fire_engine import fire_settings

        fire_settings.mount(app, chat_voices.state_root, door=door_id)
    # The Mac window's arrangement of panes, for a paired iPad or another app to take on open (fire_engine/pane_layout.py).
    from fire_engine import pane_layout

    pane_layout.mount(app, chat_voices.state_root, door=door_id,
                      limited=any(getattr(module, "desk_folder", None) for module in modules))
    # Match Claude Code to the terminal theme (fire_engine/claude_theme_sync.py, Orca's desktop sync): this machine's
    # window only, never a paired phone.
    if door_id == "fire" or door_id.startswith("fire@"):
        from fire_engine import claude_theme_sync

        app.state.claude_theme = claude_theme_sync.mount(app, chat_voices.state_root)

    @app.get("/api/workspaces/agents")
    async def workspace_agents(worktree: str):
        """The agents that can start a chat in this workspace: Orca's chat agents installed there (read), Orca's
        default among them (the user's setting; null when it is none of them: the page then picks Orca's way), and
        where each opens from a "+" (Orca's "Open agents as": "chat", or "terminal" for its CLI in a terminal)."""
        try:
            agents = await lane.workspace_agents(worktree)
            # Orca's way (1.4.309): each agent opens where "Open agents as" (or its own choice) says, chat or terminal.
            return {"worktreeId": worktree, "agents": agents, "defaultAgent": await lane.default_agent(agents, worktree),
                    "surfaces": await lane.agent_surfaces(agents, worktree)}
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.get("/api/workspaces/models")
    async def workspace_models(worktree: str, agent: str, handoff: bool = False):
        """One agent's models and efforts for a new chat in this workspace (agentSession.modelCatalog)."""
        try:
            return await lane.chat_models(agent, worktree, handoff=handoff)
        except LifecycleRefused as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.post("/api/workspaces/default")
    async def pin_default(request: Request):
        """Make a model (or an effort) the default for new chats of this workspace's app: Fire's own setting, applied
        at each new chat; the app's own settings are never written. ``value`` null unpins. Answers the models."""
        body = await _json_body(request)
        worktree, agent, key = (body.get(k) if isinstance(body.get(k), str) else None for k in ("worktree", "agent", "key"))
        value = body.get("value") if isinstance(body.get("value"), str) and body.get("value") else None
        if not worktree or not agent or not key:
            return JSONResponse({"ok": False, "error": "worktree, agent and key are required."}, status_code=400)
        try:
            return await lane.pin_default(worktree, agent, key, value)
        except LifecycleRefused as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    @app.post("/api/workspaces/start")
    async def start_chat(request: Request):
        """Start a new chat in an existing workspace (agent.launch, a write that creates a chat), with the
        chosen model and effort and an optional first message."""
        body = await _json_body(request)
        def text(key: str) -> str | None:
            value = body.get(key)
            return value.strip() if isinstance(value, str) and value.strip() else None
        worktree, agent = text("worktree"), text("agent")
        if not worktree or not agent:
            return JSONResponse({"ok": False, "error": "worktree and agent are required."}, status_code=400)
        if "authorization" in request.headers and worktree.removeprefix("id:").startswith("folder:"):
            return JSONResponse({"ok": False, "error": "Only a user can start an agent in a folder workspace."},
                                status_code=403)
        prompt = body.get("prompt") if isinstance(body.get("prompt"), str) else None
        if "authorization" in request.headers and prompt and prompt.strip():
            return JSONResponse({"ok": False, "error": "Only the user speaks into a chat. Start it without a first message."},
                                status_code=403)
        try:
            # An agent whose "+" row opens it in a terminal (Orca's "Open agents as"): its own CLI in a terminal
            # (terminal_agents.py).
            terminal = {"terminal": True} if body.get("terminal") is True else {}
            return await lane.start_chat(worktree, agent, model=text("model"), effort=text("effort"), prompt=prompt,
                                         **terminal)
        except LifecycleRefused as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    @app.post("/api/orca/open")
    async def open_in_orca(request: Request):
        """For what stays in Orca (settings, add project, sign-in, archive, delete): select the closest
        spot over RPC, then bring Orca to the front. Answers the one line to show."""
        body = await _json_body(request)
        action = str(body.get("action") or "")
        worktree = body.get("worktree") if isinstance(body.get("worktree"), str) else None
        session_id = body.get("sessionId") if isinstance(body.get("sessionId"), str) else None
        bot = body.get("bot") if isinstance(body.get("bot"), str) else None
        try:
            return await lane.open_in_orca(action, worktree=worktree, session_id=session_id, bot=bot)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        except LifecycleRefused as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    @app.post("/api/bots/{bot_id}/chats")
    async def start_bot_chat(bot_id: str, request: Request):
        """New chat with one of Orca's bots (bots.session.start): a side chat on its own agent; answers its sessionId."""
        if "authorization" in request.headers:
            return JSONResponse({"ok": False, "error": "Only a user starts a chat with a bot."}, status_code=403)
        try:
            body = await request.json()
        except ValueError:
            body = {}
        body = body if isinstance(body, dict) else {}
        agent = body.get("agent") if isinstance(body.get("agent"), str) else None
        try:
            return await lane.start_bot_chat(bot_id, agent=agent, home=body.get("home") is True)
        except LifecycleRefused as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    @app.get("/api/bots/{bot_id}/page")
    async def bot_page(bot_id: str):
        """A bot's page for the right panel, as Orca draws it: Home, Connectors and Chats (orca_bot_page.py)."""
        try:
            page = await lane.bot_page(bot_id)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)
        if page is None:
            return JSONResponse({"error": "Orca has no such bot."}, status_code=404)
        # Each worker's chat, so its row opens it.
        from fire_engine.orca_bot_page import with_worker_chats, worker_dispatches
        store = await crew_store(worker_dispatches(page))
        return with_worker_chats(page, store) if store is not None else page

    async def crew_store(dispatches: set[str]) -> dict | None:
        """Orca's orchestration store (fire_engine/crew.py), read again when it doesn't know one of `dispatches` yet;
        None when Orca is switched off here, so its store is left unread."""
        crew, orca_home = getattr(app.state, "crew", None), getattr(app.state, "orca_home", None)
        if crew is None or (orca_home is not None and orca_home.quiet()):
            return None
        store = await asyncio.to_thread(crew.read)
        if not dispatches <= set(store.get("dispatches") or {}):  # a worker newer than the cache
            store = await asyncio.to_thread(crew.read, fresh=True)
        return store

    @app.get("/api/bots/{bot_id}/items/{uid}")
    async def bot_item(bot_id: str, uid: str):
        """One of the bot's items, as Orca's item view shows it: its question, fields and Activity (orca_bot_page.py)."""
        try:
            item = await lane.bot_item(bot_id, uid)
        except OrcaCallError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except OrcaUnavailable as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)
        if item is None:
            return JSONResponse({"error": "Orca has no such item."}, status_code=404)
        # Each linked worker's chat, so its chip opens it as the Chats tab's worker row does.
        from fire_engine.orca_bot_page import link_dispatches, with_link_chats
        store = await crew_store(link_dispatches(item))
        return with_link_chats(item, store) if store is not None else item

    @app.get("/api/bots-settings")
    async def bots_global_settings():
        """Settings › Bots as Orca has it: Enable bots, the bot rule of Automatic cleanup, connectors, group rooms."""
        try:
            return await lane.bots_global()
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.get("/api/bots-new")
    async def bots_new():
        """What Orca's New bot offers before the bot exists: agents, projects, Default permission, the host's name."""
        try:
            return await lane.new_bot()
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.get("/api/bots-new/models")
    async def bots_new_models(agent: str):
        """One agent's models for a new bot (a bot has no workspace yet), as Orca lists them."""
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", agent or ""):
            return JSONResponse({"error": "Not an agent."}, status_code=400)
        try:
            return await lane.new_bot_models(agent)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.get("/api/bots/{bot_id}/settings")
    async def bot_settings(bot_id: str):
        """A bot's settings as Orca has them, for Fire's settings pages (orca_bot_settings.py). Read each time."""
        try:
            settings = await lane.bot_settings(bot_id)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)
        if settings is None:
            return JSONResponse({"error": "Orca has no such bot."}, status_code=404)
        return settings

    @app.get("/api/bots/{bot_id}/home-file")
    async def bot_home_file(bot_id: str, path: str):
        """The bot's SOUL.md, MEMORY.md or a memory topic file, as Orca reads it (orca_bot_settings.read_home_file)."""
        try:
            found = await lane.bot_home_file(bot_id, path)
        except LifecycleRefused as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)
        if found is None:
            return JSONResponse({"error": "Orca has no such bot."}, status_code=404)
        return found

    async def _bot_write(bot_id: str | None, request: Request):
        if "authorization" in request.headers:
            return JSONResponse({"ok": False, "error": "Only the user changes a bot."}, status_code=403)
        try:
            body = await request.json()
        except ValueError:
            body = {}
        body = body if isinstance(body, dict) else {}
        method = body.get("method") if isinstance(body.get("method"), str) else ""
        params = body.get("params") if isinstance(body.get("params"), dict) else {}
        try:
            return {"ok": True, "result": await lane.bot_settings_write(bot_id, method, params)}
        except LifecycleRefused as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except OrcaCallError as exc:  # Orca refused it: its words, as it says them
            return JSONResponse({"ok": False, "error": str(exc), "refusedBy": "orca"}, status_code=409)
        except OrcaUnavailable as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    @app.post("/api/bots/{bot_id}/settings")
    async def bot_settings_write(bot_id: str, request: Request):
        """One of the owner's changes to a bot, through Orca's own method ({method, params}; orca_bot_settings.py)."""
        return await _bot_write(bot_id, request)

    @app.post("/api/bots")
    async def bots_write(request: Request):
        """A new bot (bots.create) or Settings › Bots' own switches (settings.update), through Orca's own method."""
        return await _bot_write(None, request)

    @app.get("/api/chats/older")
    async def older_chats(home: str = "orca", find: str = ""):
        """The user goes looking in an app's old chats: the ones with these words, or a batch further down than was read.
        They come into the tree every page follows; ``more``: whether there is anything below them; ``found``: which."""
        try:
            return await lane.look_further(home, find.strip()[:512] or None)
        except (OrcaUnavailable, OrcaCallError, TimeoutError) as exc:
            return JSONResponse({"error": why(exc, "The app didn’t answer")}, status_code=503)

    @app.get("/api/chats/gone")
    async def gone_chats(request: Request):
        """Which of these chats of connected apps, open in a pane and not in the tree, are gone; the others come into it."""
        asked = dict.fromkeys(request.query_params.getlist("id")[:100])
        named = [chat for chat in asked if lane.layers is not None and lane.layers.names_home(chat)]
        return {"gone": await lane.layers.gone(named) if named else []}

    @app.get("/api/history/sessions")
    async def session_history():
        """Orca's Agent Session History: its indexed chats, where each ran and its last messages (read-only)."""
        try:
            return {"sessions": await lane.session_history()}
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.get("/api/bots/{bot_id}/picture")
    async def bot_picture(bot_id: str):
        """A bot's uploaded picture (bots.avatar.read); 404 when it has none. A mascot is drawn by the page itself."""
        try:
            png = await lane.bot_picture(bot_id)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)
        if png is None:
            return JSONResponse({"error": "This bot has no uploaded picture."}, status_code=404)
        return Response(png, media_type="image/png", headers={"Cache-Control": "private, max-age=300"})

    @app.get("/api/chats/{session_id}/watch")
    async def watch_chat(session_id: str, request: Request):
        """A watched pane's live mirror of another chat: read-only SSE (history only, no sends)."""
        if lane.allowed is not None and session_id not in lane.allowed:
            return JSONResponse({"error": "That chat is outside FIRE_ALLOWED_CHATS."}, status_code=403)
        if terminal_agents.handle_of(session_id):
            return _terminal_agent_watch(session_id, request)
        try:
            watch, queue = watches.subscribe(session_id)
        except TooManyWatches as exc:
            return JSONResponse({"error": str(exc)}, status_code=429)

        async def stream():
            try:
                await watches.ready(watch)
                yield _sse(watch.snapshot())
                while True:
                    try:
                        frame = await asyncio.wait_for(queue.get(), timeout=SSE_KEEPALIVE_S)
                    except TimeoutError:
                        if await request.is_disconnected():
                            return
                        yield b": keepalive\n\n"
                        continue
                    yield _sse(frame)
            finally:
                watches.unsubscribe(session_id, queue)

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    def _terminal_agent_watch(session_id: str, request: Request):
        """A terminal agent's chat view (terminal_agents.py): its own transcript, read through Orca's nativeChat."""
        chat = getattr(lane, "_chat", None)
        if not hasattr(chat, "_tab_snapshots"):
            return JSONResponse({"error": "Terminal agents need Orca."}, status_code=404)

        async def stream():
            frames = terminal_agents.watch_frames(session_id, chat._tab_snapshots,
                                                  lambda method, params: chat._result(method, params))
            try:
                idle = 0
                async for frame in frames:
                    if frame is not None:
                        yield _sse(frame)
                        continue
                    if await request.is_disconnected():
                        return
                    idle += 1
                    if idle % 15 == 0:
                        yield b": keepalive\n\n"
            finally:
                await frames.aclose()

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    # ── voice per chat ─────────────────────────────────────────────────────

    # ``?pipeline=<id>`` (optional) names the speech pipeline the page has chosen: the Chatterbox box
    # answers with its own voices and per-chat choices; any other pipeline, or none, with Kokoro's. A voice engine whose
    # box the edition doesn't have (Kokoro in alpha, fire_engine/editions.py) lists no voices.

    @app.get("/api/voices")
    async def voices(pipeline: str | None = None):
        """Every voice this install can speak, with language and gender, plus the default voice."""
        from fire_engine import editions
        from fire_engine.chat_speech import voice_language

        if not editions.allows_box(voice_engine_of(pipeline)):
            return {"default": None, "voices": []}
        left_out = editions.languages_left_out()
        catalog = [v for v in voices_for(pipeline).catalog() if voice_language(v["id"]) not in left_out]
        default = next((v["id"] for v in catalog if v["default"]), None)
        return {"default": default, "voices": catalog}

    @app.get("/api/voices/{voice_id}/preview")
    async def voice_preview(voice_id: str, language: str | None = None):
        """A short spoken sample of one voice (Opus), in its own language, for choosing by ear. ``language`` (the voice
        picker's "See all voices"): the chat's language instead, spoken with the voice's accent."""
        from fire_engine import chatterbox, voice_engines
        from fire_engine.chat_speech import can_speak, engine_of, preview_line, voice_language

        engine = engine_of(voice_id)
        if engine != "kokoro":  # Chatterbox, VoxCPM2, KittenTTS 2 mini, Fish (fire_engine/voice_engines.py)
            store = voice_stores.get(engine)
            if store is None or voice_id not in store.pool():
                return JSONResponse({"error": f"{voice_id!r} is not a voice this install can speak."}, status_code=404)
            ok, reason = voice_engines.ENGINES[engine].availability()
            if not ok:
                return JSONResponse({"error": reason}, status_code=503)
            text = chatterbox.PREVIEW_TEXT
        elif voice_id not in {v["id"] for v in voice_catalog()}:
            return JSONResponse({"error": f"{voice_id!r} is not a voice this install can speak."}, status_code=404)
        else:
            text = preview_text_for(voice_id)
        own = voice_language(voice_id)
        if language and language != own and can_speak(engine_of(voice_id), language):
            text = preview_line(language)
        else:
            language = None
            if own and own != "en":
                text = preview_line(own) if engine != "kokoro" else text
        key = voice_id + voice_engines.ref_stamp(voice_id) + (f"@{language}" if language else "")
        audio = voice_previews.get(key)
        if audio is None:
            audio = await voice_engines.render_bytes(resources, text, voice_id, language=language)
            if audio is None:
                return JSONResponse({"error": "The voice could not render a sample."}, status_code=503)
            voice_previews[key] = audio
        return Response(content=audio, media_type="audio/ogg", headers={"Cache-Control": "no-store"})

    @app.get("/api/chats/{session_id}/voice")
    async def chat_voice(session_id: str, pipeline: str | None = None):
        """The voice one chat speaks with: its choice (null = default) and the voice actually used."""
        try:
            lane._require_allowed(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"error": str(exc)}, status_code=403)
        return voices_for(pipeline).view(session_id)

    @app.post("/api/chats/{session_id}/voice")
    async def set_chat_voice(session_id: str, request: Request, pipeline: str | None = None):
        """Choose a chat's voice: {"voice": "af_bella"}; {"voice": null} returns it to the default.
        Applies from the next phrase the chat speaks, with no restart."""
        body = await _json_body(request)
        if "voice" not in body or not (body["voice"] is None or isinstance(body["voice"], str)):
            return JSONResponse({"ok": False, "error": 'Send {"voice": "<voice id>"} or {"voice": null}.'}, status_code=400)
        try:
            lane._require_allowed(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        store = voices_for(pipeline)
        try:
            store.set(session_id, body["voice"])
        except UnknownVoice as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        return {"ok": True, **store.view(session_id)}

    @app.post("/api/chats/select")
    async def select_chat(request: Request):
        body = await _json_body(request)
        if "sessionId" in body and body["sessionId"] is None:
            # No chat. The voice's chat was hidden with no chat in view: its speech stops, its work
            # runs on, and the voice waits for the next chat in view.
            current = lane.selected
            if voice.pipeline is not None and current is not None:
                await voice.pipeline.stop_speech("operator")
            await lane.deselect()
            heard.heard(current.session_id if current is not None else None)
            return {"ok": True, "chat": None}
        session_id = str(body.get("sessionId") or "").strip()
        if lane.allowed is not None and session_id not in lane.allowed:
            return JSONResponse({"ok": False, "error": "That chat is outside FIRE_ALLOWED_CHATS."}, status_code=403)
        current = lane.selected
        if voice.pipeline is not None and current is not None and current.session_id != session_id:
            # Switching chats stops speech for the current generation; the old chat's work continues.
            await voice.pipeline.stop_speech("operator")
        try:
            chat = await lane.select(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        except ChatNotFound as exc:  # its app is still connecting: the page asks again
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=504 if exc.coming else 404)
        except NoAnswerYet as exc:  # the page asks again
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=504)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)
        # Audio replay R2: an unheard reply is spoken when its chat is selected with the voice session
        # open (Fire's "Audio queued — select to play"); selecting or leaving a chat hears it.
        finished = lane.latest_finished_turn()
        if voice.pipeline is not None and finished is not None and heard.pending(chat.session_id, finished[1]):
            voice.speak_on_open = (chat.session_id, finished[0], asyncio.get_running_loop().time() + SPEAK_ON_SELECT_S)
            logger.info("speak on select: chat %s has an unheard reply; it speaks when its voice socket opens",
                        chat.session_id)
        heard.heard(current.session_id if current is not None else None, chat.session_id)
        return {"ok": True, "chat": chat.as_json()}

    @app.post("/api/turn")
    async def typed_turn(request: Request):
        """Typed text when no voice socket is live: consent, then the running turn, else a new send.

        With a live conversation socket the text takes that socket's typed path, so the
        reply comes back spoken (reply modality follows the session posture).
        """
        body = await _json_body(request)
        text = str(body.get("text") or "").strip()
        steer = body.get("steer") is True  # Orca's alternate (Cmd/Ctrl+Enter), into the running turn at once
        # Orca store paths (Fire's draft sends ``{path, name}`` or a path); only store paths.
        # Another app's chat (fire_engine/homes/layers.py): its own store's paths, the ones its upload gave back for
        # that chat (a Codex chat's attachment was refused here though its store held it).
        layers = getattr(lane, "layers", None)
        chosen = lane.selected.session_id if lane.selected is not None else None
        expected = body.get("sessionId")
        # A Not sent row's "Send here" (``resend``): words the voice held back go as one plain message into the chat
        # whose pane shows the row, selected or not, never as an approval's answer or a steer.
        resend = body.get("resend") is True
        if resend:
            if not isinstance(expected, str) or not expected.strip() or not text:
                return JSONResponse({"ok": False, "error": "Nothing to send."}, status_code=400)
            # a held one-word reply's Send (``held``: its key). It no longer waits for the next spoken message;
            # one that already went in front of a message is not sent again.
            held = body.get("held")
            if isinstance(held, str) and held and voice.held.release(expected.strip(), held) == "joined":
                return {"ok": True, "joined": True}
            queues = await lane.queues_follow_ups()
            receipt = await lane.submit_to(expected.strip(), text, origin="voice", queue=queues)
            if not receipt.ok:
                # still Not sent, so the words wait again for the next message in that chat.
                if isinstance(held, str) and held:
                    voice.held.hold(expected.strip(), held, text, str(receipt.error or ""))
                return JSONResponse({"ok": False, "error": receipt.error}, status_code=502)
            return {"ok": True, "userItemId": receipt.user_item_id, **({"queued": receipt.queued} if receipt.queued else {})}
        if expected is not None and expected != chosen:
            return JSONResponse({"ok": False, "error": ANOTHER_CHAT}, status_code=409)
        own_store = (lambda path: layers.is_stored(chosen, path)) if layers is not None and chosen and layers.names_home(chosen) else None
        try:
            attachments = attachment_paths(body.get("attachments") if isinstance(body.get("attachments"), list) else None,
                                           accept=own_store)
        except AttachmentRefused as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        if not text and not attachments:
            return JSONResponse({"ok": False, "error": "Nothing to send."}, status_code=400)
        if lane.selected is None:
            return JSONResponse({"ok": False, "error": NO_CHAT}, status_code=409)
        # the words waiting at the live edge that the page put in front of this message (``joins``: their keys).
        # They leave now, and wait again if the message does not go.
        joins = body.get("joins")
        joining = lane.selected.session_id
        joined = voice.held.take_keys(joining, [k for k in joins if isinstance(k, str)]) if isinstance(joins, list) else []
        response = await _typed_send(text, attachments, steer, expected)
        if joined and (response.status_code >= 400 or json.loads(response.body).get("ok") is False):
            voice.held.restore(joining, joined)
        return response

    async def _typed_send(text: str, attachments: list, steer: bool, expected) -> JSONResponse:
        """The typed turn itself (``typed_turn``): the live socket's path, else consent, the running turn or a send."""
        pipeline = voice.pipeline
        if pipeline is not None and pipeline.conversation_id == lane.selected.session_id:
            if attachments:
                result = await pipeline._handle_text_input(text, images=attachments, steer=steer)
            else:
                result = await pipeline._handle_text_input(text, steer=steer)
            return JSONResponse(result, status_code=502 if "error" in result else 200)
        notice = await consume_pending_control_interaction(lane, text)
        # While Orca queues follow-ups (its setting, on by default) the words wait as its queued card.
        queues = not steer and await lane.queues_follow_ups()
        if expected is not None and notice is None and (lane.selected is None or lane.selected.session_id != expected):
            return JSONResponse({"ok": False, "error": ANOTHER_CHAT}, status_code=409)
        if notice is not None and notice.get("code") == "consent" and notice.get("delivered") is False:
            # Typed words that answer nothing while an approval waits are not taken: said, and handed back to the
            # composer (they used to vanish behind "Say yes or no").
            return JSONResponse({"ok": False, "error": notice["text"], "notice": notice}, status_code=409)
        if notice is None and not queues:
            notice = await deliver_into_the_running_turn(lane, text, origin="typed", attachments=attachments or None)
        if notice is not None:
            lane.notify(notice["level"], notice["text"], notice["code"])
            return JSONResponse({"ok": notice.get("delivered", True), "notice": notice})
        if attachments:
            receipt = await lane.submit(text, origin="typed", queue=queues, attachments=attachments)
        else:
            receipt = await lane.submit(text, origin="typed", queue=queues)
        if not receipt.ok:
            return JSONResponse({"ok": False, "error": receipt.error}, status_code=502)
        return JSONResponse({"ok": True, "userItemId": receipt.user_item_id,
                             **({"queued": receipt.queued} if receipt.queued else {})})

    @app.post("/api/heard")
    async def heard_words(request: Request):
        """words that did not go out, at the live edge (``voice_held.py``). ``mute``: the mic was muted, so the
        voice ends the utterance it is hearing and its words wait. ``wait``: a row the page gave up on (no Orca row
        matched its final, its line stalled) waits like the engine's own. ``discard``: Discard pressed; forgotten."""
        body = await _json_body(request)
        chat = str(body.get("sessionId") or "").strip()
        action = body.get("action")
        if lane.allowed is not None and chat and chat not in lane.allowed:
            return JSONResponse({"ok": False, "error": "That chat is outside FIRE_ALLOWED_CHATS."}, status_code=403)
        if action == "mute":
            pipeline = voice.pipeline
            if pipeline is not None and not pipeline.shut_down and (not chat or pipeline.conversation_id == chat):
                await pipeline.hold_heard()
            return {"ok": True}
        key = str(body.get("key") or "").strip()
        if not chat or not key:
            return JSONResponse({"ok": False, "error": "Which words?"}, status_code=400)
        if action == "wait":
            text = str(body.get("text") or "")
            reason = body.get("reason")
            voice.held.hold(chat, key, text, reason if isinstance(reason, str) else None)
            return {"ok": True}
        if action == "discard":
            voice.held.discard(chat, key)
            return {"ok": True}
        return JSONResponse({"ok": False, "error": "Unknown action."}, status_code=400)

    @app.post("/api/cancel")
    async def cancel(request: Request):
        """Fire's stop-the-work route: body ``{endpoint, conversationId, turnId}``."""
        body = await _json_body(request)
        conversation_id = str(body.get("conversationId") or "").strip()
        selected = lane.selected
        if selected is None or selected.session_id != conversation_id:
            return JSONResponse({"code": "stale_turn_address", "error": ANOTHER_CHAT}, status_code=409)
        current_turn = lane.current_turn_item_id()
        logger.info("cancel: turnId=%s current=%s", str(body.get("turnId") or "")[-24:], (current_turn or "")[-24:])
        result = await lane.cancel()
        if result.get("reason") == "error":
            return JSONResponse({"error": result.get("detail") or f"{lane.app_name(conversation_id)} did not take the cancel"}, status_code=502)
        if result.get("reason") == "idle" or not result.get("cancelled"):
            return JSONResponse({"error": "no live turn"}, status_code=404)
        pipeline = voice.pipeline
        if pipeline is not None and pipeline.conversation_id == conversation_id:
            await pipeline.stop_speech("operator")
        return {"cancelled": True}

    @app.post("/api/consent")
    async def consent(request: Request):
        """Fire's consent answer: body ``{endpoint, requestId, choice, canonicalSessionId?}``."""
        body = await _json_body(request)
        request_id = str(body.get("requestId") or "").strip()
        choice = str(body.get("choice") or "").strip()
        pending = next((v for v in lane.pending_approvals() if v.item_id == request_id), None)
        if pending is None:
            return JSONResponse({"ok": False, "error": "That request is no longer waiting."}, status_code=409)
        if choice not in {o["id"] for o in pending.options}:
            return JSONResponse({"ok": False, "error": f"{choice!r} is not one of this request's options."}, status_code=400)
        try:
            answered = await lane.answer_approval(request_id, choice)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=502)
        if not answered:
            return JSONResponse({"ok": False, "error": "That request is no longer waiting."}, status_code=409)
        return {"ok": True}

    @app.get("/api/health")
    async def health():
        reachable = lane.reachable
        home = getattr(app.state, "orca_home", None)
        if home is not None and not home.stand_in:
            if (live := home.paired()) is not None and home.status() == "reconnecting":
                # A caller waiting on engine startup sees the first verified answer; after it, an outage shows at once.
                await orca_connection.first_answer(live, 2.5)
            await home.refresh()
            reachable = home.status() == "open"
        elif reachable is None or lane.selected is None:
            try:
                await lane.list_chats()
                reachable = True
            except Exception:
                reachable = False
        selected = lane.selected
        return {
            "orca": {"reachable": bool(reachable)},
            "selected": selected.session_id if selected else None,
            "voiceSocket": voice.pipeline is not None,
            "stacks": catalog(),
            "warm": dict(resources.warm_status),
        }

    @app.get("/api/events")
    async def events(request: Request):
        queue = lane.subscribe()

        async def stream():
            try:
                selected = lane.selected
                yield _sse({"event": "chat_selected", "chat": selected.as_json() if selected else None,
                            "items": lane.snapshot_items()})
                yield _sse({"event": "chat_state", "sessionId": selected.session_id if selected else None,
                            "working": lane.working, "actionablePromptIds": list(lane.actionable),
                            "turnItemId": lane.current_turn_item_id()})
                yield _sse(_queue_frame(selected.session_id if selected else None, lane.queue))
                if (pending := lane.pending_approval()) is not None:
                    yield _sse(_consent_card(pending))
                while True:
                    try:
                        event = await asyncio.wait_for(queue.get(), timeout=SSE_KEEPALIVE_S)
                    except TimeoutError:
                        if await request.is_disconnected():
                            return
                        yield b": keepalive\n\n"
                        continue
                    frame = _sse_frame(event)
                    if frame is not None:
                        yield _sse(frame)
            finally:
                lane.unsubscribe(queue)

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    # ── the mic lease across doors (fire_engine/lease.py) ──────────────────────

    def _lease_tab(value) -> str | None:
        tab = value.strip() if isinstance(value, str) else ""
        return tab if 0 < len(tab) <= 100 else None

    @app.get("/api/lease")
    async def lease_stream(request: Request, tab: str = ""):
        """The lease as this page sees it, then every change. The stream stays open while the page
        lives; when the holder's last stream drops, the lease passes on (a closed tab releases it)."""
        page_tab = _lease_tab(tab)
        if page_tab is None:
            return JSONResponse({"error": "tab is required"}, status_code=400)
        queue = lease.open_stream(door_id, page_tab)

        async def stream():
            try:
                yield _sse(lease.frame(door_id, page_tab))
                while True:
                    try:
                        frame = await asyncio.wait_for(queue.get(), timeout=SSE_KEEPALIVE_S)
                    except TimeoutError:
                        if await request.is_disconnected():
                            return
                        yield b": keepalive\n\n"
                        continue
                    yield _sse(frame)
            finally:
                lease.close_stream(queue)

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    @app.post("/api/lease")
    async def lease_claim(request: Request):
        """Claim the mic for this page (its window became the focused, visible one). The latest claim wins.
        ``keep: true`` (the HUD): the page keeps it until its lease stream drops (fire_engine/lease.py)."""
        body = await _json_body(request)
        page_tab = _lease_tab(body.get("tab"))
        if page_tab is None:
            return JSONResponse({"ok": False, "error": "tab is required"}, status_code=400)
        return {"ok": True, **lease.claim(door_id, page_tab, keep=body.get("keep") is True)}

    # ── the voice sockets ──────────────────────────────────────────────────

    async def _refuse(websocket: WebSocket, detail: str) -> None:
        await websocket.send_text(_json_text({
            "event": "pipeline_fault", "stage": "speech_provider", "detail": detail, "recoverable": False,
        }))
        await websocket.close(code=1000)
        logger.info("voice socket refused: %s", detail)

    async def _pump(websocket: WebSocket, pipeline: MiniVoicePipeline) -> None:
        try:
            while True:
                message = await websocket.receive_text()
                try:
                    payload = json.loads(message)
                except ValueError:
                    continue
                if isinstance(payload, dict):
                    if payload.get("event") in MIC_FRAMES and not lease.allows(door_id):
                        continue  # another door holds the mic lease
                    await pipeline.handle_message(payload)
                    lease.settle()  # the message that kept the mic from a claim may have ended with this frame
        except WebSocketDisconnect:
            pass
        except RuntimeError as exc:  # receive after a server-side close
            logger.info("voice socket ended: %s", exc)

    def _sender(websocket: WebSocket):
        async def send(payload: dict) -> None:
            if payload.get("event") in SPEECH_FRAMES and not lease.allows(door_id):
                return  # another door holds the mic lease: hold back speech
            await websocket.send_text(_json_text(payload))
        return send

    @app.websocket("/api/ws")
    async def voice_socket(websocket: WebSocket):
        offered = websocket.scope.get("subprotocols") or []
        # The token rides the subprotocol and is never validated.
        await websocket.accept(subprotocol="bearer" if "bearer" in offered else None)
        conversation_id = (websocket.query_params.get("conversation_id") or "").strip()
        requested = websocket.query_params.get("speech_pipeline")
        if agent_request.get() and conversation_id.startswith(("gemini~", "hermes~", "pi~")):
            await _refuse(websocket, "This home accepts writes from the user's own Fire session only.")
            return

        if conversation_id.startswith(ENROLMENT_CONVERSATION_PREFIX):
            await _enrolment_socket(websocket, requested)
            return

        dictation_only = any(module.name == "missions" for module in modules) and re.fullmatch(
            r"new:mission-intake:[a-f0-9-]{36}", conversation_id
        ) is not None
        selected = lane.selected
        if not dictation_only and (selected is None or conversation_id != selected.session_id):
            await _refuse(websocket, NOT_SELECTED)
            return
        stack = resolve_stack(requested)
        if stack is None:
            logger.warning("voice socket: no speech pipeline %r here", requested)
            await _refuse(websocket, "Pick another voice")
            return
        # The voice picker: the asked box is the base; the chat's language picks the ears, its voice the engine.
        derived = stack.id if dictation_only else chat_speech.effective(conversation_id, requested).pipeline
        if derived != stack.id and resolve_stack(derived) is not None:
            stack = resolve_stack(derived)
        available, reason = stack.availability()
        if not available:
            await _refuse(websocket, reason or "This voice can’t start")
            return

        async with voice.lock:
            old_ws, old_pipeline = voice.ws, voice.pipeline
            voice.ws, voice.pipeline = None, None
            if old_pipeline is not None:
                await old_pipeline.shutdown()
                voice.keep_unsent(old_pipeline)
            if old_ws is not None:
                try:
                    await old_ws.close(code=1000, reason=REPLACED_REASON)
                except Exception:
                    pass
            late = LateSend()
            _mark_chosen(resources, chat_speech, conversation_id, requested, stack.id)
            session = await stack.open_session(send_json=late, resources=resources)
            try:
                await load_turn_detection()  # a press before the start-up warm is done waits here, off the loop
            except Exception:  # the pipeline loads the same files next, and says what is wrong with them
                logger.debug("turn detection did not load ahead of its socket", exc_info=True)
            pipeline = MiniVoicePipeline(
                _sender(websocket), lane=lane, resources=resources, voice_id=VoiceIdController(send_json=late),
                conversation_id=conversation_id, stack=stack, stack_session=session, dictation_only=dictation_only,
            )
            late.target = pipeline._send_json
            voice.engine = voice_engine_of(stack.id)
            voice.base = requested
            # Per phrase: the chat's voice and language by the picker's rules (fire_engine/chat_speech.py).
            pipeline.chat_voices = SpeechVoices(chat_speech, requested, voice.engine)
            pipeline.speech_language = lambda: chat_speech.language_for(conversation_id)
            pipeline.speech_log = speech_log
            pipeline.staged_attachments = getattr(app.state, "staged_attachments", None)  # A7: the composer's chips
            pipeline.relay_outcome = voice.relay_outcome
            pipeline.held_words = voice.held  # a held word waits across this chat's sockets
            voice.ws, voice.pipeline = websocket, pipeline
            await pipeline.start()
            unsent = voice.take_unsent(conversation_id)  # E: this chat's last socket closed mid-utterance
            if unsent is not None:
                key, text, dictated = unsent
                await pipeline.deliver_unsent(key, text, dictated=dictated)
            for outcome in voice.take_outcomes():  # what became of an utterance whose socket closed as it ended
                await pipeline._send_json(outcome)
            await pipeline.deliver_held()  # the words waiting in this chat, for a page that never drew them
            if not dictation_only:
                heard.voice_opened()
                queued, voice.speak_on_open = voice.speak_on_open, None
                if queued is not None and queued[0] == conversation_id and asyncio.get_running_loop().time() < queued[2]:
                    asyncio.create_task(_speak_unheard(pipeline, conversation_id, queued[1]), name="fire-speak-on-select")
        logger.info("voice socket open (chat=%s, pipeline=%s)", conversation_id, stack.id)
        try:
            with work_kind.during("ask"):  # the voice is on: end of turn is asked in this program
                await _pump(websocket, pipeline)
        finally:
            if not dictation_only:
                heard.voice_closed()
            if voice.pipeline is pipeline:
                voice.ws, voice.pipeline = None, None
                closed = getattr(resources, "voice_closed", None)
                if closed is not None:
                    closed()
            await pipeline.shutdown()
            voice.keep_unsent(pipeline)
            lease.settle()  # a message cut off with its socket keeps the mic from nobody (its words wait, Not sent)
            logger.info("voice socket closed")

    async def _enrolment_socket(websocket: WebSocket, requested: str | None) -> None:
        """Fire's VoiceEnrollmentDialog socket: capture + Voice ID only."""
        recipe = fire_recipe_for(requested)  # Voice ID setup works whichever served pipeline is chosen
        try:
            resolve_speech_pipeline(recipe)
        except ValueError as exc:
            logger.warning("voice ID socket: %s", exc)
            await _refuse(websocket, "This voice can’t start")
            return
        late = LateSend()
        pipeline = MiniVoicePipeline(
            _sender(websocket), lane=lane, resources=resources, voice_id=VoiceIdController(send_json=late),
            conversation_id=websocket.query_params.get("conversation_id") or "",
            enrolment_only=True, speech_pipeline_id=recipe,
        )
        late.target = pipeline._send_json
        voice.enrolment.add(pipeline)
        await pipeline.start()
        logger.info("voice ID setup socket open (pipeline=%s)", pipeline._speech_pipeline.id)
        try:
            with work_kind.during("ask"):  # the voice is on: end of turn is asked in this program
                await _pump(websocket, pipeline)
        finally:
            voice.enrolment.discard(pipeline)
            await pipeline.shutdown()
            logger.info("voice ID setup socket closed")

    # ── the door's modules (fire_engine/doors.py), before the page's catch-all ──

    for module in modules:
        module.mount(app)

    # ── static: the Vite build of the door's page (Fire's web UI by default) ──

    can_use_notifications = getattr(app.state, "can_use_notifications", None)

    def _page_root() -> Path:
        # A release that changes only the page can become current while this engine runs (update_routes.page_root).
        return update_routes.page_root(web_dist if web_dist is not None else WEB_DIST)

    async def _index_file(page: Path, request: Request):
        html = await asyncio.to_thread(page.read_bytes)
        # The page's own id (update_routes.page_id): a page in Fire for iPad and iPhone compares it with /api/page and
        # reloads once the Mac serves another (packages/ui/src/page-follow.ts).
        meta = b'<meta name="fire-page" content="' + update_routes.page_id(html).encode() + b'">'
        # This computer's system, whose words the page uses on a paired phone too (packages/ui/src/client-platform.ts).
        meta += b'<meta name="fire-system" content="%s">' % for_system(mac=b"darwin", windows=b"win32", linux=b"linux")
        opening = surface.opening
        if opening is not None and door_id == opening.door and (left := opening.page_ms()):
            # Fire is opening: the page keeps the shell's splash until its chat is drawn (fire_engine/opening.py).
            meta += b'<meta name="fire-opening" content="%d">' % left
        if can_use_notifications is not None and can_use_notifications(request):
            # Advertise the same access the stream checks, before the browser starts it.
            meta += b'<meta name="fire-notifications" content="available">'
            return HTMLResponse(html.replace(b"</head>", meta + b"</head>", 1), headers={"Cache-Control": "private, no-store"})
        return HTMLResponse(html.replace(b"</head>", meta + b"</head>", 1), headers={"Cache-Control": "no-cache"})

    async def _dist_file(rel: str, request: Request):
        root = _page_root().resolve()
        target = (root / rel).resolve()
        if root not in target.parents:
            return PlainTextResponse("Not found", status_code=404)
        if not target.is_file():
            # A window opened before an update still asks for its own page's parts (update_routes.earlier_asset).
            target = await asyncio.to_thread(update_routes.earlier_asset, root, rel)
            if target is None:
                return PlainTextResponse("Not found", status_code=404)
        if rel == "index.html":
            return await _index_file(target, request)
        return FileResponse(target, headers={"Cache-Control": "no-cache"})

    @app.get("/api/page")
    async def page_now():
        """The id of the page this door serves now: another once a release changes the page (a page-only update, or
        an engine that restarted on a new release)."""
        page = _page_root() / "index.html"
        html = await asyncio.to_thread(page.read_bytes) if page.is_file() else None
        return JSONResponse({"page": update_routes.page_id(html) if html is not None else None},
                            headers={"Cache-Control": "no-store"})

    @app.get("/")
    async def index(request: Request):
        page = _page_root() / "index.html"
        if page.is_file():
            return await _index_file(page, request)
        if name in (None, "fire") or web_dist is None:
            return HTMLResponse(UNBUILT_PAGE)
        return HTMLResponse(_unbuilt_page(name, web_dist))

    @app.get("/{path:path}")
    async def static_files(path: str, request: Request):
        # /assets/*, /fonts/*, /brand/*, /service-marks/*, /correlator.js (Vite copies public/).
        if path == "api" or path.startswith("api/"):
            return PlainTextResponse("Not found", status_code=404)
        return await _dist_file("hud.html" if path == "hud" else path, request)

    return HostOriginGuard(app, port=port, browser=browser), app


__all__ = ["create_app", "HostOriginGuard", "STACKS"]
