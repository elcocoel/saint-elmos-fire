"""Read Hermes's per-profile inventory without starting or joining a session writer."""
from contextlib import closing, contextmanager
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
from urllib.parse import quote, unquote, urlsplit


SESSION_LIMIT = 200
PROFILE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
JOB_PREFIX = "hermes~cron/"
BLUEPRINT_PREFIX = "hermes~blueprint/"
CAPABILITY_PREFIX = "hermes~capability/"
DELIVERY_LABELS = {"local": "This desktop", "telegram": "Telegram", "discord": "Discord", "slack": "Slack", "email": "Email"}


def data_root() -> Path:
    suffix = os.environ.get("HERMES_DATA_DIR_SUFFIX", "")
    from fire_engine.desktop_platform import for_system
    windows = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / f"hermes{suffix}"
    native = for_system(mac=Path.home() / f".hermes{suffix}", windows=windows, linux=Path.home() / f".hermes{suffix}")
    root = Path(os.path.expandvars(os.environ.get("HERMES_HOME", "") or str(native))).expanduser()
    if root.resolve().is_relative_to(native.resolve()):
        return native.resolve()
    return (root.parent.parent if root.parent.name == "profiles" else root).resolve()


def profile_folder(root: Path, profile: str) -> Path:
    if not PROFILE_ID.fullmatch(profile):
        raise ValueError("Invalid Hermes profile ID.")
    folder = root if profile == "default" else root / "profiles" / profile
    if folder.resolve() != folder:
        raise ValueError("The Hermes profile directory is redirected.")
    return folder


def row(kind, ident, /, **fields):
    return {"kind": kind, "id": ident, "fields": fields}


@contextmanager
def database(path: Path):
    # mode=ro includes a live writer's WAL. immutable=1 would skip that data.
    if path.resolve() != path:
        raise ValueError("The Hermes database is redirected.")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.2)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("BEGIN")
        yield conn


def columns(conn, table):
    return {field["name"] for field in conn.execute(f"PRAGMA table_info({table})")}


def select(known, fields):
    """Older stores lack some optional columns. These names come from fixed source lists."""
    return ", ".join(name if name in known else f"NULL AS {name}" for name in fields.split())


def projects(path, profile):
    with database(path) as conn:
        cols = columns(conn, "projects")
        fields = select(cols, "primary_path slug board_slug archived created_at")
        projects_by_id = {}
        for project in conn.execute(f"SELECT id, name, {fields} FROM projects ORDER BY name, id"):
            project_id = f"{profile}:{project['id']}"
            facts = {"profile": profile, "nativeId": project["id"], "slug": project["slug"],
                     "boardSlug": project["board_slug"], "archived": bool(project["archived"])}
            values = {"name": project["name"], "path": project["primary_path"], "raw": facts}
            if project["created_at"] is not None:
                values["createdAt"] = int(project["created_at"] * 1000)
            projects_by_id[project["id"]] = row("project", project_id, **values)
        folders = []
        for folder in conn.execute("SELECT project_id, path, label FROM project_folders ORDER BY path"):
            project = projects_by_id.get(folder["project_id"])
            if project is None or not folder["path"] or not Path(folder["path"]).is_absolute():
                continue
            path = folder["path"]
            ident = f"hermes~project/{profile}/{quote(folder['project_id'], safe='')}/{quote(path, safe='')}"
            folders.append(row("workspace", ident, kind="cwd", project=project["id"],
                               name=folder["label"] or Path(path).name or path, path=path))
        return [*projects_by_id.values(), *folders]


