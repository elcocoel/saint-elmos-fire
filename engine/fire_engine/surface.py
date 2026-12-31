"""An agent operates the open page.

The original Fire gave its agents one tool, ``surface_action``, with two operations: ``discover`` (what the mounted
page offers) and ``invoke`` (run one action, with arguments). The engine sent a capability frame down the turn's stream
to the page, under a request id, and waited for the page's answer under the same id.
Here the engine relays the same two operations from any local caller (``tools/surface.mjs``, or the bridge an agent's
home builds from the Fire guide) to a door's open page, and returns what the page answers:

  POST /api/surface               {operation: "discover"|"invoke", action?, arguments?, door?} -> the page's answer
  GET  /api/surface               the doors with a page open, and the current door
  WS   /api/surface/socket?tab=   (the page) commands down {event: "surface_command", id, request}; up
                                  {type: "result", id, answer}, {type: "working", id} (still on it: the wait goes
                                  on, up to MAX_WAIT_S) and {type: "claim"} (the user is looking at this page)

The page's end is a WebSocket, not another event stream: a browser holds at most six HTTP connections to one host,
and the page already keeps several streams open (events, the lease, a watch per extra pane); a WebSocket is outside
that pool, so a fourth pane never starves the page's fetches.

Which page: the named ``door``; else, when the call names the agent's own ``chat`` (the window tool sends it), the door
whose page shows that chat (one that holds the mic lease first, else the one the user looked at last); else the
current door (the one whose page holds the mic lease: where the user is talking), else the door the call came in on.
A chat that no open door shows still reaches the current door, and the answer says so (``note``). So one window tool
serves every door of the engine: a chat shown in another app's door drives that door, one shown in Fire drives Fire. In a door, the page
the user looked at last. The page carries the action out and says what is now true; the
engine adds only the ``door``. A command the page doesn't answer in time has an unknown outcome and is never sent again
(Fire: a timed-out action was recorded as unknown, not re-executed).

The Host/Origin guard of each door covers these routes as it covers every other: a web page elsewhere can't drive them.

Also here, because the page's rename action needs it: ``POST /api/chats/{id}/rename {title}``, Orca's
``agentSession.rename`` (its canonical name setter: history, tabs and the status feed share the name).
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass, field

from fastapi import Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

logger = logging.getLogger(__name__)

TIMEOUT_S = 20.0  # a named action may wait for the tree to show its effect (a few seconds); then the outcome is unknown
#: A page working on a command (or holding it in its queue, behind others) says so every few seconds ("working"), and
#: the wait goes on while it does, up to this. So "start a hundred chats" or a burst sent together isn't cut off; a page
#: that goes quiet still times out after TIMEOUT_S.
MAX_WAIT_S = 600.0
OPERATIONS = frozenset({"discover", "invoke"})
MAX_BODY = 64 * 1024
MAX_RESULT_BODY = 1024 * 1024
MAX_TITLE = 200


@dataclass(eq=False)
class SurfacePage:
    """One open page of a door: its command queue, and when the user last looked at it."""

    door: str
    tab: str
    seen: float
    #: Whether its window is in front, as the page last said; None: it didn't say.
    front: bool | None = None
    queue: asyncio.Queue = field(default_factory=asyncio.Queue)


class SurfaceRelay:
    """Engine-wide: every door's open pages, and the commands waiting for their answers."""

    def __init__(self, lease=None, *, doors: Iterable[str] = ("fire",), timeout_s: float = TIMEOUT_S,
                 now: Callable[[], float] = time.monotonic, origins: dict[str, str] | None = None) -> None:
        self.lease = lease
        self.doors = list(doors)
        self.origins = origins or {}
        self.timeout_s = timeout_s
        self._now = now
        self._pages: list[SurfacePage] = []
        self._waiting: dict[str, asyncio.Future] = {}
        self._working: dict[str, float] = {}  # request id -> when the page last said it is on it
        #: The chats a door's page shows now (its selected chat and its watched panes), by door name: set by the
        #: engine (fire_engine/doors.py), so a call that names its chat reaches the door that shows it.
        self.shows: Callable[[str], Iterable[str]] | None = None
        #: A chat by its id in Fire's list, from its app's own id: set by the engine too (``named``).
        self.names: Callable[[str], str | None] | None = None
        #: Commands a door's module runs in the engine, page open or not, by name: (what discover lists, run(arguments,
        #: the caller's chat id) -> answer). The module adds them in ``mount`` (``offer``); the engine forgets them when the door closes.
        self.commands: dict[str, tuple[dict, Callable[[dict, str | None], Awaitable[dict]]]] = {}
        self._offered: dict[str, set[str]] = {}  # the names each door added
        #: This launch's splash (fire_engine/opening.py), when a shell started the engine: set by the engine too.
        self.opening = None

    def offer(self, door: str, commands: dict[str, tuple[dict, Callable[[dict, str | None], Awaitable[dict]]]]) -> None:
        """Adds a door's commands, all or none: a name the engine's catalog or another door has is never replaced."""
        from fire_engine.world_routes import load_commands

        taken = sorted(commands.keys() & (load_commands().keys() | self.commands.keys()))
        if taken:
            raise ValueError(f"{door} can't offer {', '.join(taken)}: the engine or another door has it")
        self.commands.update(commands)
        self._offered.setdefault(door, set()).update(commands)

    def withdraw(self, door: str) -> None:
        """Forgets a door's commands: it closed, or never finished opening."""
        for name in self._offered.pop(door, ()):
            self.commands.pop(name, None)

    # ── pages ──

    def open(self, door: str, tab: str) -> SurfacePage:
        page = SurfacePage(door, tab, self._tick())
        self._pages.append(page)
        return page

    def close(self, page: SurfacePage) -> None:
        if page in self._pages:
            self._pages.remove(page)

    def claim(self, door: str, tab: str) -> bool:
        """The user looked at this page: it is the door's page for the next command."""
        hit = False
        for page in self._pages:
            if page.door == door and page.tab == tab:
                page.seen = self._tick()
                hit = True
        return hit

    def look(self, page: SurfacePage, front: object) -> None:
        """The page's window came to the front, or left it."""
        if isinstance(front, bool):
            page.front = front

    def in_front(self) -> bool | None:
        """Whether a window of Fire's is in front now; None when no page has said."""
        said = [page.front for page in self._pages if page.front is not None]
        return any(said) if said else None

    def page_for(self, door: str, tab: str | None = None) -> SurfacePage | None:
        pages = [p for p in self._pages if p.door == door and (tab is None or p.tab == tab)]
        return max(pages, key=lambda p: p.seen) if pages else None

    def broadcast(self, frame: dict, *, doors: Iterable[str]) -> int:
        """Sends ``frame`` to every open page of these doors (Fire's shared settings); answers how many."""
        wanted = set(doors)
        sent = 0
        for page in self._pages:
            if page.door in wanted:
                page.queue.put_nowait(frame)
                sent += 1
        return sent

    def open_doors(self) -> dict[str, int]:
        out: dict[str, int] = {}
        for page in self._pages:
            out[page.door] = out.get(page.door, 0) + 1
        return out

    def door_for(self, door: str | None, *, arrived: str) -> str:
        """The named door, else the door holding the mic lease, else the door the call came in on."""
        if door:
            return door
        holder = getattr(self.lease, "holder", None) if self.lease is not None else None
        if holder is not None and holder.door in self.doors:
            return holder.door
        return arrived

    def named(self, chat: str | None) -> str | None:
        """The caller's chat as Fire's list names it: a tool that serves several chats of an app sends the app's own id."""
        return (self.names(chat) or chat) if chat and self.names is not None else chat

    def route(self, door: str | None, *, arrived: str, chat: str | None = None) -> tuple[str, str | None]:
        """The door a call reaches, and a note when the call named a chat that no open door shows."""
        if door or not chat or self.shows is None:
            return self.door_for(door, arrived=arrived), None
        showing = []
        for name in self.open_doors():
            try:
                if chat in set(self.shows(name)):
                    showing.append(name)
            except Exception:  # noqa: BLE001 - a door that can't say what it shows shows nothing
                logger.exception("surface: %s could not say what it shows", name)
        if showing:
            holder = getattr(self.lease, "holder", None) if self.lease is not None else None
            if holder is not None and holder.door in showing:
                return holder.door, None
            return max((p for p in self._pages if p.door in showing), key=lambda p: p.seen).door, None
        target = self.door_for(None, arrived=arrived)
        return target, (f"Your chat ({chat}) is not shown in any open window, so this went to {target}, where the "
                        "user is now. Name a door to reach another.")

    def _tick(self) -> float:
        # Strictly increasing, so two opens in the same clock tick still order.
        now = self._now()
        last = max((p.seen for p in self._pages), default=None)
        return now if last is None or now > last else last + 1e-6

    # ── commands ──

    async def command(self, door: str | None, request: dict, *, arrived: str,
                      timeout_s: float | None = None, tab: str | None = None) -> dict:
        target = self.door_for(door, arrived=arrived)
        page = self.page_for(target, tab)
        if page is None:
            return {"ok": False, "code": "surface_unavailable", "door": target,
                    "message": f"No {target} page is open, so nothing on screen can be operated. "
                               f"Open {target} (or name another door) and try again."}
        request_id = uuid.uuid4().hex
        future: asyncio.Future = asyncio.get_running_loop().create_future()
        self._waiting[request_id] = future
        await page.queue.put({"event": "surface_command", "id": request_id, "request": request})
        quiet = self.timeout_s if timeout_s is None else timeout_s
        started = time.monotonic()
        try:
            while True:
                try:
                    answer = await asyncio.wait_for(asyncio.shield(future), quiet)
                    break
                except TimeoutError:
                    said = self._working.get(request_id)
                    now = time.monotonic()
                    if said is not None and now - said < quiet and now - started < MAX_WAIT_S:
                        continue  # the page is on it: wait on
                    raise
        except TimeoutError:
            logger.warning("surface: %s %s on %s got no answer; outcome unknown", request.get("operation"),
                           request.get("action") or "", target)
            return {"ok": False, "code": "surface_timeout", "door": target,
                    "message": "The page did not answer in time, so the outcome is unknown. "
                               "Read the view before trying again; the command was not sent twice."}
        finally:
            self._waiting.pop(request_id, None)
            self._working.pop(request_id, None)
        if not _is_answer(answer):
            return {"ok": False, "code": "surface_bad_answer", "door": target,
                    "message": "The page answered with something that is not an answer."}
        return {**answer, "door": target}

    def working(self, request_id: str) -> bool:
        """The page says it is on this command (running it, or holding it behind others). False when nobody waits."""
        future = self._waiting.get(request_id)
        if future is None or future.done():
            return False
        self._working[request_id] = time.monotonic()
        return True

    def answer(self, request_id: str, answer) -> bool:
        """The page's answer to a command. False when nobody waits for it any more (it came too late)."""
        future = self._waiting.get(request_id)
        if future is None or future.done():
            return False
        future.set_result(answer)
        return True


