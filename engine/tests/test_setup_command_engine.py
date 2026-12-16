"""Fire set up from outside, whole: the ``setup`` command an AI runs, a real engine with the app's own guard (its agent
token), Fire's page in a headless window, and stand-ins for the agent apps, on an empty data folder.

Nothing real is touched (test_fresh_start_engine.py's world: scratch home, no connection off this machine, no program
from outside the scratch). So no voice arrives here: every download fails or waits, as on a machine with a slow
connection. Opt in with ``FIRE_ENGINE_E2E=1`` and a built page (``npm run build``). ``FIRE_SETUP_OUTPUT=<folder>`` keeps
exactly what the AI sees in each case."""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from fire_engine import connection_setup
from test_fresh_start_engine import APPS, ENGINE, FAKES, World, until

ROOT = ENGINE.parent
DIST = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist")
pytestmark = [pytest.mark.skipif(sys.platform != "darwin", reason="the Mac first"),
              pytest.mark.skipif(not os.environ.get("FIRE_ENGINE_E2E"), reason="real engines: set FIRE_ENGINE_E2E=1"),
              pytest.mark.skipif(not (DIST / "index.html").is_file(), reason="Fire's page isn't built")]
SECRET = "scratch-session-secret"
#: A stand-in that chats: any_agent.py for the app's own commands, the bridge tests' fake for its chat protocol.
BOTH = """#!{python}
import os, sys
first = sys.argv[1:2]
alone = "app-server" not in sys.argv and first in (["auth"], ["mcp"], ["exec"], ["-c"], ["-v"]) or "--print" in sys.argv and "stream-json" not in sys.argv
if sys.argv[1:] == ["auth", "status"] and os.path.exists(os.environ["HOME"] + "/claude-signed-out"):
    print('{{"loggedIn": false}}'); raise SystemExit(1)
os.environ["FAKE_LOG"] = {log!r}
script = {fakes!r} + ("/any_agent.py" if alone else "/{fake}")
exec(compile(open(script).read(), script, "exec"))
"""


class Outside(World):
    def __init__(self, name: str) -> None:
        super().__init__(name)
        self.window, self.more = None, {}
        for program in ("claude", "codex"):
            (self.home / "bin" / program).write_text(BOTH.format(
                python=sys.executable, fakes=str(FAKES), fake=f"fake_{program}.py", log=str(self.home / f"{program}.jsonl")))

    def env(self) -> dict:
        return {**super().env(), "FIRE_SESSION_SECRET": SECRET, "FIRE_EDITION": "alpha", "FIRE_WEB_DIST": str(DIST),
                "FIRE_SYSTEM_LANGUAGES": "en-US", **self.more}

    def call(self, method: str, path: str, body: dict | None = None) -> tuple[int, object]:
        import urllib.error
        import urllib.request

        request = urllib.request.Request(self.base + path, method=method, data=json.dumps(body or {}).encode() if method == "POST" else None,
                                         headers={"content-type": "application/json", "origin": self.base, "x-fire-action": "1",
                                                  "cookie": f"fire_session={SECRET}"})
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, json.loads(answer.read() or b"{}")
        except urllib.error.HTTPError as refused:
            return refused.code, json.loads(refused.read() or b"{}")

    def open_window(self, *more: str) -> None:
        out = open(self.home / "window.log", "ab")
        self.window = subprocess.Popen(["node", str(ROOT / "apps/fire/tests/e2e/outside_setup_page.mjs"), self.base, SECRET, *more], stdout=out, stderr=subprocess.STDOUT, cwd=ROOT)
        until(lambda: self.seen(), 30, "Fire's window", self)

    def seen(self) -> list[dict]:
        path = self.home / "window.log"
        return [json.loads(line) for line in path.read_text().splitlines() if line.startswith("{")] if path.exists() else []

    def close_window(self) -> None:
        window, self.window = self.window, None
        if window is not None:
            window.terminate()
            try:
                window.wait(10)
            except subprocess.TimeoutExpired:
                window.kill()

    def setup(self, *args: str) -> tuple[int, str, float]:
        """The command as an AI runs it: a plain shell, none of Fire's environment."""
        began = time.monotonic()
        run = subprocess.run([str(self.fire / "connect/setup"), *args], capture_output=True, text=True, timeout=60,
                             env={"HOME": str(self.home), "PATH": "/usr/bin:/bin"}, cwd="/")
        took = time.monotonic() - began
        shown = run.stdout + run.stderr
        with open(self.home / "said.log", "a") as out:
            out.write(f"$ setup {' '.join(args)}\n{shown}[exit {run.returncode}, {took:.1f} s]\n\n")
        return run.returncode, shown, took

    def finish(self) -> None:
        self.close_window()
        if keep := os.environ.get("FIRE_SETUP_OUTPUT"):
            target = Path(keep) / self.name
            target.mkdir(parents=True, exist_ok=True)
            for name in ("said.log", "window.log", "engine-1.log", "watched.log", "codex.jsonl", "claude.jsonl", "apps.log"):
                if (self.home / name).exists():
                    shutil.copy(self.home / name, target)
        super().finish()


