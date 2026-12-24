"""What Fire's pages for Orca's own screens ask of Orca: an automation's form, a skill's deletion, the shared artifacts.

An automation is written the way Orca's editor writes it (automation-orca-save.ts): a new one whole, an existing one with
only what changed, its schedule restarted only when the schedule changed.
"""

from __future__ import annotations

import re
import time
import uuid

from fire_engine import orca_world
from saint_elmo_kit import schedule_form

SELF = {"selector": {"kind": "self"}}
GRACE_DEFAULT = 720
PRECHECK_SECONDS = 60
PRESET = re.compile(r"([0-5]?\d)\s+(\*|[01]?\d|2[0-3])\s+\*\s+\*\s+(\*|1-5|[0-7])")
ARTIFACT = {
    "id": "slug", "title": "title", "file": "originalFileName", "contentType": "sourceContentType", "bytes": "byteSize",
    "createdAt": "createdAt", "updatedAt": "updatedAt", "expiresAt": "expiresAt",
}
ARTIFACT_TYPES = {"text/markdown": "Markdown", "text/html": "HTML", "text/plain": "Text", "application/pdf": "PDF",
                  "application/json": "JSON", "text/csv": "CSV"}


RUN_STATES = {
    "pending": "Queued", "dispatching": "Starting", "dispatched": "Launched", "completed": "Done",
    "skipped_precheck": "Precheck skipped", "skipped_missed": "Skipped", "skipped_unavailable": "Unavailable",
    "skipped_needs_interactive_auth": "Needs credentials", "dispatch_failed": "Failed",
}


def run_fields(run: dict, automation: dict) -> dict:
    """A run in Orca's own words, with the automation it belongs to."""
    output, error = run.get("outputSnapshot"), run.get("error")
    fields = {
        "stateLabel": RUN_STATES.get(run.get("status"), run.get("status")),
        "automationName": automation.get("name"), "agent": automation.get("agentId"),
        "output": output.get("content") if isinstance(output, dict) else None,
        "errorText": error.get("message") if isinstance(error, dict) else error,
    }
    return {key: value for key, value in fields.items() if isinstance(value, str) and value}


def refuse(message: str) -> orca_world.CallFailed:
    return orca_world.CallFailed(message, code="invalid_arguments", status=400)


def schedule_fields(expression: object) -> dict:
    """The form's own fields for a cron expression: one of Orca's presets, else custom."""
    text = expression.strip() if isinstance(expression, str) else ""
    preset = PRESET.fullmatch(text)
    if preset:
        minute, hour, days = preset.groups()
        if hour == "*" and days == "*":
            return {"frequency": "hourly", "minute": str(int(minute))}
        if hour != "*":
            clock = {"clock": f"{int(hour):02}:{int(minute):02}"}
            if days in ("*", "1-5"):
                return {"frequency": "daily" if days == "*" else "weekdays", **clock}
            return {"frequency": "weekly", "weekDay": str(int(days) % 7), **clock}
    return {"frequency": "custom", "cron": text}


def cron(form: dict) -> str:
    try:
        return schedule_form.cron(form)
    except ValueError as exc:
        raise refuse(str(exc)) from exc


def launch(automation: dict) -> tuple[str, str]:
    """The model and effort an automation starts its agent with; empty is the agent's own default."""
    choices = automation.get("launchPreferences")
    if not isinstance(choices, dict):
        setup = automation.get("launchSetup")
        choices = setup.get("launchPreferences") if isinstance(setup, dict) else None
    choices = choices if isinstance(choices, dict) else {}
    options = choices.get("options") if isinstance(choices.get("options"), dict) else {}
    model, effort = choices.get("model"), options.get("effort")
    return model if isinstance(model, str) else "", effort if isinstance(effort, str) else ""