def _is_answer(value) -> bool:
    return isinstance(value, dict) and isinstance(value.get("ok"), bool) and isinstance(value.get("code"), str)


def _chat(value) -> str | None:
    """The caller's own chat, as Fire's list names it (``<app>~<id>``, or Orca's session id)."""
    chat = value.strip() if isinstance(value, str) else ""
    return chat if 0 < len(chat) <= 200 else None


def _tab(value) -> str | None:
    tab = value.strip() if isinstance(value, str) else ""
    return tab if 0 < len(tab) <= 100 else None


async def _body(request: Request) -> dict | None:
    raw = await request.body()
    if len(raw) > MAX_BODY:
        return None
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        return None
    return body if isinstance(body, dict) else None


def _bad(message: str, status: int = 400, code: str = "invalid_arguments") -> JSONResponse:
    return JSONResponse({"ok": False, "code": code, "message": message}, status_code=status)


STATUS = {"surface_unavailable": 503, "surface_timeout": 504}


def mount(app, relay: SurfaceRelay, lane, *, door: str) -> None:
    """The surface routes for the door ``app`` serves, the rename write, the stop-and-close question the user can
    answer by voice (fire_engine/close_ask.py), and the remembered coordinators and workers (fire_engine/chat_roles.py)."""
    from fire_engine import chat_roles, close_ask

    close_ask.mount(app, lane, door=door)
    # Who is a coordinator and who works for whom: one store for every door of the engine.
    roles = chat_roles.ChatRoles.shared(app.state.chat_voices.state_root)
    chat_roles.mount(app, roles)
    # Who runs whom, from Orca's own orchestration records first (fire_engine/crew.py), the user's words last.
    from fire_engine import crew

    crew.mount(app, roles)

    @app.get("/api/surface")
    async def surface_state(request: Request, chat: str = ""):
        """Which doors have a page open, and which door an unqualified command reaches now (from ``chat``, if given).
        The shells ask it, under their splash, until it answers 200: while Fire opens it is the splash's answer."""
        opening = relay.opening
        if (opening is not None and door == opening.door and opening.holding() and "authorization" not in request.headers
                and "sec-fetch-site" not in request.headers):  # the shell's own question: not an agent's, nor a page's
            return JSONResponse({"opening": opening.app}, status_code=503)
        current, note = relay.route(None, arrived=door, chat=relay.named(_chat(chat)))
        return {"doors": relay.open_doors(), "current": current, "known": relay.doors, "origins": relay.origins,
                **({"note": note} if note else {})}

    from fire_engine import world_relay

    page_names = world_relay.PageNames()

    @app.post("/api/surface")
    async def surface_command(request: Request):
        """An agent's discover or invoke: the open page's commands, relayed to the page; the engine's world commands
        (fire_engine/world_relay.py), run here as the agent's call. Answers what the page or the engine answers."""
        body = await _body(request)
        if body is None:
            return _bad("The body must be a JSON object (at most 64 KB).")
        operation = body.get("operation")
        if operation not in OPERATIONS:
            return _bad("operation must be discover or invoke.")
        command: dict = {"operation": operation}
        if operation == "invoke":
            action = body.get("action")
            if not isinstance(action, str) or not action.strip() or len(action) > 100:
                return _bad("invoke needs an action name (from discover).")
            arguments = body.get("arguments", {})
            if arguments is None:
                arguments = {}
            if not isinstance(arguments, dict):
                return _bad("arguments must be an object.")
            command.update(action=action.strip(), arguments=arguments)
        target = body.get("door")
        if target is not None and (not isinstance(target, str) or target not in relay.doors):
            known = ", ".join(relay.doors)
            return _bad(f"{target!r} is not a door here (doors: {known}).", status=404, code="door_unknown")
        if operation == "invoke" and (mine := relay.commands.get(command["action"])) is not None:
            try:
                return JSONResponse(await mine[1](command["arguments"], relay.named(_chat(body.get("chat")))))
            except Exception:  # noqa: BLE001 - the agent gets the usual answer, the log says why
                logger.exception("surface: %s failed", command["action"])
                return JSONResponse({"ok": False, "code": "command_failed",
                                     "message": f"{command['action']} failed, so whether it changed anything is unknown. "
                                                "Read before you try again."})
        # The door this call reaches, once: the named one, else the one showing the caller's chat, else the current one.
        chat = relay.named(asked := _chat(body.get("chat")))
        target, note = relay.route(target, arrived=door, chat=chat)
        said = {**({"note": note} if note else {}), **({"chat": chat} if chat != asked else {})}

        def noted(answer):
            return {**answer, **said}
        world = body.get("world") is True or isinstance(body.get("family"), str)
        if operation == "invoke":
            entry = next((e for e in await world_relay.catalog(request.app, request) if e["name"] == command["action"]), None)
            if entry is not None and entry.get("engine") != world_relay.SURFACE:
                held = await page_names.get(relay, target, arrived=door)
                if held is None or command["action"] not in held:  # the page doesn't hold it (or no page): the engine's
                    answer = await world_relay.invoke(request.app, request, command["action"], command["arguments"])
                    return JSONResponse(noted({**answer, "door": target}),
                                        status_code=STATUS.get(answer.get("code"), 200) if not answer.get("ok") else 200)
        answer = await relay.command(target, command, arrived=door)
        if operation == "discover" and world:
            family = body.get("family") if isinstance(body.get("family"), str) else None
            theirs = await world_relay.world_actions(request.app, request, family)
            if answer.get("ok"):
                mine = (answer.get("result") or {}).get("actions") or []
                names = {a.get("name") for a in mine if isinstance(a, dict)}
                answer = {**answer, "result": {**answer["result"], "actions": [*mine, *(a for a in theirs if a["name"] not in names)]}}
            else:  # no window open: the engine's own commands still answer
                answer = {"ok": True, "code": "ok", "message": answer.get("message", ""), "door": answer.get("door"),
                          "result": {"actions": theirs, "page": False}}
        if operation == "discover" and relay.commands and (answer.get("ok") or answer.get("code") == "surface_unavailable"):
            result = answer.get("result") or {"page": False}
            answer = {**answer, "ok": True, "code": "ok",
                      "result": {**result, "actions": [*(result.get("actions") or []), *(c[0] for c in relay.commands.values())]}}
        answer = noted(answer)
        return JSONResponse(answer, status_code=STATUS.get(answer.get("code"), 200) if not answer.get("ok") else 200)

    @app.websocket("/api/surface/socket")
    async def surface_socket(websocket: WebSocket):
        """The page's end: commands go down; answers and claims come up. Open while the page lives."""
        await websocket.accept()
        page_tab = _tab(websocket.query_params.get("tab"))
        if page_tab is None:
            await websocket.close(code=1008, reason="tab is required")
            return
        page = relay.open(door, page_tab)

        async def down():
            await websocket.send_text(json.dumps({"event": "surface_ready", "door": door, "tab": page_tab}))
            while True:
                frame = await page.queue.get()
                await websocket.send_text(json.dumps(frame, ensure_ascii=False))

        sender = asyncio.create_task(down(), name=f"surface-{door}-{page_tab}")
        try:
            while True:
                raw = await websocket.receive_text()
                if len(raw) > MAX_RESULT_BODY:
                    continue
                try:
                    message = json.loads(raw)
                except ValueError:
                    continue
                if not isinstance(message, dict) or (len(raw) > MAX_BODY and message.get("type") != "result"):
                    continue
                if message.get("type") == "result" and isinstance(message.get("id"), str) and "answer" in message:
                    relay.answer(message["id"], message["answer"])
                elif message.get("type") == "working" and isinstance(message.get("id"), str):
                    relay.working(message["id"])
                elif message.get("type") == "claim":
                    relay.claim(door, page_tab)
                elif message.get("type") == "front":
                    relay.look(page, message.get("front"))
        except WebSocketDisconnect:
            pass
        finally:
            sender.cancel()
            relay.close(page)

    @app.post("/api/chats/{session_id}/rename")
    async def rename_chat(session_id: str, request: Request):
        """Orca's rename (agentSession.rename): the chat's one name, in Orca's tabs, history and this tree."""
        from fire_engine.lane import ChatNotAllowed
        from fire_engine.orca_chat import OrcaCallError, _frame_result
        from fire_engine.orca_rpc import OrcaUnavailable

        body = await _body(request) or {}
        title = body.get("title")
        title = title.strip() if isinstance(title, str) else ""
        if not title or len(title) > MAX_TITLE:
            return JSONResponse({"ok": False, "error": f"title must be 1-{MAX_TITLE} characters."}, status_code=400)
        try:
            lane._require_allowed(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        layers = getattr(lane, "layers", None)
        if "~" in session_id and layers is None:  # homes off: no app but Orca to rename in
            return JSONResponse({"ok": False, "error": "This home's chats can't be renamed from here yet."}, status_code=409)
        try:
            if layers is not None:  # another app's chat: its own rename (session/titleChanged), when it offers one
                renamed = await layers.rename(session_id, title)
                if renamed is not None:
                    logger.info("rename: %s -> %r", session_id, title)
                    return renamed
            _frame_result(await lane._chat.rpc.call("agentSession.rename", {"sessionId": session_id, "name": title},
                                                    timeout_s=8.0))
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)
        logger.info("rename: %s -> %r", session_id, title)
        return {"ok": True, "sessionId": session_id, "title": title}


__all__ = ["SurfacePage", "SurfaceRelay", "mount"]
