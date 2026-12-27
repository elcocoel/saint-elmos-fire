"""A TOML settings file changed in one setting, the rest byte for byte (fire_engine/toml_document.py)."""
import pytest

from fire_engine.settings_files import MISSING
from fire_engine.toml_document import TomlDocument

FILE = '''# mine
model = "x" # why

[ui]
# keep this
permission_mode = "auto"   # my mode
theme = 'dark'

[ui.notifications]
events = [
  "turn_complete", # a note with ] in it
  "approval_required",
]

[[hooks.Stop]]
permission_mode = "not this one"

[permission]
allow = ["Bash(git *)"]
'''


@pytest.mark.parametrize("name, value, old, new", [
    ("ui.permission_mode", "ask", '"auto"', '"ask"'),
    ("ui.notifications.events", ["agent_error"], '''[
  "turn_complete", # a note with ] in it
  "approval_required",
]''', '["agent_error"]'),
    ("permission.allow", ["Bash(git *)", 'Say("ø")'], '["Bash(git *)"]', '["Bash(git *)", "Say(\\"ø\\")"]'),
    ("ui.vim", True, "theme = 'dark'\n", "theme = 'dark'\nvim = true\n"),
    ("permission.deny", [], 'allow = ["Bash(git *)"]\n', 'allow = ["Bash(git *)"]\ndeny = []\n'),
    ("ui.theme", None, "theme = 'dark'\n", ""),
    ("ui.permission_mode", None, 'permission_mode = "auto"   # my mode\n', ""),
    ("model", "y", '"x" # why', '"y" # why'),
])
def test_one_setting_changes_and_every_other_byte_stays(name, value, old, new):
    for text in (FILE, FILE.replace("\n", "\r\n")):
        was, now = (part if text is FILE else part.replace("\n", "\r\n") for part in (old, new))
        changed = TomlDocument(text).edit(name.split("."), value)
        assert changed == text.replace(was, now, 1)
        assert TomlDocument(changed).lookup(name.split("."))[1] == (MISSING if value is None else value)


def test_a_table_that_is_not_there_is_added_at_the_end_and_an_empty_file_begins_with_it():
    assert TomlDocument(FILE).edit(("sandbox", "profile"), "strict") == FILE + '\n[sandbox]\nprofile = "strict"\n'
    assert TomlDocument("").edit(("ui", "vim"), False) == "[ui]\nvim = false\n"
    assert TomlDocument("a = 1").edit(("ui", "vim"), False) == "a = 1\n\n[ui]\nvim = false\n"
    assert TomlDocument("[ui]").edit(("ui", "vim"), False) == "[ui]\nvim = false\n"
    assert TomlDocument("a = 1").edit(("ui", "vim"), None) == "a = 1"
    assert TomlDocument("[b]\nc = 1\n").edit(("a",), 2) == "a = 2\n[b]\nc = 1\n"


def test_what_cannot_be_changed_alone_is_left_alone():
    for text in ('ui = { permission_mode = "auto" }\n', 'ui.theme = "x"\n'):
        with pytest.raises(ValueError):
            TomlDocument(text).edit(("ui", "vim"), True)
    with pytest.raises(ValueError):
        TomlDocument("ui = [broken")
    assert TomlDocument('ui.vim = true\n').edit(("ui", "vim"), False) == "ui.vim = false\n"
    assert TomlDocument('"ui"."vim" = true\n').edit(("ui", "vim"), False) == '"ui"."vim" = false\n'