def sessions(path, profile, hosted):
    with database(path) as conn:
        cols = columns(conn, "sessions")
        fields = select(cols, "title cwd model message_count created_source archived parent_session_id pinned")
        activity = "COALESCE(last_activity_at, started_at)" if "last_activity_at" in cols else "started_at"
        visible = "".join(f" AND NOT COALESCE({key}, 0)" for key in ("hidden", "archived") if key in cols)
        records = list(conn.execute(
            f"SELECT id, source, {fields}, {activity} AS activity FROM sessions "
            f"WHERE source != 'subagent'{visible} ORDER BY activity DESC, id LIMIT ?", (SESSION_LIMIT + 1,)))
    rows = []
    for record in records[:SESSION_LIMIT]:
        native = record["id"]
        facts = {"origin": record["created_source"] or record["source"], "profile": profile,
                 "archived": bool(record["archived"]), "parentNativeId": record["parent_session_id"]}
        fields = {"nativeId": native, "agent": "hermes", "title": record["title"] or "Untitled session",
                  "cwd": record["cwd"], "model": record["model"], "messageCount": record["message_count"],
                  "lastActiveAt": int(record["activity"] * 1000), "raw": facts,
                  "workspace": f"hermes~group/{profile}", "sessionSource": facts["origin"],
                  "sessionGroup": "pinned" if record["pinned"] else "sessions"}
        if native in hosted:
            fields["chat"] = hosted[native]
        rows.append(row("vaultRecord", f"{profile}:{native}", **fields))
    return rows, len(records) > SESSION_LIMIT


def search_rows(profile, matches, hosted):
    rows = []
    for match in matches:
        native = match["session_id"]
        snippet = (match.get("snippet") or "").replace(">>>", "").replace("<<<", "").strip()
        fields = {"nativeId": native, "agent": "hermes", "title": match.get("title") or snippet or "Untitled session",
                  "sessionSource": match.get("source") or "Session", "workspace": f"hermes~group/{profile}",
                  "model": match.get("model"), "recentPrompt": snippet or None}
        when = match.get("last_active") or match.get("session_started")
        if isinstance(when, (int, float)):
            fields["lastActiveAt"] = int(when * 1000)
        if chat := hosted.get(native) or hosted.get(match.get("lineage_root")):
            fields["chat"] = chat
        rows.append(row("vaultRecord", f"{profile}:{native}", **fields))
    return rows


def profile_rows(profiles, native_profiles):
    records = []
    for info in native_profiles:
        key = info["name"]
        if key not in profiles:
            continue
        fields = {"name": info.get("display_name") or profiles[key], "description": info.get("description") or "",
                  "path": info["path"], "model": info.get("model"), "provider": info.get("provider"),
                  "default": info.get("is_default", False), "hasEnv": info.get("has_env", False),
                  "skillCount": info.get("skill_count", 0), "workspace": f"hermes~group/{key}",
                  "gatewayRunning": info.get("gateway_running", False)}
        records.append(row("profile", f"hermes~profile/{key}", **fields))
    return records


def project_tree_rows(profile, projects, hosted):
    records = []
    children = {"project": ("repos", "repository"), "repository": ("groups", "lane"), "lane": ("sessions", "session")}

    def collect(entries, kind, parent=None, parent_path=None):
        for entry in entries:
            path = entry.get("path")
            if kind == "repository":
                lanes = entry.get("groups") or []
                if len(lanes) == 1 and lanes[0].get("path") == path and lanes[0].get("label") == entry.get("label"):
                    collect(lanes, "lane", parent, parent_path)
                    continue
            entry_kind = ("worktree" if entry.get("isGit") else "folder") if kind == "lane" else kind
            ident = quote(entry["id"], safe="")
            key = f"{parent or f'hermes~project-tree/{profile}'}/{entry_kind}/{ident}"
            title = entry.get("label") or entry.get("title") or entry.get("preview") or "Untitled session"
            fields = {"title": title, "type": entry_kind, "workspace": f"hermes~group/{profile}"}
            if parent:
                fields["parent"] = parent
            if path and path != parent_path:
                fields["path"] = path
            if kind == "session" and (chat := hosted.get(entry["id"]) or hosted.get(entry.get("_lineage_root_id"))):
                fields["chat"] = chat
            records.append(row("projectTreeNode", key, **fields))
            if kind in children:
                field, child_kind = children[kind]
                collect(entry.get(field) or [], child_kind, key, path)

    collect(projects, "project")
    return records


