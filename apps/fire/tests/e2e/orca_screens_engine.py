"""Fire's engine and page over a made-up Orca whose five screens can be used: tasks, automations, skills and artifacts
that a test creates, changes, runs and deletes in memory.

    .venv/bin/python apps/fire/tests/e2e/orca_screens_engine.py <world.json> <web-dist> <port>

The world is a parity world (tools/orca-parity/make_worlds.ts), served by tools/orca-parity/fire_engine.py: no Orca
runs, none is reached, and HOME and Fire's folders are fresh. The records and answers have the shapes a scratch Orca
gives (automation.list, automation.runs, skills.discover, agentSession.modelCatalog); a method not written here is refused.
``GET /test-fixture/orca-writes`` lists every write with its parameters; ``POST /test-fixture/orca-artifacts/{status}``
says how Orca's artifact service answers (ok, reconnect-required, unconfigured).
"""
from __future__ import annotations

import importlib.util
import itertools
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
# The parity engine sets the fence as it loads. It is loaded under its own name: the engine package is fire_engine too.
_spec = importlib.util.spec_from_file_location("orca_parity_engine", ROOT / "tools/orca-parity/fire_engine.py")
_parity = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_parity)
ReplayRpc, serve = _parity.ReplayRpc, _parity.serve

MINUTE, HOUR, DAY = 60_000, 3_600_000, 86_400_000
AGENTS = {
    "claude": [("claude-opus-5-6", "Opus 5.6", True), ("claude-sonnet-5-6", "Sonnet 5.6", False), ("claude-haiku-5-5", "Haiku 5.5", False)],
    "codex": [("gpt-5.6-luna", "GPT-5.6 Luna", True), ("gpt-6-luna", "GPT-6 Luna", False)],
}


