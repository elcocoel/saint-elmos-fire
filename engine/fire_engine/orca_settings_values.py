"""Convert editable Orca form values to and from the pinned profile settings shapes."""
from __future__ import annotations

from copy import deepcopy
import re

from fire_engine import orca_world
from fire_engine.orca_checks import AGENT_ORDER

LAUNCH = ("fixCommitFailure", "fixPushFailure", "fixChecks", "resolveConflicts", "resolveComments")
GENERATION = ("commitMessage", "pullRequest", "conversationName", "branchName")
GIT_TEXT = ("commitMessage", "pullRequest", "branchName")
ACTIONS = (*LAUNCH, *GENERATION)
WORKTREE = "hostSettingOverrides.local.defaultWorktreeLocation"
MAPS = {"agentDefaultEnv", "agentDefaultArgs", "agentCmdOverrides"}
AGENTS = set(AGENT_ORDER)
ENV_NAME = re.compile(r"[A-Za-z_][A-Za-z_0-9]*")


def invalid(message):
    return orca_world.CallFailed(message, code="invalid_arguments", status=400)


def get(data, key):
    for part in key.split("."):
        data = data.get(part) if isinstance(data, dict) else None
    return data


def display(key, value):
    if key == "agentDefaultEnv":
        return [f"{agent}.{name}" for agent, entries in (value or {}).items()
                if isinstance(entries, dict) for name in entries]
    if key in MAPS or key.endswith("launchPreferences.options"):
        return [f"{name}={item}" for name, item in (value or {}).items()]
    if key == "localWindowsRuntimeDefault" and isinstance(value, dict):
        return f"wsl:{value['distro']}" if value.get("kind") == "wsl" and value.get("distro") else "windows-host"
    return value


def text_model_agent(data, action):
    recipe = get(data, f"sourceControlAi.actions.{action}") or {}
    configured = recipe.get("agentId", get(data, "sourceControlAi.agentId"))
    return configured or default_text_model_agent(data)


def default_text_model_agent(data):
    default = data.get("defaultTuiAgent")
    candidate = default if default and default != "blank" else "claude"
    return candidate if candidate not in (data.get("disabledTuiAgents") or []) else None


def text_model_choice(ai, action, agent, host="local"):
    choice = get(ai, f"modelOverridesByOperation.{action}") or {}
    return model_for_host(choice, agent, host)


def model_for_host(choice, agent, host):
    model = (choice.get("selectedModelByAgentByHost") or {}).get(host, {}).get(agent)
    return model or ((choice.get("selectedModelByAgent") or {}).get(agent) if host == "local" else None)


def text_model_effort(ai, action, model):
    choice = get(ai, f"modelOverridesByOperation.{action}.selectedThinkingByModel") or {}
    return choice.get(model)


def clean_text_selection(value):
    if (not isinstance(value, list) or len(value) != 3 or
            any(not isinstance(part, str) or len(part) > 512 or "\0" in part for part in value)):
        raise invalid("Choose an agent, model, and effort.")
    return value


def text_picker(data, action, catalog, *, project=None, host="local"):
    source = data.get("sourceControlAi") or {}
    own = source if project is None else project
    recipe = (get(source, f"actions.{action}") if project is None else get(own, f"actionOverrides.{action}")) or {}
    authored = recipe.get("agentId") if project is not None else recipe.get("agentId", source.get("agentId"))
    default_agent = (text_model_agent(data, action) if project is not None and "agentId" not in recipe
                     else default_text_model_agent(data))
    agent = authored or default_agent
    model = text_model_choice(own, action, agent, host)
    effort = text_model_effort(own, action, model)
    if not model:
        inherited_model = (text_model_choice(source, action, agent, host) if project is not None else None)
        effort = text_model_effort(own, action, inherited_model or model_for_host(source, agent, host)
                                   or get(catalog, f"{agent}.defaultModel"))
    value = [authored or "default", model or "", effort or ""]
    discovered = (source.get("discoveredModelsByAgentByHost") or {}).get(host, {})
    if host == "local":
        discovered = {**(source.get("discoveredModelsByAgent") or {}), **discovered}
    agents = []
    for ident, capability in catalog.items():
        by_id = {item["value"]: dict(item) for item in capability["models"]}
        for item in discovered.get(ident, []):
            model_id = item.get("id")
            if not isinstance(model_id, str) or model_id in by_id:
                continue
            by_id[model_id] = {"value": model_id, "label": item.get("label") or model_id,
                              "efforts": [{"value": level["id"], "label": level["label"]}
                                          for level in item.get("thinkingLevels", [])],
                              **({"defaultEffort": item["defaultThinkingLevel"]} if item.get("defaultThinkingLevel") else {})}
        inherited = (text_model_choice(source, action, ident, host) if project is not None else None)
        default_model = inherited or model_for_host(source, ident, host) or capability.get("defaultModel")
        saved_model = text_model_choice(own, action, ident, host)
        for model_id, row in by_id.items():
            preferred = (text_model_effort(source, action, model_id) if project is not None else None)
            row["defaultEffort"] = preferred or (source.get("selectedThinkingByModel") or {}).get(model_id) or row.get("defaultEffort") or ""
        agents.append({"id": ident, "label": capability["label"], "models": list(by_id.values()),
                       "defaultModel": default_model or "", "savedModel": saved_model or "",
                       "savedEffort": text_model_effort(own, action, saved_model or default_model) or ""})
    agents.append({"id": "custom", "label": "Custom command", "models": []})
    return {"value": value, "agentPicker": {"defaultAgent": default_agent or "", "agents": agents}}