def session_navigation_rows(profile, saved, projects, hosted):
    prefix = f"hermes~session-nav/{profile}"
    workspace = f"hermes~group/{profile}"
    # The native sidebar keeps drafts with no messages out of recents.
    saved_by_id = {item["nativeId"]: item for record in saved if (item := record["fields"]).get("messageCount") != 0}
    records, seen_ids, seen_chats = [], set(), set()

    def add_session(parent, ident, *aliases, preview=None):
        identifiers = {key for key in (ident, *aliases) if key}
        local = next((saved_by_id[key] for key in (ident, *aliases) if key in saved_by_id), {})
        chat = local.get("chat") or next((hosted[key] for key in (ident, *aliases) if key in hosted), None)
        if identifiers & seen_ids or chat and chat in seen_chats:
            seen_ids.update(identifiers)
            return
        seen_ids.update(identifiers)
        if chat:
            seen_chats.add(chat)
        preview = preview or {}
        fields = {"type": "session", "parent": parent, "workspace": workspace,
                  "title": local.get("title") or preview.get("title") or preview.get("preview") or "Untitled session"}
        if cwd := local.get("cwd") or preview.get("cwd"):
            fields["cwd"] = cwd
        if (at := local.get("lastActiveAt")) is not None:
            fields["lastActiveAt"] = at
        elif isinstance((at := preview.get("last_active")), (int, float)):
            fields["lastActiveAt"] = int(at * 1000)
        if chat:
            fields["chat"] = chat
        records.append(row("sessionNavigationNode", f"{prefix}/session/{quote(ident, safe='')}", **fields))

    for ident, item in saved_by_id.items():
        if item["sessionGroup"] == "pinned":
            add_session("pinned", ident)
    for project in projects:
        if project.get("isNoProject") or project.get("isAuto"):
            continue
        project_id = f"{prefix}/project/{quote(project['id'], safe='')}"
        records.append(row("sessionNavigationNode", project_id, title=project["label"], type="project",
                           parent="projects", workspace=workspace))
        for repo in project.get("repos", []):
            for lane in repo.get("groups", []):
                for session in lane.get("sessions", []):
                    aliases = (session.get("_lineage_root_id"), *(session.get("_lineage_ids") or []))
                    add_session(project_id, session["id"], *aliases, preview=session)
    for ident in saved_by_id:
        add_session("sessions", ident)
    return records


def catalog_label(value):
    if "." in value:
        return value
    return re.sub(r"\b\w", lambda initial: initial[0].upper(), re.sub(r"[-_]+", " ", value))


def capability_target(target, profiles, category):
    if isinstance(target, str) and target.startswith(CAPABILITY_PREFIX):
        parts = target.removeprefix(CAPABILITY_PREFIX).split("/")
        if len(parts) == 3 and parts[0] in profiles and parts[1] == category:
            name = unquote(parts[2])
            if name and quote(name, safe="") == parts[2]:
                return parts[0], name
    raise ValueError("Choose an installed capability in a connected Hermes profile.")


def skill_target(target, profiles):
    return capability_target(target, profiles, "skills")


def manageable_plugin(entry):
    key = entry.get("key") or entry["name"]
    if entry.get("source") == "bundled":
        return key in {"disk-cleanup", "security-guidance"}
    return (entry.get("status") in {"enabled", "disabled", "not enabled"}
            and not key.startswith(("dashboard_auth/", "model-providers/", "platforms/")))


