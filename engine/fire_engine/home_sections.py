"""Presentation declarations for the picked home's rail, on the existing live switch."""

import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path

_SECTION_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
_VIEW_ID = re.compile(r"[a-z0-9][a-z0-9.-]{0,63}")

# Orca 1.4.255's SidebarNav, workspace sidebar header and right activity bar.
# Fire's workspace tree supplies the default view. The rest are named mount points. Fire shows every page it has a screen
# for; Orca ships with three of them off (ORCA_OFF).
ORCA_SECTIONS = [
    {"id": "workspaces", "label": "Workspaces", "icon": "folders", "view": "workspace-tree"},
    {"id": "search", "placement": "top", "label": "Search", "icon": "search", "view": "search"},
    {"id": "tasks", "label": "Tasks", "icon": "list", "view": "tasks", "setting": {"key": "showTasksButton", "default": True}},
    {"id": "artifacts", "label": "Artifacts", "icon": "files", "view": "artifacts", "setting": {"key": "showArtifactsButton", "default": True}},
    {"id": "skills", "label": "Skills", "icon": "book", "view": "skills", "setting": {"key": "showSkillsButton", "default": True}},
    {"id": "automations", "label": "Automations", "icon": "calendar", "view": "automations", "setting": {"key": "showAutomationsButton", "default": True}},
    {"id": "agent-dashboard", "label": "Agent dashboard", "icon": "dashboard", "view": "agent-dashboard", "setting": {"key": "experimentalAgentDashboardPopout", "default": True}},
    {"id": "activity", "placement": "project-header", "label": "Activity", "icon": "activity", "view": "activity"},
    {"id": "workspace-board", "placement": "project-footer", "label": "Workspace board", "icon": "board", "view": "workspace-board"},
    {"id": "explorer", "placement": "right", "label": "Explorer", "icon": "files", "view": "explorer"},
    {"id": "workspace-search", "placement": "right", "label": "Search files", "icon": "search", "view": "workspace-search"},
    {"id": "agents", "placement": "right", "label": "Agents", "icon": "agents", "view": "agents"},
    {"id": "attached-worktrees", "placement": "right", "label": "Attached worktrees", "icon": "workflow", "view": "attached-worktrees", "scope": "folder"},
    {"id": "pr-checks", "placement": "right", "label": "PR checks", "icon": "checklist", "view": "pr-checks", "scope": "folder"},
    {"id": "source-control", "placement": "right", "label": "Source control", "icon": "branch", "view": "source-control", "scope": "source-control"},
    {"id": "checks", "placement": "right", "label": "Checks", "icon": "checklist", "view": "checks", "scope": "git"},
    {"id": "ports", "placement": "right", "label": "Ports", "icon": "plug", "view": "ports", "scope": "ssh"},
]


# Orca saves its defaults with its settings, so an "off" for these says nothing about what the user chose.
ORCA_OFF = {"showArtifactsButton": "artifacts", "showSkillsButton": "skills", "experimentalAgentDashboardPopout": "agent-dashboard"}
_RAIL_SETTINGS = {row["setting"]["key"] for row in ORCA_SECTIONS if "setting" in row}
_SCOPES = ("folder", "source-control", "git", "ssh")
#: Where a page belongs, for every app alike: the whole app on the left strip (the default),
#: its search on top of it, above or below the project list, the open chat or its folder on the right strip, what is set once in Settings.
PLACEMENTS = ("top", "left", "project-header", "project-footer", "right", "settings")


def read_sections(value: object) -> list[dict]:
    """Read data only, keeping declared order and the first occurrence of each id."""
    if not isinstance(value, list):
        return []
    sections = []
    seen = set()
    for row in value:
        if not isinstance(row, dict):
            continue
        section_id, label, icon, view = (row.get(key) for key in ("id", "label", "icon", "view"))
        if not all(isinstance(item, str) for item in (section_id, label, icon, view)):
            continue
        if (section_id in seen or not _SECTION_ID.fullmatch(section_id) or not label.strip() or len(label) > 80
                or not _SECTION_ID.fullmatch(icon) or not _VIEW_ID.fullmatch(view)):
            continue
        section = {"id": section_id, "label": label.strip(), "icon": icon, "view": view}
        if view == "workspace-tree" and row.get("filter") is True:
            section["filter"] = True
        header_icon = row.get("headerIcon")
        if isinstance(header_icon, str) and _SECTION_ID.fullmatch(header_icon):
            section["headerIcon"] = header_icon
        scope, setting, placement = row.get("scope"), row.get("setting"), row.get("placement")
        if placement in PLACEMENTS:
            section["placement"] = placement
        if scope in _SCOPES:
            section["scope"] = scope
        if (isinstance(setting, dict) and isinstance(setting.get("key"), str)
                and _VIEW_ID.fullmatch(setting["key"].lower()) and type(setting.get("default")) is bool):
            section["setting"] = {"key": setting["key"], "default": setting["default"]}
        unavailable = row.get("unavailable")
        if isinstance(unavailable, str) and 0 < len(unavailable.strip()) <= 300:
            section["unavailable"] = unavailable.strip()
        sections.append(section)
        seen.add(section_id)
    return sections


