"""Hermes' native capability operations and their owner-facing review data."""
from hashlib import file_digest, sha256
import json
from pathlib import Path
import re
import stat
from unittest.mock import patch
from urllib.parse import quote, urlsplit

from fastapi import HTTPException

from world import catalog_label, manageable_plugin


class CapabilityError(HTTPException):
    """A bridge-authored message safe for Fire to present."""


OPERATIONS = {"reviewInstall", "install", "reviewPlugin", "setPluginEnabled", "uninstallPlugin", "uninstallSkill"}


def review(title, summary, fields, *, warnings=(), files=(), blocked=False, source_url=None):
    parts = urlsplit(source_url or "")
    link = source_url if parts.scheme == "https" and parts.hostname and not parts.username and not parts.password else None
    return {"title": title, "summary": summary,
            "fields": [{"label": label, "value": str(value)} for label, value in fields if value],
            "warnings": list(warnings), "files": list(files), "blocked": blocked,
            **({"sourceUrl": link} if link else {})}


def bundle_revision(bundle):
    identity = [bundle.name, bundle.identifier, bundle.source, bundle.trust_level,
                *(bundle.metadata.get(key) for key in ("upstream_repo", "source_url", "url", "author"))]
    digest = sha256(json.dumps(identity).encode())
    for name, value in sorted(bundle.files.items()):
        data = value if isinstance(value, bytes) else value.encode()
        digest.update(json.dumps(name).encode())
        digest.update(sha256(data).digest())
    return digest.hexdigest()


def skill_review(offer):
    from hermes_cli import skills_hub as hub
    from tools.skills_guard import should_allow_install
    from tools.skills_hub_install import discard_quarantine, quarantine_bundle
    from tools.skills_hub_models import source_url_for_bundle

    identifier = offer["identifier"]
    sources = hub._pinned_sources(hub._console, hub._sources(), skill_source(offer), identifier)
    if not sources:
        raise CapabilityError(404, "Hermes could not find the skill source.")
    identifier, meta, bundle, source = hub._resolve_identifier(identifier, sources, hub._console)
    if not bundle or not hub._resolve_url_bundle_name(hub._console, bundle, meta, identifier, "", True):
        raise CapabilityError(404, "Hermes could not read this skill.")
    upstream = hub._upstream_repo(bundle)
    official = hub._is_official_adapter(source)
    folder = quarantine_bundle(bundle)
    try:
        scan = hub._scan_quarantined(hub._console, folder, bundle, meta, identifier, source)
        allowed, reason = should_allow_install(scan, force=False)
        advisory = skill_advisory(folder)
    finally:
        discard_quarantine(folder)
    findings = [
        f"{catalog_label(f.severity)} · {f.description} ({f.file}{f':{f.line}' if f.line else ''})"
        for f in scan.findings
    ]
    findings.extend(advisory)
    website = f"https://github.com/{upstream}" if upstream else source_url_for_bundle(bundle)
    if not website.startswith("https://"):
        website = offer.get("website") or ""
    publisher = (getattr(meta, "extra", {}) or {}).get("author") or bundle.metadata.get("author") or offer.get("author")
    if official and not upstream:
        publisher = "Nous Research"
    elif not publisher and upstream:
        publisher = upstream.split("/", 1)[0]
    title = catalog_label(offer["name"])
    summary = ("This optional skill ships with Hermes. Installing copies it into the selected profile for the agent to use."
               if official and not upstream else
               "Third-party skills can influence agent behavior and contain shell commands and scripts. Review the files before use.")
    details = review(title, summary, [
        ("Trust", "Official" if official and not upstream else "Third-party skill"),
        ("Source", website or identifier), ("Publisher", publisher or "Unknown"),
        ("Permissions", "Uses the selected profile’s existing tools and approval rules"),
        ("Security scan", catalog_label(scan.verdict)), ("Scan decision", reason),
    ], warnings=findings, files=skill_files(bundle.files), blocked=allowed is not True, source_url=website)
    return details, {"identifier": identifier, "revision": bundle_revision(bundle)}