def capability_rows(profile, catalogue):
    records = []
    origins = {"bundled": "Built In", "hub": "Skill Hub", "external": "External", "agent": "Agent",
               "config": "Configuration", "plugin": "Plugin", "desktop": "Hermes Desktop"}
    # Hermes Desktop excludes platform-coupled and internal toolsets from this page.
    hidden_tools = {"discord", "discord_admin", "yuanbao", "context_engine", "moa"}
    for category, entries in catalogue.items():
        for entry in entries:
            name = entry["name"]
            if category == "tools" and name in hidden_tools:
                continue
            key = quote(entry.get("key") or name, safe="")
            fields = {"name": entry.get("label") or name, "category": category,
                      "description": entry.get("description") or "", "workspace": f"hermes~group/{profile}"}
            origin = entry.get("provenance") or entry.get("source") or entry.get("platform_label")
            if origin:
                fields["origin"] = origins.get(origin, origin)
            if isinstance(entry.get("enabled"), bool):
                fields["status"] = "Enabled" if entry["enabled"] else "Disabled"
            if entry.get("status"):
                fields["status"] = entry["status"].replace("_", " ").replace("-", " ").capitalize()
            for key_in, key_out in (("version", "version"), ("transport", "transport"),
                                    ("path", "path"), ("install_dir", "path"), ("plugin", "providedBy")):
                if value := entry.get(key_in):
                    fields[key_out] = value
            if isinstance(entry.get("tools"), list):
                fields["tools"] = [tool for tool in entry["tools"] if isinstance(tool, str)]
            if isinstance(entry.get("usage"), int):
                fields["uses"] = entry["usage"]
            if category == "skills":
                fields["name"] = catalog_label(entry.get("title") or name.rsplit("/", 1)[-1])
                fields["skillCategory"] = catalog_label(entry.get("category") or "Uncategorized")
                fields["origin"] = {"bundled": "Built In", "hub": "Hub"}.get(origin, "Local")
                if isinstance(entry.get("enabled"), bool):
                    fields["enabled"] = entry["enabled"]
                if version := fields.get("version"):
                    fields["version"] = "v" + version.removeprefix("v")
            if category in ("skills", "plugins"):
                fields["profileLabel"] = profile
            if category == "skills" and origin == "hub":
                fields["removable"] = True
            if category == "plugins" and origin == "desktop":
                fields.update(removable=True, profileLabel=f"{profile} · Hermes Desktop")
            if category == "plugins" and manageable_plugin(entry):
                fields["enabled"] = entry["status"] == "enabled"
                if origin in {"user", "git"}:
                    fields["removable"] = True
            records.append(row("capability", f"{CAPABILITY_PREFIX}{profile}/{category}/{key}", **fields))
    return records


MESSAGING_STATES = {
    "connected": ("Connected", "good"), "connecting": ("Connecting", "warn"),
    "disabled": ("Disabled", "muted"), "fatal": ("Error", "bad"),
    "gateway_stopped": ("Messaging gateway stopped", "warn"), "not_configured": ("Needs setup", "warn"),
    "pending_restart": ("Restart needed", "warn"), "retrying": ("Retrying", "warn"),
    "startup_failed": ("Startup failed", "bad"),
}


def messaging_rows(profile, facts):
    records = []
    for info in facts["platforms"]:
        state = info.get("state")
        label, tone = MESSAGING_STATES.get(state, ("Unknown", "warn"))
        if not info.get("enabled"):
            tone = "muted"
        fields = {"name": info["name"], "description": info.get("description") or "", "status": label, "tone": tone,
                  "enabled": bool(info.get("enabled")), "configured": bool(info.get("configured")),
                  "gatewayRunning": bool(info.get("gateway_running")), "workspace": f"hermes~group/{profile}",
                  "requirements": [entry["key"] for entry in info.get("env_vars", []) if entry.get("required")]}
        if url := info.get("docs_url"):
            fields["docs"] = url
        if info.get("home_channel"):
            fields["homeChannel"] = str(info["home_channel"])
        records.append(row("messagingPlatform", f"hermes~messaging/{profile}/{quote(info['id'], safe='')}", **fields))
    return records


ARTIFACT_LINK = re.compile(r"https?://[^\s<>\x22\x27)`]+")
ARTIFACT_TOOL_KEYS = {"artifact_file", "artifact_image", "artifact_path", "artifact_url", "generated_file",
                      "generated_image", "generated_path", "generated_url", "output_file", "output_path",
                      "output_url", "result_file", "result_path", "result_url", "saved_to", "screenshot_path"}
ARTIFACT_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"}


def artifact_candidates(text, role):
    if role == "assistant":
        return [match.rstrip(",.;") for match in ARTIFACT_LINK.findall(text)]
    try:
        payload = json.loads(text)
    except (ValueError, RecursionError):
        return []
    return [value for key, value in payload.items() if key in ARTIFACT_TOOL_KEYS and isinstance(value, str)] \
        if isinstance(payload, dict) else []


