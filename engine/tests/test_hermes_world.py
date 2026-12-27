"""Hermes profiles scope native IDs while the ACP surface owns hosted chat addresses."""
import json
from pathlib import Path
import re
import runpy
import sqlite3
import sys

import pytest

from fire_engine import world_home
from fire_engine.connections import Library
from test_world_routes import AGENT, ENTITY, ORIGIN, served  # noqa: F401

sys.path.append(str(Path(__file__).parent / "fake_apps"))  # what the made-up gateway itself reads


def test_profile_scopes_native_session_ids():
    for profile in ("default", "witness"):
        chat = f"hermes~{profile}-hosted"
        summary = {"title": "Scratch", "status": 1, "_meta": {
            "saint-elmo/agentRef": {"agent": "hermes", "id": "stored", "transport": "acp",
                                   "accountScope": profile},
            "saint-elmo/tree": {"workspace": f"group/{profile}"},
        }}
        rows = world_home.chat_entities("hermes", chat, summary, {}, 0)
        by_kind = {row["ref"]["kind"]: row["entity"] for row in rows}
        assert by_kind["chat"]["id"] == chat
        assert by_kind["chat"]["workspace"] == f"hermes~group/{profile}"
        assert by_kind["providerConversation"]["id"] == f"{profile}:stored"
        assert by_kind["providerConversation"]["nativeId"] == "stored"
        assert by_kind["providerConversation"]["accountScope"] == profile
        for row in rows:
            ENTITY[row["ref"]["kind"]].validate(row["entity"])


def test_hermes_agent_cannot_start_without_explicit_target(served):
    client, *_ = served
    result = client.post("/api/commands", headers=AGENT, json={
        "operation": "invoke", "action": "chats.start", "arguments": {"agent": "hermes"},
    }).json()
    assert result["code"] == "action_unavailable"


def test_hermes_rejects_conflicting_chats(served):
    client, *_ = served
    result = client.post("/api/commands", headers=ORIGIN, json={
        "operation": "invoke", "action": "chats.stop",
        "target": {"home": "hermes", "kind": "chat", "id": "hermes~first"},
        "arguments": {"conversationId": "hermes~second"},
    }).json()
    assert result["code"] == "invalid_arguments"


def test_recipe_uses_hermes_adapter(tmp_path):
    library = Library(tmp_path)
    assert library.bridge("hermes").parent.name == "hermes"


def test_native_inventory_preserves_projects_and_saved_sessions_in_their_profile(tmp_path):
    with sqlite3.connect(tmp_path / "projects.db") as db:
        db.executescript("""
            CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, archived INTEGER);
            INSERT INTO projects VALUES ('same', 'Scratch', 0);
            CREATE TABLE project_folders (project_id TEXT, path TEXT, label TEXT);
            INSERT INTO project_folders VALUES ('same', '/tmp/project', 'Checkout');
        """)
    with sqlite3.connect(tmp_path / "state.db") as db:
        db.executescript("""
            CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, title TEXT, started_at REAL, cwd TEXT,
              message_count INTEGER, hidden INTEGER, model TEXT, parent_session_id TEXT, ended_at REAL);
            INSERT INTO sessions VALUES ('saved', 'tui', 'Stored session', 12, '/tmp/project', 3, 0, 'qwen', NULL, NULL);
            INSERT INTO sessions VALUES ('hidden', 'tui', 'Hidden', 13, NULL, 3, 1, 'qwen', NULL, NULL);
            INSERT INTO sessions VALUES ('child', 'subagent', 'Witness', 14, NULL, 3, 0, 'qwen', 'saved', 15);
        """)
    (tmp_path / "cron").mkdir()
    (tmp_path / "cron/jobs.json").write_text(json.dumps({"jobs": [{
        "id": "daily", "name": "Daily", "enabled": False, "schedule": {"kind": "cron", "expr": "0 9 * * *"},
        "prompt": "Daily check",
    }]}))
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    result = native["inventory"](tmp_path, {"default": "Default"}, {"project", "workspace", "vaultRecord", "automation"})
    assert not result["unavailable"]
    rows = {(r["kind"], r["id"]): r["fields"] for r in result["rows"]}
    assert rows["project", "default:same"]["name"] == "Scratch"
    assert rows["workspace", "hermes~project/default/same/%2Ftmp%2Fproject"]["project"] == "default:same"
    assert rows["vaultRecord", "default:saved"]["raw"]["origin"] == "tui"
    assert ("vaultRecord", "default:hidden") not in rows
    assert rows["automation", "hermes~cron/default/daily"]["prompt"] == "Daily check"
    for (kind, ident), fields in rows.items():
        ENTITY[kind].validate({"home": "hermes", "id": ident, **fields})
    children = native["children"](tmp_path, "default", "saved")
    assert children == {"default:child": {"kind": "agent", "state": "done", "membership": "settled",
                                           "title": "Witness", "model": "qwen", "startedAt": 14000,
                                           "settledAt": 15000}}