class Refused(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


CHAT = "a0000001-0000-4000-8000-000000000005"  # the parity world's "Build feature A", where the finished runs' answers are


class MadeUpOrca(ReplayRpc):
    """A parity world's Orca that also keeps the records behind the five screens."""

    def __init__(self, world: dict) -> None:
        super().__init__(world)
        self.now = int(time.time() * 1000)
        self.writes: list[dict] = []
        self.ids = itertools.count(1)
        self.repos = {row["id"]: row for row in world["reads"]["repos"]}
        self.worktrees = {row["id"]: row for row in world["reads"]["worktrees"]}
        repos = list(self.repos)
        workspace = next(row["id"] for row in world["reads"]["worktrees"] if row["repoId"] == repos[0])
        self.automations: dict[str, dict] = {}
        self.runs: list[dict] = []
        for name, prompt, agent, schedule, enabled, target in (
            ("Morning triage", "Sort the issues opened since yesterday and say which need an answer today.", "claude",
             "0 9 * * 1-5", True, {"repo": f"id:{repos[0]}", "workspaceMode": "new_per_run"}),
            ("Weekly dependency check", "List the packages that are behind and what changed in them.", "codex",
             "30 16 * * 5", False, {"workspace": f"id:{workspace}", "workspaceMode": "existing"}),
        ):
            row = self.create_automation({"name": name, "prompt": prompt, "agentId": agent, "rrule": schedule, "enabled": enabled,
                                          "dtstart": self.now - 9 * DAY, "timezone": "Europe/Lisbon", **target})
            for number, (state, hours) in enumerate((("completed", 73), ("completed", 49), ("dispatch_failed", 25)), 1):
                if enabled:
                    self.add_run(row, state, self.now - hours * HOUR, "scheduled", number)
        self.artifact_status = "ok"
        self.artifacts = [{"artifact": {
            "version": 1, "slug": slug, "title": title, "originalFileName": file, "sourceContentType": kind,
            "renderedContentType": "text/html", "createdAt": self.iso(-age * DAY), "updatedAt": self.iso(-age * DAY),
            "expiresAt": self.iso((30 - age) * DAY), "byteSize": size, "deletedAt": None,
        }, "shareUrl": f"https://share.example/{slug}"} for slug, title, file, kind, age, size in (
            ("release-notes", "Release notes", "release-notes.md", "text/markdown", 1, 8_412),
            ("latency-report", "Latency report", "latency.html", "text/html", 4, 184_220),
        )]
        self.skills = [{
            "id": f"skill-{name}", "name": name, "description": text, "providers": agents, "sourceKind": source,
            "sourceLabel": label, "rootPath": root, "directoryPath": f"{root}/{name}", "skillFilePath": f"{root}/{name}/SKILL.md",
            "installed": True, "updatedAt": self.now - age * DAY + .25, "rootPaths": [root],
        } for name, text, agents, source, label, root, age in (
            ("tidy-notes", "Tidy a folder of notes into one page.", ["claude"], "home", "Claude Code home", "/work/home/.claude/skills", 3),
            ("review-migration", "Check a database migration before it runs.", ["claude", "codex"], "repo", "Repo alpha .claude", "/work/alpha/.claude/skills", 12),
            ("orca-cli", "Operate Orca from a terminal.", ["agent-skills"], "bundled", "Bundled with Orca", "/work/orca/skills", 30),
        )]
        self.issues = {}
        for repo, number, title, body, labels in (
            (repos[0], 41, "Search forgets the last filter", "Open Search, choose a filter, close it and open it again.", ["bug"]),
            (repos[0], 38, "Export a report as CSV", "The table should keep its column order.", ["feature"]),
            (repos[1], 7, "Slow first load", "The first page takes four seconds.", ["performance"]),
        ):
            self.issues[(repo, number)] = {
                "item": {"id": f"issue:{number}", "type": "issue", "number": number, "title": title, "state": "open",
                         "url": f"https://code.example/{repo}/issues/{number}", "labels": labels, "author": "sam",
                         "updatedAt": self.iso(-number * HOUR), "repoId": repo},
                "body": body, "assignees": [], "timelineItems": [],
                "comments": [{"id": number, "author": "sam", "body": "I can reproduce it.", "createdAt": self.iso(-number * HOUR)}],
            }

        pull = self.issues[(repos[0], 44)] = json.loads(json.dumps(self.issues[(repos[0], 38)]))
        pull["item"].update(id="pr:44", type="pr", number=44, title="Keep the column order", url=f"https://code.example/{repos[0]}/pull/44")

    def iso(self, offset: int) -> str:
        from datetime import datetime, timezone

        return datetime.fromtimestamp((self.now + offset) / 1000, timezone.utc).isoformat().replace("+00:00", "Z")

    # Automations: the rows automation.create and automation.runNow answer with.
    def place(self, given: dict) -> dict:
        mode = given.get("workspaceMode") or ("existing" if given.get("workspace") else "new_per_run")
        workspace = (given.get("workspace") or "").removeprefix("id:") or None
        if mode == "existing" and workspace not in self.worktrees:
            raise Refused("invalid_argument", "Choose a workspace for this automation.")
        repo = self.worktrees[workspace]["repoId"] if mode == "existing" else (given.get("repo") or "").removeprefix("id:")
        if repo not in self.repos:
            raise Refused("invalid_argument", "Choose a project for this automation.")
        return {"projectId": repo, "workspaceMode": mode, "workspaceId": workspace if mode == "existing" else None,
                "runContext": {"kind": "workspace-run", "projectId": f"repo:{repo}", "hostId": "local", "repoId": repo,
                               "path": self.repos[repo]["path"]}}

    def create_automation(self, given: dict) -> dict:
        for key in ("name", "prompt", "agentId", "rrule"):
            if not isinstance(given.get(key), str) or not given[key].strip():
                raise Refused("invalid_argument", f"Missing automation {key}")
        if not isinstance(given.get("dtstart"), (int, float)):
            raise Refused("invalid_argument", "Missing trigger start time")
        row = {"id": f"automation-{next(self.ids)}", "precheck": None, "sourceContext": None, "executionTargetType": "local",
               "executionTargetId": "local", "schedulerOwner": "local_host_service", "baseBranch": None, "reuseSession": False,
               "timezone": "Europe/Lisbon", "enabled": True, "missedRunPolicy": "run_once_within_grace",
               "missedRunGraceMinutes": 720, "createdAt": self.now, "updatedAt": self.now}
        self.automations[row["id"]] = row
        try:
            return self.change_automation(row, given, self.place(given))
        except Refused:
            del self.automations[row["id"]]
            raise

    def change_automation(self, row: dict, given: dict, place: dict | None = None) -> dict:
        if place is None and {"repo", "workspace", "workspaceMode"} & set(given):
            place = self.place(given)
        row.update(place or {})
        for key in ("name", "prompt", "agentId", "rrule", "dtstart", "timezone", "enabled", "missedRunGraceMinutes", "reuseSession"):
            if key in given:
                row[key] = given[key]
        choices = (given.get("launchSetupPatch") or {}).get("choices") or {}
        if choices:
            row["launchPreferences"] = {**(row.get("launchPreferences") or {}), **choices}
            row["launchSetup"] = {"launchPreferences": row["launchPreferences"]}
        row["nextRunAt"] = self.now + 14 * HOUR if row["enabled"] else None
        return row

    def add_run(self, row: dict, state: str, at: int, trigger: str, number: int) -> dict:
        run = {"id": f"run-{next(self.ids)}", "automationId": row["id"], "runNumber": number, "runContext": row["runContext"],
               "sourceContext": None, "title": f"{row['name']} run {number}", "scheduledFor": at, "status": state,
               "trigger": trigger, "workspaceId": row["workspaceId"], "workspaceDisplayName": None, "sessionKind": "terminal",
               "chatSessionId": CHAT if state == "completed" else None, "terminalSessionId": None, "outputSnapshot": {
                   "format": "plain_text", "content": f"{row['name']}: two things need an answer.", "capturedAt": at, "truncated": False},
               "precheckResult": None, "usage": None, "error": "The agent stopped before it answered." if state == "dispatch_failed" else None,
               "startedAt": at, "dispatchedAt": at, "completedAt": at + 4 * MINUTE, "createdAt": at}
        self.runs.insert(0, run)
        row["lastRunAt"] = at
        return run

    def automation(self, params: dict, *, owned: bool = True) -> dict:
        row = self.automations.get(params.get("id"))
        if row is None:
            raise Refused("runtime_error", "Automation not found.")
        if owned and params.get("expectedOwner") != {"selector": {"kind": "self"}}:
            raise Refused("invalid_argument", "Missing expected owner")
        return row

    def answer(self, method: str, params: dict) -> object:
        match method:
            case "automation.list":
                return {"automations": list(self.automations.values()), "orphanCount": 0, "items": [
                    {"automationId": key, "selector": {"kind": "self"}, "usageSummary": None} for key in self.automations]}
            case "automation.runs":
                wanted = params.get("automationId")
                return {"runs": [run for run in self.runs if wanted in (None, run["automationId"])][:params.get("limit", 100)], "nextCursor": None}
            case "automation.create":
                return {"automation": self.create_automation(params)}
            case "automation.update":
                return {"automation": self.change_automation(self.automation(params), params["updates"])}
            case "automation.show":
                return {"automation": self.automation(params)}
            case "automation.runNow":
                row = self.automation(params)
                return {"run": self.add_run(row, "completed", self.now, "manual",
                                            1 + sum(run["automationId"] == row["id"] for run in self.runs))}
            case "automation.delete":
                del self.automations[self.automation(params)["id"]]
                return {"removed": True, "id": params["id"]}
            case "bots.agentChoices":
                return {"agents": list(AGENTS), "defaultAgent": "claude", "newChatAgents": [{"agent": key} for key in AGENTS], "unavailable": {}}
            case "agentSession.agents":
                return {"agents": [{"agent": key, "capabilities": {}} for key in AGENTS]}
            case "agentSession.modelCatalog":
                return {"origin": "probe", "models": [{"id": key, "label": label, "isDefault": default,
                                                       "efforts": [{"value": "low", "label": "Low"}, {"value": "high", "label": "High"}]}
                                                      for key, label, default in AGENTS.get(params.get("agent"), [])]}
            case "session.tabs.list":
                asked = params["worktree"].partition(":")[2]  # id:… or identity:…
                where = next((key for key, row in self.worktrees.items() if (row.get("identity") or {}).get("key") == asked), asked)
                return next((row for row in self.answers["session.tabs.listAll"]["snapshots"] if row.get("worktree") == where), {"tabs": []})
            case "session.tabs.activate" | "worktree.activate" | "agentSession.reveal":
                return {"ok": True}
            case "skills.discover":
                return {"skills": self.skills, "sources": [], "scannedAt": self.now}
            case "skills.previewDelete" | "skills.delete":
                rows = []
                for asked in params["skills"]:
                    found = next((row for row in self.skills if row["id"] == asked["id"]), None)
                    blocked = "missing" if found is None else "bundled" if found["sourceKind"] == "bundled" else \
                        "stale" if found["updatedAt"] != asked["updatedAt"] else None
                    row = {"id": asked["id"], "name": asked["name"], **({"blocked": blocked} if blocked else {})}
                    if method == "skills.previewDelete":
                        row.update(canonicalPath=asked["skillFilePath"], placements=[
                            {"path": asked["directoryPath"], "kind": "canonical", "rootLabel": found["sourceLabel"]}] if found else [])
                    else:
                        row.update(status="skipped" if blocked else "deleted", removedPaths=[] if blocked else [asked["directoryPath"]])
                        if not blocked:
                            self.skills.remove(found)
                    rows.append(row)
                return {"operationId": params["operationId"], "skills": rows}
            case "artifacts.list":
                if self.artifact_status == "unconfigured":
                    return {"status": "unconfigured", "message": "Orca account sign-in is not configured on this machine yet."}
                return {"status": "ok", "value": {"artifacts": self.artifacts}} if self.artifact_status == "ok" else {"status": self.artifact_status}
            case "artifacts.delete":
                self.artifacts = [row for row in self.artifacts if row["artifact"]["slug"] != params["id"]]
                return {"status": "ok"}
            case "github.listWorkItems":
                repo = params["repo"].removeprefix("id:")
                return {"items": [row["item"] for (owner, _), row in self.issues.items() if owner == repo]}
            case "gitlab.listWorkItems":
                return {"items": [], "error": {"type": "not_found", "message": "No GitLab project found for this repository."}}
            case "github.workItemDetails":
                return self.issue(params)
            case "github.listAssignableUsers":
                return [{"login": "sam", "name": "Sam"}, {"login": "kit", "name": "Kit"}]
            case "github.createIssue":
                repo, number = params["repo"].removeprefix("id:"), 1 + max(key[1] for key in self.issues)
                self.issues[(repo, number)] = {**json.loads(json.dumps(next(iter(self.issues.values())))), "comments": [], "assignees": []}
                self.issues[(repo, number)]["item"].update(id=f"issue:{number}", number=number, title=params["title"], state="open", updatedAt=self.iso(0))
                return {"ok": True, "number": number, "url": f"https://github.example/issues/{number}"}
            case "gitlab.createIssue":
                return {"ok": False, "error": "No GitLab project found for this repository."}
            case "github.updateIssue":
                row, change = self.issue(params), params["updates"]
                row["item"]["state"] = change.get("state", row["item"]["state"])
                row["assignees"] = [name for name in row["assignees"] if name not in change.get("removeAssignees", [])] + change.get("addAssignees", [])
                return {"ok": True}
            case "github.addIssueComment":
                self.issue(params)["comments"].append({"id": next(self.ids), "author": "kit", "body": params["body"], "createdAt": self.iso(0)})
                return {"ok": True}
            case "jira.readStatus":
                return {"connected": False, "sites": []}
            case "linear.status":
                return {"connected": False, "workspaces": []}
        raise KeyError(method)

    def issue(self, params: dict) -> dict:
        row = self.issues.get((params["repo"].removeprefix("id:"), params["number"]))
        if row is None:
            raise Refused("not_found", "No such issue.")
        return row

    async def call(self, method: str, params: dict | None = None, *, timeout_s: float = 8.0, **rest: object) -> dict:
        try:
            result = self.answer(method, dict(params or {}))
        except KeyError as exc:
            if exc.args != (method,):
                raise
            return await super().call(method, params, timeout_s=timeout_s, **rest)
        except Refused as exc:
            return {"ok": False, "error": {"code": exc.code, "message": str(exc)}}
        self.calls.append(method)
        if method.partition(".")[2] in ("create", "update", "runNow", "delete", "updateIssue", "createIssue", "addIssueComment"):
            self.writes.append({"method": method, "params": params})
        return {"ok": True, "result": json.loads(json.dumps(result))}


if __name__ == "__main__":
    world = json.loads(Path(sys.argv[1]).read_text())
    orca = MadeUpOrca(world)

    def test_routes(app) -> None:
        import os

        from fire_engine.rail_preferences import RailPreferences

        app.state.rail_preferences = RailPreferences(Path(os.environ["HOME"]) / "fire-state")

        @app.get("/test-fixture/orca-writes")
        async def writes():
            return {"writes": orca.writes}

        @app.post("/test-fixture/orca-artifacts/{status}")
        async def artifacts(status: str):
            orca.artifact_status = status
            return {"status": status}

    serve(orca, world, Path(sys.argv[2]), int(sys.argv[3]), test_routes)