def artifact_rows(profile, items, hosted):
    records = {}
    for item in items:
        value = item["value"].strip()
        if not value or len(value) > 4096 or "\0" in value:
            continue
        try:
            address = urlsplit(value)
        except ValueError:
            continue
        is_link = address.scheme in {"http", "https"} and address.hostname and address.username is None
        if not is_link and not value.startswith(("/", "./", "../", "~/")) and not re.match(r"^[A-Za-z]:[/\\]", value):
            continue
        name = unquote(address.path if is_link else value).replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]
        kind = "image" if Path(name).suffix.lower() in ARTIFACT_IMAGE_EXTS else "link" if is_link else "file"
        session = item["session"]
        digest = hashlib.sha256(value.encode()).hexdigest()[:32]
        key = f"hermes~artifact/{profile}/{quote(session, safe='')}/{digest}"
        at = item["at"]
        fields = {"name": name or address.hostname or value, "kind": kind, "location": value,
                  "sessionTitle": item.get("title") or "Untitled session",
                  "at": int(at * 1000 if at < 10_000_000_000 else at)}
        if chat := hosted.get(session):
            fields["chat"] = chat
        if kind == "link":
            fields["url"] = value
        records.setdefault(key, row("artifact", key, **fields))
    return sorted(records.values(), key=lambda record: record["fields"]["at"], reverse=True)


SETTINGS_TOGGLE = "display.show_reasoning"
#: A Hermes schema type and the values Fire passes on for it; anything else (a credentials object under "model") stays.
SCHEMA_VALUE_TYPES = {"string": (str,), "number": (int, float), "boolean": (bool,), "select": (str, int, float, bool),
                      "list": (list,)}


def config_lookup(config, key):
    value = config
    for part in key.split("."):
        if not isinstance(value, dict) or part not in value:
            return None
        value = value[part]
    return value


def schema_values(fields, config):
    """The config's value for each setting in Hermes's own schema (`GET /api/config/schema`), where the value has the
    schema's type: a credentials object where the schema says string never leaves Hermes."""
    values = {}
    for key, field in fields.items():
        value = config_lookup(config, key)
        kinds = SCHEMA_VALUE_TYPES.get(field.get("type") if isinstance(field, dict) else None, ())
        if value is not None and type(value) in kinds and not (type(value) is bool and bool not in kinds):
            try:
                json.dumps(value)
            except (TypeError, ValueError):
                continue
            values[key] = value
    return values


def category_labels(root):
    """Hermes's dashboard names for its settings categories ("tts" → "Text-to-Speech"): `config.categories` in its
    English strings (web/src/i18n/en.ts under Hermes's checkout), or {} when this Hermes doesn't carry them."""
    try:
        text = (Path(root) / "web" / "src" / "i18n" / "en.ts").read_text(encoding="utf-8")
    except (OSError, ValueError):
        return {}
    config = re.search(r"^  config: \{", text, re.M)
    block = config and re.search(r"^    categories: \{\n(.*?)^    \}", text[config.end():], re.M | re.S)
    return dict(re.findall(r'^\s+([a-z_]+): "([^"\n]+)",?$', block.group(1), re.M)) if block else {}


def settings_revision(values):
    return hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()


def settings_rows(profile, name, facts):
    values = facts["values"]
    readings = {key: {"state": "set" if key == SETTINGS_TOGGLE else "read-only", "value": value}
                for key, value in values.items()}
    readings.update({key: {"state": "read-only"} for key in facts.get("fields", ()) if key not in readings})
    return [row("settingsScope", f"hermes~settings/{profile}", label=name, access="editable",
                revision=settings_revision(values), values=readings)]


def job_target(address, profiles, prefix=JOB_PREFIX):
    profile, _, native = (address if isinstance(address, str) else "").removeprefix(prefix).partition("/")
    parts = native.split(":") if prefix == BLUEPRINT_PREFIX else [native]
    if (not isinstance(address, str) or not address.startswith(prefix) or profile not in profiles
            or not all(PROFILE_ID.fullmatch(part) for part in parts)):
        raise ValueError("Choose an item in a connected Hermes profile.")
    return profile, native


