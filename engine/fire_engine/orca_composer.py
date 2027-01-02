"""Live Orca composer reads and launch defaults for Fire's own window."""

from __future__ import annotations

import json

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine.handoff import _call, detected_chat_agents
from fire_engine.orca_chat import PERMISSION_MODES_BY_AGENT, OrcaCallError, item_text, made_change
from fire_engine.orca_rpc import OrcaUnavailable


def permission_default(agent: str, launch: dict, legacy: str | None) -> str | None:
    modes = PERMISSION_MODES_BY_AGENT.get(agent)
    if not modes:
        return None
    typed = launch.get("agentPermission")
    choice = (typed.get("overrides", {}).get(agent, typed.get("default"))
              if isinstance(typed, dict) else legacy)
    return choice if choice == "own" or choice in modes else "ask"


def session_option_pick(models: list[dict], key: str, model: str, value: str) -> dict:
    selected = next((row for row in models if row["id"] == model), None)
    if not selected or (key == "model" and model != value):
        raise ValueError("Choose a model from this agent’s list.")
    if key == "effort" and value not in {effort["value"] for effort in selected["efforts"]}:
        raise ValueError("Choose an effort this model supports.")
    return {"modelId": model, "optionId": key, "value": value}


def unavailable() -> JSONResponse:
    return JSONResponse({"error": "Orca’s composer settings are unavailable."}, status_code=503)


def mount(app) -> None:
    lane = app.state.lane
    path = app.state.chat_voices.state_root / "orca-follow-ups.json"

    def follow_ups() -> bool | None:
        try:
            value = json.loads(path.read_text())
        except (OSError, ValueError):
            return None
        return value if isinstance(value, bool) else None

    lane.orca_follow_up_override = follow_ups

    def denied(request: Request) -> bool:
        return "authorization" in request.headers

    async def settings(worktree: str, agent: str | None = None) -> dict:
        if not worktree or (lane.layers is not None and lane.layers.names_home(worktree)):
            raise ValueError("Choose an Orca workspace.")
        rpc = lane._chat.rpc
        detected = await detected_chat_agents(rpc, worktree)
        launch = (await _call(rpc, "settings.getAgentLaunch", {})).get("settings") or {}
        general = (await _call(rpc, "settings.get", {})).get("settings") or {}
        if agent and agent not in detected:
            raise ValueError("Choose an installed chat agent.")
        disabled = launch.get("disabledTuiAgents") or []
        available = [entry for entry in detected if entry not in disabled]
        seed = {}
        modes = PERMISSION_MODES_BY_AGENT.get(agent or "", ())
        if agent in available:
            support = await _call(rpc, "agentSession.createSupport", {"worktree": worktree, "agent": agent})
            seed = support.get("seedOptions") or {}
        queue = follow_ups()
        effective = permission_default(agent or "", launch, general.get("nativeChatPermissionMode"))
        typed = launch.get("agentPermission")
        overrides = typed.get("overrides") or {} if isinstance(typed, dict) else {}
        choice = overrides.get(agent, "default") if isinstance(typed, dict) else effective
        return {
            "agents": [{"id": entry, "enabled": entry in available} for entry in detected],
            "defaultAgent": launch.get("defaultTuiAgent") if launch.get("defaultTuiAgent") in available else None,
            "permission": effective,
            "permissionChoice": choice if modes else None,
            "permissionModes": (["default", "own", *modes] if modes and isinstance(typed, dict) else list(modes)),
            "model": seed.get("model"),
            "effort": seed.get("effort"),
            "queueFollowUps": queue if queue is not None else general.get("nativeChatQueueFollowUps") is not False,
        }

    @app.get("/api/orca/composer")
    async def read_composer(worktree: str, agent: str | None = None):
        try:
            return await settings(worktree, agent)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        except (OrcaCallError, OrcaUnavailable):
            return unavailable()

    @app.post("/api/orca/composer")
    async def change_composer(request: Request):
        if denied(request):
            return JSONResponse({"error": "Use the composer settings in Fire."}, status_code=403)
        try:
            body = await request.json()
            if not isinstance(body, dict):
                raise ValueError("Choose a composer setting.")
            worktree, agent, key, value = (body.get(field) for field in ("worktree", "agent", "key", "value"))
            if not isinstance(worktree, str) or (agent is not None and not isinstance(agent, str)):
                raise ValueError("Choose an Orca workspace.")
            before = await settings(worktree, agent)
            rpc = lane._chat.rpc
            enabled = {entry["id"] for entry in before["agents"] if entry["enabled"]}
            if key == "queueFollowUps" and isinstance(value, bool):
                # Orca 1.4.255 exposes this preference through settings.get. Its writer is desktop IPC.
                path.parent.mkdir(parents=True, exist_ok=True)
                temporary = path.with_suffix(".tmp")
                temporary.write_text(json.dumps(value))
                temporary.replace(path)
            elif key == "enabled" and agent and isinstance(value, bool):
                await _call(rpc, "settings.mutateAgentLaunch", {"type": "availability", "agent": agent, "enabled": value})
            elif key == "defaultAgent" and agent in enabled and (value == agent or value is None):
                if value is None and before["defaultAgent"] != agent:
                    raise ValueError("The default agent has changed.")
                await _call(rpc, "settings.mutateAgentLaunch", {"type": "default", "agent": value})
            elif key == "permission" and agent in enabled and value in before["permissionModes"]:
                if "own" in before["permissionModes"]:
                    await _call(rpc, "settings.mutateAgentLaunch", {"type": "permission", "agent": agent, "choice": value})
                else:
                    await _call(rpc, "settings.update", {"nativeChatPermissionMode": value})
            elif key in ("model", "effort") and agent in enabled and isinstance(value, str):
                model = body.get("model")
                if not isinstance(model, str):
                    raise ValueError("Choose a model first.")
                models = (await lane.chat_models(agent, worktree))["models"]
                pick = session_option_pick(models, key, model, value)
                await _call(rpc, "settings.mutateNativeChatSessionOptions",
                            {"type": "apply-picks", "agent": agent, "picks": [pick]})
            else:
                raise ValueError("Choose a supported composer setting.")
            return await settings(worktree, agent)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        except (OrcaCallError, OrcaUnavailable, OSError):
            return unavailable()