@pytest.mark.parametrize("action", ["automations.schedule", "automations.setEnabled",
                                    "automations.trigger", "automations.remove"])
def test_agent_cannot_mutate_hermes_schedules(served, action):
    client, *_ = served
    body = {"operation": "invoke", "action": action}
    if action != "automations.schedule":
        body["target"] = {"home": "hermes", "kind": "automation", "id": "hermes~cron/witness/daily"}
    assert client.post("/api/commands", headers=AGENT, json=body).json()["code"] == "action_unavailable"


def test_job_address_names_its_exact_owner():
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    assert native["job_target"]("hermes~cron/witness/shared", {"default": "Default", "witness": "Witness"}) == (
        "witness", "shared")
    for address in ("witness:shared", "hermes~cron/missing/shared", "hermes~cron/witness/../shared"):
        with pytest.raises(ValueError):
            native["job_target"](address, {"witness": "Witness"})


def test_cron_command_stays_on_its_declared_home(served, monkeypatch):
    from types import SimpleNamespace

    client, _, _, app = served
    received = []

    async def request(method, params, **options):
        received.append((method, params, options))
        return {"enabled": False}

    bridge = SimpleNamespace(profile={"world": 1}, request=request)
    home = SimpleNamespace(link=SimpleNamespace(client=bridge))
    monkeypatch.setattr(app.state, "world_homes", SimpleNamespace(
        connected=lambda home_id: home if home_id == "hermes" else None), raising=False)
    catalogue = client.get("/api/commands?home=hermes").json()["result"]["commands"]
    assert any(row["name"] == "automations.setEnabled" for row in catalogue)
    orca_commands = client.get("/api/commands?home=orca").json()["result"]["commands"]
    assert not any(row["name"] == "automations.setEnabled" for row in orca_commands)
    body = {"operation": "invoke", "action": "automations.setEnabled",
            "target": {"home": "hermes", "kind": "automation", "id": "hermes~cron/witness/abc"},
            "arguments": {"enabled": False}}
    assert client.post("/api/commands", headers=ORIGIN, json=body).json()["result"]["view"] == {"enabled": False}
    assert received == [("x-saint-elmo/cron", {
        "operation": "setEnabled", "target": "hermes~cron/witness/abc", "arguments": {"enabled": False},
    }, {"timeout_s": 30})]
    body["target"]["home"] = "orca"
    assert not client.post("/api/commands", headers=ORIGIN, json=body).json()["ok"]
    assert len(received) == 1


def test_a_page_waits_for_hermes_as_long_as_its_connection_does(served, monkeypatch):
    """Hermes needs seconds for its Messaging page. The engine gave up after ten, the connection after fifteen."""
    from types import SimpleNamespace

    client, _, lane, app = served
    monkeypatch.setattr(lane, "allowed", None)
    waited = []

    async def request(_method, params, *, timeout_s=10.0):
        waited.append((params["kinds"], timeout_s))
        return {"rows": []}

    home = SimpleNamespace(link=SimpleNamespace(sessions={}, client=SimpleNamespace(profile={"world": 1}, states={}, request=request)))
    monkeypatch.setattr(app.state, "world_homes", SimpleNamespace(
        connected=lambda home_id: home if home_id == "hermes" else None), raising=False)
    assert client.get("/api/world?home=hermes&kind=messagingPlatform").json()["unavailable"] == []
    bridge = (Path(__file__).resolve().parents[1] / "connections/hermes/bridge.py").read_text()
    native = int(re.search(r"async def native_call\(.*timeout=(\d+)", bridge)[1])
    assert [(kinds, seconds > native) for kinds, seconds in waited] == [(["messagingPlatform"], True)]