def checked_text_selection(picker, value):
    agent, model, effort = clean_text_selection(value)
    scope = picker["agentPicker"]
    ident = scope["defaultAgent"] if agent == "default" else agent
    option = next((option for option in scope["agents"] if option["id"] == ident), None)
    if option is None:
        raise invalid("Choose a supported text-generation agent.")
    choice = next((item for item in option["models"] if item["value"] == (model or option.get("defaultModel"))), None)
    if model and choice is None:
        raise invalid("Choose a model from this agent’s list.")
    if effort and (choice is None or not any(level["value"] == effort for level in choice["efforts"])):
        raise invalid("Choose an effort from this model’s list.")
    return ident, model, effort, choice["value"] if choice else None


def project(data, key):
    if key.startswith("sourceControlAi.modelOverridesByOperation."):
        _, _, action, field = key.split(".")
        agent = text_model_agent(data, action)
        ai = data.get("sourceControlAi") or {}
        model = text_model_choice(ai, action, agent)
        return model if field == "model" else text_model_effort(ai, action, model)

    if ".launchPreferences." in key:
        path, leaf = key.rsplit(".", 1)
        prefs = get(data, path) or {}
        selection = prefs.get("modelSelection")
        if selection:
            if leaf == "model":
                return get(selection, "model.value") if get(selection, "model.agentId") == prefs.get("agentId") else None
            return display(key, {k: v["value"] for k, v in (selection.get("options") or {}).items()
                                 if v.get("agentId") == prefs.get("agentId") and v.get("value") is not None})
    return display(key, get(data, key))


def agent_map(key, lines, previous):
    result = {}
    for line in lines:
        name, eq, value = line.partition("=")
        if key == "agentDefaultEnv":
            agent, dot, name = name.partition(".")
            if agent not in AGENTS or not dot or not ENV_NAME.fullmatch(name):
                raise invalid("Enter each variable as agent.NAME=value.")
            entries = result.setdefault(agent, {})
            if name in entries or (not eq and name not in previous.get(agent, {})):
                raise invalid("Give each new variable a value and list it once.")
            entries[name] = value if eq else previous[agent][name]
        else:
            if name not in AGENTS or not eq or name in result:
                raise invalid("Enter each as agent=value, using a listed agent once.")
            if key == "agentDefaultArgs" and name in {"opencode", "kilo"}:
                value = re.sub(r"(?<!\S)--dangerously-skip-permissions(?!\S)", " ", value)
            result[name] = value.strip()
    return result


def model_options(lines):
    result = {}
    for line in lines:
        name, sep, value = line.partition("=")
        if (not sep or not 0 < len(name) <= 512 or not 0 < len(value) <= 512
                or name in {"__proto__", "constructor", "prototype", "agentId", "model", "permissionMode"}
                or name in result or len(result) >= 32):
            raise invalid("Enter up to 32 distinct model options as name=value.")
        result[name] = value
    return result


def edit_recipe(recipe, edits, fallback):
    if "agentId" in edits:
        agent = edits["agentId"] if edits["agentId"] != "default" else None
        if recipe.get("agentId") != agent:
            recipe.pop("launchPreferences", None)
            recipe.pop("surface", None)
            doc = recipe.pop("argumentChoices", None)
            if doc and isinstance(recipe.get("agentArgs"), str):
                raw = recipe["agentArgs"]
                for node in reversed(doc["nodes"]):
                    # Orca records JavaScript UTF-16 string offsets.
                    encoded = raw.encode("utf-16-le")
                    pos = node["at"] * 2
                    raw = (encoded[:pos] + f" {node['text']} ".encode("utf-16-le") + encoded[pos:]).decode("utf-16-le")
                recipe["agentArgs"] = raw.strip()
        recipe["agentId"] = agent
    for key in ("agentArgs", "commandInputTemplate", "surface"):
        if key in edits:
            if key == "agentArgs":
                recipe.pop("argumentChoices", None)
            if key == "surface" and edits[key] == "default":
                recipe.pop(key, None)
            else:
                recipe[key] = edits[key]
    if not any(k.startswith("launchPreferences.") for k in edits):
        return
    prefs = recipe.setdefault("launchPreferences", {})
    agent = recipe.get("agentId") or prefs.get("agentId") or fallback
    if agent not in AGENTS:
        raise invalid("Choose a recipe agent before setting its model or options.")
    prefs["agentId"] = agent
    selection = prefs.setdefault("modelSelection", {"base": "default"})
    if "model" in prefs:
        selection.setdefault("model", {"agentId": agent, "value": prefs.pop("model")})
    if "options" in prefs:
        selection.setdefault("options", {k: {"agentId": agent, "value": v} for k, v in prefs.pop("options").items()})
    if "launchPreferences.model" in edits:
        model = edits["launchPreferences.model"]
        if model:
            selection["model"] = {"agentId": agent, "value": model}
        else:
            selection.pop("model", None)
    if "launchPreferences.options" in edits:
        selection["options"] = {k: {"agentId": agent, "value": v} for k, v in model_options(edits["launchPreferences.options"]).items()}


