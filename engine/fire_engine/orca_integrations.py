"""The schedules and hosted integrations Orca owns, exposed as Fire data."""

from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass
from urllib.parse import urlsplit

from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse

from fire_engine import orca_pages, orca_world

UNAVAILABLE = object()

# Match the pinned Orca renderer's pr-comment-audience.ts. GitHub also returns
# regular user accounts for some automated reviewers.
_AUTOMATION_LOGIN = re.compile(r"bot$|\bbot\b|automation|actions|renovate|dependabot", re.IGNORECASE)
_AUTOMATION_REVIEWERS = (
    "chatgpt-codex-connector", "codex-connector", "qodo", "coderabbit", "codium",
    "sonarcloud", "sonarqube", "sourcery-ai", "deepsource", "snyk", "codecov",
    "greptile", "ellipsis", "graphite-app", "reviewer-gpt", "-reviewer",
)


async def classify_pull_request_comments(rpc, comments):
    """Add the effective audience while preserving the provider's comment data."""
    if not isinstance(comments, list) or not comments:
        return comments
    try:
        result, _ = await orca_world.call(rpc, "settings.get", {}, timeout=2)
        overrides = record(record(result).get("settings")).get("prBotAuthorOverrides")
    except orca_world.CallFailed:
        overrides = None
    bot_logins = {
        login.strip().lower() for login in (overrides[:500] if isinstance(overrides, list) else [])
        if isinstance(login, str) and len(login) <= 255 and login.strip()
    }
    classified = []
    for comment in comments:
        if not isinstance(comment, dict):
            classified.append(comment)
            continue
        author = comment.get("author")
        login = author.strip().lower() if isinstance(author, str) else ""
        bot = (comment.get("isBot") is True or login in bot_logins or login.endswith("[bot]")
               or any(reviewer in login for reviewer in _AUTOMATION_REVIEWERS) or _AUTOMATION_LOGIN.search(login))
        classified.append({**comment, "audience": "bot" if bot else "human"})
    return classified


KINDS = {
    "automation": "Automation",
    "automationRun": "AutomationRun",
    "automaticWork": "AutomaticWork",
    "githubRepository": "GitHubRepository",
    "gitlabConnection": "GitLabConnection",
    "hostedWorkItem": "HostedWorkItem",
    "hostedReview": "HostedReview",
    "hostedReviewEligibility": "HostedReviewEligibility",
    "jiraConnection": "JiraConnection",
    "jiraSavedFilters": "JiraSavedFilters",
    "linearConnection": "LinearConnection",
    "plugin": "Plugin",
    "pluginCatalog": "PluginCatalog",
    "sharedArtifact": "SharedArtifact",
}


