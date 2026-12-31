"""What Fire says of an app it can't reach: the app's name, what is wrong and the next step; nothing only Fire knows."""

import asyncio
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
        assert len(sentence.format(name="Mango").split()) <= 8 and not sentence.endswith("."), f"{why}: a few words"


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
    assert home.reason == "Mango didn’t answer. Press its icon"
    homes._show(home, "unreachable", "silent", "Fire can't reach its bridge (refused)")
    homes._show(home, "unreachable", "silent", "Fire can't reach its bridge (refused)")
    assert caplog.text.count("no live file within 30 s") == 1 and caplog.text.count("(refused)") == 1
    assert home.as_json()["cause"] == "silent" and "bridge" not in home.as_json()["reason"]
    assert "(refused)" in home.as_json()["details"]  # behind Copy only


def test_what_is_wrong_stays_in_view_while_fire_tries_again(tmp_path):
    homes, home = Homes(tmp_path, tmp_path / "state"), Home("mango", {"name": "Mango"})
    homes._show(home, "starting")
    assert home.reason == ""
    homes._show(home, "unreachable", "silent", "x")
    homes._show(home, "starting")
    homes._show(home, "starting")
    assert home.reason == "Mango didn’t answer. Trying again…" and home.as_json()["cause"] == "silent"
    homes._show(home, "unreachable", "sign-in", "x")
    homes._show(home, "starting")
    assert home.reason == "Sign in to Mango, then press its icon"
    homes._show(home, "connected")
    homes._show(home, "starting")
    assert home.reason == "" and "cause" not in home.as_json()


def test_a_refused_read_says_the_apps_name_not_its_id(tmp_path):
    homes = Homes(tmp_path, tmp_path / "state")
    homes.homes["mango-2"] = Home("mango-2", {"name": "Mango"}, state="unreachable")
    assert homes.away("mango-2") == "Mango isn’t connected. Press its icon"
    assert homes.away("my-app").endswith(said.AWAY.partition("}")[2])  # a connected app looks for these words


def test_a_press_is_asked_for_only_once_fire_has_given_up(tmp_path):
    """While Fire connects an app by itself, for whatever reason, a refused read says that it connects."""
    homes = Homes(tmp_path, tmp_path / "state")
    home = homes.homes["mango"] = Home("mango", {"name": "Mango"})
    press = "Mango isn’t connected. Press its icon"
    said_now = lambda: (homes.refusal("mango").coming, str(homes.refusal("mango")))  # noqa: E731
    assert said_now() == (True, "Connecting Mango.")  # its entry was just met
    homes._show(home, "starting")
    assert said_now() == (True, "Connecting Mango.")
    homes._show(home, "connected")
    assert said_now() == (True, "Connecting Mango.")  # its link was lost this moment
    homes._show(home, "starting", "again")
    assert said_now() == (True, "Mango stopped. Starting again…")
    for why, coming in (("silent", True), ("start", True), ("error", True), ("sign-in", False), ("missing", False)):
        homes._show(home, "unreachable", why)
        assert said_now() == (False, press)
        homes._show(home, "starting")
        assert homes.coming("mango") is coming and (str(homes.refusal("mango")) != press) is coming
    assert homes.refusal("papaya").coming is False
    (homes.homes_dir).mkdir(parents=True, exist_ok=True)
    (homes.homes_dir / "papaya.json").write_text("{}")
    assert str(homes.refusal("papaya")) == "Connecting Papaya."  # the engine has only just started


@pytest.mark.parametrize("why,action,reason", [
    ("silent", "retry", "Codex didn’t answer. Check it opens"),
    ("start", "retry", "Codex didn’t start. Check it opens"),
    ("unsafe", "retry", "Codex can’t start. Fire’s folder isn’t private"),
    ("sign-in", "sign-in", "Codex is signed out"),
    ("missing", "install", "Codex isn’t installed")])
