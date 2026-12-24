"""What Fire says of an app it can't reach: the app's name, what is wrong and the next step; nothing only Fire knows."""

import logging
import re

import pytest

from fire_engine.connection_setup import ConnectionSetup
from fire_engine.homes import said
from fire_engine.homes.supervisor import Home, Homes, last_log_line

INSIDE = re.compile(r"bridge|live file|recipe|socket|runtime|json|exit|code \d|\d+ ?s\b|[/\\]|\bid\b", re.I)


@pytest.mark.parametrize("words", [said.ICON, said.BUTTON])
def test_every_sentence_names_the_app_and_nothing_only_fire_knows(words):
    for why, sentence in words.items():
        assert "{name}" in sentence, why
        assert not INSIDE.search(sentence.format(name="Mango")), sentence
        if why not in ("again", "agent"):  # Fire or the app is at it already
            assert sentence.count(".") == 2 or why == "unsafe", f"{why}: what is wrong, then what to do"


@pytest.mark.parametrize("words,why", [
    ("RuntimeError: Codex isn't on this computer: no program", "missing"), ("Claude isn’t on this computer.", "missing"),
    ("401 Unauthorized", "sign-in"), ("You are not logged in", "sign-in"), ("Mango is signed out", "sign-in"), ("usage limit reached", "quota"),
    ("403 Forbidden", "access"), ("unknown command serve", "update"), ("Traceback: boom", "start"), ("", "start")])
def test_the_apps_own_words_say_what_is_wrong(words, why):
    assert said.cause(words, "start") == why


def test_a_start_is_judged_by_its_own_words_not_an_earlier_ones(tmp_path):
    log = tmp_path / "mango.log"
    log.write_text("FileNotFoundError: [Errno 2] No such file or directory: 'mango'\n")
    begun = log.stat().st_size
    with log.open("a") as more:
        more.write("Mango isn't on this computer: /x/mango\n")
    assert last_log_line(log, begun) == "Mango isn't on this computer: /x/mango"


def test_the_raw_reason_is_logged_each_time_it_changes_and_never_shown(tmp_path, caplog):
    caplog.set_level(logging.INFO)
    homes, home = Homes(tmp_path, tmp_path / "state"), Home("mango-2", {"name": "Mango"})
    homes._show(home, "unreachable", "silent", "Its bridge wrote no live file within 30 s (see /x/mango.log)")
    assert home.reason == "Mango didn’t answer. Click its icon on the rail to try again."
    homes._show(home, "unreachable", "silent", "Fire can't reach its bridge (refused)")
    homes._show(home, "unreachable", "silent", "Fire can't reach its bridge (refused)")
    assert caplog.text.count("no live file within 30 s") == 1 and caplog.text.count("(refused)") == 1
    assert home.as_json()["cause"] == "silent" and "bridge" not in str(home.as_json())


def test_what_is_wrong_stays_in_view_while_fire_tries_again(tmp_path):
    homes, home = Homes(tmp_path, tmp_path / "state"), Home("mango", {"name": "Mango"})
    homes._show(home, "starting")
    assert home.reason == ""
    homes._show(home, "unreachable", "silent", "x")
    homes._show(home, "starting")
    homes._show(home, "starting")
    assert home.reason == "Mango didn’t answer. Fire is trying again." and home.as_json()["cause"] == "silent"
    homes._show(home, "unreachable", "sign-in", "x")
    homes._show(home, "starting")
    assert home.reason == "Mango is signed out. Sign in to it, then click its icon on the rail."
    homes._show(home, "connected")
    homes._show(home, "starting")
    assert home.reason == "" and "cause" not in home.as_json()


def test_a_refused_read_says_the_apps_name_not_its_id(tmp_path):
    homes = Homes(tmp_path, tmp_path / "state")
    homes.homes["mango-2"] = Home("mango-2", {"name": "Mango"})
    assert homes.away("mango-2") == "Mango is not connected to Fire right now. Click its icon on the rail to see why."
    assert homes.away("my-app").startswith("My App is not connected to Fire right now.")  # a connected app looks for these words


@pytest.mark.parametrize("why,action,reason", [
    ("silent", "retry", "Codex didn’t answer. Try again."),
    ("start", "retry", "Codex didn’t start. Try again."),
    ("sign-in", "sign-in", "Codex is signed out. Sign in to bring its chats back."),
    ("missing", "install", "Codex isn’t on this computer. Install it to bring its chats back.")])
def test_a_connection_that_comes_with_fire_has_its_button_beside_the_sentence(tmp_path, monkeypatch, why, action, reason):
    homes = Homes(tmp_path, tmp_path / "state")
    setup = ConnectionSetup(homes)
    monkeypatch.setattr(setup, "_owned", lambda key: key == "codex")
    home = Home("codex", {"name": "Codex"})
    homes._show(home, "unreachable", why, "Its bridge exited with code 1")
    (row,) = [row for row in setup.rows([home.as_json()]) if row["id"] == "codex"]
    assert (row["action"], row["reason"]) == (action, reason) and "cause" not in row