def timestamp(when):
    return int(datetime.fromisoformat(when).timestamp() * 1000) if when else None


def scheduled(path, profile, name):
    if path.resolve() != path:
        raise ValueError("The Hermes schedule file is redirected.")
    with path.open(encoding="utf-8-sig") as handle:
        data = json.load(handle)
    rows = []
    for job in data["jobs"]:
        schedule = job["schedule"]
        script = job.get("script")
        delivery = job.get("deliver")
        delivery = delivery if isinstance(delivery, str) and delivery.strip() else "local"
        state = job.get("state") or ("scheduled" if job["enabled"] else "disabled")
        fields = {"name": job["name"], "enabled": bool(job["enabled"]),
                  "schedule": job.get("schedule_display") or schedule.get("expr") or schedule["kind"],
                  "lastRunAt": timestamp(job.get("last_run_at")), "nextRunAt": timestamp(job.get("next_run_at")),
                  "state": state, "stateLabel": state.replace("_", " ").capitalize(),
                  "scriptOnly": job.get("no_agent") is True, "deliveryLabel": DELIVERY_LABELS.get(delivery, delivery),
                  "schedulerOwner": profile,
                  "schedulerOwnerName": name, "workspace": f"hermes~group/{profile}"}
        if isinstance(script, str) and script:
            fields["script"] = Path(script).name if Path(script).is_absolute() else script
        if isinstance(job.get("prompt"), str):
            fields["prompt"] = job["prompt"]
        rows.append(row("automation", f"{JOB_PREFIX}{profile}/{job['id']}", **fields))
    return rows


