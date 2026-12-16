"""Fire's Activity inbox, projected from Orca's worktree.ps roster."""
from fastapi.responses import JSONResponse

from fire_engine import orca_world, orca_world_admin


def activity_threads(worktrees):
    rows = []
    for workspace in worktrees:
        for agent in workspace.get("agents") or []:
            pane = agent.get("paneKey")
            if not pane or agent.get("parentPaneKey"):
                continue
            title = next((value for key in ("conversationName", "taskTitle", "displayName", "prompt")
                          if isinstance(value := agent.get(key), str) and value.strip()), None)
            summary = agent.get("lastAssistantMessage")
            preview = summary.strip()[:280] if isinstance(summary, str) and summary.strip() else None
            tab = pane.rpartition(":")[0]
            prefix = "structured-agent-session-"
            chat = tab.removeprefix(prefix) if agent.get("structuredHostOwned") and tab.startswith(prefix) else ""
            rows.append({
                "id": pane, "title": (title or workspace.get("displayName") or "Agent")[:240],
                **{key: value for key, value in {
                    "project": workspace.get("repo"), "workspace": workspace.get("displayName"), "preview": preview,
                    "agent": agent.get("agentType"), "state": agent.get("state"),
                    "updatedAt": agent.get("updatedAt"), "chat": chat or None,
                }.items() if value is not None},
            })
    return sorted(rows, key=lambda row: row.get("updatedAt", 0), reverse=True)


def mount(app):
    @app.get("/api/activity/threads")
    async def threads():
        rpc = orca_world_admin.rpc_for(app)
        try:
            result, _ = await orca_world.call(rpc, "worktree.ps", {"limit": 500})
        except orca_world.CallFailed as exc:
            return JSONResponse({"error": str(exc)}, status_code=exc.status)
        if not isinstance(result, dict) or not isinstance(result.get("worktrees"), list):
            return JSONResponse({"error": "Orca did not return an activity roster."}, status_code=503)
        return {"threads": activity_threads(result["worktrees"]), "truncated": result.get("truncated") is True}