def test_native_script_run_title_does_not_expose_the_job_store_header():
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    rows = native["cron_runs"]("hermes~cron/witness/daily", [{
        "id": "cron_output:daily:stamp", "source": "cron_output",
        "title": "COMPLETED · # Cron Job: Daily **Job ID:** daily",
        "started_at": 12, "ended_at": 12,
    }])
    assert rows[0]["title"] == "Script run"
    assert rows[0]["state"] == "Completed"


def test_run_preview_uses_the_first_line_after_the_native_header():
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    preview = native.get("run_first_line")
    assert preview and preview("# Cron Job: Cache\n\n**Job ID:** stored\n\n---\n\nCached three files.\nMore.") == "Cached three files."
    assert preview("# Cron Job: Cache **Job ID:** stored --- Cached three files.") == "Cached three files."
    assert preview("# Cron Job: Cache **Job ID:** stored") is None
    assert preview("Initial result\nNext line") == "Initial result"


def test_blueprint_fields_keep_native_controls_and_desktop_delivery():
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    rows = list(native["blueprint_rows"]("witness", "Witness", [{
        "key": "readback:reminder", "title": "Reminder", "description": "A reminder", "fields": [
            {"name": "time", "type": "time", "label": "When?", "default": "08:00", "options": [], "optional": False},
            {"name": "deliver", "type": "enum", "label": "Where?", "default": "origin",
             "options": ["origin", "local"], "optional": False},
        ],
    }]))
    assert rows[0]["id"] == "hermes~blueprint/witness/readback:reminder"
    assert rows[0]["fields"]["fields"][0]["kind"] == "time"
    assert rows[0]["fields"]["fields"][1] == {
        "id": "deliver", "label": "Where?", "kind": "select", "required": True, "default": "local",
        "options": [{"value": "local", "label": "This desktop"}],
    }
    assert native["job_target"](rows[0]["id"], {"witness": "Witness"}, native["BLUEPRINT_PREFIX"]) == (
        "witness", "readback:reminder")
    ENTITY["automationBlueprint"].validate({"home": "hermes", "id": rows[0]["id"], **rows[0]["fields"]})


@pytest.mark.parametrize("action,kind,ident,args", [
    ("kanban.hermes.move", "kanbanCard", "hermes~kanban/default/t_task", {"status": "todo", "expectedStatus": "triage"}),
    ("kanban.hermes.create", "kanbanBoard", "hermes~kanban/default", {"title": "Scratch"}),
])
def test_agent_cannot_write_kanban(served, action, kind, ident, args):
    client, *_ = served
    answer = client.post("/api/commands", headers=AGENT, json={
        "operation": "invoke", "action": action,
        "target": {"home": "hermes", "kind": kind, "id": ident}, "arguments": args,
    }).json()
    assert answer["code"] == "action_unavailable"
    assert answer["message"] == "This command needs the user in Fire."


def test_sidebar_sessions_keep_pins_and_hide_archived_rows(tmp_path):
    path = tmp_path / "state.db"
    with sqlite3.connect(path) as db:
        db.executescript("""
            CREATE TABLE sessions (id TEXT, source TEXT, title TEXT, started_at REAL,
              pinned INTEGER, archived INTEGER);
            INSERT INTO sessions VALUES ('later', 'cli', 'Later', 20, 0, 0);
            INSERT INTO sessions VALUES ('pinned', 'cli', 'Pinned', 10, 1, 0);
            INSERT INTO sessions VALUES ('archived', 'cli', 'Archived', 30, 0, 1);
        """)
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    rows, _ = native["sessions"](path, "default", {"pinned": "hermes~linked"})
    assert [(row["id"], row["fields"]["sessionGroup"]) for row in rows] == [
        ("default:later", "sessions"), ("default:pinned", "pinned"),
    ]
    assert rows[1]["fields"]["chat"] == "hermes~linked"