def mount_item(app, lane) -> None:
    """One item's whole text: what a command printed, a file's full diff. For every app's chats, with Orca or without."""

    @app.get("/api/orca/composer/{session_id}/item")
    async def read_item(session_id: str, itemId: str, part: str | None = None):
        from fire_engine.lane import ChatNotAllowed

        try:
            lane._require_allowed(session_id)
        except ChatNotAllowed:
            return JSONResponse({"error": "This chat is outside this window’s scope."}, status_code=403)
        if not itemId or len(itemId) > 1024 or part not in (None, "input"):
            return JSONResponse({"error": "This message is unavailable."}, status_code=404)
        if lane.layers is not None and lane.layers.names_home(session_id):
            if part is not None:
                return JSONResponse({"error": "This item is unavailable."}, status_code=404)
            detail = getattr(lane._chat, "home_tool_detail", None)
            try:
                result = await detail(session_id, itemId) if detail else None
            except OrcaCallError:
                return unavailable()
            return result if result is not None else JSONResponse({"error": "This item is unavailable."}, status_code=404)
        try:
            item = (await _call(lane._chat.rpc, "agentSession.item", {"sessionId": session_id, "itemId": itemId})).get("item")
        except (OrcaCallError, OrcaUnavailable):
            return unavailable()
        if not isinstance(item, dict) or item.get("itemId") != itemId:
            return JSONResponse({"error": "This message is unavailable."}, status_code=404)
        body = item.get("body") or {}
        if part == "input":
            # Code in the chat: an edit's whole input, for its diff, when the page holds it capped.
            raw = body.get("input") if body.get("kind") == "tool-call" else None
            if raw is None:
                return JSONResponse({"error": "This item is unavailable."}, status_code=404)
            return {"text": raw if isinstance(raw, str) else json.dumps(raw, ensure_ascii=False, default=str), "partial": False}
        if change := made_change(body):
            return {"text": change["patch"], "partial": change.get("truncated") is True}
        if body.get("kind") == "diff":
            patch = body.get("patch")
            if isinstance(patch, dict) and isinstance(patch.get("head"), str):
                return {"text": patch["head"], "partial": patch.get("truncated") is True}
        if body.get("kind") == "message":
            return {"text": item_text(item), "partial": item.get("shortened") is True or any(
                block.get("truncated") is True for block in (body.get("blocks") or []) if isinstance(block, dict)
            )}
        if body.get("kind") == "tool-call":
            output = body.get("output")
            if isinstance(output, dict) and isinstance(output.get("head"), str):
                return {"text": output["head"], "partial": output.get("truncated") is True}
        return JSONResponse({"error": "This message is unavailable."}, status_code=404)
