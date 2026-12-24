"""The shared translator: an app's own settings schema, as Fire's settings-form fields and pages."""
import json
from pathlib import Path

from fire_engine.settings_schema import field_kind, form_field, form_fields, present_settings, settings_form
from fire_engine.settings_files import valid

CONTRACT = Path(__file__).resolve().parents[2] / "packages" / "saint-elmo-contract"


def entry(kind, **extra):
    return {"type": kind, "label": extra.pop("label", "Label"), "category": extra.pop("category", "General"),
            "requiresRestart": False, "showInDialog": True, **extra}


def test_each_schema_type_becomes_its_form_control():
    assert field_kind(entry("boolean")) == "toggle"
    assert field_kind(entry("number")) == "number"
    assert field_kind(entry("integer")) == "number"
    assert field_kind(entry("string")) == "text"
    assert field_kind(entry("enum", options=[{"value": "a", "label": "A"}])) == "choice"
    # Hermes' select and Pi's JSON Schema enum are choices too.
    assert field_kind({"type": "select", "options": ["x", "y"]}) == "choice"
    assert field_kind({"type": "string", "enum": ["x", "y"]}) == "choice"
    assert field_kind(entry("array", items={"type": "string"})) == "list"
    assert field_kind({"type": "list"}) == "list"
    # What the form has no control for is shown as written: maps, lists of objects, unions, outside definitions.
    assert field_kind(entry("object")) == "json"
    assert field_kind(entry("array")) == "json"
    assert field_kind(entry("array", items={"type": "object"})) == "json"
    # One string or a list of strings (Gemini's StringOrStringArray) is a list: one item when it is a string.
    assert field_kind(entry("string", ref="StringOrStringArray")) == "list"
    assert field_kind({"anyOf": [{"type": "string"}, {"type": "array", "items": {"type": "string"}}]}) == "list"
    assert field_kind(entry("string", ref="SomethingElse")) == "json"
    assert field_kind({"type": ["string", "array"]}) == "json"
    assert field_kind({"type": ["string", "null"]}) == "text"
    assert field_kind({"anyOf": [{"type": "string"}, {"type": "boolean"}]}) == "json"


def test_a_field_carries_label_help_default_options_bounds_and_restart():
    field = form_field("general.maxAttempts", entry("number", label="Max Chat Model Attempts", description="Cannot exceed 10.",
                                                    default=10, minimum=1, maximum=10, requiresRestart=True, unit="tries"))
    assert field == {"id": "general.maxAttempts", "kind": "number", "label": "Max Chat Model Attempts",
                     "help": "Cannot exceed 10.", "minimum": 1, "maximum": 10, "unit": "tries", "default": 10, "restart": True}
    choice = form_field("ui.mode", entry("enum", options=[{"value": "off", "label": "Off"}, {"value": "full", "label": "Full"}],
                                         default="off"))
    assert choice["options"] == [{"value": "off", "label": "Off"}, {"value": "full", "label": "Full"}]
    assert choice["default"] == "off"
    # JSON Schema: title, plain enum values, integer.
    pi = form_field("retry.max", {"type": "integer", "title": "Retries", "description": "How often."})
    assert (pi["label"], pi["integer"], pi["help"]) == ("Retries", True, "How often.")
    assert form_field("compact", {"type": "boolean"})["label"] == "compact"
    # A default that doesn't fit the control is left out, never shown as the value.
    assert "default" not in form_field("ui.footer.items", entry("array", items={"type": "string"}, default=None))
    assert "default" not in form_field("x", entry("string", default=""))
    json_field = form_field("mcpServers", entry("object", default={}))
    assert (json_field["kind"], json_field["access"], json_field["default"]) == ("json", "read-only", {})


def test_units_and_ranges_say_what_the_app_means():
    # Gemini's `%` marks a fraction (it shows 0.5 as "0.5 (50%)"): a percent of the whole, 0 to 100%, storing 0.5.
    fraction = form_field("model.compressionThreshold", entry("number", unit="%", default=0.5))
    assert "unit" not in fraction and fraction["default"] == 0.5
    assert (fraction["percent"], fraction["minimum"], fraction["maximum"]) == (True, 0, 1)
    assert form_field("x.timeout", entry("number", unit="ms"))["unit"] == "ms"
    # JavaScript's largest safe integer as a maximum (Pi's token counts) is no range; a real bound stays.
    tokens = form_field("compaction.reserveTokens", {"type": "integer", "minimum": 0, "maximum": 9007199254740991})
    assert (tokens.get("minimum"), "maximum" in tokens, tokens["integer"]) == (0, False, True)
    assert form_field("general.maxAttempts", entry("number", minimum=1, maximum=10))["maximum"] == 10


def test_settings_the_app_sets_elsewhere_are_read_only_with_its_reason():
    schema = {"general": entry("object", properties={"vimMode": entry("boolean")}),
              "admin": entry("object", category="Admin", properties={
                  "secureModeEnabled": entry("boolean", category="Admin"),
                  "mcp": entry("object", category="Admin", properties={"enabled": entry("boolean", category="Admin")})})}
    form = settings_form(schema, locked={"admin": "Settings configured remotely by enterprise admins."})
    fields = {field["id"]: field for field in form_fields(form)}
    for key in ("admin.secureModeEnabled", "admin.mcp.enabled"):
        assert (fields[key]["access"], fields[key]["lockReason"]) == ("read-only", "Settings configured remotely by enterprise admins.")
    assert "access" not in fields["general.vimMode"]
    pages = {page["label"]: page for page in form["pages"]}
    assert pages["Admin"]["description"] == "Settings configured remotely by enterprise admins."
    assert "description" not in pages["General"]