def spend_label(usage: object) -> str | None:
    """What an automation's runs cost by Orca's own count; None before the first one."""
    if not isinstance(usage, dict) or not (usage.get("knownRuns") or usage.get("unavailableRuns")):
        return None
    cost = usage.get("estimatedCostUsd")
    if not usage.get("knownRuns") or type(cost) not in (int, float):
        return "Unavailable"
    return "<$0.01" if 0 < cost < .01 else f"${cost:,.2f}"


def form_fields(automation: dict, projects: dict[str, str]) -> dict:
    """An automation as its form reads it, beside Orca's own fields."""
    model, effort = launch(automation)
    minutes = automation.get("missedRunGraceMinutes")
    precheck = automation.get("precheck")
    project = automation.get("projectId")
    return {
        "model": model, "effort": effort, "launchLabel": " · ".join(part for part in (model, effort) if part),
        **schedule_fields(automation.get("rrule")),
        "availabilityLabel": "Paused" if automation.get("enabled") is False else "Active",
        "graceMinutes": str(minutes if type(minutes) is int else GRACE_DEFAULT),
        "precheckCommand": precheck.get("command", "") if isinstance(precheck, dict) else "",
        **({"projectName": projects[project]} if project in projects else {}),
    }


def automation_values(form: dict) -> dict:
    """The form as Orca's own fields, checked."""
    name, prompt, agent = (str(form.get(key) or "").strip() for key in ("name", "prompt", "agentId"))
    if not name or not prompt or not agent:
        raise refuse("Enter a name, a prompt and an agent.")
    project, workspace = (str(form.get(key) or "").strip() for key in ("project", "workspace"))
    existing = form.get("workspaceMode") == "existing"
    if existing and not workspace:
        raise refuse("Choose the workspace it runs in.")
    if not existing and not project:
        raise refuse("Choose a project.")
    grace = str(form.get("graceMinutes") or "0")
    if not grace.isdigit():
        raise refuse("Choose how late a missed run may start.")
    precheck = str(form.get("precheckCommand") or "").strip()
    return {
        "name": name, "prompt": prompt, "agentId": agent,
        "launch": (str(form.get("model") or "").strip(), str(form.get("effort") or "").strip()),
        "target": ({"workspaceMode": "existing", "workspace": f"id:{workspace}", "reuseSession": form.get("reuseSession") is True}
                   if existing else {"workspaceMode": "new_per_run", "repo": f"id:{project}", "reuseSession": False}),
        "rrule": cron(form), "missedRunGraceMinutes": int(grace), "precheckCommand": precheck,
    }


def launch_patch(model: str, effort: str) -> dict:
    return {"choices": {"model": model or None, "options": {"effort": effort or None}}}


def creation(form: dict, now: int) -> dict:
    values = automation_values(form)
    model, effort = values["launch"]
    options = {"options": {"effort": effort}} if effort else {}
    return {
        **{key: values[key] for key in ("name", "prompt", "agentId", "rrule", "missedRunGraceMinutes")}, **values["target"],
        **({"launchSetupPatch": {"choices": {**({"model": model} if model else {}), **options}}} if model or effort else {}),
        "precheck": {"command": values["precheckCommand"], "timeoutSeconds": PRECHECK_SECONDS} if values["precheckCommand"] else None,
        "timezone": form.get("timezone") or "UTC", "dtstart": now, "enabled": True,
    }