def test_a_connection_that_comes_with_fire_has_its_button_beside_the_sentence(tmp_path, monkeypatch, why, action, reason):
    homes = Homes(tmp_path, tmp_path / "state")
    setup = ConnectionSetup(homes)
    monkeypatch.setattr(setup, "_owned", lambda key: key == "codex")
    home = Home("codex", {"name": "Codex"})
    homes._show(home, "waiting" if why == "unsafe" else "unreachable", why, "Its bridge exited with code 1")
    (row,) = [row for row in setup.rows([home.as_json()]) if row["id"] == "codex"]
    assert (row["action"], row["reason"]) == (action, reason) and "cause" not in row
    assert "Its bridge exited with code 1" in row["details"] and row["details"].splitlines()[-1].startswith("Fire ")


@pytest.mark.parametrize("exc,sentence", [
    (TimeoutError("30 s"), "OpenCode didn’t answer. Check it opens"), (FileNotFoundError(2, "gone"), "OpenCode didn’t start. Check it opens"),
    (RuntimeError("bad json"), "OpenCode gave an error. Check it works")])
def test_a_check_that_fails_says_which_way_and_keeps_the_programs_words_for_copy(tmp_path, exc, sentence):
    setup = ConnectionSetup(Homes(tmp_path, tmp_path / "state"))
    setup.pending["opencode"] = ("retry", setup._trouble("opencode", exc))
    (row,) = [row for row in setup.rows([]) if row["id"] == "opencode"]
    assert row["reason"] == sentence
    assert str(exc) in row["details"] and row["details"].splitlines()[-1].startswith("Fire ")


def test_a_program_that_ends_before_it_answers_didnt_start(tmp_path):
    from fire_engine import connection_setup

    program = tmp_path / "opencode"
    program.write_text("#!/bin/sh\necho 'config is broken' >&2\nexit 1\n")
    program.chmod(0o755)
    with pytest.raises(connection_setup.DidNotStart, match="config is broken"):
        asyncio.run(connection_setup.account("opencode", str(program)))


def test_every_sentence_has_a_short_one_for_setups_tile():
    assert set(said.SHORT) == set(said.ICON) | set(said.BUTTON)
    for words in (said.ICON, said.BUTTON):
        for why, sentence in words.items():
            assert said.short(sentence.format(name="Mango"), "Mango") == said.SHORT[why]
    for why, short in said.SHORT.items():
        assert len(short) <= 42 and not INSIDE.search(short), f"{why}: two lines of a tile"
    assert said.short(said.because(said.BUTTON["start"].format(name="Mango"), "No config."), "Mango") == said.SHORT["start"]
    assert said.short(said.trying("silent").format(name="Mango"), "Mango") == "Didn’t answer. Trying again…"
    assert said.short("Bring your chats here", "Mango") is None


#: What a Node program says on a Windows where a part it needs is missing.
NODE_CANT_LOAD = """node:internal/modules/cjs/loader:1920
  return process.dlopen(module, path.toNamespacedPath(filename));
                 ^

Error: The specified module could not be found.
\\\\?\\C:\\Users\\someone\\AppData\\Local\\app\\part.node
    at Object..node (node:internal/modules/cjs/loader:1920:18) {
  code: 'ERR_DLOPEN_FAILED'
}

Node.js v24.5.0
"""


@pytest.mark.parametrize("words,own", [
    ("bad CPU type in executable", "bad CPU type in executable"), ("Node 20 or later is needed.\n", "Node 20 or later is needed"),
    (NODE_CANT_LOAD, "The specified module could not be found"),
    (said.SILENT_END, ""), ("Traceback (most recent call last):\n  File x\nKeyError: 1", ""), ("x" * 81, "")])
def test_a_program_without_a_window_says_its_own_reason(words, own):
    assert said.own_reason(words) == own
    if own:
        assert said.short(said.TOOL_WHY.format(name="Mango", own=own), "Mango") == f"Didn’t start: {own}"


