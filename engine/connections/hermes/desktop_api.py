"""Use the installed Hermes Desktop dashboard handlers without binding a server."""
import asyncio
import contextlib
import json
from pathlib import Path
import sys

from fastapi import HTTPException

from capability_api import CapabilityError, OPERATIONS as CAPABILITY_OPERATIONS, desktop_listings, invoke as capability


def skill_metadata():
    from tools.skills_tool import _parse_frontmatter, _read_skill_text, _skill_catalog

    metadata = {}
    for entry in _skill_catalog(skip_disabled=True):
        if not entry["load_name"]:
            continue
        try:
            frontmatter, _ = _parse_frontmatter(_read_skill_text(entry["path"])[:4000])
        except (OSError, UnicodeDecodeError):
            continue
        fields = {}
        if isinstance(title := frontmatter.get("title") or entry.get("name"), str):
            fields["title"] = title.strip()[:160]
        if isinstance(version := frontmatter.get("version"), (str, int, float)) and not isinstance(version, bool):
            fields["version"] = str(version).strip()[:80]
        metadata[entry["load_name"]] = fields
    return metadata


async def skills_with_metadata(profile):
    from hermes_cli.web_routers._common import config_scoped_to_thread
    from hermes_cli.web_routers.skills import get_skills

    skills = await get_skills(profile)
    metadata = await config_scoped_to_thread(profile, skill_metadata)
    return [{**skill, **metadata.get(skill["name"], {})} for skill in skills]


async def invoke(operation, profile, native, arguments):
    if operation == "search":
        from hermes_cli.web_routers.sessions import search_sessions
        return await search_sessions(q=arguments["query"], profile=profile, limit=100, exclude_sources="subagent")
    if operation == "usage":
        from hermes_cli.web_routers.analytics import get_usage_analytics
        return await get_usage_analytics(days=365, profile=profile)
    if operation == "projects":
        from hermes_cli.web_routers.profiles import _hermes_home_scope, _read_profile_db, _scoped_profile_targets
        from tui_gateway import server

        projects, errors = [], []
        for name, home in _scoped_profile_targets("Projects", profile):
            def read(db):
                with _hermes_home_scope(home):
                    tree, _ = server._build_project_tree(
                        db, preview_limit=3, hydrate=True, session_limit=500, include_discovered=False)
                    projects.extend(tree["projects"])
            _read_profile_db(name, home, errors, read)
        if errors:
            raise HTTPException(503)
        return {"projects": projects}
    if operation == "profiles":
        from hermes_cli.web_routers.profiles import list_profiles_endpoint
        return await list_profiles_endpoint()
    if operation == "soul":
        from hermes_cli.web_routers.profiles import get_profile_soul
        return {"soul": (await get_profile_soul(profile))["content"]}
    if operation == "capabilities":
        from hermes_cli.web_routers._common import config_scoped_to_thread
        from hermes_cli.web_routers.mcp import list_mcp_servers
        from hermes_cli.web_routers.tools import get_toolsets
        from tui_gateway import server

        return {
            "skills": await skills_with_metadata(profile),
            "plugins": (await config_scoped_to_thread(profile, server._plugin_rows)) + await asyncio.to_thread(desktop_listings),
            "connectors": (await list_mcp_servers(profile))["servers"],
            "tools": await get_toolsets(profile),
        }
    if operation == "catalogueState":
        from hermes_cli.web_routers._common import config_scoped_to_thread
        from hermes_cli.web_routers.skills import list_official_skills
        from agent.skill_utils import ESSENTIAL_SKILLS
        from hermes_cli.web_server_profiles import _installed_hub_identifiers
        from tui_gateway import server

        if arguments["tab"] == "plugins":
            return {"plugins": (await config_scoped_to_thread(profile, server._plugin_rows)) + await asyncio.to_thread(desktop_listings)}
        skills, official = await asyncio.gather(skills_with_metadata(profile), list_official_skills(profile))
        return {"skills": skills, "official": [row["identifier"] for row in official["skills"]],
                "essential": sorted(ESSENTIAL_SKILLS), "hub": await asyncio.to_thread(_installed_hub_identifiers, profile)}
    if operation in CAPABILITY_OPERATIONS:
        return await capability(operation, profile, native, arguments)
    if operation == "setSkillEnabled":
        from hermes_cli.web_models import SkillToggle
        from hermes_cli.web_routers.skills import get_skills, toggle_skill

        if not any(skill["name"] == native for skill in await get_skills(profile)):
            raise HTTPException(404, "The skill is no longer installed.")
        enabled = arguments["enabled"]
        await toggle_skill(SkillToggle(name=native, enabled=enabled, profile=profile))
        if not any(skill["name"] == native and skill["enabled"] is enabled for skill in await get_skills(profile)):
            raise HTTPException(409, "Hermes did not confirm the skill status.")
        return {"enabled": enabled}
    if operation == "messaging":
        from hermes_cli.web_routers.messaging import get_messaging_platforms
        return await get_messaging_platforms(profile)
    if operation == "models":
        from hermes_cli.web_routers.models import get_model_options

        answer = await get_model_options(profile)
        return {"models": [{"value": model_id(provider["slug"], model), "provider": provider["slug"], "model": model,
                            # As Hermes's own model page sends it: a custom endpoint's address goes with its model.
                            **({"baseUrl": provider["api_url"]} if isinstance(provider.get("api_url"), str) else {}),
                            "name": f"{provider.get('name') or provider['slug']} · {model}"}
                           for provider in answer.get("providers") or [] for model in provider.get("models") or []
                           if isinstance(model, str)]}
    if operation in {"settings", "updateSettings"}:
        return await settings(operation, profile, arguments)
    if operation == "artifacts":
        from gateway.platforms.base import BasePlatformAdapter
        from hermes_cli.web_routers.profiles import get_profiles_sessions
        from hermes_cli.web_routers.sessions import get_session_messages
        from world import artifact_candidates, call

        roster = call(get_profiles_sessions, limit=30, offset=0, profile=profile)
        records, incomplete = [], bool(roster.get("errors"))
        for session in roster["sessions"][:30]:
            for offset in range(0, 1000, 100):
                try:
                    page = await get_session_messages(session["id"], profile=profile, limit=100, offset=offset,
                                                      order="oldest", include_compacted=True, inline_images=False)
                except HTTPException:
                    incomplete = True
                    break
                for message in page["messages"]:
                    if message.get("role") not in ("assistant", "tool") or message.get("display_kind") == "hidden":
                        continue
                    value = message.get("display_content") or message.get("content")
                    if not isinstance(value, str) or len(value) > 1_000_000:
                        continue
                    media, remainder = BasePlatformAdapter.extract_media(value)
                    paths, _ = BasePlatformAdapter.extract_local_files(remainder)
                    values = [path for path, _ in media] + paths + artifact_candidates(remainder, message.get("role"))
                    for item in values:
                        records.append({"value": item, "session": session["id"], "title": session.get("title"),
                                        "at": message.get("timestamp") or session["started_at"]})
                if len(page["messages"]) < 100:
                    break
            else:
                incomplete = True
        return {"artifacts": records, "incomplete": incomplete}
    raise ValueError("Unknown Hermes Desktop operation.")


