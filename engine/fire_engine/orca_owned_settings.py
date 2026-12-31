"""Project Orca's own preferences into the shared settings form and save by native RPC."""
from __future__ import annotations

import asyncio
import base64
import binascii
from copy import deepcopy
import hashlib
import json
import re
from functools import lru_cache
from urllib.parse import urlencode, urlsplit

from fire_engine import orca_settings_apply, orca_world, orca_world_admin, orca_screen_settings, preview_mode
from fire_engine.home_sections import ProfileUnreadable, orca_profile_documents
from fire_engine.desktop_platform import for_system
from fire_engine import orca_settings_ssh as ssh_form, orca_settings_values as form
from fire_engine.orca_rpc import OrcaUnavailable

#: Where Orca keeps a key it doesn't tell of, as Orca names the place on each system.
ORCA_KEYCHAIN = for_system(mac="Orca keychain", windows="Orca keychain", linux="Orca keyring")
UPDATE_GLOBAL = "settings.orca.update"
UPDATE_PROJECT = "settings.orca.projectUpdate"
COMMANDS = {UPDATE_GLOBAL, UPDATE_PROJECT}
GLOBAL = "orca-global"
PROJECT = "orca-project:"


@lru_cache(maxsize=2)
def fields(project: bool) -> dict:
    name = "project-settings" if project else "owned-settings"
    path = orca_screen_settings.CONTRACT / "homes" / "orca" / (name + ".json")
    return {field["id"]: field for group in json.loads(path.read_text())["groups"] for field in group["fields"]}


def get(data: dict, key: str):
    value = data
    for part in key.split("."):
        value = value.get(part) if isinstance(value, dict) else None
    return value


def put(data: dict, key: str, value) -> None:
    current = data
    parts = key.split(".")
    for part in parts[:-1]:
        current = current.setdefault(part, {})
    current[parts[-1]] = value


def reading(field: dict, value, *, writable: bool = True, batch: bool = False) -> dict:
    read_only = not writable or field.get("access") == "read-only" or (field.get("access") == "batch" and not batch)
    if type(value) not in (bool, int, float, str) and not (
        isinstance(value, list) and all(isinstance(item, str) for item in value)
    ):
        return {"state": "read-only" if read_only else "unset",
                **({"value": field["default"]} if "default" in field else {})}
    return {"state": "read-only" if read_only else "set", "value": value}


def profile_fallback(stored, native: dict) -> dict:
    """Use native values (including explicit nulls), filling only missing keys."""
    merged = dict(stored) if isinstance(stored, dict) else {}
    for key, value in native.items():
        merged[key] = profile_fallback(merged.get(key), value) if isinstance(value, dict) else value
    return merged


async def profile(rpc, *domains: str) -> dict:
    return await asyncio.to_thread(orca_profile_documents, getattr(rpc, "runtime_json", None), *domains)


def runtime_preference(value: dict) -> str:
    return f"wsl:{value.get('distro')}" if value.get("kind") == "wsl" else value.get("kind", "windows-host")


def proxy_address(value) -> str:
    """A proxy may include authentication. Report its endpoint only."""
    if not isinstance(value, str) or not value.strip():
        return ""
    try:
        parsed = urlsplit(value if "://" in value else "//" + value)
        if parsed.hostname:
            host = f"[{parsed.hostname}]" if ":" in parsed.hostname else parsed.hostname
            address = f"{host}:{parsed.port}" if parsed.port is not None else host
            return f"{parsed.scheme}://{address}" if parsed.scheme else address
    except ValueError:
        pass
    return "Configured"


def display_list(value) -> list[str] | None:
    if isinstance(value, dict):
        return [f"{name}={item}" for name, item in value.items()
                if type(item) in (str, bool, int, float)]
    return value


async def optional_call(rpc, method: str, params: dict):
    try:
        result, _ = await orca_world.call(rpc, method, params)
        return result
    except orca_world.CallFailed:
        return None


def agent_label(agent):
    return {"claude-agent-teams": "Claude Agent Teams", "opencode": "OpenCode", "opencode2": "OpenCode 2",
            "copilot": "GitHub Copilot", "mimo-code": "MiMo Code"}.get(agent, agent.replace("-", " ").title())