def updates(form: dict, current: dict, now: int) -> dict:
    """Only what the form changed, so what it doesn't show (a base branch, a setup choice) stays as Orca has it."""
    values, was = automation_values(form), form_fields(current, {})
    changed = {key: values[key] for key in ("name", "prompt", "agentId") if values[key] != current.get(key)}
    if "agentId" in changed or values["launch"] != (was["model"], was["effort"]):
        changed["launchSetupPatch"] = launch_patch(*values["launch"])
    before = {key: was[key] for key in ("frequency", "minute", "clock", "weekDay", "cron") if key in was}
    if values["rrule"] != " ".join(str(current.get("rrule") or "").split()) and (
            before["frequency"] != form.get("frequency") or values["rrule"] != cron(before)):
        changed.update(rrule=values["rrule"], dtstart=now)
    if str(values["missedRunGraceMinutes"]) != was["graceMinutes"]:
        changed["missedRunGraceMinutes"] = values["missedRunGraceMinutes"]
    if values["precheckCommand"] != was["precheckCommand"]:
        old = current.get("precheck") if isinstance(current.get("precheck"), dict) else {}
        changed["precheck"] = ({"command": values["precheckCommand"], "timeoutSeconds": old.get("timeoutSeconds", PRECHECK_SECONDS)}
                               if values["precheckCommand"] else None)
    target = values["target"]
    same_place = (target["workspaceMode"] == current.get("workspaceMode") and (
        target.get("workspace") == f"id:{current.get('workspaceId')}" if target["workspaceMode"] == "existing"
        else target.get("repo") == f"id:{current.get('projectId')}"))
    if not same_place:
        changed.update(target)
    elif target["reuseSession"] != (current.get("reuseSession") is True):
        changed["reuseSession"] = target["reuseSession"]
    return changed


async def save_automation(rpc, entry: dict, form: dict, target: dict | None) -> object:
    now = int(time.time() * 1000)
    if entry["name"] == "automations.add":
        value, _ = await orca_world.call(rpc, "automation.create", creation(form, now), timeout=90, writes=True)
        return value
    automation = {"id": orca_world.target_arguments(entry, {}, target).get("id"), "expectedOwner": SELF}
    if not automation["id"]:
        raise refuse("Choose an automation.")
    shown, _ = await orca_world.call(rpc, "automation.show", automation, timeout=15)
    current = shown.get("automation") if isinstance(shown, dict) else None
    if not isinstance(current, dict):
        raise orca_world.CallFailed("This automation is no longer there.", code="action_unavailable", status=404)
    changed = updates(form, current, now)
    if not changed:
        return {"automation": current}
    value, _ = await orca_world.call(rpc, "automation.update", {**automation, "updates": changed}, timeout=90, writes=True)
    return value


async def agent_choices(rpc, agent: object = None) -> dict:
    """What an automation's form offers: the agents Orca offers, or one agent's models and efforts, as rows that name
    their agent (and model; an empty one is the agent's own default). An agent can take seconds to list its models."""
    from fire_engine.orca_bot_settings import new_bot_models
    from fire_engine.orca_owned_settings import agent_label

    if agent is None:
        choices, _ = await orca_world.call(rpc, "bots.agentChoices", {}, timeout=15)
        choices = choices if isinstance(choices, dict) else {}
        return {"agents": [{"id": row, "label": agent_label(row), "preferred": row == choices.get("defaultAgent")}
                           for row in choices.get("agents") or [] if isinstance(row, str)], "models": [], "efforts": []}
    if not isinstance(agent, str) or not agent:
        raise refuse("Choose an agent.")

    async def ask(method: str, params: dict):
        value, _ = await orca_world.call(rpc, method, params, timeout=20)
        return value

    try:
        rows = (await new_bot_models(ask, agent))["models"]
    except orca_world.CallFailed:
        rows = []  # it can still be picked, on its own default model
    return {
        "agents": [],
        "models": [{"agent": agent, "id": row["id"], "label": row["label"]} for row in rows],
        "efforts": [{"agent": agent, "model": model, "id": effort["value"], "label": effort["label"]}
                    for row in rows for model in (row["id"], *([""] if row["isDefault"] else [])) for effort in row["efforts"]],
    }