def mount_streams(app) -> None:
    @app.post("/api/world/streams/{method}")
    async def integration_events(request: Request, method: str):
        from fire_engine import orca_live

        if method not in orca_live.INTEGRATION_STREAMS:
            return JSONResponse({"error": "Unknown Orca integration stream."}, status_code=404)
        live = orca_live.hub()
        if live is None or not live.connected:
            return JSONResponse({"error": "Orca's paired live connection is unavailable."}, status_code=503)
        arguments = await request_arguments(request)
        if arguments is None:
            return JSONResponse({"error": "Arguments must be a JSON object (at most 64 KB)."}, status_code=400)

        async def events():
            async for event in live.integration_stream(method, arguments):
                yield orca_live._sse({"stream": method, **event})

        return StreamingResponse(events(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


async def request_arguments(request: Request) -> dict | None:
    raw = await request.body()
    try:
        arguments = json.loads(raw) if len(raw) <= 64 * 1024 else None
    except ValueError:
        return None
    return arguments if isinstance(arguments, dict) else None


# World entities select Orca's named fields. The command answers keep the provider's complete response.
AUTOMATION = {
    "id": "id", "creationKey": "creationKey", "name": "name", "prompt": "prompt", "precheck": "precheck", "agent": "agentId",
    "extraAgentArgs": "extraAgentArgs", "agentArgs": "agentArgs", "launchSetup": "launchSetup",
    "launchPreferences": "launchPreferences", "launchSources": "launchSources", "surface": "surface",
    "runContext": "runContext", "sourceContext": "sourceContext", "project": "projectId",
    "executionTargetType": "executionTargetType", "executionTargetId": "executionTargetId",
    "schedulerOwner": "schedulerOwner", "workspaceMode": "workspaceMode", "workspace": "workspaceId",
    "baseBranch": "baseBranch", "setupDecision": "setupDecision", "setupTrustHash": "setupTrustHash",
    "reuseSession": "reuseSession", "timezone": "timezone", "schedule": "rrule", "dtstart": "dtstart",
    "enabled": "enabled", "nextRunAt": "nextRunAt", "lastRunAt": "lastRunAt", "missedRunPolicy": "missedRunPolicy",
    "missedRunGraceMinutes": "missedRunGraceMinutes", "createdAt": "createdAt", "updatedAt": "updatedAt",
}
AUTOMATION_RUN = {
    "id": "id", "automation": "automationId", "number": "runNumber", "runContext": "runContext",
    "sourceContext": "sourceContext", "title": "title", "at": "scheduledFor", "state": "status",
    "trigger": "trigger", "workspace": "workspaceId", "workspaceDisplayName": "workspaceDisplayName",
    "sessionKind": "sessionKind", "chat": "chatSessionId", "terminal": "terminalSessionId",
    "terminalPaneKey": "terminalPaneKey", "terminalPtyId": "terminalPtyId", "outputSnapshot": "outputSnapshot",
    "precheckResult": "precheckResult", "usage": "usage", "error": "error", "startedAt": "startedAt",
    "dispatchedAt": "dispatchedAt", "completedAt": "completedAt", "createdAt": "createdAt",
}
AUTOMATIC_WORK = {k: k for k in ("admission", "mode", "legacyRestores")}
GITHUB_REPOSITORY = {k: k for k in ("capability", "accounts", "reason", "message")}
GITLAB_CONNECTION = {k: k for k in ("glabAvailable", "authenticated", "hosts", "activeHost", "envTokenInProcess", "error")}
JIRA_CONNECTION = {k: k for k in ("connected", "viewer", "sites", "activeSiteId", "selectedSiteId", "credentialProtection",
                                "supportsScopedTokens", "error")}
LINEAR_CONNECTION = {k: k for k in ("connected", "viewer", "workspaces", "activeWorkspaceId", "selectedWorkspaceId",
                                  "credentialProtection", "error")}
JIRA_FILTERS = {k: k for k in ("filters", "activeFilterId")}
REVIEW = {k: k for k in ("provider", "number", "title", "state", "url", "base", "head", "draft", "merged",
                       "status", "reviewDecision", "headSha", "createdAt", "updatedAt", "baseRefName", "headRefName",
                       "mergeable", "mergeStateStatus", "conflictSummary", "checksSummary")}
ELIGIBILITY = {k: k for k in ("provider", "review", "reviewLookupOutcome", "defaultBaseRef", "head", "canCreate",
                            "blockedReason", "nextAction", "selectedBaseRef", "suggestedTitle")}
WORK_ITEM = {k: k for k in ("number", "iid", "identifier", "key", "title", "summary", "state", "status", "kind", "type", "url",
                          "webUrl", "body", "description", "assignees", "assignee", "author", "labels", "project", "team",
                          "priority", "createdAt", "updatedAt", "closedAt", "mergedAt", "dueDate", "issueType",
                          "commentsCount", "repository", "isDraft")}
PLUGIN = {"installSource": "source", **{k: k for k in ("pluginKey", "consentFingerprint", "name", "version", "publisher", "description", "execution",
                        "types", "license", "homepage", "repository", "status", "needsReconsent", "error", "isDev",
                        "devChangeCount", "official", "bundled", "capabilities", "panels", "customEditors", "newFiles",
                        "fonts", "commands", "statusBarItems", "hooks", "hasWorker", "vmRecipes", "restarts",
                        "blockedByKillList", "images")}}
PLUGIN_CATALOG = {k: k for k in ("url", "ref", "name", "owner", "official", "fetchedAt", "stale", "error")}


TASK_READS = 6  # at once, of every project's issues and changes


@dataclass(frozen=True)
class Scope:
    repo: str | None = None
    branch: str | None = None
    jira_site: str | None = None
    linear_workspace: str | None = None


def record(value: object, key: str | None = None) -> dict:
    if key is not None:
        value = value.get(key) if isinstance(value, dict) else None
    return value if isinstance(value, dict) else {}


def rows(value: object, key: str) -> list[dict]:
    if isinstance(value, dict):
        value = value.get(key)
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def project(value: dict, fields: dict) -> dict:
    return {world: value[orca] for world, orca in fields.items() if orca in value}


def identifier(row: dict, *keys: str) -> str | None:
    for key in keys:
        value = row.get(key)
        if isinstance(value, (str, int)) and not isinstance(value, bool) and str(value):
            return str(value)
    return None


def task_presentation(provider: str, item: dict) -> dict:
    key = identifier(item, "identifier", "key")
    number = identifier(item, "number", "iid")
    if not key and number:
        prefix = "!" if provider == "gitlab" and (item.get("kind") or item.get("type")) == "mergeRequest" else "#"
        key = prefix + number
    state = item.get("state") or item.get("status")
    label = identifier(state, "name", "label", "type") if isinstance(state, dict) \
        else state.capitalize() if isinstance(state, str) else None  # GitHub and GitLab say "OPEN" or "opened"
    return {key: value for key, value in {
        "providerLabel": {"github": "GitHub", "gitlab": "GitLab", "linear": "Linear", "jira": "Jira"}[provider],
        "displayKey": key, "stateLabel": label, "title": item.get("title") or item.get("summary"),
        "body": item.get("body") or item.get("description"),
    }.items() if isinstance(value, str) and value}



GITHUB_ISSUE_COMMANDS = {
    "github.issueDetail", "github.issueSetState", "github.issuePostComment", "github.issueAssign",
}


async def invoke_github_issue(rpc, entry: dict, target: dict | None, arguments: dict) -> object:
    key = target.get("id") if target else None
    found = re.fullmatch(r"github:(?:id:)?([A-Za-z0-9_-]+):issue:issue:([1-9][0-9]{0,9})", key or "")
    if not found:
        raise orca_world.CallFailed("Select a GitHub issue.", code="invalid_arguments", status=400)
    repo, issue = found.groups()
    params = {"repo": f"id:{repo}", "number": int(issue)}
    command = entry["name"]
    if command == "github.issueDetail" and not arguments:
        result, _ = await orca_world.call(rpc, "github.workItemDetails",
                                          {**params, "type": "issue", "canonical": True}, timeout=15)
        item = record(result, "item")
        if item.get("number") != params["number"] or item.get("type") != "issue":
            raise orca_world.CallFailed("Orca did not return this issue.", code="action_unavailable", status=404)
        return await github_issue_detail(rpc, result, item, repo, params["number"])

    state, body, change = arguments.get("state"), arguments.get("body"), arguments.get("change")
    if command == "github.issueSetState" and set(arguments) == {"state"} and state in ("open", "closed"):
        params["updates"] = {"state": state}
    elif (command == "github.issuePostComment" and set(arguments) == {"body"}
          and isinstance(body, str) and 0 < len(body.strip()) <= 8000):
        params.update(body=body, type="issue")
    elif (command == "github.issueAssign" and set(arguments) == {"change"} and isinstance(change, str)
          and (assignment := re.fullmatch(r"(add|remove):([A-Za-z0-9-]{1,39})", change))):
        verb, login = assignment.groups()
        params["updates"] = {verb + "Assignees": [login]}
    else:
        raise orca_world.CallFailed("Choose an issue change.", code="invalid_arguments", status=400)
    value, _ = await orca_world.call(rpc, entry["orca"]["method"], params, timeout=90, writes=True)
    return value


async def github_issue_detail(rpc, detail: dict, item: dict, repo: str, number: int) -> dict:
    result = {}
    state, author = item.get("state"), item.get("author")
    if state in ("open", "closed"):
        result.update(issueState=state, stateLabel=state.capitalize())
    if isinstance(author, str) and author:
        result["openedBy"] = author
    if isinstance(item.get("updatedAt"), str):
        result["updatedAt"] = item["updatedAt"]
    if isinstance(detail.get("body"), str):
        result["body"] = detail["body"]
    for field, values in (("assigneeNames", detail.get("assignees")), ("labelNames", item.get("labels"))):
        if isinstance(values, list):
            result[field] = ", ".join(value for value in values if isinstance(value, str) and value)
    if isinstance(detail.get("comments"), list) or isinstance(detail.get("timelineItems"), list):
        activity = [
            (comment.get("createdAt") or "", {"role": "comment", "author": comment["author"], "body": comment["body"]})
            for comment in rows(detail, "comments")
            if isinstance(comment.get("author"), str) and isinstance(comment.get("body"), str)
        ]
        action_labels = {"assigned": "Assigned", "unassigned": "Unassigned", "closed": "Closed this issue",
                         "reopened": "Reopened this issue", "mentioned": "Mentioned this issue",
                         "cross-referenced": "Referenced this issue", "moved_columns_in_project": "Moved to"}
        for event in rows(detail, "timelineItems"):
            action = event.get("event")
            text = action_labels.get(action)
            if text and isinstance(event.get("actor"), str):
                detail_label = (event.get("assignee") if action in ("assigned", "unassigned")
                                else event.get("columnName") if action == "moved_columns_in_project" else None)
                if isinstance(detail_label, str) and detail_label:
                    text += " " + detail_label
                activity.append((event.get("createdAt") or "", {"role": "event", "author": event["actor"], "body": text}))
        result["activity"] = [event for _, event in sorted(activity, key=lambda item: str(item[0]))]

    worktrees, assignable = await asyncio.gather(optional(rpc, "worktree.list", {}),
                                               optional(rpc, "github.listAssignableUsers", {"repo": f"id:{repo}"}))
    if isinstance(assignable, list):
        assigned = {login.casefold(): login for login in detail.get("assignees", []) or [] if isinstance(login, str)}
        options = [{"label": f"Remove {login}", "value": f"remove:{login}"} for login in assigned.values()]
        for user in rows(assignable, ""):
            login = identifier(user, "login")
            if login and login.casefold() not in assigned:
                display = identifier(user, "name") or login
                options.append({"label": f"Assign {display}", "value": f"add:{login}"})
        result["assigneeOptions"] = options
    if isinstance(record(worktrees).get("worktrees"), list):
        names = [row["displayName"] for row in rows(worktrees, "worktrees")
                 if row.get("repoId") == repo and row.get("linkedIssue") == number
                 and not row.get("isArchived") and isinstance(row.get("displayName"), str)]
        result["workspaceName"] = ", ".join(names)
    return result


async def optional(rpc, method, params):
    try:
        return (await orca_world.call(rpc, method, params))[0]
    except orca_world.CallFailed:
        return None


def provider_issue_target(target: dict | None, provider: str) -> tuple[str, str]:
    key = target.get("id") if target else None
    match = re.fullmatch(r"(linear|jira):([A-Za-z0-9_-]{1,256}):(?:item|issue):([A-Za-z0-9_-]{1,256})", key or "")
    if not match or match[1] != provider or match[2].casefold() in {"all", "active", "default"}:
        raise orca_world.CallFailed("Choose an issue in a connected account.", code="invalid_arguments", status=400)
    return match[2], match[3]


async def provider_issue(rpc, provider, owner, issue_id):
    linear = provider == "linear"
    scope = {"workspaceId" if linear else "siteId": owner}
    args = {**scope, ("id" if linear else "key"): issue_id}
    item, _ = await orca_world.call(rpc, provider + ".getIssue", {**args, **({} if linear else {"strict": True})}, timeout=15)
    item = record(item)
    if (identifier(item, "id" if linear else "key") != issue_id
            or identifier(item, "workspaceId" if linear else "siteId") not in (None, owner)):
        raise orca_world.CallFailed("Orca did not return this issue.", code="action_unavailable", status=404)
    return item


async def task_worktree_link(rpc, target: dict | None) -> dict:
    provider = (target["id"].partition(":")[0] if target else "")
    owner, issue_id = provider_issue_target(target, provider)
    issue = await provider_issue(rpc, provider, owner, issue_id)
    linear = provider == "linear"
    key = identifier(issue, "identifier" if linear else "key")
    title, url = identifier(issue, "title"), identifier(issue, "url")
    try:
        parsed = urlsplit(url or "")
    except ValueError:
        parsed = urlsplit("")
    if not (key and title and parsed.scheme in ("https", "http") and parsed.hostname
            and not parsed.username and not parsed.password):
        raise orca_world.CallFailed("The issue link is unavailable.", code="action_unavailable", status=404)
    link = {"provider": provider, "type": "issue", "number": 0, "title": title, "url": url,
            ("linearIdentifier" if linear else "jiraIdentifier"): key}
    return {"linkedWorkItem": link, **({"linkedLinearIssue": key, "linkedLinearIssueWorkspaceId": owner} if linear else {})}


async def invoke_provider_issue(rpc, entry: dict, target: dict | None, args: dict):
    provider = entry["family"]
    linear = provider == "linear"
    owner, issue_id = provider_issue_target(target, provider)
    scope = {"workspaceId" if linear else "siteId": owner}
    command = entry["name"]
    comment_args = {**scope, ("issueId" if linear else "key"): issue_id}
    mutation_args = {**scope, ("id" if linear else "key"): issue_id}
    if command.endswith(".taskDetail") and not args:
        item = await provider_issue(rpc, provider, owner, issue_id)
        member_id = identifier(record(item, "team"), "id")
        members = (optional(rpc, "linear.teamMembers", {**scope, "teamId": member_id}) if linear and member_id
                   else optional(rpc, "jira.listAssignableUsers", {**mutation_args, "strict": True}) if not linear
                   else asyncio.sleep(0, result=None))
        comments, assignable, worktrees = await asyncio.gather(
            optional(rpc, provider + ".issueComments", {**comment_args, **({} if linear else {"strict": True})}),
            members, optional(rpc, "worktree.list", {}),
        )
        return provider_issue_detail(provider, item, owner, comments, assignable, worktrees)
    body, change = args.get("body"), args.get("change")
    if command.endswith(".taskComment") and set(args) == {"body"} and isinstance(body, str) and 0 < len(body.strip()) <= 8000:
        native = {**comment_args, "body": body}
    elif command.endswith(".taskAssign") and set(args) == {"change"} and isinstance(change, str) and (
            change == "clear" or re.fullmatch(r"set:[A-Za-z0-9_:.@-]{1,256}", change)):
        assignee = "assigneeId" if linear else "assigneeAccountId"
        native = {**mutation_args, "updates": {assignee: None if change == "clear" else change[4:]}}
    else:
        raise orca_world.CallFailed("Choose an issue change.", code="invalid_arguments", status=400)
    return (await orca_world.call(rpc, entry["orca"]["method"], native, timeout=90, writes=True))[0]


def provider_issue_detail(provider, issue, owner, comments, assignable, worktrees):
    linear = provider == "linear"
    person_key = "id" if linear else "accountId"
    assignee = record(issue, "assignee")
    current = identifier(assignee, person_key)
    result = {"issueReady": True, "assigneeNames": identifier(assignee, "displayName") or "",
              "labelNames": ", ".join(label for label in (issue.get("labels") or []) if isinstance(label, str))}
    result.update({key: value for key, value in task_presentation(provider, issue).items() if key in ("stateLabel", "body")})
    if name := identifier(record(issue, "reporter"), "displayName"):
        result["openedBy"] = name
    if updated := identifier(issue, "updatedAt"):
        result["updatedAt"] = updated
    if isinstance(comments, list):
        result["activity"] = [
            {"role": "comment", "author": identifier(record(comment, "user"), "displayName") or "Comment",
             "body": comment["body"]}
            for comment in rows(comments, "") if isinstance(comment.get("body"), str)
        ]
    if isinstance(assignable, list):
        options = [{"label": "Unassign", "value": "clear"}] if current else []
        for person in rows(assignable, ""):
            ident, label = identifier(person, person_key), identifier(person, "displayName", "name")
            if ident and label and ident != current:
                options.append({"label": "Assign " + label, "value": "set:" + ident})
        result["assigneeOptions"] = options
    if isinstance(record(worktrees).get("worktrees"), list):
        key = identifier(issue, "identifier" if linear else "key")
        issue_url = identifier(issue, "url")
        names = []
        for worktree in rows(worktrees, "worktrees"):
            if worktree.get("isArchived") or not (name := identifier(worktree, "displayName")):
                continue
            link = record(worktree, "linkedWorkItem")
            if ((linear and worktree.get("linkedLinearIssue") == key and worktree.get("linkedLinearIssueWorkspaceId") == owner)
                    or (issue_url and link.get("provider") == provider and link.get("url") == issue_url)):
                names.append(name)
        result["workspaceName"] = ", ".join(names)
    return result


def schedule_label(expression: object) -> str:
    """Display Orca's common cron presets and keep custom expressions in the detail."""
    if not isinstance(expression, str) or not expression.strip():
        return "Invalid schedule"
    preset = re.fullmatch(r"([0-5]?\d)\s+(\*|[01]?\d|2[0-3])\s+\*\s+\*\s+(\*|1-5|[0-7])", expression.strip())
    if not preset:
        return "Custom schedule"
    minute, hour, days = preset.groups()
    if hour == "*":
        return f"Hourly at :{int(minute):02}" if days == "*" else "Custom schedule"
    hours = int(hour)
    names = ("Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays")
    frequency = {"*": "Daily", "1-5": "Weekdays"}.get(days) if not days.isdigit() else names[int(days) % 7]
    return f"{frequency} at {hours % 12 or 12}:{int(minute):02} {'PM' if hours >= 12 else 'AM'}"


def automation_presentation(automation: dict, owner: dict) -> dict:
    result = {"scheduleLabel": schedule_label(automation.get("rrule"))}
    if owner.get("kind") == "self" and automation.get("executionTargetType") == "local":
        result["schedulerOwnerName"] = "This computer"
    minutes = automation.get("missedRunGraceMinutes")
    if type(minutes) is int:
        if minutes <= 0:
            result["graceLabel"] = "No grace"
        else:
            count, unit = (minutes / 60, "hour") if minutes >= 60 else (minutes, "minute")
            result["graceLabel"] = f"{count:g} {unit}{'s' if count != 1 else ''}"
    precheck = automation.get("precheck")
    if precheck is None:
        result["precheckLabel"] = "None"
    elif type(record(precheck).get("timeoutSeconds")) is int:
        result["precheckLabel"] = f"Enabled, {precheck['timeoutSeconds']}s"
    return result


async def snapshot(rpc, kinds: set[str] | None, scope: Scope, at: int, failed, *, owner: bool = True) -> list[dict]:
    if rpc is None or (kinds is not None and not kinds.intersection(KINDS)):
        return []
    entities: list[dict] = []

    def wants(kind: str) -> bool:
        return kinds is None or kind in kinds

    async def read(method: str, **params):
        try:
            value, _ = await orca_world.call(rpc, method, params, timeout=15)
            return value
        except orca_world.CallFailed as exc:
            failed(method, "orca", exc.status, str(exc))
            return UNAVAILABLE

    def add(kind: str, key: str | None, method: str, value: dict, fields: dict, **context) -> None:
        if key is None:
            return
        entity = {**project(value, fields), **context, "home": "orca", "id": key,
                  "source": {"via": "orca-call", "name": method, "at": at}}
        entities.append({"ref": {"home": "orca", "kind": kind, "id": key}, "entity": entity})

    async def by_artifact():
        # The account's shared files, over the network: only when asked for by name, and only for the user.
        if kinds is None or "sharedArtifact" not in kinds:
            return
        if not owner:
            failed("artifacts.list", "orca", 403, "This Orca data requires the owner's session.")
            return
        try:
            found = await orca_pages.artifacts(rpc)
        except orca_world.CallFailed as exc:
            failed("artifacts.list", "orca", exc.status, str(exc))
            return
        for artifact in found:
            add("sharedArtifact", artifact["id"], "artifacts.list", artifact, {key: key for key in artifact})

    async def by_automation():
        if wants("automation"):
            method = "automation.list"
            data = await read(method)
            list_items = {r.get("automationId"): r for r in rows(data, "items")}
            listed = await optional(rpc, "repo.list", {}) if data is not UNAVAILABLE else None
            projects = {row["id"]: row.get("displayName") or row.get("name") for row in rows(listed, "repos")
                        if isinstance(row.get("id"), str) and isinstance(row.get("displayName") or row.get("name"), str)}
            for automation in rows(data, "automations"):
                key = identifier(automation, "id")
                item = list_items.get(key, {})
                context = project(item, {"owner": "selector", "usageSummary": "usageSummary"})
                add("automation", key, method, automation, AUTOMATION, **context,
                    **automation_presentation(automation, record(context, "owner")), **orca_pages.form_fields(automation, projects),
                    **({"spendLabel": spend} if (spend := orca_pages.spend_label(item.get("usageSummary"))) else {}))
        if wants("automationRun"):
            method = "automation.runs"
            data, listed = await asyncio.gather(read(method, limit=100, preview=True), optional(rpc, "automation.list", {}))
            automations = {row.get("id"): row for row in rows(listed, "automations")}
            for run in rows(data, "runs"):
                add("automationRun", identifier(run, "id"), method, run, AUTOMATION_RUN,
                    **orca_pages.run_fields(run, automations.get(run.get("automationId"), {})))
        if wants("automaticWork"):
            method = "runtime.automaticWork.status"
            value = record(await read(method), "automaticWork")
            if value:
                add("automaticWork", "local", method, value, AUTOMATIC_WORK)

    async def by_repo():
        repo, branch = scope.repo, scope.branch
        if repo is None:
            return
        if wants("githubRepository"):
            method = "github.listBindableAccounts"
            accounts, slug, upstream = await asyncio.gather(
                read(method, repo=repo), read("github.repoSlug", repo=repo), read("github.repoUpstream", repo=repo))
            if isinstance(accounts, dict):
                identity = {key: value for key, value in (("slug", slug), ("upstream", upstream))
                            if value is not UNAVAILABLE}
                add("githubRepository", repo, method, accounts, GITHUB_REPOSITORY, repo=repo, **identity)
        if branch and wants("hostedReview"):
            method = "hostedReview.forBranch"
            response = await read(method, repo=repo, branch=branch, reportReadOutcome=True)
            if isinstance(response, dict):
                if response.get("readOutcome") == "unavailable":
                    failed(method, "orca", 503, response.get("reason") or "The hosted review provider is unavailable.")
                value = record(response, "review")
                if value:
                    add("hostedReview", f"{repo}:{branch}", method, value, REVIEW, repo=repo, branch=branch,
                        readOutcome=response.get("readOutcome"), raw=value)
        if branch and wants("hostedReviewEligibility"):
            method = "hostedReview.getCreationEligibility"
            value = await read(method, repo=repo, branch=branch)
            if isinstance(value, dict):
                add("hostedReviewEligibility", f"{repo}:{branch}", method, value, ELIGIBILITY, repo=repo, branch=branch)

    async def by_provider():
        sources = (
            ("gitlabConnection", "gitlab", "gitlab.diagnoseAuth", GITLAB_CONNECTION),
            ("jiraConnection", "jira", "jira.readStatus", JIRA_CONNECTION),
            ("jiraSavedFilters", "jira", "ui.getJiraSavedFilters", JIRA_FILTERS),
            ("linearConnection", "linear", "linear.status", LINEAR_CONNECTION),
        )

        async def singleton(kind, key, method, fields):
            if wants(kind):
                value = await read(method)
                if isinstance(value, dict):
                    add(kind, key, method, value, fields)

        await asyncio.gather(*(singleton(*source) for source in sources))
        if wants("plugin"):
            method = "plugins.list"
            for plugin in rows(await read(method), "plugins"):
                add("plugin", identifier(plugin, "pluginKey"), method, plugin, PLUGIN)
        if wants("pluginCatalog"):
            method = "plugins.catalogList"
            for catalog in rows(await read(method), "catalogs"):
                add("pluginCatalog", identifier(catalog, "id"), method, catalog, PLUGIN_CATALOG)

    async def by_task():
        if not wants("hostedWorkItem"):
            return
        sources = []
        jira_site, linear_workspace = scope.jira_site, scope.linear_workspace
        repos = [scope.repo] if scope.repo else []
        if kinds == {"hostedWorkItem"}:
            # The Tasks list: a chosen project, or every one on git, plus the active standalone providers.
            if not repos and not (jira_site or linear_workspace):
                repos = [row["id"] for row in rows(await read("repo.list"), "repos")
                         if isinstance(row.get("id"), str) and row.get("kind", "git") == "git"]
            jira, linear = await asyncio.gather(read("jira.readStatus"), read("linear.status"))
            if isinstance(jira, dict) and jira.get("connected") and not jira_site:
                jira_site = identifier(jira, "selectedSiteId", "activeSiteId")
            if isinstance(linear, dict) and linear.get("connected") and not linear_workspace:
                linear_workspace = identifier(linear, "selectedWorkspaceId", "activeWorkspaceId")
        for owner in repos:
            repo = owner if ":" in owner else f"id:{owner}"
            sources.extend([
                ("github", owner, "github.listWorkItems", "items", {"repo": repo, "limit": 50}),
                ("gitlab", owner, "gitlab.listWorkItems", "items", {"repo": repo, "perPage": 50}),
            ])
        if jira_site:
            sources.append(("jira", jira_site, "jira.listIssues", "issues", {"siteId": jira_site, "limit": 50}))
        if linear_workspace:
            sources.append(("linear", linear_workspace, "linear.listIssues", "items",
                            {"workspaceId": linear_workspace, "limit": 50}))

        turns = asyncio.Semaphore(TASK_READS)

        async def collect(provider, owner, method, key, arguments):
            async with turns:
                data = await read(method, **arguments)
            if isinstance(data, dict) and (error := data.get("error") or data.get("errors")):
                message = error.get("message", error) if isinstance(error, dict) else error
                # A GitHub checkout has no GitLab project. That's an absent
                # provider for this scope, not a failed read of its tasks.
                if not (provider == "gitlab" and record(error).get("type") == "not_found"
                        and message == "No GitLab project found for this repository."):
                    failed(method, "orca", 409, message)
            for item in rows(data, key):
                item_id = identifier(item, "key", "id") if provider == "jira" else identifier(item, "id", "key", "identifier", "number", "iid")
                if item_id is not None:
                    category = item.get("type") or item.get("kind") or "item"
                    repo = owner if provider in ("github", "gitlab") else scope.repo
                    link_repo = {"workspaceRepo": repo} if repo else {}
                    add("hostedWorkItem", f"{provider}:{owner}:{category}:{item_id}", method, item, WORK_ITEM,
                        provider=provider, owner=owner, providerId=item_id, raw=item, **link_repo, **task_presentation(provider, item))

        await asyncio.gather(*(collect(*source) for source in sources))

    await asyncio.gather(by_artifact(), by_automation(), by_repo(), by_provider(), by_task())
    return sorted(entities, key=lambda entry: (entry["ref"]["kind"], entry["ref"]["id"]))