async def global_scope(rpc) -> tuple[dict, str | None, dict]:
    native, limit, documents, accounts, host, ssh, repos = await asyncio.gather(
        orca_world.call(rpc, "settings.get", {}), optional_call(rpc, "terminalDaemon.limit", {}),
        profile(rpc, "settings", "sshTargets"), optional_call(rpc, "accounts.list", {}),
        optional_call(rpc, "host.platform", {}), optional_call(rpc, "ssh.listEditableTargets", {}),
        optional_call(rpc, "repo.list", {}),
    )
    result, runtime_id = native
    values = profile_fallback(documents.get("settings"), result["settings"])
    values.update({key: result["settings"][key] for key in form.MAPS if key in result["settings"]})
    limit = limit or {}
    limit_access = bool(limit.get("editable") and limit.get("daemonNonce"))
    display = {**values, "maxTerminals": limit.get("maxTerminals")}
    runtime = runtime_preference(values.get("localWindowsRuntimeDefault") or {})
    display["localWindowsRuntimeDefault"] = runtime
    display["agentHibernationIdleMs"] = values["agentHibernationIdleMs"] // 60_000 if type(values.get("agentHibernationIdleMs")) is int else None
    proxy = values.get("httpProxyUrl")
    display["httpProxyUrl"] = (proxy_address(proxy) if "httpProxyUrl" in result["settings"] or
                               isinstance(proxy, str) and "://" in proxy else "Configured" if proxy else "")
    configured = get(accounts or {}, "rateLimits.opencodeGoApiKeyConfigured")
    display["opencodeGoApiKey"] = {True: "Configured", False: "Not configured"}.get(configured, ORCA_KEYCHAIN)
    display["agentDefaultEnv"] = form.display("agentDefaultEnv", values.get("agentDefaultEnv"))
    display["agentDefaultArgs"] = display_list(values.get("agentDefaultArgs"))
    display["agentCmdOverrides"] = display_list(values.get("agentCmdOverrides"))
    ssh_saved = documents.get("sshTargets") or []
    stored_targets = {row.get("id"): row for row in ssh_saved if isinstance(row, dict)}
    ssh_rows = dict(stored_targets)
    for entry in (ssh or {}).get("targets", []):
        target = entry.get("target", entry)
        ssh_rows[target["id"]] = profile_fallback(ssh_rows.get(target["id"]), target)
    display["sshTargets"] = {k: ssh_form.column(ssh_rows.values(), k) for k in ssh_form.FIELDS}
    readings = {}
    for key, field in fields(False).items():
        value = get(display, key)
        if key.endswith((".launchPreferences.model", ".launchPreferences.options")):
            value = recipe_choice(display, key)
            if key.endswith(".options"):
                value = display_list(value)
        readings[key] = reading(field, value, writable=key != "maxTerminals" or limit_access)
        if field.get("platform") == "windows" and (host or {}).get("platform") != "win32":
            readings[key]["hidden"] = True
    agent_options = [{"value": agent, "label": agent_label(agent)} for agent in form.AGENT_ORDER]
    for key, field in fields(False).items():
        if key == "defaultTuiAgent" or key.endswith(".agentId"):
            options = [{"value": "default", "label": field.get("unsetLabel", "Automatic")}, *agent_options]
            options.append({"value": "blank", "label": "Blank terminal"} if key == "defaultTuiAgent" else
                           {"value": "custom", "label": "Custom command"})
            readings[key]["options"] = options
    windows = (host or {}).get("platform") == "win32"
    readings["sshTargets.label"]["hostList"] = ssh_form.host_list(ssh_rows.values(), windows=windows)
    if windows:
        result = await optional_call(rpc, "host.wsl.listDistros", {})
        distros = result if isinstance(result, list) else (result or {}).get("distros", [])
        readings["localWindowsRuntimeDefault"]["options"] = [{"label": "Windows", "value": "windows-host"},
            *({"label": f"WSL · {name}", "value": f"wsl:{name}"} for name in distros if isinstance(name, str))]
    first_repo = next(iter((repos or {}).get("repos") or []), {})
    readings["branchPrefix"]["detail"] = first_repo.get("gitUsername") or "No git username configured"
    return readings, runtime_id, {**limit, "launch": {k: values.get(k) for k in form.MAPS}, "textSettings": values}


def icon_fields(icon: dict) -> dict:
    kind, source = icon.get("type"), icon.get("source")
    image_source = {"file": "Local image", "upload": "Uploaded image", "github": "GitHub avatar", "favicon": "Favicon"}
    return {
        "repoIconSource": image_source.get(source, "Image") if kind == "image" else
                          icon.get("icon", "Built-in icon") if kind == "lucide" else
                          icon.get("emoji", "Emoji") if kind == "emoji" else "Automatic",
        "repoIconEmoji": icon.get("emoji") if kind == "emoji" else None,
        "repoIconAvatar": icon.get("label") if source == "github" else None,
        "repoIconFavicon": icon.get("label") if source == "favicon" else None,
        "repoIconImage": "Image selected" if source in {"upload", "file"} else None,
    }


def repo_ai_choices(readings: dict, repo: dict, settings: dict, catalog: dict) -> None:
    key = "sourceControlAi.enabled"
    enabled = get(repo, key)
    readings[key] = {"state": "set", "value": "inherit" if enabled is None else "on" if enabled else "off"}
    for key in readings:
        if key.endswith(".selection"):
            action = key.split(".")[2]
            picker = form.text_picker(settings, action, catalog, project=repo.get("sourceControlAi") or {},
                                      host=project_model_host(repo))
            editable = bool(catalog) and recipe_choice(repo, key.rsplit(".", 1)[0] + ".mode") == "customize"
            readings[key] = {"state": "set" if editable else "read-only", **picker}
        elif key.startswith("sourceControlAi.modelOverridesByOperation.") or key.endswith(
            (".mode", ".launchPreferences.model", ".launchPreferences.options")
        ):
            value = recipe_choice(repo, key, settings=settings)
            if key.endswith(".options"):
                value = [f"{name}={text}" for name, text in (value or {}).items()]
            readings[key] = {"state": "unset" if value is None else "set", **(
                {} if value is None else {"value": value}
            )}


def project_model_host(repo: dict) -> str:
    host = repo.get("executionHostId") or ""
    if host == "local" or host.startswith(("ssh:", "runtime:")):
        return host
    connection = repo.get("connectionId")
    return f"ssh:{connection}" if connection else "local"


def project_hosts(ssh, saved, platform):
    targets = [*(saved or []), *((ssh or {}).get("targets") or [])]
    labels = {f'ssh:{target["id"]}': target["label"] for target in targets
              if isinstance(target, dict) and isinstance(target.get("id"), str) and isinstance(target.get("label"), str)}
    labels["local"] = {"darwin": "Local Mac", "win32": "Local Windows", "linux": "Local Linux"}.get(platform, "This computer")
    return labels


