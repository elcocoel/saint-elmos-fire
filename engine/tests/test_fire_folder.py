"""An agent with no folder of its own starts in ~/Fire, never in the home folder (macOS asks for every protected place
in a folder an agent scans: iCloud Drive, Music, Documents, Downloads, Contacts, Calendar)."""

from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path

import pytest

from fire_engine import acp_agents, connection_setup, fire_folder as fire_folder_module
from fire_engine.fire_folder import fire_folder
from test_acp_table import ROWS
from test_connections import _program, root  # noqa: F401  (the fixture and helper)


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A clean install: a home folder with no Fire folder in it, and no override."""
    monkeypatch.delenv("FIRE_USER_FOLDER", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    assert not (tmp_path / "Fire").exists()
    return tmp_path


def test_the_fire_folder_is_made_when_first_needed_and_is_in_the_home_folder(home):
    folder = fire_folder()
    assert folder == home / "Fire" and folder.is_dir()
    assert fire_folder() == folder, "asked again, it is the same folder"
    (folder / "kept.txt").write_text("x")
    assert (fire_folder() / "kept.txt").exists(), "never emptied or replaced"


def test_a_folder_that_cannot_be_made_is_never_the_home_folder(home):
    (home / "Fire").write_text("a file is in the way")
    assert fire_folder() not in (home, home / "Fire")


def _ran_in(log: Path) -> list[tuple[str, str]]:
    return [tuple(line.split(" ", 1)) for line in log.read_text().splitlines()]


def test_every_spawn_and_new_session_uses_the_fire_folder_and_none_the_home(root, home, monkeypatch):
    """The ACP bridge process, a chat made with no folder, the sign-in probe."""
    from fire_engine.acp_home import AcpHome
    from fire_engine import acp_home

    cwds = root / "cwds"
    monkeypatch.setenv("FAKE_ACP_CWDS", str(cwds))
    monkeypatch.setenv("FAKE_ACP_LOG", str(root / "log"))
    monkeypatch.setenv("FAKE_ACP_CLOSE", "1")
    monkeypatch.setenv("FAKE_ACP_ARGV", json.dumps(["--no-auto-update", *ROWS["copilot"]["launch"]]))
    program = _program(root, "copilot", "fake_acp.py")
    assert asyncio.run(connection_setup.account("copilot", program)) == (None, None)  # a probe: process + session/new

    monkeypatch.setenv("FAKE_ACP_ARGV", json.dumps(ROWS["hermes"]["launch"]))
    program = _program(root, "hermes", "fake_acp.py")

    class Host:
        states, requests = {}, {}
        def add_channel(self, channel, state): self.states[channel] = state
        def emit(self, channel, action): return action
        def add_session(self, summary): pass
        def spawn(self, work): return asyncio.create_task(work)

    async def run():
        client = acp_home.AcpClient()
        try:
            await client.start(program, dict(os.environ), agent="hermes")
            chat_home = AcpHome(Host(), client, "hermes", root / "sessions.json")
            await chat_home.start()
            await chat_home.create_session(None, {"channel": "ahp-session:/one"})  # no working directory given
        finally:
            await client.close()

    asyncio.run(run())
    ran = _ran_in(cwds)
    assert {kind for kind, _ in ran} == {"process", "session"} and [kind for kind, _ in ran].count("session") == 2, ran  # the probe's and the chat's
    fire = os.path.realpath(home / "Fire")
    assert {where for _, where in ran} == {fire}, ran
    assert os.path.realpath(home) not in {where for _, where in ran}


def test_a_chat_pointed_at_a_folder_still_opens_there(root, home, monkeypatch, tmp_path):
    from fire_engine.acp_home import AcpHome
    from fire_engine import acp_home

    cwds = root / "cwds"
    monkeypatch.setenv("FAKE_ACP_CWDS", str(cwds))
    program = _program(root, "hermes", "fake_acp.py")
    monkeypatch.setenv("FAKE_ACP_ARGV", json.dumps(ROWS["hermes"]["launch"]))
    mine = tmp_path / "my-project"
    mine.mkdir()

    class Host:
        states, requests = {}, {}
        def add_channel(self, channel, state): self.states[channel] = state
        def emit(self, channel, action): return action
        def add_session(self, summary): pass

    async def run():
        client = acp_home.AcpClient()
        try:
            await client.start(program, dict(os.environ), agent="hermes")
            chat_home = AcpHome(Host(), client, "hermes", root / "sessions.json")
            await chat_home.create_session(None, {"channel": "ahp-session:/two", "workingDirectories": [mine.as_uri()]})
        finally:
            await client.close()

    asyncio.run(run())
    assert ("session", os.path.realpath(mine)) in _ran_in(cwds)


def test_the_terminal_setup_starts_in_the_fire_folder(home, monkeypatch):
    seen = []
    async def outside(*argv, **kw):  # Linux: the terminal opens outside Fire, from the Fire folder
        seen.append(kw.get("cwd"))
        return 0
    monkeypatch.setattr(connection_setup.desktop, "open_outside", outside)
    monkeypatch.setattr(connection_setup.shutil, "which", lambda name, path=None: "/bin/true" if name == "xdg-terminal-exec" else None)
    monkeypatch.setattr(connection_setup.sys, "platform", "linux")
    asyncio.run(connection_setup.open_vendor_terminal(["/bin/true"], {}))
    assert seen == [home / "Fire"]

    script = []
    async def fake_command(*args, **kw):
        script.append(Path(args[-1]).read_text())
        return 0, "", ""
    monkeypatch.setattr(connection_setup.sys, "platform", "darwin")
    monkeypatch.setattr(connection_setup, "command", fake_command)
    asyncio.run(connection_setup.open_vendor_terminal(["/bin/true"], {}))
    assert f"cd {home / 'Fire'}\n" in script[0] and f"cd {home}\n" not in script[0]


def test_the_source_has_no_agent_start_in_the_home_folder():
    """A new spawn that takes the home folder fails here: the places that start an agent or a bridge name the Fire folder."""
    server = Path(fire_folder_module.__file__).parent
    for name in ("acp_client.py", "acp_home.py", "connection_setup.py", "first_run.py"):
        assert "Path.home()" not in (server / name).read_text(), name
    bridge = (server.parent / "connections" / "claude-code" / "bridge.py").read_text()
    assert "TALK_FOLDER" not in bridge  # it makes no chat by itself; a new one opens in the folder Fire names


def test_the_probe_commands_start_in_the_fire_folder(root, home, monkeypatch):
    cwds = root / "cwd"
    script = root / "bin" / "pwd-probe"
    script.parent.mkdir(exist_ok=True)
    script.write_text(f"#!/bin/sh\npwd -P >> {cwds}\n")
    script.chmod(0o700)
    asyncio.run(connection_setup.command(str(script)))
    assert cwds.read_text().strip() == os.path.realpath(home / "Fire")


@pytest.mark.parametrize("action", ["sign-in", "retry", "install"])
def test_a_check_that_keeps_giving_the_same_answer_is_asked_less_and_less(action):
    """Copilot's check started its process five times in 30 s: now a waiting answer is asked at 15 s, 30 s, 60 s, then
    every 2 minutes."""
    delays = [connection_setup.recheck_delay(action, repeats) for repeats in range(6)]
    assert delays == [15, 30, 60, 120, 120, 120]
    clock, asks = 0.0, []
    for repeats in range(100):
        asks.append(clock)
        clock += connection_setup.recheck_delay(action, repeats)
        if clock > 30:
            break
    assert len([t for t in asks if t <= 30]) <= 2, "at most two starts in the first 30 s"
    assert connection_setup.recheck_delay("waiting-code", 0) == 4, "a sign-in the person is finishing is checked soon"
    assert connection_setup.recheck_delay("waiting-code", 9) == 20


def test_the_setup_asks_an_unchanged_app_less_often_and_a_press_starts_over(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(connection_setup.time, "monotonic", lambda: now[0])
    setup = connection_setup.ConnectionSetup(type("H", (), {"library": None, "orca_home": None, "homes": {}})())
    seen = []
    for _ in range(4):
        setup._set("copilot", "sign-in")
        seen.append(setup.next_check["copilot"] - now[0])
    assert seen == [15, 30, 60, 120]
    setup._set("copilot", "retry")
    assert setup.next_check["copilot"] - now[0] == 15, "a new answer starts over"


def test_a_sign_in_the_person_is_finishing_is_looked_at_every_second_or_two(monkeypatch):
    """Setup's page two: after the press, Fire notices the sign-in within a second or two (two where the check starts the
    app itself), one check at a time, for five minutes; then the slower pace above."""
    now = [1000.0]
    monkeypatch.setattr(connection_setup.time, "monotonic", lambda: now[0])
    setup = connection_setup.ConnectionSetup(type("H", (), {"library": None, "orca_home": None, "homes": {}})())
    setup.signing["claude-code"] = now[0] + connection_setup.SIGNING_WINDOW
    setup.signing["copilot"] = now[0] + connection_setup.SIGNING_WINDOW
    for _ in range(4):
        setup._set("claude-code", "sign-in")
        assert setup.next_check["claude-code"] - now[0] == 1
        setup._set("copilot", "sign-in")
        assert setup.next_check["copilot"] - now[0] == 2, "Copilot's check starts its own process"
    setup.signing["codex"] = now[0] + connection_setup.SIGNING_WINDOW
    setup._set("codex", "sign-in")
    setup.jobs["claude-code"] = object()  # a check still running: the tick starts no second one
    now[0] += 5
    started = []
    monkeypatch.setattr(setup, "_job", lambda key, coroutine: (started.append(key), coroutine.close()))
    setup.tick()
    assert "claude-code" not in started and "codex" in started
    now[0] += connection_setup.SIGNING_WINDOW
    setup._set("copilot", "sign-in")
    assert setup.next_check["copilot"] - now[0] >= 15, "after the window, the usual pace"


def test_setup_recommends_one_app():
    rows = lambda *pairs: [{"id": i, "state": s, "action": a} for i, s, a in pairs]
    assert connection_setup.recommended(rows(("codex", "available", "sign-in"), ("claude-code", "available", "sign-in"))) == "claude-code"
    assert connection_setup.recommended(rows(("claude-code", "available", "sign-in"), ("cursor", "available", None))) == "cursor", \
        "one already signed in comes first"
    assert connection_setup.recommended(rows(("codex", "connected", None), ("claude-code", "available", None))) == "codex"
    assert connection_setup.recommended(rows(("orca", "available", "install"))) == "orca"
    assert connection_setup.recommended([]) is None