def test_native_search_results_keep_titles_snippets_and_profile_identity():
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    rows = native["search_rows"]("fieldwork", [{
        "session_id": "physical", "lineage_root": "logical", "title": "Survey route",
        "snippet": "Near the >>>ridge<<<", "source": "acp", "model": "test-model", "last_active": 24,
    }], {"logical": "hermes~linked"})
    assert rows[0]["id"] == "fieldwork:physical"
    assert rows[0]["fields"]["chat"] == "hermes~linked"
    assert rows[0]["fields"]["title"] == "Survey route"
    assert rows[0]["fields"]["recentPrompt"] == "Near the ridge"


def test_project_navigation_keeps_native_hierarchy_and_linked_session():
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    rows = native["project_tree_rows"]("default", [{"id": "project", "label": "Survey", "repos": [{
        "id": "repo", "label": "Trail maps", "path": "/tmp/maps", "groups": [{
            "id": "checkout", "label": "main", "path": "/tmp/maps", "isGit": True, "sessions": [
                {"id": "record", "title": "Ridge check"},
            ],
        }],
    }]}], {"record": "hermes~linked"})
    assert [row["fields"]["type"] for row in rows] == ["project", "repository", "worktree", "session"]
    assert [row["fields"].get("parent") for row in rows[1:]] == [row["id"] for row in rows[:-1]]
    assert rows[-1]["fields"]["chat"] == "hermes~linked"


def test_messaging_projects_setup_requirements_without_credentials():
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    row, = native["messaging_rows"]("fieldwork", {"platforms": [{
        "id": "telegram", "name": "Telegram", "description": "Bot", "state": "not_configured",
        "enabled": True, "configured": False, "gateway_running": False, "home_channel": "42",
        "env_vars": [{"key": "TELEGRAM_BOT_TOKEN", "required": True, "redacted_value": "unsafe-witness",
                      "value": "unsafe-witness"}],
    }]})
    assert row["fields"]["status"] == "Needs setup"
    assert row["fields"]["requirements"] == ["TELEGRAM_BOT_TOKEN"]
    assert "unsafe-witness" not in json.dumps(row)


def test_settings_values_follow_hermes_schema_and_never_project_a_credentials_object():
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/hermes_settings.py"))
    fields = {"model": {"type": "string", "category": "general"}, "model.default": {"type": "string", "category": "general"},
              "display.show_reasoning": {"type": "boolean", "category": "display"},
              "compression.threshold": {"type": "number", "category": "compression"},
              "approvals.mode": {"type": "select", "options": ["smart", "manual"], "category": "security"},
              "toolsets": {"type": "list", "category": "general"}, "terminal.timeout": {"type": "number", "category": "terminal"}}
    config = {"model": {"default": "scratch-model", "api_key": "secret"}, "display": {"show_reasoning": True},
              "compression": {"threshold": 0.5}, "approvals": {"mode": "smart"}, "toolsets": ["web"],
              "terminal": {"timeout": True}}
    values = native["schema_values"](fields, config)
    # "model" is an object here where Hermes's schema says string: it never leaves Hermes. A bool is not a number.
    assert values == {"model.default": "scratch-model", "display.show_reasoning": True, "compression.threshold": 0.5,
                      "approvals.mode": "smart", "toolsets": ["web"]}
    assert "secret" not in json.dumps(values)
    rows = native["settings_rows"]("default", "Default", {"values": values, "fields": fields})
    readings = rows[0]["fields"]["values"]
    assert readings["display.show_reasoning"] == {"state": "unset", "value": True}
    assert "value" not in readings["model"] and "scratch-model" not in json.dumps(readings["model"])
    assert readings["compression.threshold"] == {"state": "unset", "value": 0.5}
    assert rows[0]["fields"]["access"] == "editable"