def project_locations(locations, live_setups, labels):
    statuses = {"ready": "Ready", "not-set-up": "Not set up", "setting-up": "Setting up",
                "error": "Error", "unsupported": "Unsupported"}
    rows = []
    for row in locations:
        host = row.get("hostId") or "local"
        kind, _, host_id = host.partition(":")
        fallback = host_id if kind in {"ssh", "runtime"} and host_id else "Unknown host"
        status = statuses.get(row.get("setupState"))
        rows.append({"id": row["id"], "host": host, "label": labels.get(host, fallback),
                     "editable": not row.get("repoId") and row in live_setups,
                     **({"repo": row["repoId"]} if row.get("repoId") else {}),
                     **({"status": status} if status else {})})
    return rows


def project_text_model(ai: dict, action: str, settings: dict, host: str) -> tuple[str | None, str | None]:
    recipe = get(ai, f"actionOverrides.{action}") or {}
    agent = (recipe["agentId"] or form.default_text_model_agent(settings)
             if "agentId" in recipe else form.text_model_agent(settings, action))
    inherited = settings.get("sourceControlAi") or {}
    model = (form.text_model_choice(ai, action, agent, host) or form.text_model_choice(inherited, action, agent, host)
             or form.model_for_host(inherited, agent, host))
    return agent, model


def recipe_choice(repo: dict, key: str, *, settings: dict | None = None):
    if key.endswith(".mode"):
        return "use-global" if get(repo, key.rsplit(".", 1)[0]) is None else "customize"
    if key.startswith("sourceControlAi.modelOverridesByOperation."):
        _, _, action, field = key.split(".")
        ai = repo.get("sourceControlAi") or {}
        host = project_model_host(repo)
        agent, model = project_text_model(ai, action, settings or {}, host)
        return form.text_model_choice(ai, action, agent, host) if field == "model" else form.text_model_effort(ai, action, model)
    root, leaf = key.rsplit(".", maxsplit=1)
    selection = get(repo, root + ".modelSelection")
    if isinstance(selection, dict):
        if leaf == "model":
            return (selection.get("model") or {}).get("value")
        return {name: choice["value"] for name, choice in (selection.get("options") or {}).items()
                if choice.get("value") is not None}
    return get(repo, key)


