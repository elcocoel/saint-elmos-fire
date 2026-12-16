"""The read-only preview's own settings readers (fire_engine/preview_settings.py): Hermes's values as its own screen gets
them, and the apps the preview lists only for their settings."""
from fire_engine import preview_settings


def test_hermes_model_shows_as_hermes_screen_shows_it():
    assert preview_settings.for_web({"model": {"default": "gpt-5.5", "provider": "x", "context_length": 262144}}) == {
        "model": "gpt-5.5", "model_context_length": 262144}
    assert preview_settings.for_web({"model": "m"}) == {"model": "m", "model_context_length": 0}


def test_hermes_values_keep_only_what_the_schema_types_allow():
    fields = {"model": {"type": "string"}, "display.show_reasoning": {"type": "boolean"}, "max": {"type": "number"},
              "toolsets": {"type": "list"}, "secret": {"type": "string"}}
    config = {"model": "m", "display": {"show_reasoning": True}, "max": True, "toolsets": ["a"], "secret": {"key": "x"}}
    # A credentials object where the schema says string never leaves; a boolean is no number.
    assert preview_settings.hermes_values(fields, config) == {"model": "m", "display.show_reasoning": True, "toolsets": ["a"]}


def test_apps_listed_only_for_settings(monkeypatch):
    monkeypatch.setattr(preview_settings, "_which", lambda name: "/bin/gemini" if name == "gemini" else None)
    monkeypatch.setattr(preview_settings, "pi_installed", lambda: False)
    rows = {row["id"]: row for row in preview_settings.homes()}
    assert rows["gemini"]["state"] == "connected" and rows["gemini"]["settingsOnly"]
    assert rows["pi"] == {"id": "pi", "name": "Pi", "agent": "pi", "state": "absent", "settingsOnly": True,
                          "reason": "Pi isn't installed on this machine."}
    assert preview_settings.serves("gemini") and not preview_settings.serves("pi") and not preview_settings.serves("codex")