def skill_advisory(folder):
    from tools.skillevaluator_scan import run_tier1_scan, tier1_advisory_enabled

    if not tier1_advisory_enabled():
        return []
    try:
        result = run_tier1_scan(folder)
    except Exception:
        # As in the native dashboard, a missing or unavailable advisory scanner
        # leaves the primary Hermes Skills Guard decision in place.
        return []
    if not result.available:
        return []
    return [f"SkillEvaluator · {finding.severity} · {finding.message} ({finding.file})"
            for finding in result.findings]


def skill_files(files):
    """Show the file list and text as data. Large files can be reviewed at the source."""
    remaining = 160_000
    for path, value in sorted(files.items(), key=lambda item: (item[0] != "SKILL.md", item[0])):
        if isinstance(value, bytes):
            try:
                value = value.decode("utf-8")
            except UnicodeDecodeError:
                value = "Binary file"
        limit = min(remaining, 32_000)
        excerpt = value[:limit]
        remaining -= len(excerpt)
        yield {"name": path, "text": excerpt, "truncated": len(excerpt) != len(value)}


def skill_source(offer):
    if offer["origin"] == "optional" and offer["identifier"].startswith("official/"):
        return "official"
    # The published install identifier supplies the routing prefix in Hermes' own source router.
    return None


def install_skill(offer, reviewed, installed_names):
    from hermes_cli import skills_hub as hub

    def confirmed(_console, bundle, category, _official):
        from hermes_constants import get_hermes_home
        from tools.skills_hub_models import _normalize_bundle_path

        if bundle_revision(bundle) != reviewed["revision"]:
            raise CapabilityError(409, "The skill source changed. Review it again.")
        if bundle.name in installed_names:
            raise CapabilityError(409, "A skill with this name already exists in this profile.")
        root = get_hermes_home() / "skills"
        parent = root / _normalize_bundle_path(category, field_name="category", allow_nested=True) if category else root
        target = parent / bundle.name
        if target.exists() or target.resolve() != target:
            raise CapabilityError(409, "The skill location is already in use.")
        return True

    # This short-lived bridge process hands the approved bundle identity to the
    # native install prompt. Hermes still quarantines and scans the resolved bytes.
    with patch.object(hub, "_confirm_install", confirmed):
        installed = hub.do_install(reviewed["identifier"], source_id=skill_source(offer), skip_confirm=False)
    if installed is not True:
        raise CapabilityError(409, "Hermes refused the skill installation.")


def plugin_entry(name):
    from hermes_cli import plugins_cmd_catalog as catalog

    entry = catalog.get_live_catalog_entry(name)
    if not entry:
        raise CapabilityError(404, "This plugin is no longer in the Hermes catalogue.")
    return entry


def plugin_fields(surface):
    labels = {"capabilities": "Host capabilities", "tools": "Tools", "hooks": "Hooks",
              "python_dependencies": "Python packages", "requires_auth": "Sign-in", "oauth": "OAuth sign-in",
              "desktop": "Desktop entry point", "environment": "Environment variables",
              "middleware": "Middleware", "mcp": "MCP servers"}
    return [(labels[key], ", ".join(sorted(values))) for key, values in surface.items() if values]


def plugin_surface(tree, entry=None):
    from hermes_cli import plugins_cmd as plugins
    from hermes_cli.plugins_cmd_catalog import plugin_surface as native_surface

    manifest = plugins._read_manifest(tree)
    surface = native_surface(manifest, tree)
    if entry:
        for dest, source in (("tools", "provides_tools"), ("hooks", "provides_hooks"),
                             ("environment", "requires_env"), ("middleware", "provides_middleware")):
            surface.setdefault(dest, set()).update(getattr(entry.capabilities, source))
    return surface


