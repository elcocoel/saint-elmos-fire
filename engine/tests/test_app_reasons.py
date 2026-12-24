"""Why an app refused reaches the person in the app's own words, whichever connection it came through; what belongs in a
log stays there, and the general sentence stands instead. And a scheduled job is asked for with one form for every app."""
from __future__ import annotations

import asyncio
import json
import runpy
import sys
from pathlib import Path

import pytest

from saint_elmo_kit import schedule_form
from saint_elmo_kit.host import RpcError
from saint_elmo_kit.plain_error import app_reason

CONNECTIONS = Path(__file__).resolve().parents[1] / "connections"
GENERAL = "The app did not confirm the change."
SCHEDULE = ("Invalid schedule 'whenever'. Use:\n  - Interval: '30m', 'every 2h' (recurring)\n"
            "  - Cron: '0 9 * * *' (cron expression)")


@pytest.mark.parametrize("words, line", [
    ("Worktree side already exists.", "Worktree side already exists."),
    (ValueError("This folder is not trusted."), "This folder is not trusted."),
    (json.dumps({"error": {"message": "Unknown column."}}), "Unknown column."),
    ("The folder /tmp/a_b/work is not there.", "The folder /tmp/a_b/work is not there."),
    (SCHEDULE, "Invalid schedule 'whenever'. Use: Interval: '30m', 'every 2h' (recurring); Cron: '0 9 * * *' (cron expression)"),
    # for a log
    (None, GENERAL), ("", GENERAL), ("HTTP 500", GENERAL), ("not_found", GENERAL),
    ("sqlite: disk I/O error at 0x7f", GENERAL), ("task t_0a1b2c3d is closed", GENERAL),
    ("Invalid request: unknown variant `thread/start`", GENERAL), ("TypeError: x is undefined", GENERAL), ("word " * 90, GENERAL),
])
def test_an_apps_reason_or_the_general_sentence(words, line):
    assert app_reason(words, GENERAL) == line


@pytest.fixture
def hermes(monkeypatch, tmp_path):
    """Hermes' connection, with its own program played by a script that answers `answer`."""
    folder = CONNECTIONS / "hermes"
    monkeypatch.syspath_prepend(str(folder))
    names = {path.stem for path in folder.glob("*.py")}
    kept = {name: sys.modules.pop(name) for name in names & sys.modules.keys()}
    home_type = runpy.run_path(str(folder / "bridge.py"))["HermesHome"]
    home = home_type.__new__(home_type)
    home.profiles, home.data_root, home.told = (lambda: {"default": "Default"}), tmp_path.resolve(), tmp_path / "told.json"
    script = tmp_path / "hermes.py"

    async def program():
        return [sys.executable, str(script)]

    def answer(value):
        script.write_text(f"import json, sys\njson.dump(json.load(sys.stdin), open({str(home.told)!r}, 'w'))\n"
                          f"print({json.dumps(json.dumps(value))})\n")

    home.native_program, home.answer = program, answer
    yield home
    for name in names:
        sys.modules.pop(name, None)
    sys.modules.update(kept)


def schedule(home, **form):
    return asyncio.run(home.cron(None, {"operation": "schedule", "arguments": {
        "profile": "hermes~group/default", "name": "Tides", "prompt": "Read the tides.", **form}}))


@pytest.mark.parametrize("form, expression", [
    ({"frequency": "weekdays", "clock": "09:30"}, "30 9 * * 1-5"),
    ({"frequency": "daily", "clock": "07:05"}, "5 7 * * *"),
    ({"frequency": "weekly", "clock": "18:00", "weekDay": "0"}, "0 18 * * 0"),
    ({"frequency": "hourly", "minute": "15"}, "15 * * * *"),
    ({"frequency": "custom", "cron": "every 2h"}, "every 2h"),  # Hermes reads more than cron
])
def test_hermes_is_given_the_forms_schedule(hermes, form, expression):
    hermes.answer({"result": {"id": "new"}})
    assert schedule(hermes, **form, paused=True) == {"id": "hermes~cron/default/new"}
    assert json.loads(hermes.told.read_text())["arguments"] == {
        "name": "Tides", "prompt": "Read the tides.", "paused": True, "schedule": expression}


def test_hermes_says_which_schedules_it_takes(hermes):
    hermes.answer({"status": 400, "message": "Hermes could not confirm the scheduled job change.", "said": SCHEDULE})
    with pytest.raises(RpcError, match="Invalid schedule 'whenever'. Use: Interval"):
        schedule(hermes, frequency="custom", cron="whenever")


@pytest.mark.parametrize("form", [{}, {"frequency": "daily", "clock": "25:00"}, {"frequency": "custom", "cron": " "},
                                  {"frequency": "daily", "clock": "09:00", "repeat": "3"}])
def test_a_schedule_that_is_none_never_reaches_hermes(hermes, form):
    with pytest.raises(RpcError):
        schedule(hermes, **form)
    assert not hermes.told.exists()


def test_orca_and_the_apps_read_one_form():
    from fire_engine import orca_pages
    for form in ({"frequency": "weekdays", "clock": "09:30"}, {"frequency": "hourly", "minute": "5"}, {"frequency": "custom", "cron": "0 9  * * 1"}):
        assert orca_pages.cron(form) == schedule_form.cron(form)


def test_claude_codes_refusal_keeps_its_words(tmp_path):
    parts = runpy.run_path(str(CONNECTIONS / "claude-code/claude_sections.py"))
    program = tmp_path / "claude"
    program.write_text("#!/bin/sh\necho 'Plugin \"tides\" is not installed.' >&2\nexit 1\n")
    program.chmod(0o755)
    with pytest.raises(ValueError) as refused:
        asyncio.run(parts["cli_run"](str(program), tmp_path, "plugin", "enable", "tides"))
    assert app_reason(refused.value.said, GENERAL) == 'Plugin "tides" is not installed.'