def test_session_navigation_prefers_pins_then_native_projects_then_unassigned():
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    saved = [native["row"]("vaultRecord", f"fieldwork:{ident}", nativeId=ident, title=title,
                           sessionGroup=group, chat=chat, workspace="hermes~group/fieldwork")
             for ident, title, group, chat in (
                 ("latest", "Loose notes", "sessions", None),
                 ("physical", "Pinned route", "pinned", "hermes~pinned"),
                 ("review", "Review accessibility notes", "sessions", "hermes~review"),
             )]
    saved.append(native["row"]("vaultRecord", "fieldwork:draft", nativeId="draft", title="Untitled session",
                                sessionGroup="sessions", messageCount=0))
    projects = [{"id": "survey", "label": "Route survey", "repos": [{"groups": [{"sessions": [
        {"id": "physical", "_lineage_root_id": "logical", "title": "Pinned route"},
        {"id": "review", "title": "Review accessibility notes"},
    ]}]}]}, {"id": "permit", "label": "Trail permits"},
        {"id": "home", "label": "Home", "isNoProject": True}]
    rows = native["session_navigation_rows"]("fieldwork", saved, projects, {"review": "hermes~review"})
    assert [(record["fields"]["title"], record["fields"]["parent"]) for record in rows] == [
        ("Pinned route", "pinned"), ("Route survey", "projects"),
        ("Review accessibility notes", rows[1]["id"]), ("Trail permits", "projects"),
        ("Loose notes", "sessions"),
    ]
    assert rows[2]["fields"]["chat"] == "hermes~review"
    assert "sessionSource" not in rows[2]["fields"]


def test_capability_skills_keep_display_metadata_separate_from_command_identity():
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    records = native["capability_rows"]("fieldwork", {"skills": [{
        "name": "computer-use", "category": "autonomous-ai-agents", "provenance": "bundled",
        "enabled": False, "usage": 3, "version": "2.1.0",
    }, {"name": "local/notes", "category": "account-management", "provenance": "agent",
        "title": "Field Notes", "enabled": True}], "plugins": [{"name": "raw-plugin-id"}]})
    first = records[0]["fields"]
    assert first["name"] == "Computer Use"
    assert first["skillCategory"] == "Autonomous Ai Agents"
    assert first["origin"] == "Built In"
    assert first["version"] == "v2.1.0"
    assert first["enabled"] is False
    assert records[1]["fields"]["name"] == "Field Notes"
    assert native["skill_target"](records[1]["id"], {"fieldwork"}) == ("fieldwork", "local/notes")
    assert records[2]["fields"]["name"] == "raw-plugin-id"
    for target in ("hermes~capability/elsewhere/skills/notes", "hermes~capability/fieldwork/plugins/notes",
                   "hermes~capability/fieldwork/skills/local/notes", "hermes~capability/fieldwork/skills/%GG"):
        with pytest.raises(ValueError):
            native["skill_target"](target, {"fieldwork"})


def test_hermes_catalogue_aligns_profile_installs_and_bounds_browse():
    from importlib.util import module_from_spec, spec_from_file_location
    file = Path(__file__).resolve().parents[1] / "connections/hermes/catalogue.py"
    spec = spec_from_file_location("gallery_catalogue_test", file)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    feed = module.normalize("skills", [
        {"name": "tool", "source": "built-in", "category": "automation", "description": "Something bright", "featured": 1},
        {"name": "another", "source": "optional", "category": "automation",
         "installIdentifier": "official/automation/another"},
    ])
    rows = module.browse(feed, "fieldwork", {"skills": [{"name": "tool", "enabled": False, "source": "bundled"}]},
                         {"official/automation/another"}, "", "", 10)
    assert rows[0]["fields"]["installedRef"] == "hermes~capability/fieldwork/skills/tool"
    assert rows[0]["fields"]["enabled"] is False
    protected = module.browse(feed, "fieldwork", {"essential": ["tool"], "skills": [
        {"name": "tool", "enabled": True, "provenance": "bundled"}]}, set(), "", "", 10)
    assert "enabled" not in protected[0]["fields"]
    assert protected[0]["fields"]["status"] == "Installed"
    assert rows[1]["fields"]["installable"] is True
    assert {row["fields"]["name"] for row in module.browse(feed, "default", {}, {}, "bright", "", 10)} == {"Tool"}