async def project_scope(rpc, repo: str) -> tuple[dict, str | None, dict]:
    selector = {"repo": f"id:{repo}"}
    (result, runtime_id), sparse, hooks, projects, host, base, issue, setups, ssh, documents, reply, catalog = await asyncio.gather(
        orca_world.call(rpc, "repo.show", selector),
        optional_call(rpc, "repo.sparsePresets", selector),
        optional_call(rpc, "repo.hooksCheck", {**selector, "background": True}),
        optional_call(rpc, "project.list", {}),
        optional_call(rpc, "host.platform", {}),
        optional_call(rpc, "repo.baseRefDefault", selector),
        optional_call(rpc, "repo.issueCommandRead", selector),
        optional_call(rpc, "projectHostSetup.list", {}),
        optional_call(rpc, "ssh.listTargetSummaries", {}),
        profile(rpc, "repos", "projects", "projectHostSetups", "sparsePresetsByRepo", "settings", "sshTargets"),
        optional_call(rpc, "settings.get", {}),
        orca_settings_apply.recipe_catalog(),
    )
    native = result["repo"]
    if native["id"] != repo:
        raise orca_world.CallFailed("Orca did not return the selected project.", code="action_unavailable", status=404)
    native = profile_fallback(next((row for row in documents.get("repos", []) if row.get("id") == repo), {}), native)
    project = next((row for row in (projects or {}).get("projects", []) if repo in row.get("sourceRepoIds", [])), {})
    stored_project = next((row for row in documents.get("projects", []) if repo in row.get("sourceRepoIds", [])), {})
    project = profile_fallback(stored_project, project)
    preference = project.get("localWindowsRuntimePreference") or {"kind": "inherit-global"}
    windows = (host or {}).get("platform") == "win32" and bool(project.get("id"))
    distro_result = await optional_call(rpc, "host.wsl.listDistros", {}) if windows else None
    distros = distro_result if isinstance(distro_result, list) else (distro_result or {}).get("distros", [])
    choices = [{"value": "inherit-global", "label": "Client default"}, {"value": "windows-host", "label": "Windows"}]
    choices += [{"value": f"wsl:{distro}", "label": f"WSL · {distro}"} for distro in distros if isinstance(distro, str)]
    runtime = runtime_preference(preference)
    stored_presets = documents.get("sparsePresetsByRepo") or {}
    presets = sparse.get("presets", []) if isinstance(sparse, dict) else stored_presets.get(repo, [])
    yaml = (hooks or {}).get("hooks") or {}
    tabs = [" · ".join(part for part in (tab.get("title"), tab.get("command")) if part) or "Terminal"
            for tab in yaml.get("defaultTabs", []) if isinstance(tab, dict)]
    bindings = [row for row in (setups or {}).get("setups", documents.get("projectHostSetups") or [])
                if isinstance(row, dict) and isinstance(row.get("id"), str)]
    current_host = project_model_host(native)
    matching = [row for row in bindings if row.get("repoId") == repo and row.get("path") == native.get("path")]
    fallback = {"id": repo, "repoId": repo, "hostId": current_host, "setupState": "ready"}
    current_location = next((row for row in matching if (row.get("hostId") or "local") == current_host),
                            matching[0] if matching else fallback)
    locations = [entry for entry in bindings if entry is not current_location
                 and isinstance(entry.get("path"), str)
                 and (entry.get("repoId") == repo or entry.get("projectId") == project.get("id") and project)]
    display = {**native, **icon_fields(native.get("repoIcon") or {}),
               "worktreeBaseRef": native.get("worktreeBaseRef") or (base or {}).get("defaultBaseRef"),
               "ghAccount": get(native, "ghAccount.user"),
               "defaultJiraProject": get(native, "defaultJiraProject.key") or get(native, "defaultJiraProject.name"),
               "localIssueCommand": (issue or {}).get("localContent"),
               "sharedIssueCommand": (issue or {}).get("sharedContent", yaml.get("issueCommand")),
               "projectHostSetups": [entry["path"] for entry in locations],
               "defaultTabs": tabs if hooks and hooks.get("status") == "ok" else None,
               "sharedSetup": get(yaml, "scripts.setup"), "sharedArchive": get(yaml, "scripts.archive")}
    readings = {key: reading(field, get(display, key)) for key, field in fields(True).items()}
    location_key = "projectHostSetups"
    live_setups = (setups or {}).get("setups", [])
    readings[location_key] = reading(fields(True)[location_key], display[location_key],
                                     writable=any(not row.get("repoId") and row in live_setups for row in locations))
    labels = project_hosts(ssh, documents.get("sshTargets"), (host or {}).get("platform"))
    current, *other_locations = project_locations([current_location, *locations], live_setups, labels)
    readings["path"]["hostLocations"] = [current]
    readings[location_key]["hostLocations"] = other_locations
    if setups is not None and project.get("id"):
        present_hosts = {row["host"] for row in [current, *other_locations]}
        readings[location_key]["hostSetup"] = {"project": project["id"], "options": [
            {"value": host_id, "label": label} for host_id, label in labels.items() if host_id not in present_hosts
        ]}
    readings["localIssueCommand"] = reading(fields(True)["localIssueCommand"], display["localIssueCommand"],
                                             writable=issue is not None and issue.get("status") != "error")
    readings["localWindowsRuntimePreference"] = {"state": "set", "value": runtime, "options": choices} if windows else {
        "state": "read-only", "value": runtime, "hidden": True,
    }
    readings["sparsePresets"] = (
        {"state": "set" if sparse is not None else "read-only",
         "lists": [{"name": p["name"], "items": p["directories"]} for p in presets]}
    )
    settings = profile_fallback(documents.get("settings"), (reply or {}).get("settings") or {})
    text_settings = {key: settings[key] for key in ("sourceControlAi", "defaultTuiAgent", "disabledTuiAgents") if key in settings}
    repo_ai_choices(readings, native, text_settings, catalog)
    for key in readings:
        if key.startswith("sourceControlAi.prCreationDefaults."):
            value = get(native, key)
            readings[key] = {"state": "set", "value": "inherit" if value is None else "on" if value else "off"}
    accounts, projects = await asyncio.gather(optional_call(rpc, "github.listBindableAccounts", selector),
                                              optional_call(rpc, "jira.listProjects", {}))
    bindings = {"ghAccount": {}, "defaultJiraProject": {}}
    for account in (accounts or {}).get("accounts", []):
        if account.get("source") == "keyring" and accounts.get("capability") == "supported":
            bindings["ghAccount"][account["host"] + "/" + account["user"]] = {
                k: account[k] for k in ("host", "user")}
    for entry in projects if isinstance(projects, list) else (projects or {}).get("projects", []):
        if all(isinstance(entry.get(k), str) and entry[k] for k in ("key", "id", "siteId", "name")):
            bindings["defaultJiraProject"][entry["siteId"] + "/" + entry["id"]] = {
                k: entry[k] for k in ("id", "siteId", "name", "key")}
    for key, entries in bindings.items():
        current = native.get(key)
        selection = "default"
        if current:
            selection = (current["host"] + "/" + current["user"] if key == "ghAccount" else
                         str(current.get("siteId", "")) + "/" + str(current.get("id", "")))
            entries.setdefault(selection, current)
        readings[key] = {"state": "set", "value": selection, "options": [
            {"label": "Use default", "value": "default"},
            *({"value": k, "label": (v["user"] + " · " + v["host"] if key == "ghAccount" else
                                     v.get("key", "") + " · " + v.get("name", ""))} for k, v in entries.items())]}
    context = {"locations": locations, "bindings": bindings, "repo": native, "presets": presets, "project": project,
               "preference": preference, "textSettings": text_settings, "recipeCatalog": catalog}
    return readings, runtime_id, context


def revision(values: dict, *native: object) -> str:
    return hashlib.sha256(json.dumps([values, *native], sort_keys=True).encode()).hexdigest()