@pytest.fixture
def world(request):
    made = Outside(request.node.name)
    yield made
    made.finish()


def nothing_by_itself(world: Outside, talks: bool = True) -> None:
    """No chat, no message to any app, no microphone, no setup chat: those are the person's."""
    time.sleep(2)
    asked = [json.loads(line) for program in ("codex", "claude") if (world.home / f"{program}.jsonl").exists()
             for line in (world.home / f"{program}.jsonl").read_text().splitlines()]
    assert bool(asked) is talks and not [row for row in asked if row.get("method") in ("turn/start", "thread/start") or row.get("type") == "user"], asked
    assert not any(made in row.get("words", "") for row in world.seen() for made in ("Talk to", "Fire check")), world.seen()[-1]["words"]
    assert not any(row.get("mic") for row in world.seen()) and "Say hello" not in world.seen()[-1]["words"]
    if not hasattr(connection_setup, "claude_first_reply"):  # the engine's own check message, where it still has one
        assert world.did()["messages"] == []


def see_through(world: Outside, *args: str) -> str:
    """The command, run again while it says to."""
    said = ""
    for _ in range(4):
        code, shown, took = world.setup(*args)
        assert took < 30, "never long enough for an AI app to cut it"
        said += shown
        if code != 3:
            assert code == 0, said
            return said
    raise AssertionError(said)


#: The app ids the command takes (setup's apps, connection_setup.NAMES).
APP_IDS = ("orca", "codex", "claude-code", "hermes", "cursor", "opencode")


@pytest.mark.parametrize("app", APP_IDS)
def test_setups_page_where_the_line_was_copied_shows_the_setup_as_it_happens(world, app):
    """The line is the same for every app and choice; what the AI then runs is this command, with what the person said."""
    cursor = world.home / "bin/cursor-agent"  # the stand-in speaks its chat protocol as it does the others'
    shutil.copy(world.home / "bin/opencode", cursor)
    world.more["CURSOR_CLI"] = str(cursor)
    world.start()
    world.open_window("copy")
    line = until(lambda: next((row["copied"] for row in world.seen() if "copied" in row), None), 60, "the copied line", world)
    assert line == ("Set up Fire on this computer using https://www.elementarycomplexity.com/fire/install.md. First tell me what it "
                    "downloads and changes, ask me Light or Better, and wait for my answer.")
    did = world.did()
    assert did["downloads listed"] == [] and did["settings files"] == [] and did["messages"] == [], "a copy begins nothing"
    asked = ("--app", app, "--voice", "light", "--language-add-on") if app == "codex" else ("--app", app, "--voice", "better", "--no-language-add-on")
    if app == "orca":  # no Orca runs in this world: it says so, and what the person does next
        code = 3
        while code == 3:
            code, said, _ = world.setup(*asked)
        assert code == 1 and "Orca isn't connected yet" in said, said
        assert world.call("GET", "/api/first-run/outside")[1]["state"] == "going"
        return
    assert "is connected to Fire" in see_through(world, *asked)
    until(lambda: world.rows()[app]["state"] == "connected", 10, f"{app} connected", world)
    # The page the line was copied on stays, and shows it.
    until(lambda: "Connected" in world.seen()[-1]["page"], 15, "the page to show the app connected", world)
    assert world.seen()[-1]["setup"] is True
    voices = ["whisper", "unified", "kitten"] if app == "codex" else ["unified", "kitten", "chatterbox"]
    assert set(voices) <= set(world.did()["downloads listed"]) and ("chatterbox" in world.did()["downloads listed"]) is (app != "codex")
    assert world.get("/api/language-add-on")["languageAddOn"]["on"] is (app == "codex")
    nothing_by_itself(world, talks=app in ("codex", "claude-code"))


@pytest.mark.parametrize("app,program", [("codex", "codex"), ("claude-code", "claude")])
def test_the_command_sets_fire_up_with_setups_page_open(world, app, program):
    world.start()
    world.open_window()
    until(lambda: world.seen()[-1]["setup"], 20, "setup's page to open by itself", world)
    code, shown, _ = world.setup("--voice")
    assert code == 0 and "light: 1" in shown and "better: 4" in shown and " GB" in shown
    assert world.did()["downloads listed"] == [] and not (world.fire / "state/outside_setup.json").exists()

    said = see_through(world, "--app", app, "--voice", "better")
    assert "is connected to Fire" in said and "can start a chat in Fire whenever they like" in said
    until(lambda: not world.seen()[-1]["setup"], 10, "setup's page to close", world)
    did = world.did()
    assert [box for box in did["downloads listed"] if box != "core"][:3] == ["unified", "kitten", "chatterbox"]
    nothing_by_itself(world)
    others = set(APPS) - {app}
    assert all(world.rows()[other]["state"] == "available" for other in others if other in world.rows())

    before = (world.fire / "state/outside_setup.json").read_text()
    code, shown, _ = world.setup("--app", app, "--voice", "better")
    assert code == 0 and "already set up" in shown and "Nothing was changed" in shown
    code, shown, _ = world.setup("--app", "opencode", "--voice", "light")
    assert code == 1 and "already set up" in shown and world.rows()["opencode"]["state"] == "available"
    assert (world.fire / "state/outside_setup.json").read_text() == before
    for path in ("connect", "disconnect", "action/retry"):  # the old refusal of an agent stands
        token = (world.fire / "agent-token").read_text().strip()
        refused = subprocess.run(["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "-X", "POST", "-H", "x-fire-action: 1", "-H",
                                  f"authorization: Bearer {token}", f"{world.base}/api/homes/claude-code/{path}"], capture_output=True, text=True)
        assert refused.stdout == "403"