def plugin_install_review(name):
    from hermes_cli import plugins_cmd_inspect as inspection
    from hermes_cli import plugins_cmd as plugins

    entry = plugin_entry(name)
    native_detect = inspection.detect_components
    surface = {}

    def detect(root, fallback):
        surface.update(plugin_surface(root, entry))
        return native_detect(root, fallback)

    # Inspect the same staged tree Hermes uses to identify the two halves.
    with patch.object(inspection, "detect_components", detect):
        probe = inspection.inspect_plugin_source("", catalog_name=name)
    sha = probe.get("sha", "")
    if not probe.get("ok") or not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise CapabilityError(409, "Hermes could not inspect the pinned plugin source.")
    git, subdir = plugins._resolve_git_url(entry.install_identifier)
    github = urlsplit(git).hostname == "github.com"
    code = f"{git.removesuffix('.git')}/tree/{sha}" if github else git
    if github and subdir:
        code += "/" + quote(subdir, safe="/")
    agent = probe.get("agent_name") if probe["agent"] else None
    desktop = probe.get("desktop_name") if probe["desktop"] else None
    if probe["agent"] and not agent or probe["desktop"] and not desktop:
        raise CapabilityError(409, "Hermes could not identify the plugin components.")
    trust = catalog_label(entry.tier)
    summary = ("Agent plugin code can register tools and hooks, access files and make network requests as Hermes."
               if agent else "This code runs inside Hermes Desktop when the renderer loads the plugin.")
    if desktop:
        summary += " The Desktop component is installed for the whole app."
    details = review(entry.title or catalog_label(name), summary, [
        ("Trust", trust), ("Source", entry.install_identifier), ("Publisher", entry.maintainer or "Unknown"),
        ("Reviewed commit", sha), ("Agent plugin", agent), ("Hermes Desktop plugin", desktop),
        ("Description", entry.description),
        ("Host capabilities", "None declared" if not surface.get("capabilities") else None),
        *plugin_fields(surface),
    ], warnings=[*(probe.get("warnings") or []), *entry.known_issues], source_url=code)
    return details, {"sha": sha, "source": entry.install_identifier, "pin": entry.sha, "tier": entry.tier,
                     "agent": agent, "desktop": desktop}


def install_plugin(name, reviewed):
    from hermes_cli import plugins_cmd as plugins
    from hermes_cli.desktop_plugin_install import install_desktop_plugin

    entry = plugin_entry(name)
    if (entry.install_identifier, entry.sha, entry.tier) != (reviewed["source"], reviewed["pin"], reviewed["tier"]):
        raise CapabilityError(409, "The plugin source changed. Review it again.")
    if reviewed["agent"]:
        # Installation and enablement are distinct owner actions in Fire.
        result = plugins.dashboard_install_plugin("", force=False, enable=False, catalog_name=name,
                                                  inspected_sha=reviewed["sha"])
        if not result.get("ok"):
            if result.get("scan_blocked"):
                raise CapabilityError(409, "Hermes blocked the plugin in its security scan.")
            raise CapabilityError(409, "Hermes refused the plugin installation.")
        row = installed_plugin(result["plugin_name"])
        if row.get("installed_sha") != reviewed["sha"]:
            raise CapabilityError(409, "Hermes did not confirm the reviewed plugin was installed.")
    if reviewed["desktop"]:
        result = install_desktop_plugin("", ref=reviewed["sha"], catalog_name=name)
        if not result.get("ok") or not Path(result.get("path", "")).joinpath("plugin.js").is_file():
            raise CapabilityError(409, ("The agent plugin is installed. " if reviewed["agent"] else "")
                                + "Hermes did not confirm installation of the Desktop plugin.")