async def scope(rpc, repo: str | None, at: int) -> dict:
    batch = None
    if repo:
        values, runtime_id, native = await project_scope(rpc, repo)
        ident, label, method = PROJECT + repo, native["repo"]["displayName"], "repo.show"
        token = project_token(native)
    else:
        (values, runtime_id, native), batch = await asyncio.gather(global_scope(rpc), batch_snapshot(rpc))
        ident, label, method, token = GLOBAL, "This host", "settings.get", [native.get("daemonNonce"), native.get("launch")]
    immediate_revision = revision(values, token)
    previewing = batch is None and not repo and preview_mode.on()
    profile_problem = None
    if previewing:
        # A read-only preview never runs Orca's binary: it draws the batch controls a Fire-managed server shows (Apply
        # is refused), with the values Orca's RPC gives and the rest from an immutable read of Orca's profile.
        try:
            stored = (await asyncio.to_thread(orca_profile_documents, getattr(rpc, "runtime_json", None), "settings",
                                              strict=True)).get("settings")
        except ProfileUnreadable as exc:
            stored, profile_problem = None, f"Orca's profile couldn't be read ({exc}); some values show as plain text."
        for key, field in fields(False).items():
            if field.get("access") != "batch" or key not in orca_settings_apply.KEYS:
                continue
            if "value" in values.get(key, {}):
                values[key] = {**values[key], **reading(field, values[key]["value"], batch=True)}
            elif isinstance(stored, dict) and key.split(".", 1)[0] in stored:
                values[key] = {**values[key], **reading(field, form.display(key, form.project(stored, key)), batch=True)}
    if batch is not None:
        choices = model_choices(batch)
        ssh_rows = batch.get("storage", {}).get("sshTargets", [])
        writable_ssh = any(ssh_form.editable(row) for row in ssh_rows)
        hosts = values["sshTargets.label"]["hostList"]
        values["sshTargets.label"]["hostList"] = ssh_form.host_list(ssh_rows, windows=hosts["windows"], writable=True)
        for key, field in fields(False).items():
            if field.get("access") != "batch" or key not in orca_settings_apply.KEYS:
                continue
            previous = values[key]
            value = batch["values"].get(key, previous.pop("value", None))
            if key in batch["values"] and type(value) is int and (multiplier := field.get("batchMultiplier")):
                value //= multiplier
            writable = key not in ssh_form.KEYS or writable_ssh
            values[key] = {**previous, **reading(field, value, batch=True, writable=writable)}
            if key.endswith(".model"):
                values[key]["choicesByValue"] = choices
    if not repo:
        stored = batch.get("storage", batch["values"]) if batch is not None else native["textSettings"]
        catalog = batch.get("recipeAgents", {}) if batch is not None else await orca_settings_apply.recipe_catalog()
        for key, row in values.items():
            if key.endswith(".selection"):
                values[key] = {**row, **form.text_picker(stored, key.split(".")[2], catalog)}
    ref = {"home": "orca", "kind": "settingsScope", "id": ident}
    detail = native["repo"].get("path") if repo else profile_problem
    return {"ref": ref, "entity": {
        "home": "orca", "id": ident, "label": label, "source": orca_world.source(method, at, runtime_id),
        **({"detail": detail} if detail else {}),
        "access": "editable", "revision": immediate_revision, "values": values,
        **({"batchRevision": orca_settings_apply.revision(batch)} if batch is not None else
           {"batchRevision": preview_mode.MESSAGE} if previewing else {}),
    }}


def model_choices(snapshot):
    catalog = {agent: {opt["value"]: opt for opt in options} for agent, options in snapshot.get("models", {}).items()}
    stored = snapshot.get("storage", {})
    config = stored.get("sourceControlAi") or {}
    discovered = {**(config.get("discoveredModelsByAgent") or {}),
                  **(get(config, "discoveredModelsByAgentByHost.local") or {})}
    for agent, models in discovered.items():
        for model in models:
            if isinstance(model, dict) and isinstance(model.get("id"), str):
                catalog.setdefault(agent, {})[model["id"]] = {"value": model["id"], "label": model.get("label") or model["id"]}
    fallback = stored.get("defaultTuiAgent")
    if fallback not in catalog:
        fallback = "claude"
    if fallback in catalog:
        catalog["default"] = catalog[fallback]
    return {agent: list(options.values()) for agent, options in catalog.items()}


async def batch_snapshot(rpc) -> dict | None:
    home = getattr(rpc, "home", None)
    if home is not None and home.on:
        await home.refresh()
    keeper = orca_settings_apply.keeper_for(rpc)
    if keeper is None:
        return None
    try:
        await keeper._restart_pid()
        return await orca_settings_apply.read(keeper)
    except OrcaUnavailable:
        return None


def project_token(data: dict) -> list:
    repo = data["repo"]
    return [repo.get(key) for key in ("sourceControlAi", "hookSettings", "repoIcon")] + [
        data["preference"], data["presets"], data["locations"], data.get("textSettings"), project_model_host(repo)]


def invalid(message: str):
    return orca_world.CallFailed(message, code="invalid_arguments", status=400)


def clean_value(field: dict, value):
    kind = field["kind"]
    if kind == "toggle" and type(value) is bool:
        return value
    if kind == "choice" and any(type(value) is type(option["value"]) and value == option["value"]
                                for option in field.get("options", [])):
        return value
    if kind == "number" and type(value) is int and field["minimum"] <= value <= field["maximum"]:
        return value
    if kind == "list" and isinstance(value, list) and len(value) <= 100 and all(
        isinstance(item, str) and (item.strip() or field.get("presentation") == "host-locations")
        and len(item) <= 4096 and "\0" not in item for item in value
    ):
        return [item.strip() for item in value]
    if kind == "color" and isinstance(value, str) and re.fullmatch(r"#[a-fA-F0-9]{6}", value):
        return value.lower()
    if kind in {"text", "path", "multiline"} and isinstance(value, str) and len(value) <= 4096 and "\0" not in value:
        if value.strip() or field.get("allowEmpty"):
            return value
    raise invalid(f"Enter a valid value for {field['label']}.")