def test_the_voice_is_still_downloading_when_it_says_done(world):
    world.more["WATCHED_SLOW"] = "12"
    world.start()
    world.open_window()
    said = see_through(world, "--app", "codex", "--voice", "light")
    assert "Codex is connected" in said and "The Light voice is downloading" in said and "chats work in text" in said
    code, shown, _ = world.setup("--app", "codex", "--voice", "light")
    assert code == 0 and "Nothing was changed" in shown and "voice is downloading" in shown


def test_an_app_that_needs_its_sign_in(world):
    (world.home / "codex-signed-out").touch()
    world.start()
    world.open_window()
    code, shown, _ = world.setup("--app", "codex", "--voice", "light")
    assert code == 1 and "sign in to Codex" in shown and "login" in shown
    (world.home / "codex-signed-out").unlink()  # the person signs in; Fire sees it by itself
    until(lambda: world.call("GET", "/api/first-run/outside")[1]["state"] == "done", 60, "Codex to connect by itself", world)
    assert not any(row["setup"] for row in world.seen()[-3:])
    code, shown, _ = world.setup("--app", "codex", "--voice", "light")
    assert code == 0 and "already set up with Codex" in shown


def test_an_unknown_app_a_missing_one_and_no_window(world):
    (world.home / "bin/claude").unlink()
    world.start()
    code, shown, _ = world.setup("--app", "clippy", "--voice", "light")
    assert code == 1 and "no built-in connection called clippy" in shown and "codex (Codex)" in shown
    code, shown, _ = world.setup("--app", "claude-code", "--voice", "light")
    assert code == 1 and "Claude Code isn't ready on this machine" in shown
    assert world.did()["downloads listed"] == [] and not (world.fire / "state/outside_setup.json").exists()
    code, shown, took = world.setup("--app", "codex", "--voice", "light")
    assert code == 0 and "Codex is connected" in shown  # no window needed
    world.stop(signal.SIGKILL)
    code, shown, _ = world.setup("--app", "codex", "--voice", "light")
    assert code == 3 and "isn't answering yet" in shown
    world.start()
    world.open_window()  # opened after it all: no setup page
    time.sleep(2)
    assert not any(row.get("setup") for row in world.seen())
    until(lambda: world.rows()["codex"]["state"] == "connected", 30, "Codex to come back", world)
    code, shown, _ = world.setup("--app", "codex", "--voice", "light")
    assert code == 0 and "already set up with Codex" in shown


def test_cut_short_before_the_app_connected_the_same_command_carries_on(world):
    (world.home / "codex-signed-out").touch()
    world.start()
    assert world.setup("--app", "codex", "--voice", "light")[0] == 1
    world.stop(signal.SIGKILL)
    (world.home / "codex-signed-out").unlink()
    world.start()
    assert world.get("/api/first-run")["fresh"] is True, "with nothing connected, setup's page is there again"
    said = see_through(world, "--app", "codex", "--voice", "light")
    assert "Codex is connected" in said and world.get("/api/first-run")["fresh"] is False


def test_a_fire_set_up_in_its_own_window_is_left_alone(world):
    world.start()
    assert world.call("POST", "/api/first-run/start", {"home": "opencode"})[0] == 200
    until(lambda: world.rows()["opencode"]["state"] == "connected", 60, "OpenCode to connect", world)
    code, shown, _ = world.setup("--app", "codex", "--voice", "light")
    assert code == 1 and "already set up with OpenCode" in shown
    assert world.rows()["codex"]["state"] == "available" and world.did()["downloads listed"] == []


def test_an_app_that_refuses_fires_window_is_said_by_the_command_and_on_its_tile(world):
    """Its entry couldn't be added: the app is connected all the same, and both say it in one sentence."""
    program = world.home / "bin/opencode"
    program.rename(program.with_name("opencode-itself"))
    program.write_text('#!/bin/sh\n[ "$1" = mcp ] && { echo "no" >&2; exit 1; }\nexec "$0-itself" "$@"\n')
    program.chmod(0o755)
    world.start()
    world.open_window("copy")
    until(lambda: any("copied" in row for row in world.seen()), 60, "the copied line", world)
    said = see_through(world, "--app", "opencode", "--voice", "light", "--no-language-add-on")
    sentence = "Fire couldn’t add fire_window to OpenCode’s settings, so only chats started in Fire can use Fire’s window."
    assert said.count(sentence) == 1 and "OpenCode is connected to Fire." in said, said
    until(lambda: sentence in world.seen()[-1]["page"], 15, "the page to say it", world)