def test_hermes_discover_titles_keep_native_ids_and_order_shelves_like_desktop():
    from connections.hermes.catalogue import browse, normalize

    feed = normalize("skills", [
        {"name": "apple-notes", "source": "built-in", "category": "apple"},
        {"name": "apple-reminders", "source": "built-in", "category": "apple"},
        {"name": "findmy", "source": "built-in", "category": "apple"},
        {"name": "one", "source": "ClawHub", "category": "other"},
        {"name": "two", "source": "ClawHub", "category": "other"},
        {"name": "three", "source": "ClawHub", "category": "other"},
        {"name": "account-management", "source": "browse.sh", "category": "account-management"},
        {"name": "create-account", "source": "browse.sh", "category": "account-management"},
        {"name": "computer-use", "source": "built-in", "category": "autonomous-ai-agents", "featured": 1},
        {"name": "glance", "source": "NVIDIA", "category": "agentic-ai", "categoryLabel": "Agentic AI"},
        {"name": "build", "source": "NVIDIA", "category": "agentic-ai", "categoryLabel": "Agentic AI"},
        {"name": "write", "source": "NVIDIA", "category": "agentic-ai", "categoryLabel": "Agentic AI"},
    ])
    installed = {"skills": [
        {"name": "computer-use", "description": "Control the desktop.", "enabled": True, "provenance": "bundled"},
        {"name": "apple-notes", "title": "Apple Notes", "enabled": True, "provenance": "bundled"},
        {"name": "profile-notes", "description": "Read local notes.", "enabled": False,
         "provenance": "agent", "category": "account-management"},
    ]}
    rows = browse(feed, "default", installed, set(), "", "", 12, now=0)
    assert rows[0]["fields"]["name"] == "Computer Use"
    assert rows[0]["fields"]["installedRef"].endswith("/skills/computer-use")
    assert list(dict.fromkeys(r["fields"]["shelf"] for r in rows[1:]))[:4] == [
        "Account Management", "Agentic AI", "Apple", "Other",
    ]
    account = browse(feed, "default", installed, set(), "", "Account Management", 12)
    assert [(r["fields"]["origin"], r["fields"]["name"]) for r in account] == [
        ("browse.sh", "Account Management"), ("browse.sh", "Create Account"), ("Local", "Profile Notes"),
    ]
    for query in ("apple-notes", "Apple Notes"):
        matches = browse(feed, "default", installed, set(), query, "", 12)
        assert matches[0]["fields"]["name"] == "Apple Notes"
        assert matches[0]["fields"]["installedRef"].endswith("/skills/apple-notes")


@pytest.mark.parametrize("action,kind", [
    ("plugins.hermes.reviewInstall", "capabilityListing"),
    ("plugins.hermes.install", "capabilityListing"),
    ("plugins.hermes.reviewPlugin", "capability"),
    ("plugins.hermes.setPluginEnabled", "capability"),
    ("plugins.hermes.uninstallPlugin", "capability"),
    ("plugins.hermes.uninstallSkill", "capability"),
])
def test_capability_trust_and_writes_are_owner_only(served, action, kind):
    client, *_ = served
    request = {"operation": "invoke", "action": action,
               "target": {"home": "hermes", "kind": kind, "id": "hermes~untrusted"}}
    answer = client.post("/api/commands", headers=AGENT, json=request).json()
    assert answer["message"] == "This command needs the user in Fire."


def test_discover_marks_community_and_plugin_offers_for_review():
    from connections.hermes import catalogue

    for tab, entry in (
        ("skills", {"name": "trail-notes", "source": "clawhub", "identifier": "trail-notes"}),
        ("plugins", {"name": "trail-tools", "tier": "community", "identifier": "trail-tools"}),
    ):
        feed = catalogue.normalize(tab, [entry])
        row, = catalogue.browse(feed, "fieldwork", {}, set(), "", "", 10)
        assert row["fields"]["installable"] is True
        assert row["fields"]["profileLabel"] == "fieldwork"
        assert catalogue.install_offer(row["id"], {"fieldwork"}, feed)["identifier"] == (
            "trail-tools" if tab == "plugins" else "clawhub/trail-notes")