def icon_value(key: str, value: str) -> dict | None:
    if value == "":
        return None
    if key == "repoIconEmoji":
        if len(value.encode("utf-16-le")) <= 32:
            return {"type": "emoji", "emoji": value}
    elif key == "repoIconImage":
        if isinstance(value, str) and value.startswith("data:image/png;base64,") and len(value) <= 350_000:
            try:
                image = base64.b64decode(value.partition(",")[2], validate=True)
            except (ValueError, binascii.Error):
                image = b""
            if image.startswith(b"\x89PNG\r\n\x1a\n") and len(image) <= 256 * 1024:
                return {"type": "image", "source": "upload", "src": value}
    elif key == "repoIconAvatar":
        if re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", value):
            owner = value.split("/", maxsplit=1)[0]
            return {"type": "image", "source": "github", "label": value, "src": f"https://github.com/{owner}.png?size=64"}
    elif key == "repoIconFavicon":
        try:
            url = urlsplit(value if "://" in value else "https://" + value)
        except ValueError:
            url = None
        if url and url.scheme == "https" and url.hostname and not url.username and not url.password:
            query = urlencode({"domain": url.hostname, "sz": 64})
            return {"type": "image", "source": "favicon", "label": url.hostname,
                    "src": f"https://www.google.com/s2/favicons?{query}"}
    raise invalid("Choose a supported project icon.")


def named_list(value, presets: list) -> dict:
    if (not isinstance(value, list) or not 3 <= len(value) <= 100
            or any(not isinstance(line, str) or len(line) > 4096 or "\0" in line for line in value)):
        raise invalid("Enter a name and a directory")
    old, name, *directories = (line.strip() for line in value)
    if not name or len(name) > 100 or not all(directories):
        raise invalid("Enter a name and a directory")
    existing = next((preset for preset in presets if preset["name"] == old), None)
    if old and existing is None:
        raise invalid("Choose an existing preset.")
    return {"name": name, "directories": directories, **({"id": existing["id"]} if existing else {})}


def set_project_model(ai: dict, action: str, agent: str, model: str, host: str) -> None:
    overrides = ai.setdefault("modelOverridesByOperation", {})
    choice = overrides.setdefault(action, {})
    hosts = choice.setdefault("selectedModelByAgentByHost", {})
    scopes = [hosts.setdefault(host, {})]
    if host == "local":
        scopes.append(choice.setdefault("selectedModelByAgent", {}))
    for scope in scopes:
        if model:
            scope[agent] = model
        else:
            scope.pop(agent, None)
    choice["selectedModelByAgentByHost"] = {key: scope for key, scope in hosts.items() if scope}
    if not choice.get("selectedModelByAgent") and not choice["selectedModelByAgentByHost"]:
        overrides.pop(action)
    else:
        overrides[action] = {key: value for key, value in choice.items() if value}


def customize_project_recipe(ai: dict, action: str, settings: dict) -> dict:
    overrides = ai.setdefault("actionOverrides", {})
    if action not in overrides:
        inherited = get(settings, f"sourceControlAi.actions.{action}") or {}
        overrides[action] = {
            "agentId": inherited.get("agentId", get(settings, "sourceControlAi.agentId")),
            "commandInputTemplate": inherited.get("commandInputTemplate") or "{basePrompt}",
            **({"agentArgs": inherited["agentArgs"]} if isinstance(inherited.get("agentArgs"), str) else {}),
        }
        (ai.get("instructionsByOperation") or {}).pop(action, None)
    return overrides[action]


def project_recipe(native: dict, key: str, value, *, settings: dict | None = None, catalog: dict | None = None) -> dict:
    ai = deepcopy(native.get("sourceControlAi") or {})
    settings = settings or {}
    if key.startswith("sourceControlAi.modelOverridesByOperation."):
        _, _, action, field = key.split(".")
        host = project_model_host(native)
        agent, model = project_text_model(ai, action, settings, host)
        if agent not in form.AGENTS:
            raise invalid("Choose a text-generation agent for this action.")
        if value.strip():
            customize_project_recipe(ai, action, settings)
        if field == "effort":
            form.set_text_effort(ai, action, model, value.strip())
        else:
            value = value.strip()
            if len(value) > 512:
                raise invalid("Enter a model ID of up to 512 characters.")
            set_project_model(ai, action, agent, value, host)
        return ai
    if key == "sourceControlAi.enabled":
        if value == "inherit":
            ai.pop("enabled", None)
        else:
            ai["enabled"] = value == "on"
        return ai
    if key == "sourceControlAi.customAgentCommand":
        if value.strip():
            ai["customAgentCommand"] = value.strip()
        else:
            ai.pop("customAgentCommand", None)
        return ai
    _, _, action, *field_path = key.split(".")
    if field_path == ["selection"]:
        host = project_model_host(native)
        picker = form.text_picker(settings, action, catalog or {}, project=ai, host=host)
        agent, model, effort, effective = form.checked_text_selection(picker, value)
        recipe = customize_project_recipe(ai, action, settings)
        recipe["agentId"] = None if value[0] == "default" else agent
        if agent != "custom":
            set_project_model(ai, action, agent, model, host)
            if effective:
                form.set_text_effort(ai, action, effective, effort)
        return ai
    if field_path == ["mode"]:
        if value == "customize":
            customize_project_recipe(ai, action, settings)
        else:
            for container in ("actionOverrides", "modelOverridesByOperation", "instructionsByOperation"):
                entries = ai.get(container)
                if isinstance(entries, dict):
                    entries.pop(action, None)
                    if not entries:
                        ai.pop(container)
        return ai
    recipe = (customize_project_recipe(ai, action, settings) if action in form.GENERATION and value
              else ai.setdefault("actionOverrides", {}).setdefault(action, {}))
    if field_path == ["agentArgs"] and get(native, key) != value:
        recipe.pop("argumentChoices", None)
    if field_path[0] == "launchPreferences":
        prefs = recipe.setdefault("launchPreferences", {})
        agent = recipe.get("agentId") or prefs.get("agentId")
        if not isinstance(agent, str):
            raise invalid("Choose an agent for this action before setting its model.")
        prefs["agentId"] = agent
        selection = prefs.setdefault("modelSelection", {"base": "inherit"})
        if "model" in prefs:
            selection.setdefault("model", {"agentId": agent, "value": prefs.pop("model")})
        if "options" in prefs:
            selection.setdefault("options", {name: {"agentId": agent, "value": text}
                                             for name, text in prefs.pop("options").items()})
        if field_path[-1] == "options":
            parsed = [line.partition("=") for line in value]
            if (any(not re.fullmatch(r"[A-Za-z][A-Za-z0-9]*", name) or not separator or not text
                    for name, separator, text in parsed) or len({name for name, _, _ in parsed}) != len(parsed)):
                raise invalid("One name=value per line")
            selection["options"] = {name: {"agentId": agent, "value": text} for name, _, text in parsed}
        elif value.strip():
            selection["model"] = {"agentId": agent, "value": value.strip()}
        else:
            selection.pop("model", None)
    elif value in ("", "inherit"):
        recipe.pop(field_path[0], None)
        if field_path == ["agentId"]:
            recipe.pop("launchPreferences", None)
    else:
        recipe[field_path[0]] = value
        if field_path == ["agentId"] and get(native, key) != value:
            recipe.pop("launchPreferences", None)
            recipe.pop("surface", None)
    return ai