def test_windows_own_code_is_a_reason_and_no_word_is_none():
    assert said.ended_with(1) == said.ended_with(None) == said.ended_with(-6) == said.SILENT_END
    assert said.ended_with(0xC0000135) == "the system stopped it (0xc0000135)" and not said.own_reason(said.ended_with(0xC0000135))


@pytest.mark.parametrize("window,words,action,reason", [
    (False, "", "retry-install", "Pi didn’t start. Get it again"), (False, "Node 20 is needed.", "retry", "Pi didn’t start: Node 20 is needed"),
    (False, NODE_CANT_LOAD, "retry", "Pi didn’t start: The specified module could not be found"),
    (False, "Traceback (most recent call last):\n  File x\nKeyError: 1", "retry", "Pi didn’t start"),
    (False, said.ended_with(0xC0000135), "retry", "Pi didn’t start"),
    (True, "", "retry", "Pi didn’t start. Check it opens")])
def test_setup_says_what_to_do_with_a_program_that_doesnt_start(tmp_path, monkeypatch, window, words, action, reason):
    from fire_engine import connection_setup

    waits = []

    async def account(key, program, env=None, wait=connection_setup.ANSWER_S):
        waits.append(wait)
        raise connection_setup.DidNotStart(words or said.SILENT_END)

    monkeypatch.setattr(connection_setup, "account", account)
    monkeypatch.setattr(connection_setup, "_offered", lambda key: True)
    monkeypatch.setattr(connection_setup, "installs_here", lambda key: True)
    setup = ConnectionSetup(Homes(tmp_path, tmp_path / "state"))
    monkeypatch.setattr(setup, "_program", lambda key: "/fake/pi")
    monkeypatch.setattr(setup, "_windowless", lambda key: not window)
    monkeypatch.setattr(setup, "_schedule", lambda: None)
    asyncio.run(setup._check("pi"))
    (row,) = [row for row in setup.rows([]) if row["id"] == "pi"]
    assert (row["action"], row["reason"]) == (action, reason) and row["details"]
    assert row.get("step") == ("Get" if action == "retry-install" else None)
    setup.answered.add("/fake/pi")
    asyncio.run(setup._check("pi"))
    assert waits == [connection_setup.FIRST_ANSWER_S, connection_setup.ANSWER_S]


def test_an_app_whose_window_alone_is_here_needs_its_command_line_tool(tmp_path, monkeypatch):
    from fire_engine import connection_setup

    monkeypatch.setattr(connection_setup, "_offered", lambda key: True)
    monkeypatch.setattr(connection_setup, "_app_cell", lambda key: {"mb": 329})
    setup = ConnectionSetup(Homes(tmp_path, tmp_path / "state"))
    asyncio.run(setup.listing())
    here = {"id": "cursor", "name": "Grok Build", "agent": "cursor", "state": "available", "reason": "Install Grok Build to connect it."}
    (row,) = setup.rows([here])
    assert (row["action"], row["reason"], row["bytes"]) == ("install", "Needs its command-line tool", 329_000_000)
    setup._set("cursor", *setup._missing("cursor", False))  # nothing of it is here
    (row,) = setup.rows([])
    assert row["reason"] == "Install Grok Build to connect it here." and "bytes" not in row


@pytest.mark.parametrize("action", ["install", "retry-install"])
def test_a_button_that_brings_something_along_says_so_first(tmp_path, monkeypatch, action):
    from fire_engine import connection_setup

    monkeypatch.setattr(connection_setup, "_offered", lambda key: True)
    setup = ConnectionSetup(Homes(tmp_path, tmp_path / "state"))
    adds = {"bytes": 349_000_000, "with": ["Node.js"]}
    monkeypatch.setattr(connection_setup, "takes", lambda cell: adds if cell.get("needs") else {"bytes": 1})
    asyncio.run(setup.listing())
    setup._set("pi", action)
    (row,) = setup.rows([])
    assert {"bytes": row["bytes"], "with": row["with"]} == adds