def test_installed_plugin_uses_canonical_key_and_native_status():
    from connections.hermes.world import capability_rows

    rows = capability_rows("fieldwork", {"plugins": [
        {"name": "trail-tools", "key": "custom/trail-tools", "source": "git", "status": "not enabled"},
        {"name": "provider", "key": "model-providers/provider", "source": "bundled", "status": "enabled"},
    ]})
    assert rows[0]["id"] == "hermes~capability/fieldwork/plugins/custom%2Ftrail-tools"
    assert rows[0]["fields"]["enabled"] is False
    assert rows[0]["fields"]["removable"] is True
    assert "enabled" not in rows[1]["fields"]


def test_install_review_is_bound_to_offer_profile_and_single_use(monkeypatch, tmp_path):
    from asyncio import Lock, run
    from saint_elmo_kit.host import RpcError
    from connections.hermes import catalogue, hermes_mcp, world

    # Shipped connection scripts import siblings by name in their own process.
    # The test runner already has other connections' modules in its cache.
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "connections/hermes"))
    for module in (world, catalogue, hermes_mcp):
        monkeypatch.setitem(sys.modules, module.__name__.rsplit(".", 1)[-1], module)
    HermesHome = runpy.run_path(str(Path(world.__file__).with_name("bridge.py")))["HermesHome"]

    home = HermesHome.__new__(HermesHome)
    home.profiles = lambda: {"default": "Default", "witness": "Witness"}
    home.data_root = tmp_path
    (tmp_path / "profiles/witness").mkdir(parents=True)
    home.catalogue_locks = {"plugins": Lock()}
    home.settings_lock = Lock()
    home.capability_reviews = {}

    async def feed(_tab):
        return catalogue.normalize("plugins", [{"name": "sample", "tier": "community"}])

    calls = []

    async def native(_api, operation, profile, name, args, **_):
        calls.append((operation, profile, name))
        if operation == "reviewInstall":
            return {"review": {"blocked": False, "fields": []}, "reviewed": {"sha": "sample"}}
        assert args["reviewed"] == {"sha": "sample"}
        return {"installed": True}

    home.catalogue_feed = feed
    home.native_call = native
    target = "hermes~catalogue/witness/plugins/community/sample"
    async def exercise():
        review = await home.manage_capability("reviewInstall", target, {})
        assert review["fields"] == [{"label": "Hermes profile", "value": "witness"}]
        args = {"receipt": review["receipt"]}
        with pytest.raises(RpcError):
            await home.manage_capability("install", target.replace("/witness/", "/default/"), args)
        with pytest.raises(RpcError):
            await home.manage_capability("install", target, {"receipt": "forged"})
        assert await home.manage_capability("install", target, args) == {"installed": True}
        with pytest.raises(RpcError):
            await home.manage_capability("install", target, args)
        assert calls == [("reviewInstall", "witness", "sample"), ("install", "witness", "sample")]

    run(exercise())


def test_skill_review_fingerprint_binds_every_script_and_upstream(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "connections/hermes"))
    from capability_api import bundle_revision

    bundle = SimpleNamespace(name="field-notes", identifier="clawhub/field-notes", source="clawhub",
                             trust_level="community", metadata={"url": "https://example.com/one"},
                             files={"SKILL.md": "# Field Notes", "script.py": b"print(1)"})
    revision = bundle_revision(bundle)
    bundle.files = dict(reversed(tuple(bundle.files.items())))
    assert bundle_revision(bundle) == revision
    bundle.files["script.py"] = b"print(2)"
    assert bundle_revision(bundle) != revision
    bundle.files["script.py"] = b"print(1)"
    bundle.metadata["url"] = "https://example.com/two"
    assert bundle_revision(bundle) != revision