async def save_project(rpc, repo: str, data: dict, key: str, value) -> None:
    native = data["repo"]
    selector = {"repo": f"id:{repo}"}
    if key == "localWindowsRuntimePreference":
        preference = {"kind": value} if not value.startswith("wsl:") else {
            "kind": "wsl", "distro": value[4:],
            **({"git": data["preference"]["git"]} if data["preference"].get("git") else {}),
        }
        result, _ = await orca_world.call(rpc, "project.update", {
            "projectId": data["project"]["id"], "updates": {key: preference},
        }, writes=True)
        confirmed = (result["project"].get(key) or {"kind": "inherit-global"}) == preference
    elif key == "projectHostSetups":
        locations = data["locations"]
        if len(value) != len(locations):
            raise invalid("Keep one path per existing host location.")
        changed = [(row, path) for row, path in zip(locations, value) if row["path"] != path]
        if len(changed) != 1:
            raise invalid("Change one host location at a time.")
        row, path = changed[0]
        if not path:
            raise invalid("Enter a path for this host.")
        if row.get("repoId"):
            raise invalid("Re-import this checkout in Orca to change its path.")
        result, _ = await orca_world.call(rpc, "projectHostSetup.update", {
            "setupId": row["id"], "hostId": row["hostId"], "updates": {"path": path},
        }, writes=True)
        setup = result["result"]["setup"]
        confirmed = (setup["id"], setup["hostId"], setup["path"]) == (row["id"], row["hostId"], path)
    elif key == "sparsePresets":
        expected = named_list(value, data["presets"])
        result, _ = await orca_world.call(rpc, "repo.saveSparsePreset", {**selector, **expected}, writes=True)
        confirmed = all(result["preset"].get(k) == v for k, v in expected.items())
    elif key == "worktreeBaseRef":
        result, _ = await orca_world.call(rpc, "repo.setBaseRef", {**selector, "ref": value.strip()}, writes=True)
        confirmed = result["repo"].get(key) == value.strip()
    elif key == "localIssueCommand":
        expected = value.strip()
        await orca_world.call(rpc, "repo.issueCommandWrite", {**selector, "content": expected}, writes=True)
        result, _ = await orca_world.call(rpc, "repo.issueCommandRead", selector)
        confirmed = (result.get("localContent") or "").strip() == expected
    else:
        root, sep, _ = key.partition(".")
        if key in {"defaultJiraProject", "ghAccount"}:
            expected = None if value == "default" else data["bindings"][key][value]
            if key == "ghAccount" and expected:
                validated, _ = await orca_world.call(rpc, "github.validateAccountBinding", {**selector, **expected})
                if not validated.get("ok"):
                    raise invalid("This GitHub account didn’t work")
            updates = {key: expected}
        elif key.startswith("repoIcon"):
            expected = icon_value(key, value.strip())
            updates = {"repoIcon": expected}
        elif key.startswith("sourceControlAi.prCreationDefaults."):
            ai = deepcopy(native.get(root) or {})
            defaults = ai.setdefault("prCreationDefaults", {})
            option = key.rsplit(".", 1)[1]
            if value == "inherit":
                defaults.pop(option, None)
            else:
                defaults[option] = value == "on"
            updates = {root: ai}
        elif root == "sourceControlAi":
            updates = {root: project_recipe(native, key, value, settings=data.get("textSettings"),
                                            catalog=data.get("recipeCatalog")) or None}
        else:
            updates = {root: deepcopy(native.get(root) or {})} if sep else {}
            put(updates, key, value)
        result, _ = await orca_world.call(rpc, "repo.update", {**selector, "updates": updates}, writes=True)
        repo_result = result["repo"]
        if key in {"defaultJiraProject", "ghAccount"}:
            confirmed = repo_result.get(key) == expected
        elif key.startswith("repoIcon"):
            confirmed = repo_result.get("repoIcon") == expected
        elif key.startswith("sourceControlAi.prCreationDefaults."):
            confirmed = get(repo_result, key) is {"inherit": None, "on": True, "off": False}[value]
        elif root == "sourceControlAi":
            if key.endswith(".selection"):
                action = key.split(".")[2]
                saved = form.text_picker(data.get("textSettings") or {}, action, data.get("recipeCatalog") or {},
                                         project=repo_result.get("sourceControlAi") or {}, host=project_model_host(repo_result))
                confirmed = saved["value"] == value
            else:
                confirmed = verify_recipe(repo_result, key, value, settings=data.get("textSettings"))
        else:
            actual = get(repo_result, key)
            confirmed = actual == value or (value == "" and actual is None)
    if not confirmed:
        raise unconfirmed()