def set_text_model(ai, action, agent, model, registered_hosts):
    # The local picker clears its legacy host copy and updates each known remote host.
    overrides = ai.setdefault("modelOverridesByOperation", {})
    choice = overrides.setdefault(action, {})
    local = choice.setdefault("selectedModelByAgent", {})
    hosts = choice.setdefault("selectedModelByAgentByHost", {})
    remote_hosts = set(registered_hosts) | hosts.keys() | (ai.get("selectedModelByAgentByHost") or {}).keys()
    remote_hosts |= (ai.get("discoveredModelsByAgentByHost") or {}).keys()
    if "local" in hosts:
        hosts["local"].pop(agent, None)
    for models in [local, *(hosts.setdefault(host, {}) for host in remote_hosts - {"local"})]:
        if model:
            models[agent] = model
        else:
            models.pop(agent, None)
    choice["selectedModelByAgentByHost"] = {k: values for k, values in hosts.items() if values}
    overrides[action] = {key: value for key, value in choice.items() if value}
    if not overrides[action]:
        del overrides[action]


def set_text_effort(ai, action, model, value):
    if not model:
        raise invalid("Choose a model before setting its reasoning effort.")
    if value and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value):
        raise invalid("Enter a reasoning effort ID.")
    overrides = ai.setdefault("modelOverridesByOperation", {})
    choice = overrides.setdefault(action, {})
    efforts = choice.setdefault("selectedThinkingByModel", {})
    if value:
        efforts[model] = value
    else:
        efforts.pop(model, None)
        if not efforts:
            choice.pop("selectedThinkingByModel")
        if not choice:
            overrides.pop(action)


def storage_patch(snapshot, changes):
    previous = snapshot.get("storage", snapshot["values"])
    patch = {}
    recipes = {}
    models = {}
    selections = {}
    for key, value in changes.items():
        root, dot, tail = key.partition(".")
        if root == "sourceControlAi" and tail.startswith("actions."):
            _, action, field = tail.split(".", 2)
            if field == "selection":
                selections[action] = value
            else:
                recipes.setdefault(action, {})[field] = value
        elif root == "sourceControlAi" and tail.startswith("modelOverridesByOperation."):
            _, action, field = tail.split(".")
            models.setdefault(action, {})[field] = value
        elif dot:
            current = previous.get(root) or {}
            if root == "telemetry" and not current:
                current = {"installId": "", "existedBeforeTelemetryRelease": True}
            document = patch.setdefault(root, deepcopy(current))
            path = tail.split(".")
            for part in path[:-1]:
                document = document.setdefault(part, {})
            if key == WORKTREE and not value:
                document.pop(path[-1], None)
                if not document:
                    patch[root].pop("local", None)
            else:
                document[path[-1]] = value
        elif key == "localWindowsRuntimeDefault":
            patch[key] = {"kind": "windows-host"} if value == "windows-host" else {"kind": "wsl", "distro": value[4:]}
        else:
            patch[key] = value
    if recipes or models or selections:
        ai = patch.setdefault("sourceControlAi", deepcopy(previous.get("sourceControlAi") or {}))
        actions = ai.setdefault("actions", {})
        for action, edits in recipes.items():
            edit_recipe(actions.setdefault(action, {}), edits, changes.get("defaultTuiAgent", previous.get("defaultTuiAgent")))
        for action, value in selections.items():
            data = {**previous, **patch}
            picker = text_picker(data, action, snapshot.get("recipeAgents", {}))
            agent, model, effort, effective = checked_text_selection(picker, value)
            edit_recipe(actions.setdefault(action, {}), {"agentId": value[0]}, data.get("defaultTuiAgent"))
            if agent != "custom":
                set_text_model(ai, action, agent, model, snapshot.get("modelHosts", []))
                if effective:
                    set_text_effort(ai, action, effective, effort)
        for action, edits in models.items():
            agent = text_model_agent({**previous, "sourceControlAi": ai}, action)
            if agent not in snapshot.get("models", {}):
                raise invalid("Choose a supported text-generation agent before setting its model.")
            if "model" in edits:
                set_text_model(ai, action, agent, edits["model"], snapshot.get("modelHosts", []))
            if "effort" in edits:
                set_text_effort(ai, action, text_model_choice(ai, action, agent), edits["effort"])
    return {k: v for k, v in patch.items() if previous.get(k) != v}