def test_pages_follow_the_apps_dialog_order_and_keep_every_setting():
    schema = {
        "policyPaths": entry("array", category="Advanced", items={"type": "string"}, showInDialog=False),
        "general": entry("object", showInDialog=False, properties={
            "vimMode": entry("boolean", label="Vim Mode"),
            "plan": entry("object", showInDialog=False, properties={"directory": entry("string", label="Plan Directory", showInDialog=False)}),
            "defaultApprovalMode": entry("enum", options=[{"value": "default", "label": "Default"}]),
        }),
        "ui": entry("object", category="UI", showInDialog=False, properties={"hideBanner": entry("boolean", category="UI")}),
        "tools": entry("object", category="Tools", properties={
            "useRipgrep": entry("boolean", category="Tools"), "enableHooks": entry("boolean", category="Advanced"),
        }),
        "admin": entry("object", category="Admin", showInDialog=False,
                       properties={"secureModeEnabled": entry("boolean", category="Admin", showInDialog=False)}),
    }
    form = settings_form(schema)
    # A page per category, in the order the app's own dialog first shows it; categories it keeps out of the dialog last.
    assert [page["label"] for page in form["pages"]] == ["General", "UI", "Tools", "Advanced", "Admin"]
    assert form["pages"][0] == {"id": "general", "label": "General", "groups": ["general", "general-more"]}
    general, more = form["groups"][:2]
    assert [field["id"] for field in general["fields"]] == ["general.vimMode", "general.defaultApprovalMode"]
    assert "label" not in general
    assert (more["label"], more["collapsed"], [field["id"] for field in more["fields"]]) == (
        "More settings", True, ["general.plan.directory"])
    # A child keeps its own category; an object with properties is its leaves, never a row of its own.
    advanced = next(page for page in form["pages"] if page["label"] == "Advanced")
    ids = [field["id"] for group in form["groups"] if group["id"] in advanced["groups"] for field in group["fields"]]
    assert ids == ["tools.enableHooks", "policyPaths"]
    # A page of only such settings shows them open.
    admin = next(group for group in form["groups"] if group["id"] == "admin-more")
    assert "collapsed" not in admin and "label" not in admin
    assert sorted(field["id"] for field in form_fields(form)) == sorted([
        "policyPaths", "general.vimMode", "general.plan.directory", "general.defaultApprovalMode", "ui.hideBanner",
        "tools.useRipgrep", "tools.enableHooks", "admin.secureModeEnabled"])


def test_every_built_field_fits_the_settings_form_contract():
    from test_world_routes import world_check, REGISTRY

    field = world_check.validator(REGISTRY, "settings-form.schema.json#/$defs/Field")
    schema = {"a": entry("boolean"), "b": entry("object", default={"x": 1}), "c": entry("array", items={"type": "string"}, default=["x"]),
              "d": entry("enum", options=[{"value": 1, "label": "One"}]), "e": entry("number", minimum=0)}
    for built in form_fields(settings_form(schema)):
        assert not [error.message for error in field.iter_errors(built)], built
        if "default" in built:
            assert valid(built, built["default"]), built


def test_without_a_schema_the_settings_in_the_files_are_plain_read_only_rows():
    form = present_settings([
        {"general": {"vimMode": True, "plan": {"directory": "/plans"}}, "mcpServers": {"x": {"command": "y"}}},
        {"general": {"vimMode": False}, "tools": {"allowed": ["ls"]}, "context": {"fileName": ["A.md", 1]}},
    ])
    assert form["pages"] == [{"id": "settings", "label": "Settings", "groups": ["settings"]}]
    rows = {field["id"]: (field["kind"], field["label"], field["access"]) for field in form_fields(form)}
    assert rows == {
        "general.vimMode": ("toggle", "General vim mode", "read-only"),
        "general.plan.directory": ("text", "General plan directory", "read-only"),
        "mcpServers.x.command": ("text", "MCP servers x command", "read-only"),
        "tools.allowed": ("list", "Tools allowed", "read-only"),
        "context.fileName": ("json", "Context file name", "read-only"),
    }
    assert present_settings([{}]) == {"pages": [], "groups": []}


def test_gemini_ships_only_its_page_text():
    shipped = json.loads((CONTRACT / "world/homes/gemini/settings.json").read_text())
    assert shipped["fieldsFrom"] == "app" and shipped["groups"] == []
    assert {"title", "scopeLabel", "searchLabel", "resetLabel", "commit"} <= shipped.keys()


def test_names_made_from_keys_keep_acronyms():
    from fire_engine.settings_schema import acronyms

    assert acronyms("Tts Voice") == "TTS Voice"
    assert acronyms("Moa") == "MoA"
    assert acronyms("Mcp Discovery Timeout") == "MCP Discovery Timeout"
    assert acronyms("Session Id") == "Session ID"
    assert acronyms("Identity File") == "Identity File"  # a word that only starts like one stays