def test_the_chats_hermes_begins_for_itself_are_marked_as_orca_reads_them(tmp_path):
    import os
    os.environ.setdefault("HERMES_HOME", str(tmp_path))  # the stand-in's module asks for one
    from fake_apps.made_up_gateway import COLUMNS
    from saint_elmo_kit import helper_chats
    from saint_elmo_kit.helper_chats import OPENINGS
    folder = Path(__file__).resolve().parents[1] / "connections/hermes"
    sessions = [  # id, source, begun from, ended, why, its place, what else Hermes keeps
        ("chat", "cli", None, 5, "branched", "a", None), ("reset", "cli", None, 5, "session_reset", "a", None),
        ("branch", "cli", "chat", None, None, None, None), ("branch-marked", "cli", "reset", None, None, None, '{"_branched_from": "reset"}'),
        ("after-reset", "cli", "reset", None, None, "a", None), ("reset-marked", "cli", "chat-2", None, None, None, '{"_reset_from": "chat-2"}'),
        ("chat-2", "cli", None, None, None, None, "not json"),
        ("helper", "cli", "chat-2", None, None, None, None), ("elsewhere", "cli", "reset", None, None, "b", None),
        ("delegate", "cli", None, None, None, None, '{"_delegate_from": "chat-2"}'), ("tool", "tool", None, None, None, None, None),
        ("run", "cli", None, None, None, None, None), ("run-went-on", "cli", None, None, None, None, None)]
    with sqlite3.connect(tmp_path / "state.db") as db:
        db.execute(f"CREATE TABLE sessions ({COLUMNS}, session_key TEXT)")
        db.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT)")
        db.executemany("INSERT INTO sessions (id, source, parent_session_id, ended_at, end_reason, session_key, model_config, started_at, "
                       "message_count) VALUES (?, ?, ?, ?, ?, ?, ?, 10, 2)", sessions)
        for ident, times in (("run", 1), ("run-went-on", 2)):
            db.executemany("INSERT INTO messages (session_id, role, content) VALUES (?, ?, ?)",
                           [(ident, "user", OPENINGS[0] + " Reply."), (ident, "tool", "x"), (ident, "assistant", "Tests")] * times)
    marks = helper_chats.marks(folder / "features.json")
    found, _ = runpy.run_path(str(folder / "world.py"))["chat_page"](tmp_path, "default")
    helpers = {row["id"] for row in found if marks(row["marks"]) or row["spoken"] and helper_chats.is_a_run(row["first"], *row["spoken"])}
    assert helpers == {"helper", "elsewhere", "delegate", "run"}, "a tool's own were never read"
    assert {row["id"] for row in found} - helpers == {"chat", "reset", "branch", "branch-marked", "after-reset", "reset-marked", "chat-2", "run-went-on"}


def test_the_panels_filter_finds_a_chat_by_its_title_its_folder_and_its_hermes_project(tmp_path):
    import os
    os.environ.setdefault("HERMES_HOME", str(tmp_path))  # the stand-in's module asks for one
    from fake_apps.made_up_gateway import COLUMNS
    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/hermes/world.py"))
    with sqlite3.connect(tmp_path / "state.db") as db:
        db.execute(f"CREATE TABLE sessions ({COLUMNS})")
        db.executemany("INSERT INTO sessions (id, source, title, cwd, started_at, message_count) VALUES (?, 'cli', ?, ?, ?, 2)", [
            ("tides", "Tide table", "/work/harbour", 3), ("deep", "Buoys", "/work/survey/buoys", 2), ("near", "Paint", "/work/surveyor", 1)])
    with sqlite3.connect(tmp_path / "projects.db") as db:
        db.executescript("""CREATE TABLE projects (id TEXT, name TEXT);
            CREATE TABLE project_folders (project_id TEXT, path TEXT, label TEXT);
            INSERT INTO projects VALUES ('p', 'Coast lights');
            INSERT INTO project_folders VALUES ('p', '/work/survey', NULL);""")

    def found(words):
        return [row["id"] for row in native["chat_page"](tmp_path, "default", words=words)[0]]
    assert found("tide") == found("harbour") == found("tide harbour") == ["tides"]
    assert found("COAST") == ["deep"], "in the project's folder, not in one that only begins the same"
    assert found("buoys coast") == ["deep"]
    assert found("work") == [], "the folders above it are not the chat's own"
    assert found("100%") == []
    (tmp_path / "projects.db").unlink()
    assert found("coast") == [] and found("paint") == ["near"]


def test_hermes_own_python_reads_the_file_without_fires_kit():
    """desktop_api.py and kanban_api.py run inside Hermes, which has nothing of Fire's but this folder."""
    import subprocess

    folder = Path(__file__).resolve().parents[1] / "connections/hermes"
    done = subprocess.run([sys.executable, "-I", "-S", "-B", "-c", "import sys; sys.path.append(sys.argv[1]); import world", str(folder)],
                          capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