async def remove_skill(rpc, target: dict | None, workspace: str | None) -> object:
    """Delete one skill's folder, as Orca's Skills page does: found again, checked by Orca, then deleted."""
    skill_id = target.get("id") if target and target.get("home") == "orca" and target.get("kind") == "skill" else None
    scope = {"worktreeId": workspace.removeprefix("id:")} if workspace else {}
    found, _ = await orca_world.call(rpc, "skills.discover", {**scope, "refresh": True}, timeout=15)
    skill = next((row for row in (found or {}).get("skills") or [] if isinstance(row, dict) and row.get("id") == skill_id), None)
    if not skill_id or skill is None:
        raise orca_world.CallFailed("This skill is no longer there.", code="action_unavailable", status=404)
    request = {"operationId": str(uuid.uuid4()), **({"target": scope} if scope else {}),
               "skills": [{key: skill.get(key) for key in ("id", "directoryPath", "skillFilePath", "name", "updatedAt")}]}
    value, _ = await orca_world.call(rpc, "skills.delete", request, timeout=30, writes=True)
    results = value.get("skills") if isinstance(value, dict) else None
    status = results[0].get("status") if isinstance(results, list) and results and isinstance(results[0], dict) else None
    if status != "deleted":
        raise orca_world.CallFailed("Orca could not delete this skill.", code="refused", status=409, view=value)
    return value


async def create_issue(rpc, form: dict) -> object:
    """A new issue in one project, on the provider the form names."""
    provider, project, title = (str(form.get(key) or "").strip() for key in ("provider", "project", "title"))
    if provider not in ("github", "gitlab") or not project or not title:
        raise refuse("Choose a provider and a project, and enter a title.")
    issue = {"repo": f"id:{project.removeprefix('id:')}", "title": title, "body": str(form.get("body") or "")}
    value, _ = await orca_world.call(rpc, f"{provider}.createIssue", issue, timeout=90, writes=True)
    if not isinstance(value, dict) or value.get("ok") is not True:
        error = value.get("error") if isinstance(value, dict) else None
        message = error.get("message") if isinstance(error, dict) else error
        raise orca_world.CallFailed(message if isinstance(message, str) and message else "The issue could not be created.",
                                    code="refused", status=409, view=value)
    return value


def artifact_answer(value: object) -> dict:
    """artifacts.list's answer, or why there is none: 401 signed out, 501 no account service on this machine."""
    status = value.get("status") if isinstance(value, dict) else None
    if status == "ok" and isinstance(value.get("value"), dict):
        return value["value"]
    if status == "reconnect-required":
        raise orca_world.CallFailed("Orca is signed out.", code="refused", status=401)
    if status == "unconfigured":
        raise orca_world.CallFailed("Orca’s account service is not set up here.", code="not_supported", status=501)
    raise orca_world.CallFailed("Orca’s artifacts did not answer.", code="not_supported", status=503)


async def artifacts(rpc) -> list[dict]:
    listed, cursor = [], None
    for _ in range(20):  # Orca's page size is its own; a person's library fits well inside
        value, _ = await orca_world.call(rpc, "artifacts.list", {"cursor": cursor} if cursor else {}, timeout=15)
        page = artifact_answer(value)
        for row in page.get("artifacts") or []:
            facts = row.get("artifact") if isinstance(row, dict) else None
            if not isinstance(facts, dict) or not facts.get("slug") or facts.get("deletedAt"):
                continue
            listed.append({**{field: facts[key] for field, key in ARTIFACT.items() if key in facts},
                           "typeLabel": ARTIFACT_TYPES.get(facts.get("sourceContentType"), "File"),
                           "sizeLabel": size_label(facts.get("byteSize")), "url": row.get("shareUrl")})
        cursor = page.get("nextCursor")
        if not cursor:
            break
    return listed


def size_label(count: object) -> str:
    if type(count) not in (int, float) or count < 0:
        return ""
    for unit in ("B", "KB", "MB"):
        if count < 1000:
            return f"{count:.0f} {unit}" if unit == "B" or count >= 10 else f"{count:.1f} {unit}"
        count /= 1000
    return f"{count:.1f} GB"


async def delete_artifact(rpc, entry: dict, target: dict | None) -> object:
    value, _ = await orca_world.call(rpc, "artifacts.delete", orca_world.target_arguments(entry, {}, target), timeout=30, writes=True)
    status = value.get("status") if isinstance(value, dict) else None
    if status != "ok":
        artifact_answer(value)
    return value