#: The one setting Hermes's screen calls by another name than config.yaml does.
SAVED_AS = {"model_context_length": "model.context_length"}


def model_id(provider, model):
    return f"{provider}:{model}" if provider else str(model)


async def main_model(profile):
    """The profile's model as `provider:model`, and its name alone."""
    from hermes_cli.config import load_config
    from hermes_cli.web_routers._common import config_scoped_to_thread

    saved = (await config_scoped_to_thread(profile, load_config)).get("model")
    if isinstance(saved, dict):
        name, provider = saved.get("default") or saved.get("name") or "", saved.get("provider") or ""
    else:
        name, provider = saved or "", ""
    return (model_id(provider, name) if name else ""), str(name)


async def settings(operation, profile, arguments):
    """Hermes's settings through its own dashboard functions: its schema, its saved values, and its own save, which
    keeps the rest of config.yaml and its comments."""
    from hermes_cli import __version__
    from hermes_cli.config import is_managed, read_raw_config
    from hermes_cli.web_models import ConfigUpdate
    from hermes_cli.web_routers._common import config_scoped_to_thread
    from hermes_cli.web_routers.config_env import get_config, get_defaults, get_schema, update_config
    import hermes_cli
    from hermes_settings import config_lookup, nested, schema_values, setting_value, settings_revision
    from world import category_labels

    async def saved():
        model, name = await main_model(profile)
        values = schema_values(fields, await get_config(profile))
        return {**values, **({"model": model} if model else {})}, name

    schema = await get_schema(profile)
    fields, defaults = schema["fields"], await get_defaults()
    values, name = await saved()
    if operation == "settings":
        raw = await config_scoped_to_thread(profile, read_raw_config)
        return {"values": values, "fields": fields, "categoryOrder": schema.get("category_order") or [],
                "categoryLabels": category_labels(Path(hermes_cli.__file__).resolve().parents[1]),
                "defaults": schema_values(fields, defaults), "modelName": name, "managed": bool(is_managed()),
                "stored": [key for key in fields if config_lookup(raw, SAVED_AS.get(key, key)) is not None], "version": str(__version__)}
    if settings_revision(values) != arguments["revision"]:
        raise CapabilityError(409, "Hermes settings changed. Refresh before saving.")
    changes = dict(arguments["changes"])
    model = changes.pop("model", None)
    if any(key not in fields for key in changes) or ("model" in arguments["changes"] and not isinstance(model, dict)):
        raise CapabilityError(400, "Choose a setting Hermes offers.")
    try:
        config = await get_config(profile)
        wanted = {key: setting_value(key, fields[key], value, defaults, config_lookup(config, key))
                  for key, value in changes.items()}
    except ValueError as exc:
        raise CapabilityError(400, str(exc)) from exc
    if model:
        from hermes_cli.web_models import ModelAssignment
        from hermes_cli.web_routers.models import set_model_assignment

        answer = await set_model_assignment(ModelAssignment(scope="main", provider=model["provider"], model=model["model"],
                                                            base_url=model.get("baseUrl", ""), profile=profile))
        if answer.get("confirm_required"):
            raise CapabilityError(409, "Hermes asks before it uses this model. Choose it in Hermes.")
    if wanted:
        await update_config(ConfigUpdate(config=nested(wanted), profile=profile))
    after = await get_config(profile)
    if any(config_lookup(after, key) != value for key, value in wanted.items()) or (
            model and (await main_model(profile))[1] != model["model"]):
        raise CapabilityError(409, "Hermes did not confirm the settings.")
    return {"saved": True}


if __name__ == "__main__":
    output = sys.stdout
    with contextlib.redirect_stdout(sys.stderr):
        query = json.load(sys.stdin)
        try:
            answer = {"result": asyncio.run(invoke(**query))}
        except HTTPException as exc:
            answer = {"status": exc.status_code, "message": exc.detail} if isinstance(exc, CapabilityError) else {
                "status": exc.status_code, "message": "Hermes Desktop could not complete the request.", "said": exc.detail}
        except (ImportError, ValueError):
            answer = {"status": 503, "message": "This version of Hermes could not supply the Desktop view."}
    print(json.dumps(answer), file=output)