def installed_plugin(key):
    from hermes_cli import plugins_cmd as plugins
    from hermes_cli.plugins_cmd_catalog import catalog_install_record

    for name, version, _, source, directory, native in plugins._discover_all_plugins():
        if native != key:
            continue
        status = plugins._plugin_status(name, plugins._get_enabled_set(), plugins._get_disabled_set(),
                                        key=native, source=source, dir_path=directory,
                                        active=plugins._category_active_names())
        origin = catalog_install_record(directory) or {}
        return {"name": name, "key": native, "version": version, "status": status, "source": source,
                "install_dir": str(directory) if directory else "", "installed_sha": origin.get("sha")}
    return {}


def desktop_listings():
    """Read installer-owned Desktop catalogue records without loading JavaScript."""
    from hermes_constants import get_default_hermes_root
    from hermes_cli.desktop_plugin_halves import INSTALL_ORIGIN
    from hermes_cli.web_routers.desktop_plugins import _list, _read

    root = get_default_hermes_root().resolve() / "desktop-plugins"
    if not root.is_dir() or root.is_symlink():
        return []
    rows = []
    for child in _list(str(root))["entries"]:
        folder = Path(child["path"])
        if not child["isDirectory"] or folder.is_symlink() or not (folder / "plugin.js").is_file():
            continue
        try:
            origin = json.loads(_read(str(folder / INSTALL_ORIGIN))["text"])
            catalog_name = origin["catalogName"]
        except (HTTPException, ValueError, KeyError, TypeError):
            continue
        if not isinstance(catalog_name, str):
            continue
        rows.append({"name": catalog_label(catalog_name), "key": "desktop/" + child["name"],
                     "catalog_name": catalog_name, "source": "desktop", "status": "installed",
                     "description": "Runs in the Hermes Desktop app."})
    return rows


def plugin_revision(row):
    """Bind enablement to the installed source, status and files that were reviewed."""
    tree = Path(row["install_dir"])
    if tree.is_symlink() or not tree.is_dir():
        raise CapabilityError(409, "Hermes cannot review linked plugin files here.")
    digest = sha256(json.dumps([row["key"], row["status"], str(tree)]).encode())
    for file in sorted(tree.rglob("*")):
        relative = file.relative_to(tree)
        if set(relative.parts) & {".git", "__pycache__"}:
            continue
        if file.is_symlink():
            raise CapabilityError(409, "Hermes cannot review linked plugin files here.")
        if stat.S_ISREG(file.lstat().st_mode):
            digest.update(json.dumps(relative.as_posix()).encode())
            with file.open("rb") as stream:
                digest.update(file_digest(stream, "sha256").digest())
    return digest.hexdigest()


def plugin_change_review(key, enabled):
    from hermes_cli.plugins_cmd_catalog import catalog_install_record

    row = installed_plugin(key)
    if not row or not manageable_plugin(row) or not row.get("install_dir"):
        raise CapabilityError(404, "This plugin has no switch in Hermes.")
    tree = Path(row["install_dir"])
    summary = ("Hermes can load the plugin’s code, tools and hooks in this profile. "
               "The code runs with Hermes’s access to files and the network." if enabled else
               "Hermes turns the plugin off in this profile. A running messaging gateway can keep its handlers until restart.")
    origin = catalog_install_record(tree) or {}
    details = review(catalog_label(row["name"]), summary, [
        ("Source", origin.get("repo") or catalog_label(row["source"])),
        ("Version", row.get("version")),
    ])
    if enabled:
        details["fields"].extend({"label": label, "value": value} for label, value in plugin_fields(plugin_surface(tree)))
    return details, {"revision": plugin_revision(row), "enabled": enabled}


def change_plugin(key, reviewed):
    from hermes_cli import plugins_cmd as plugins

    row = installed_plugin(key)
    if not row or not manageable_plugin(row) or plugin_revision(row) != reviewed["revision"]:
        raise CapabilityError(409, "The installed plugin changed. Review it again.")
    enabled = reviewed["enabled"]
    result = plugins.dashboard_set_agent_plugin_enabled(key, enabled=enabled)
    row = installed_plugin(key)
    if not result.get("ok") or not row or (row["status"] == "enabled") != enabled:
        raise CapabilityError(409, "Hermes did not confirm the plugin status.")
    return {"enabled": enabled, "restartRequired": bool(result.get("restart_required"))}


