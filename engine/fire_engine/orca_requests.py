"""Revision-scoped prompt actions and explicit Orca chat recovery."""
from __future__ import annotations

import asyncio
import re
from typing import Annotated, Literal

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from fire_engine import agent_pick, orca_live
from fire_engine.homes.chat import StaleQuestion
from fire_engine.homes.client import agent_request
from fire_engine.homes.supervisor import split_chat_id
from fire_engine.lane import ChatLane, ChatNotAllowed
from fire_engine.orca_chat import STALE_REQUEST, OrcaCallError, RequestMoved, _answer_result, _frame_result
from fire_engine.orca_rpc import OrcaUnavailable
from saint_elmo_kit import approval_words


Identifier = Annotated[str, StringConstraints(min_length=1, max_length=1024)]


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Revision(Body):
    expectedRevision: int = Field(gt=0, le=2**53 - 1)


class QuestionAnswer(Body):
    questionId: Identifier
    optionIds: list[Identifier] = Field(max_length=64)
    other: str | None = Field(default=None, max_length=65536)


class Answer(Revision):
    # An app's own card has as many questions as its form has fields; Orca holds its own to the four it asks.
    answers: list[QuestionAnswer] = Field(min_length=1, max_length=64)


class Task(Body):
    taskId: Identifier


class PageCall(Body):
    name: str = Field(min_length=1, max_length=512)
    arguments: dict
    confirmed: bool = False


class PageAsk(Body):
    """What a chart or small page asks of its app's server. ``server``: as the page's own answer named it, for the words."""
    id: str = Field(min_length=1, max_length=4096)
    server: str = Field(default="", max_length=1024)
    call: PageCall | None = None
    read: str | None = Field(default=None, min_length=1, max_length=4096)
    say: str | None = Field(default=None, min_length=1, max_length=64000)


class ConversationCommand(Body):
    command: Literal["clear", "compact"]
    confirm: bool = False
    instructions: str | None = Field(default=None, min_length=1, max_length=64000)
    delivery: Literal["queue-if-active"] | None = None


class GoalSet(Body):
    kind: Literal["set"]
    objective: str = Field(min_length=1, max_length=4000)


class GoalStatus(Body):
    kind: Literal["status"]
    status: Literal["active", "paused"]


class GoalClear(Body):
    kind: Literal["clear"]


class Goal(Body):
    change: Annotated[GoalSet | GoalStatus | GoalClear, Field(discriminator="kind")]


class Rewind(Body):
    itemId: Annotated[str, StringConstraints(min_length=1, max_length=4096)]
    expectedEpoch: Identifier
    confirm: Literal[True]


class Interrupted(Body):
    turnItemId: Identifier


class UsageContinue(Interrupted):
    resetsAt: float = Field(allow_inf_nan=False)


class WorkerStop(Body):
    dispatch: Identifier
    requestId: Identifier


class Settlement(Body):
    dispatchId: Identifier
    settlement: Identifier


class WorkerAcknowledge(Body):
    settlements: list[Settlement] = Field(min_length=1, max_length=1000)


class WorkerDockWindow(Body):
    revision: int | None = Field(default=None, ge=0, le=2**53 - 1)
    anchor: Identifier | None = None
    direction: Literal["before", "after", "around"] | None = None


class WorkerApprovalAnswer(Body):
    dispatch: Identifier
    prompt: Identifier
    decision: Literal["allow", "deny"]
    reason: str | None = Field(default=None, min_length=1, max_length=4000)


class AgentPickBody(Body):
    agent: Annotated[str, StringConstraints(min_length=1, max_length=128)]
    options: dict[Annotated[str, StringConstraints(min_length=1, max_length=128)],
                  Annotated[str, StringConstraints(min_length=1, max_length=512)]] | None = Field(default=None, max_length=16)
    modelLabel: Annotated[str, StringConstraints(min_length=1, max_length=256)] | None = None


class CliUpdateRunBody(Body):
    agent: Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9-]{0,63}$")]


class Restart(Body):
    sessionIds: list[Identifier] = Field(min_length=1, max_length=512)


# Orca's limits: AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS and AGENT_CLI_UPDATE_RUN_TIMEOUT_MS (agent-cli-update-runs.ts:11-14).
CLI_UPDATE_CHECK_S = 120.0
CLI_UPDATE_RUN_S = 12 * 60.0