def run_first_line(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    if value.startswith("# Cron Job:"):
        _, separator, body = value.partition("\n---\n")
        if not separator:
            _, separator, body = value.partition(" --- ")
        value = body.strip() if separator else ""
    return value.splitlines()[0][:240] if value else None


def blueprint_rows(profile, name, entries):
    for entry in entries:
        fields = []
        for slot in entry["fields"]:
            kind = {"time": "time", "enum": "select", "weekdays": "select", "text": "text"}[slot["type"]]
            options = [{"value": str(option), "label": str(option)} for option in slot["options"]]
            default = slot["default"]
            if slot["name"] == "deliver":
                options = [{"value": option["value"], "label": DELIVERY_LABELS.get(option["value"], option["label"])}
                           for option in options if option["value"] != "origin"]
                if default in (None, "", "origin"):
                    default = "local"
            field = {"id": slot["name"], "label": slot["label"], "kind": kind, "required": not slot["optional"]}
            if kind == "select":
                field["options"] = options
            if default is not None:
                field["default"] = str(default)
            fields.append(field)
        yield row("automationBlueprint", f"{BLUEPRINT_PREFIX}{profile}/{entry['key']}",
                  name=entry["title"], description=entry["description"], profile=f"Profile · {name}", fields=fields)


def cron_runs(automation, runs):
    rows = []
    for run in runs:
        at = int(run["started_at"] * 1000)
        native = run.get("cron_execution_id") or run["id"]
        # The dashboard's metadata-only ledger fallback numbers rows by list offset.
        if native.startswith("cron_output:") and ":exec:" in native:
            native = f"ledger:{at}"
        title = run.get("title") or "Scheduled run"
        state = "Finished" if run.get("ended_at") is not None else "Outcome unavailable"
        if run.get("scheduler_owned"):
            state = "Running"
        first_line = run_first_line(run.get("output") or run.get("preview"))
        if run.get("source") == "cron_output":
            label, _, _ = title.partition(" · ")
            if label in {"COMPLETED", "ERROR", "FAILED", "SKIPPED", "MISSED", "CANCELLED", "INTERRUPTED"}:
                state = label.capitalize()
            title = "Script run"
        rows.append({"home": "hermes", "id": f"{automation}/{quote(native, safe='')}",
                     "automation": automation, "title": title, "firstLine": first_line,
                     "at": int((run.get("last_active") or run["started_at"]) * 1000), "state": state})
    return rows


def inventory(root, profiles, kinds, hosted=None, *, grouped=True):
    rows, unavailable = [], []
    for profile, name in profiles.items():
        if grouped and "workspace" in kinds:
            rows.append(row("workspace", f"hermes~group/{profile}", kind="profile", name=name,
                            project="hermes~x-fire-groups:hermes", raw={"profile": profile}))
        try:
            folder = profile_folder(root, profile)
        except (OSError, ValueError):
            unavailable.append({"source": f"profiles/{profile}", "reason": "Hermes profile data is unavailable."})
            continue
        sources = (
            ("projects.db", {"project", "workspace"}, lambda path: (projects(path, profile), False)),
            ("state.db", {"vaultRecord"}, lambda path: sessions(path, profile, (hosted or {}).get(profile, {}))),
            ("cron/jobs.json", {"automation"}, lambda path: (scheduled(path, profile, name), False)),
        )
        for filename, supplied, read in sources:
            path = folder / filename
            if not kinds & supplied or not path.exists():
                continue
            source = f"profiles/{profile}/{filename}"
            try:
                found, truncated = read(path)
                rows.extend(record for record in found if record["kind"] in kinds)
                if truncated:
                    unavailable.append({"source": source, "status": 206,
                                        "reason": f"Hermes has more than {SESSION_LIMIT} saved sessions in this profile."})
            except (OSError, ValueError, sqlite3.Error, TypeError, KeyError):
                unavailable.append({"source": source, "reason": "Hermes could not supply this profile inventory."})
    return {"rows": rows, "unavailable": unavailable}


def children(root, profile, native, *, active=False):
    return children_for(root, profile, {native: active})[native]


def children_for(root, profile, parents):
    """Read delegates only. Compression successors also carry parent IDs."""
    found = {session: {} for session in parents}
    path = profile_folder(root, profile) / "state.db"
    if not path.is_file():
        return found
    with database(path) as conn:
        fields = select(columns(conn, "sessions"), "title model ended_at")
        ids = list(parents)
        for start in range(0, len(ids), 500):
            batch = ids[start:start + 500]
            marks = ",".join("?" for _ in batch)
            for child in conn.execute(f"SELECT id, started_at, parent_session_id, {fields} FROM sessions "
                                      f"WHERE parent_session_id IN ({marks}) AND source = 'subagent'", batch):
                parent = child["parent_session_id"]
                ended = child["ended_at"]
                state = "done" if ended is not None else "working" if parents[parent] else "unverifiable"
                summary = {"kind": "agent", "state": state, "membership": "settled" if ended is not None else "live",
                           "title": child["title"] or "Delegated agent", "startedAt": int(child["started_at"] * 1000)}
                if child["model"]:
                    summary["model"] = child["model"]
                if ended is not None:
                    summary["settledAt"] = int(ended * 1000)
                found[parent][f"{profile}:{child['id']}"] = summary
    return found


KANBAN_PREFIX = "hermes~kanban/"
KANBAN_KINDS = {"kanbanBoard", "kanbanCard"}
BOARD_SLUG = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")


def kanban_target(value, *, card=False):
    prefix = value.removeprefix(KANBAN_PREFIX) if isinstance(value, str) and value.startswith(KANBAN_PREFIX) else ""
    slug, slash, task = prefix.partition("/")
    if not BOARD_SLUG.fullmatch(slug) or (card and not PROFILE_ID.fullmatch(task)) or (not card and slash):
        raise ValueError("Choose a task or board from Hermes.")
    return slug, task or None


def kanban_arguments(operation, args):
    if operation == "create":
        limits = {"title": 300, "body": 24_000, "assignee": 100, "tenant": 100, "requestId": 100}
        if ("title" in args and len(args) <= len(limits) and args["title"]
                and all(key in limits and isinstance(value, str) and len(value) <= limits[key] and "\0" not in value
                        for key, value in args.items()) and args["title"].strip()):
            return
    elif operation == "move":
        if args.keys() == {"status", "expectedStatus"} and all(
            isinstance(value, str) and BOARD_SLUG.fullmatch(value) for value in args.values()
        ):
            return
    elif operation == "detail" and not args:
        return
    raise ValueError("Choose a supported Kanban operation and valid fields.")