def live_sections(value: object) -> dict[str, list[dict]]:
    from fire_engine import preview_mode
    from fire_engine.orca_live import hub

    # A read-only preview has no live connection (it never runs Orca's binary) and fills the sections by polling.
    sections = read_sections(value) if hub() is not None or preview_mode.on() else []
    return {"sections": sections} if sections else {}


def orca_profile_documents(runtime_file: Path | None, *domains: str, strict: bool = False) -> dict:
    """Read documents from the configured runtime's active local profile."""
    from fire_engine import preview_mode

    if not isinstance(runtime_file, Path):
        return {}
    folder = runtime_file.parent
    try:
        index = json.loads((folder / "orca-profile-index.json").read_text())
        profile = index.get("activeProfileId") if isinstance(index, dict) else None
        if isinstance(profile, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", profile):
            db = folder / "profiles" / profile / "profile-state.db"
            if db.is_file():
                # A read-only preview opens it immutable as well: no lock, no -shm, nothing written (values can lag
                # Orca's last unflushed changes).
                query = "?mode=ro&immutable=1" if preview_mode.on() else "?mode=ro"
                with closing(sqlite3.connect(db.absolute().as_uri() + query, uri=True, timeout=0.2)) as conn:
                    placeholders = ",".join("?" for _ in domains)
                    rows = conn.execute(f"SELECT domain, payload FROM profile_state_documents WHERE domain IN ({placeholders})", domains)
                    return {domain: json.loads(payload) for domain, payload in rows}
    except (OSError, ValueError, sqlite3.Error) as exc:
        if strict:
            raise ProfileUnreadable(f"{type(exc).__name__}: {exc}") from exc
    return {}


class ProfileUnreadable(Exception):
    """The read-only preview couldn't read Orca's profile; the reason is shown, the page still loads."""


def _environment_document(path: Path) -> dict:
    try:
        value = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) and value.get("version") == 1 else {}


def _current_deployment(row: dict, entry: object) -> dict | None:
    if isinstance(entry, dict) and isinstance(entry.get("orcadDeployment"), dict):
        created = row.get("createdAt")
        preferred = row.get("preferredEndpointId")
        expected = {"createdAt": created, "pairingRevision": row.get("pairingRevision", created), "preferredEndpointId": preferred}
        if type(created) in (float, int) and isinstance(preferred, str) and preferred and (
            entry.get("binding") == expected or entry.get("pendingBinding") == expected
        ):
            return entry["orcadDeployment"]
    deployment = row.get("orcadDeployment")
    return deployment if isinstance(deployment, dict) else None


def orca_paired_environments(runtime_file: Path | None) -> list[dict]:
    """Orca's guarded local pairing catalogue. Only machine labels and identities leave this reader."""
    if not isinstance(runtime_file, Path):
        return []
    rows = _environment_document(runtime_file.with_name("orca-environments.json")).get("environments")
    if not isinstance(rows, list):
        return []
    links = _environment_document(runtime_file.with_name("orca-environment-sidecar.json")).get("entries")
    entries = links if isinstance(links, dict) else {}
    environments = []
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str):
            continue
        name, deployment = row.get("name"), _current_deployment(row, entries.get(row["id"]))
        ssh = deployment.get("sshTargetId") if deployment is not None and deployment.get("kind") != "wsl" else None
        environments.append({"id": row["id"], "name": name.strip()[:120] if isinstance(name, str) and name.strip() else row["id"],
                             "managed": deployment is not None, "sshTargetId": ssh if isinstance(ssh, str) else None})
    return environments


def orca_rail_profile(runtime_file: Path | None) -> tuple[dict[str, bool], set[str]]:
    """Desktop sidebar settings and managed endpoints belong to the active, local Orca profile."""
    values = orca_profile_documents(runtime_file, "settings").get("settings")
    settings = {key: values[key] for key in _RAIL_SETTINGS if type(values.get(key)) is bool
                and (values[key] or key not in ORCA_OFF)} if isinstance(values, dict) else {}
    return settings, {row["id"] for row in orca_paired_environments(runtime_file) if row["managed"]}


def ssh_port_scope(workspace: dict, repo: dict, managed: set[str]) -> bool:
    """Orca enables Ports for direct or scoped SSH and for managed Orca server endpoints."""
    host = workspace.get("hostId") or workspace.get("executionHostId") or repo.get("executionHostId")
    if not host:
        return bool(repo.get("connectionId"))
    if not isinstance(host, str):
        return False
    if host.startswith("nested:"):
        environment, separator, target = host[7:].partition("/")
        return bool(environment and separator and target and "/" not in target)
    if host.startswith("ssh:") and host[4:]:
        return True
    environment = workspace.get("runtimeOwnerEnvironmentId") or repo.get("runtimeOwnerEnvironmentId")
    if host.startswith("runtime:"):
        environment = host[8:]
        if repo.get("executionHostId") == host and repo.get("connectionId"):
            return True
    return isinstance(environment, str) and environment in managed