def verify_recipe(repo: dict, key: str, value, *, settings: dict | None = None) -> bool:
    choice = key.startswith("sourceControlAi.modelOverridesByOperation.") or ".launchPreferences." in key or key.endswith(".mode")
    actual = recipe_choice(repo, key, settings=settings) if choice else get(repo, key)
    if key == "sourceControlAi.enabled":
        return actual is ({"inherit": None, "on": True, "off": False}[value])
    if key.endswith(".launchPreferences.options"):
        return (actual or {}) == dict(line.split("=", maxsplit=1) for line in value)
    if value in ("", "inherit"):
        return actual in (None, "")
    return actual == value or (isinstance(value, str) and actual == value.strip())


def unconfirmed():
    return orca_world.CallFailed("Orca didn’t confirm it", code="outcome_unknown", status=409)


async def update(rpc, action: str, target: dict | None, args: dict) -> dict:
    project = action == UPDATE_PROJECT
    ident = (target or {}).get("id")
    if ((target or {}).get("kind") != "settingsScope" or (target or {}).get("home") != "orca"
            or not isinstance(ident, str) or (not project and ident != GLOBAL)
            or (project and (not ident.startswith(PROJECT) or not ident[len(PROJECT):] or len(ident) > 512))):
        raise invalid("Choose a matching Orca settings scope.")
    changes = args.get("changes")
    if set(args) != {"revision", "changes"} or not isinstance(changes, dict) or len(changes) != 1:
        raise invalid("Choose one Orca setting to change.")
    key, requested = next(iter(changes.items()))
    field = fields(project).get(key)
    legacy_agent = project and key in {f"sourceControlAi.actionOverrides.{action}.agentId" for action in form.GIT_TEXT}
    if legacy_agent:
        field = {"kind": "text", "label": "Agent", "allowEmpty": True}
    if not field or field.get("access"):
        raise invalid("Read-only here")
    if project:
        repo = ident[len(PROJECT):]
        readings, _, repo_data = await project_scope(rpc, repo)
        token = project_token(repo_data)
    else:
        readings, _, limit = await global_scope(rpc)
        token = [limit.get("daemonNonce"), limit.get("launch")]
    if revision(readings, token) != args["revision"]:
        raise orca_world.CallFailed("Settings changed. Try again", code="stale", status=409)
    if not legacy_agent and readings[key]["state"] not in {"set", "unset"}:
        raise invalid("Can’t be changed on this host")
    if field.get("optionsFromReading"):
        field = {**field, "options": readings[key]["options"]}
    if field["kind"] == "agentPicker":
        value = form.clean_text_selection(requested)
    elif field["kind"] in {"namedList", "file"}:
        value = requested
        if field["kind"] == "file" and not isinstance(value, str):
            raise invalid("Choose a PNG image.")
    else:
        value = clean_value(field, requested)
    if project:
        await save_project(rpc, repo, repo_data, key, value)
        return {"saved": True}
    if key == "maxTerminals":
        ceiling = limit.get("systemPtyLimit")
        if isinstance(ceiling, int) and value > ceiling:
            raise invalid(f"Enter {ceiling} or fewer terminals for this host.")
        method, params = "terminalDaemon.setLimit", {"maxTerminals": value, "daemonNonce": limit.get("daemonNonce")}
    elif key == "agentCmdOverrides":
        previous = limit["launch"].get(key) or {}
        desired = {k: v for k, v in form.agent_map(key, value, previous).items() if v}
        differing = [k for k in previous.keys() | desired.keys() if previous.get(k) != desired.get(k)]
        if not differing:
            return {"saved": True}
        if len(differing) != 1:
            raise invalid("Save one agent command at a time.")
        agent = differing[0]
        method = "settings.mutateAgentLaunch"
        params = {"type": "command", "agent": agent, "value": desired.get(agent, "")}
        value = desired
    else:
        if key in form.MAPS:
            value = form.agent_map(key, value, limit["launch"].get(key) or {})
        elif key == "defaultTuiAgent" and value == "default":
            value = None
        elif key == "disabledTuiAgents":
            if not all(agent in form.AGENTS for agent in value):
                raise invalid("Choose an agent from Orca’s catalog.")
            value = list(dict.fromkeys(value))
        method, params = "settings.update", {key: value}
    result, _ = await orca_world.call(rpc, method, params, writes=True)
    confirmed = result if key == "maxTerminals" else result["settings"]
    if get(confirmed, key) != value:
        raise unconfirmed()
    return {"saved": True}


def connection(app):
    return orca_world_admin.rpc_for(app)