def refusal(code: int, message: str, reason: str | None = None) -> JSONResponse:
    return JSONResponse({"ok": False, "error": message, **({"code": reason} if reason else {})}, status_code=code)


def mount(app: FastAPI, lane: ChatLane, *, orca: bool = True) -> None:
    """Answering a question and going back to an earlier message, in any app's chat; the rest is Orca's own and comes only with Orca (``orca``)."""
    async def read(method: str, fields: dict, *, timeout_s: float = 8.0):
        if orca_live.hub() is None:
            return refusal(404, "Not available now")
        try:
            return await lane._chat._result(method, fields, timeout_s=timeout_s)
        except (OrcaUnavailable, OrcaCallError):
            return refusal(502, "That didn’t work")

    def access(request: Request, chat: str | None = None, *, home: bool = False):
        if orca_live.hub() is None and not home:
            return refusal(404, "Not available now")
        if request.method != "GET" and ("authorization" in request.headers or agent_request.get()):
            return refusal(403, "This action is available from Fire's window.")
        if chat is not None:
            try:
                lane._require_allowed(chat)
            except ChatNotAllowed:
                return refusal(403, "This chat is outside the door's scope.")
        return None

    async def write(chat: str, method: str, fields: dict, *, fingerprint: str | None = None, timeout_s=None,
                    person: bool = False):
        """``person``: an answer Orca takes only from the user (OrcaChat._as_the_person); a refusal says why."""
        try:
            _, frame = await lane._chat._mutate(method, chat, fields, fingerprint, **(
                {"timeout_s": timeout_s} if timeout_s is not None else {}
            ), **({"person": True} if person else {}))
            return _answer_result(frame) if person else _frame_result(frame)
        except RequestMoved as exc:
            return refusal(409, str(exc), "stale_request")
        except OrcaCallError as exc:
            if person:
                return refusal(409, str(exc))
            # The host fences the action again even if the snapshot still holds this revision.
            if "prompt" in fields:
                return refusal(409, STALE_REQUEST, "stale_request")
            return refusal(409, "Orca refused")
        except OrcaUnavailable:
            return refusal(502, "Orca didn’t answer")

    def seen_request(chat: str, item_id: str, revision: int, kind: str | None = None) -> bool:
        live = orca_live.hub()
        pending = live.state.chats.get(chat, {}).get("requestItems", []) if live else []
        return any(item.get("itemId") == item_id and item.get("revision") == revision
                   and (kind is None or (item.get("body") or {}).get("kind") == kind) for item in pending)

    async def home_question(chat: str, item_id: str, revision: int, answers: list[dict] | None):
        """The same card on a chat of any other app: its question is answered through the app's bridge."""
        try:
            return {"ok": True, "value": await lane._chat.respond_question(chat, item_id, revision, answers)}
        except StaleQuestion as exc:
            return refusal(409, str(exc), "stale_request")
        except OrcaCallError as exc:
            return refusal(409, str(exc))
        except OrcaUnavailable:
            return refusal(502, "The app didn’t answer")

    @app.post("/api/chats/{chat}/requests/{item_id}/answer")
    async def answer(chat: str, item_id: str, body: Answer, request: Request):
        home = split_chat_id(chat) is not None
        denied = access(request, chat, home=home)
        if denied is not None:
            return denied
        if home:
            return await home_question(chat, item_id, body.expectedRevision, [a.model_dump() for a in body.answers])
        if not seen_request(chat, item_id, body.expectedRevision, "question"):
            return refusal(409, STALE_REQUEST, "stale_request")
        return await write(chat, "agentSession.respondToQuestion",
                           {"itemId": item_id, **body.model_dump(exclude_none=True)},
                           fingerprint="agentSession.respondTo:question", person=True)

    @app.post("/api/chats/{chat}/requests/{item_id}/cancel")
    async def cancel(chat: str, item_id: str, body: Revision, request: Request):
        home = split_chat_id(chat) is not None
        denied = access(request, chat, home=home)
        if denied is not None:
            return denied
        if home:
            return await home_question(chat, item_id, body.expectedRevision, None)
        if not seen_request(chat, item_id, body.expectedRevision):
            return refusal(409, STALE_REQUEST, "stale_request")
        return await write(chat, "agentSession.cancel", {"prompt": {"itemId": item_id, **body.model_dump()}})

    @app.get("/api/chats/{chat}/commands")
    async def commands(chat: str, request: Request):
        home = split_chat_id(chat) is not None
        denied = access(request, chat, home=home)
        if denied is not None:
            return denied
        if home:
            if "authorization" in request.headers:  # a list may start the app: Pi runs its extensions for it
                return refusal(403, "This action is available from Fire's window.")
            if lane.layers is None:
                return refusal(404, "The app isn’t connected")
            try:
                return await lane.layers.commands(chat)
            except OrcaCallError as exc:
                return refusal(409, str(exc))
        fields: dict = {"sessionId": chat}
        if chat in lane._chat._picks:
            # Orca's composer lists the picked agent's commands (use-native-chat-picked-agent-commands.ts), where
            # Orca says it can (agent-session.picked-agent-commands.v1).
            _, picked = await lane._chat.live_agent_pick(chat)
            try:
                lists = agent_pick.PICKED_COMMANDS_CAPABILITY in await lane._chat.runtime_capabilities()
            except (OrcaUnavailable, OrcaCallError):
                lists = False
            if picked is not None and lists:
                fields["pickedAgent"] = {"agent": picked["agent"], **(
                    {"permissionMode": picked["permissionMode"]} if picked.get("permissionMode") else {})}
        return await read("agentSession.commands", fields)

    @app.get("/api/chats/{chat}/recovery-options")
    async def recovery_options(chat: str, request: Request):
        home = split_chat_id(chat) is not None
        denied = access(request, chat, home=home)
        if denied is not None:
            return denied
        if home:
            try:
                goal = await lane._chat.goal(chat)
                return {"rewind": {"supported": await lane._chat.rewinds(chat)}, **({"threadGoal": goal} if goal else {})}
            except OrcaCallError as exc:
                return refusal(409, str(exc))
            except OrcaUnavailable:
                return refusal(502, "The app didn’t answer")
        result = await read("agentSession.options", {"sessionId": chat})
        if not isinstance(result, dict):
            return result
        context = result.get("contextUsage") or {}
        goal = result.get("threadGoal") or result.get("reportedThreadGoal") or {}
        return {key: result[key] for key in (
            "conversationCommands", "compactInstructions", "rewind", "threadGoal", "reportedThreadGoal",
        ) if key in result} | {"contextFloor": context.get("contextFloor") or goal.get("contextFloor")}

    @app.post("/api/chats/{chat}/rewind")
    async def rewind(chat: str, body: Rewind, request: Request):
        home = split_chat_id(chat) is not None
        denied = access(request, chat, home=home)
        if denied is not None:
            return denied
        if home:
            try:
                return {"ok": True, "value": await lane._chat.rewind(chat, body.itemId)}
            except OrcaCallError as exc:
                return refusal(409, str(exc))
            except OrcaUnavailable:
                return refusal(502, "The app didn’t answer")
        return await write(chat, "agentSession.rewind", body.model_dump(exclude={"confirm"}), timeout_s=195)

    @app.post("/api/chats/{chat}/goal")
    async def goal(chat: str, body: Goal, request: Request):
        home = split_chat_id(chat) is not None
        denied = access(request, chat, home=home)
        if denied is not None:
            return denied
        if home:
            try:
                return {"ok": True, "value": await lane._chat.change_goal(chat, body.model_dump()["change"])}
            except OrcaCallError as exc:
                return refusal(409, str(exc))
            except (OrcaUnavailable, TimeoutError):
                return refusal(502, "The app didn’t answer")
        return await write(chat, "agentSession.threadGoal", body.model_dump())

    async def ask_page(chat: str, request: Request, page: str, ask: dict):
        denied = access(request, chat, home=split_chat_id(chat) is not None)
        if denied is not None:
            return denied
        try:
            return await lane._chat.page(chat, page, ask)
        except OrcaCallError as exc:
            return refusal(409, str(exc))
        except (OrcaUnavailable, TimeoutError, ConnectionError):
            return refusal(502, "The app didn’t answer")

    @app.get("/api/chats/{chat}/page")
    async def page(chat: str, id: str, request: Request):
        """The chart or small page a call brought: its HTML, the addresses it may reach, and its call."""
        found = await ask_page(chat, request, id, {})
        return found if isinstance(found, JSONResponse) else await asyncio.to_thread(JSONResponse, found, headers={"Cache-Control": "no-store"})

    @app.post("/api/chats/{chat}/page")
    async def page_asks(chat: str, body: PageAsk, request: Request):
        """A page's own button, or what it reads: its own server's tool or resource, or a message the user said yes to. A tool
        the app would run without asking anybody comes back as the question for the user."""
        if sum(one is not None for one in (body.call, body.read, body.say)) != 1:
            return refusal(400, "Ask for one thing.")
        if body.say is not None:
            denied = access(request, chat, home=split_chat_id(chat) is not None)
            if denied is not None:
                return denied
            receipt = await lane.submit_to(chat, body.say, origin="typed", queue=await lane.queues_follow_ups())
            return {"ok": True, "value": {}} if receipt.ok else refusal(409, str(receipt.error or "Not sent"))
        found = await ask_page(chat, request, body.id, {"read": body.read} if body.call is None else {"call": body.call.model_dump()})
        if isinstance(found, JSONResponse):
            return found
        if isinstance(asked := found.get("confirm"), dict):
            return {"ok": True, "confirm": {"question": approval_words.use(body.server, str(asked.get("tool") or "")),
                                            "detail": approval_words.arguments(body.call.arguments), "label": approval_words.ALLOW}}
        return {"ok": True, "value": found.get("value")}

    if not orca:
        return

    @app.post("/api/chats/{chat}/tasks/stop")
    async def stop_task(chat: str, body: Task, request: Request):
        denied = access(request, chat)
        if denied is not None:
            return denied
        return await write(chat, "agentSession.cancel", {"scope": "background-tasks", "turnId": "background-tasks", **body.model_dump()})

    @app.post("/api/chats/{chat}/tasks/stop-all")
    async def stop_all_tasks(chat: str, request: Request):
        """Stop all (Orca 1.4.309 use-structured-agent-session-stop.ts): the chat's own untargeted background stop."""
        denied = access(request, chat)
        if denied is not None:
            return denied
        return await write(chat, "agentSession.cancel", {"scope": "background-tasks", "turnId": "background-tasks"})

    # The worker chip's reads and writes (Orca 1.4.309 worker-dock-feed.ts, use-worker-dock-owner-actions.ts,
    # NativeChatWorkerApprovals.tsx), for this chat's own party only. Orca's error code comes back with a refusal,
    # so the page words it as Orca does (dispatch_inactive, approval_not_open).
    async def orchestration(method: str, fields: dict, *, timeout_s: float = 8.0, person: bool = False):
        # Stop, Clear and answers are a person's in Orca (worker-approval-access.ts): they go over Fire's paired
        # window as the person (orca_live.LiveHub.person_write), never over the socket the CLI also uses. access()
        # has already refused an agent's call, so what reaches here is the user's own press.
        try:
            frame = await orca_live.hub().person_write(method, fields) if person \
                else await lane._chat.rpc.call(method, fields, timeout_s=timeout_s)
        except OrcaUnavailable:
            return refusal(502, "Orca didn’t answer")
        error = frame.get("error") if isinstance(frame.get("error"), dict) else {}
        if not frame.get("ok"):
            return refusal(409, str(error.get("message") or "Orca refused"), error.get("code"))
        result = frame.get("result")
        return {"ok": True, "value": result if result is not None else {}}

    def party(chat: str) -> str:
        return "orca_session_id:" + chat

    @app.post("/api/chats/{chat}/worker-dock/read")
    async def worker_dock_read(chat: str, body: WorkerDockWindow, request: Request):
        denied = access(request, chat)
        if denied is not None:
            return denied
        return await orchestration("orchestration.workerDockRead",
                                   {"party": party(chat), "currentOnly": True, **body.model_dump(exclude_none=True)})

    @app.post("/api/chats/{chat}/worker-dock/stop")
    async def worker_dock_stop(chat: str, body: WorkerStop, request: Request):
        denied = access(request, chat)
        if denied is not None:
            return denied
        return await orchestration("orchestration.workerDockStop", {"party": party(chat), **body.model_dump()},
                                   person=True)

    @app.post("/api/chats/{chat}/worker-dock/acknowledge")
    async def worker_dock_acknowledge(chat: str, body: WorkerAcknowledge, request: Request):
        denied = access(request, chat)
        if denied is not None:
            return denied
        return await orchestration("orchestration.workerDockAcknowledge",
                                   {"party": party(chat), **body.model_dump(), "acknowledged": True}, person=True)

    @app.post("/api/chats/{chat}/worker-approvals/answer")
    async def worker_approval_answer(chat: str, body: WorkerApprovalAnswer, request: Request):
        denied = access(request, chat)
        if denied is not None:
            return denied
        # Only a prompt this chat's own workers asked, as the engine last received them.
        live = orca_live.hub()
        held = live.state.worker_approvals.get(chat, []) if live else []
        if not any((entry.get("approval") or {}).get("approvalId") == body.prompt
                   and ((entry.get("approval") or {}).get("worker") or {}).get("dispatchId") == body.dispatch
                   for entry in held if isinstance(entry, dict)):
            return refusal(409, STALE_REQUEST, "approval_not_open")
        return await orchestration("orchestration.approvalAnswer", body.model_dump(exclude_none=True), person=True)

    # Agent switching (Orca 1.4.309 use-native-chat-harness-switch.ts): the chat's agent, the agent picked for its next
    # message, and the agents the chat's workspace can switch to. Picks live in the engine (OrcaChat.set_agent_pick);
    # the send carries one (agent_pick.send_wire).
    async def pick_state(chat: str, active: str, picked: dict | None, *, with_agents: bool) -> dict:
        state: dict = {"activeAgent": active or None, "pick": picked}
        if not with_agents:
            return state
        supported = state["supported"] = await lane._chat.switch_supported()
        if supported:
            try:
                worktree = (await lane._chat._chat_tab(chat))[0]
            except (OrcaUnavailable, OrcaCallError):
                worktree = None
            state["worktree"] = worktree
            try:
                state["agents"] = await lane.workspace_agents(worktree) if worktree else []
            except (OrcaUnavailable, OrcaCallError):
                state["agents"] = []
        return state

    @app.get("/api/chats/{chat}/agent-pick")
    async def agent_pick_read(chat: str, request: Request, agents: bool = False):
        denied = access(request, chat)
        if denied is not None:
            return denied
        if not agents and chat not in lane._chat._picks:
            return {"activeAgent": None, "pick": None}  # the composer's read of a chat with no pick asks Orca nothing
        active, picked = await lane._chat.live_agent_pick(chat)
        return await pick_state(chat, active, picked, with_agents=agents)

    @app.post("/api/chats/{chat}/agent-pick")
    async def agent_pick_write(chat: str, body: AgentPickBody, request: Request):
        denied = access(request, chat)
        if denied is not None:
            return denied
        try:
            active, picked = await lane._chat.set_agent_pick(chat, body.agent, body.options, body.modelLabel)
        except OrcaCallError as exc:
            return refusal(409, str(exc), "switch_unavailable")
        except OrcaUnavailable:
            return refusal(502, "Orca didn’t answer")
        return await pick_state(chat, active, picked, with_agents=False)

    # The CLI update section in the model popover (Orca 1.4.309 NativeChatModelCliUpdatePrompt.tsx, agent-cli-updates.ts:
    # checkAgentCliUpdatesOnOpen asks for the shown agent with refreshModelList; runAgentCliUpdate). The check is a read;
    # the run is the user's own press (an agent's call is refused before Orca is asked). Orca's own time limits.
    @app.get("/api/chats/{chat}/cli-update")
    async def cli_update_check(chat: str, request: Request, agent: str, refresh: bool = False):
        denied = access(request, chat)
        if denied is not None:
            return denied
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", agent):
            return refusal(400, "Name one agent.")
        return await read("agentCliUpdate.check", {"agents": [agent], **({"refreshModelList": True} if refresh else {})},
                          timeout_s=CLI_UPDATE_CHECK_S)

    @app.post("/api/chats/{chat}/cli-update/run")
    async def cli_update_run(chat: str, body: CliUpdateRunBody, request: Request):
        denied = access(request, chat)
        if denied is not None:
            return denied
        # A failed update is an answer, not a failed call: Orca's {ok: false, output, command} comes back as it gave it
        # (AgentCliUpdateFailedDialog shows it), so the call's own result is not judged by its `ok`.
        try:
            frame = await lane._chat.rpc.call("agentCliUpdate.run", {"agent": body.agent}, timeout_s=CLI_UPDATE_RUN_S)
        except (OrcaUnavailable, OrcaCallError):
            return refusal(502, "That didn’t work")
        result = frame.get("result") if frame.get("ok") else None
        if not isinstance(result, dict) or not isinstance(result.get("ok"), bool):
            return refusal(502, "That didn’t work")
        return result

    @app.post("/api/chats/{chat}/conversation-command")
    async def conversation_command(chat: str, body: ConversationCommand, request: Request):
        denied = access(request, chat)
        if denied is not None:
            return denied
        if body.command == "clear" and not body.confirm:
            return refusal(400, "Confirm before clearing the conversation.")
        if body.command == "clear" and (body.instructions is not None or body.delivery is not None):
            return refusal(400, "Clear does not take additional options.")
        return await write(chat, "agentSession.conversationCommand",
                           body.model_dump(exclude_none=True, exclude={"confirm"}), timeout_s=195)

    @app.post("/api/chats/{chat}/continue-interrupted")
    async def continue_interrupted(chat: str, body: Interrupted, request: Request):
        denied = access(request, chat)
        if denied is not None:
            return denied
        return await read("agentSession.continueInterrupted", {"sessionId": chat, **body.model_dump()}, timeout_s=195)

    @app.post("/api/chats/{chat}/cancel-usage-continuation")
    async def cancel_usage_continuation(chat: str, body: UsageContinue, request: Request):
        denied = access(request, chat)
        if denied is not None:
            return denied
        return await read("agentSession.cancelUsageLimitContinue", {"sessionId": chat, **body.model_dump()})

    @app.get("/api/orca/restart-offers")
    async def restart_offers(request: Request):
        result = await read("agentSession.restartResumable", {})
        if isinstance(result, dict) and lane.allowed is not None:
            return {key: [row for row in result.get(key, []) if row.get("sessionId") in lane.allowed]
                    for key in ("sessions", "failed")}
        return result

    async def restart_action(body: Restart, request: Request, method: str):
        denied = access(request)
        if denied is not None:
            return denied
        for session_id in body.sessionIds:
            denied = access(request, session_id)
            if denied is not None:
                return denied
        return await read(method, body.model_dump(), timeout_s=195)

    @app.post("/api/orca/restart-offers/continue")
    async def restart_continue(body: Restart, request: Request):
        return await restart_action(body, request, "agentSession.restartContinue")

    @app.post("/api/orca/restart-offers/dismiss")
    async def restart_dismiss(body: Restart, request: Request):
        return await restart_action(body, request, "agentSession.restartResumableDismiss")

    # Orca 1.4.309's chat history size and cleanup (orca_chat_history.py): Settings › Agents' row and the large-history
    # notice read; the switch and Free up space are the user's own presses, never an agent's.
    @app.get("/api/orca/chat-history")
    async def chat_history(size: str = "1"):
        """The history's size and the row's settings, as Orca has them; ``?size=0`` reads the settings alone."""
        try:
            return await lane.chat_history(size != "0")
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.get("/api/orca/chat-history/old")
    async def chat_history_old():
        """Orca's preview of its chats from deleted workspaces: {preview: {previewId, chats, bytes, expiresAt} | null}."""
        try:
            return {"preview": await lane.chat_history_preview()}
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    async def _chat_history_body(request: Request) -> dict | JSONResponse:
        if "authorization" in request.headers:
            return JSONResponse({"ok": False, "error": "Only the user changes Orca's chat history."}, status_code=403)
        try:
            body = await request.json()
        except ValueError:
            body = {}
        return body if isinstance(body, dict) else {}

    @app.post("/api/orca/chat-history/switch")
    async def chat_history_switch(request: Request):
        """Delete Orca chats when a workspace is deleted, on or off ({on}): settings.update with that key alone."""
        body = await _chat_history_body(request)
        if isinstance(body, JSONResponse):
            return body
        if not isinstance(body.get("on"), bool):
            return JSONResponse({"ok": False, "error": "Say on or off."}, status_code=400)
        try:
            return {"ok": True, "on": await lane.chat_history_switch(body["on"])}
        except OrcaCallError as exc:
            return JSONResponse({"ok": False, "error": str(exc), "refusedBy": "orca"}, status_code=409)
        except OrcaUnavailable as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    @app.post("/api/orca/chat-history/delete")
    async def chat_history_delete(request: Request):
        """Free up space ({previewId}): Orca deletes the chats its preview named and turns the switch on. Orca's answer."""
        body = await _chat_history_body(request)
        if isinstance(body, JSONResponse):
            return body
        try:
            return {"ok": True, "result": await lane.chat_history_delete(str(body.get("previewId") or ""))}
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except OrcaCallError as exc:
            return JSONResponse({"ok": False, "error": str(exc), "refusedBy": "orca"}, status_code=409)