def uninstall_plugin(key):
    from hermes_cli import plugins_cmd as plugins

    if key.startswith("desktop/"):
        from hermes_cli.desktop_plugin_install import remove_desktop_plugin

        if not any(row["key"] == key for row in desktop_listings()):
            raise CapabilityError(404, "This Desktop plugin cannot be uninstalled here.")
        result = remove_desktop_plugin(key.removeprefix("desktop/"))
        if not result.get("ok") or any(row["key"] == key for row in desktop_listings()):
            raise CapabilityError(409, "Hermes did not confirm removal of the Desktop plugin.")
        return {"installed": False}
    row = installed_plugin(key)
    if not row or row["source"] not in {"user", "git"} or not manageable_plugin(row):
        raise CapabilityError(404, "This plugin cannot be uninstalled here.")
    # Pass the exact native install folder key. A manifest name can collide.
    target = Path(row["install_dir"])
    root = plugins._plugins_dir()
    if target.resolve() != target or not target.is_relative_to(root):
        raise CapabilityError(409, "This plugin is installed outside the profile’s plugin directory.")
    result = plugins.dashboard_remove_user_plugin(str(target.relative_to(root)))
    if not result.get("ok") or installed_plugin(key):
        raise CapabilityError(409, "Hermes did not confirm removal of the plugin.")
    return {"installed": False}


async def invoke(operation, profile, native, arguments):
    from hermes_cli.web_routers._common import config_scoped_to_thread
    from hermes_cli.web_routers.skills import get_skills
    from hermes_cli.web_server_profiles import _installed_hub_identifiers

    if operation == "reviewInstall":
        offer = arguments["offer"]
        runner = (lambda: skill_review(offer)) if offer["category"] == "skills" else (
            lambda: plugin_install_review(native))
        details, reviewed = await config_scoped_to_thread(profile, runner)
        return {"review": details, "reviewed": reviewed}
    if operation == "install":
        offer, reviewed = arguments["offer"], arguments["reviewed"]
        if offer["category"] == "plugins":
            await config_scoped_to_thread(profile, lambda: install_plugin(native, reviewed))
        else:
            names = {row["name"] for row in await get_skills(profile)}
            await config_scoped_to_thread(profile, lambda: install_skill(offer, reviewed, names))
            if reviewed["identifier"] not in _installed_hub_identifiers(profile):
                raise CapabilityError(409, "Hermes did not confirm installation of the skill.")
        return {"installed": True}
    if operation == "reviewPlugin":
        details, reviewed = await config_scoped_to_thread(profile, lambda: plugin_change_review(native, arguments["enabled"]))
        return {"review": details, "reviewed": reviewed}
    if operation == "setPluginEnabled":
        return await config_scoped_to_thread(profile, lambda: change_plugin(native, arguments["reviewed"]))
    if operation == "uninstallPlugin":
        return await config_scoped_to_thread(profile, lambda: uninstall_plugin(native))
    if operation == "uninstallSkill":
        from hermes_cli.skills_hub import do_uninstall

        sources = _installed_hub_identifiers(profile)
        if not any(row["name"] == native for row in sources.values()):
            raise CapabilityError(404, "Only skills installed from the hub can be uninstalled here.")
        removed = await config_scoped_to_thread(profile, lambda: do_uninstall(native, skip_confirm=True))
        if removed is not True or any(row["name"] == native for row in _installed_hub_identifiers(profile).values()):
            raise CapabilityError(409, "Hermes did not confirm removal of the skill.")
        return {"installed": False}
    raise ValueError("Unknown capability operation.")
