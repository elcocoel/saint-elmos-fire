"""Fire set up from outside, its rules (``outside_setup.py``) and the command's words (``setup_command.py``), with a
stand-in for the connections. The whole of it on real engines: ``test_setup_command_engine.py``."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import editions, first_run, language_addon, outside_setup, setup_command
from fire_engine.connection_setup import NAMES, REASONS
from fire_engine.homes.said import BUTTON

PRESS = {"x-fire-action": "1"}
AGENT = {**PRESS, "authorization": "Bearer agent"}


class Library:
    shipped: dict = {}


class Homes:
    library = Library()
    orca_home = None


class Connections:
    """ConnectionSetup as outside_setup uses it: three apps, none connected; ``signed_out`` ones ask for their sign-in."""

    def __init__(self) -> None:
        self.homes, self.pending, self.jobs = Homes(), {}, {}
        self.connected, self.signed_out, self.asked, self.signing, self.next_check = set(), set(), [], {}, {}
        self.here = {"codex", "claude-code", "opencode"}
        self.tools = lambda _key: None

    async def listing(self):
        return [{"id": key, "name": NAMES[key], "state": "connected" if key in self.connected else "available",
                 **({"action": self.pending[key][0], "reason": REASONS[self.pending[key][0]]} if key in self.pending else
                    {} if key in self.connected else {"action": "connect" if key in self.here else "install"})}
                for key in ("codex", "claude-code", "opencode", "hermes")]

    def _owned(self, key):
        return key in self.connected

    def _program(self, key):
        return f"/scratch/{key}" if key in self.here else None

    def _missing_action(self, key, here):
        return "install"

    async def connect(self, key):
        self.asked.append(key)
        if key in self.signed_out:
            self.pending[key] = ("sign-in", REASONS["sign-in"])
        else:
            self.pending.pop(key, None)
            self.connected.add(key)
        return 200, {"ok": True}

    resume = connect

    async def cancel(self, key):
        self.pending.pop(key, None)

    def _schedule(self):
        pass

    def changed(self):
        pass


def plan(choice, _language=None, add_on=None):
    if choice not in ("light", "better"):
        raise outside_setup.Refused(400, "unknown-voice", voices=["light", "better"])
    return {"id": choice, "label": choice.title(), "box": "kitten", "boxes": ["core", "kitten"], "models": ["kitten"], "need": ["en"],
            "pipeline": "kitten_unified_pvad", "bytes": 1_300_000_000, "error": None, "addOn": bool(add_on)}


@pytest.fixture
def fire(tmp_path, monkeypatch):
    """One engine's outside setup: its connections, its routes, and what its press starts downloading."""
    monkeypatch.setattr(outside_setup, "voice_plan", plan)
    monkeypatch.setattr(outside_setup, "rescan", lambda: None)
    monkeypatch.setattr(first_run, "remembered", lambda *a, **k: None)
    monkeypatch.setattr(first_run.voice_boxes, "BOX_LIST", ())  # a fresh machine, whatever voices this one has
    monkeypatch.setattr(language_addon, "_path", lambda: tmp_path / "state/language_addon.json")
    monkeypatch.setattr(editions, "current", lambda: "alpha")
    kept = []
    monkeypatch.setattr(first_run, "remember", lambda *a, **k: kept.append((a, k)))
    monkeypatch.setattr(outside_setup.OutsideSetup, "_download",
                        lambda self: {"state": "coming", "error": None, "percent": 4, "talks": False})

    class Fire:
        def __init__(self):
            self.connections, self.started, self.kept, self.state = Connections(), [], kept, tmp_path / "state"
            self.restart()

        def restart(self):
            self.outside = outside_setup.OutsideSetup(self.state, self.connections)
            app = FastAPI()
            self.outside.mount(app)

            async def start(boxes):
                self.started.append(list(boxes))
                return []
            app.state.start_voice_boxes = start
            self.page = TestClient(app)
            self.page.__enter__()

        def press(self, app, voice="light", headers=AGENT, **more):
            answer = self.page.post("/api/first-run/outside", json={"app": app, "voice": voice, **more}, headers=headers)
            return answer.status_code, answer.json()

        def look(self):
            return self.page.get("/api/first-run/outside").json()

    made = Fire()
    yield made
    made.page.__exit__(None, None, None)


def settle(fire, state):
    for _ in range(50):
        if fire.look()["connection"]["state"] == state:
            return fire.look()
    raise AssertionError(fire.look())


@pytest.mark.parametrize("app", ["codex", "claude-code"])
def test_one_press_connects_the_app_named_and_starts_its_voice(fire, app):
    assert fire.look()["state"] == "none" and not fire.outside.holds()
    assert fire.press(app)[0] == 200
    now = settle(fire, "connected")
    assert now["state"] == "done" and now["recent"] and fire.outside.holds()
    assert fire.connections.asked == [app] and fire.started == [["core", "kitten"]]
    assert len(fire.kept) == 1, "kept as setup's own page keeps its pick"


def test_only_this_machines_own_callers_may_press(fire):
    assert fire.press("codex", headers={})[0] == 403
    assert fire.press("codex", headers={**PRESS, "origin": "https://elsewhere.example"})[0] == 403
    assert fire.look()["state"] == "none"


def test_the_language_add_on_comes_with_the_press_that_asks_for_it(fire):
    """Asked for, it is kept on with the press, before the downloads start; the choice stays with this setup."""
    assert editions.languages_left_out()
    fire.connections.signed_out.add("codex")
    assert fire.press("codex", addOn=True)[1]["addOn"] is True
    assert language_addon.record() == {"wanted": True, "on": True} and not editions.languages_left_out()
    assert fire.press("codex", addOn=False)[1]["addOn"] is True, "the one on its way stays"
    assert fire.press("codex", addOn="yes")[0] == 400


def test_after_the_first_setup_a_press_changes_nothing(fire):
    fire.press("codex"), settle(fire, "connected")
    before = fire.outside.path.read_text()
    assert fire.press("codex", "better")[0] == 200
    status, body = fire.press("claude-code")
    assert status == 409 and body["code"] == "already-set-up" and body["connected"] == "Codex"
    fire.restart()
    assert fire.press("claude-code")[0] == 409 and fire.press("codex")[0] == 200
    assert fire.outside.path.read_text() == before and fire.connections.asked == ["codex"] and len(fire.started) == 1


def test_a_fire_set_up_in_its_own_window_is_left_alone(fire, monkeypatch):
    fire.connections.connected.add("opencode")
    assert fire.press("claude-code")[1]["connected"] == "OpenCode"
    fire.connections.connected.clear()
    monkeypatch.setattr(first_run, "is_fresh", lambda *a, **k: False)  # a voice brought there, no app
    assert fire.press("claude-code")[1] == {"ok": False, "code": "already-set-up", "connected": None}
    assert fire.connections.asked == [] and fire.started == [] and not fire.outside.path.exists()


def test_what_cannot_be_set_up_is_refused_before_anything_starts(fire):
    status, body = fire.press("clippy")
    assert status == 404 and {row["id"] for row in body["here"]} == {"codex", "claude-code", "opencode"}
    assert fire.press("hermes")[1]["code"] == "app-missing"
    assert fire.press("codex", "loud")[1]["code"] == "unknown-voice"
    assert fire.connections.asked == [] and fire.started == [] and not fire.outside.path.exists()


def test_a_sign_in_waits_for_the_person_and_another_app_may_take_over(fire):
    fire.connections.signed_out.add("codex")
    fire.press("codex")
    found = settle(fire, "step")["connection"]
    assert found["action"] == "sign-in" and found["command"] == "/scratch/codex login"
    assert "codex" in fire.connections.signing, "Fire connects it by itself once they are done"
    assert fire.press("claude-code", "better")[0] == 200
    now = settle(fire, "connected")
    assert now["app"]["id"] == "claude-code" and now["voice"] == "light", "the voice on its way stays"


def test_a_cut_setup_gives_the_page_back_until_the_command_runs_again(fire):
    fire.connections.signed_out.add("codex")
    fire.press("codex"), settle(fire, "step")
    fire.connections.pending.clear()
    fire.restart()
    assert fire.look()["state"] == "left" and not fire.outside.holds()
    fire.connections.signed_out.clear()
    assert fire.press("codex")[0] == 200 and settle(fire, "connected")["state"] == "done"


# ── the command's own words ──


def going(**changes):
    return {"ok": True, "state": "going", "app": {"id": "codex", "name": "Codex"}, "voice": "light", "label": "Light", "bytes": 1.3e9,
            "connection": {"state": "connecting"},
            "download": {"state": "coming", "error": None, "percent": 4, "talks": False}, **changes}


@pytest.fixture
def run(monkeypatch, capsys):
    monkeypatch.setattr(setup_command, "PATIENCE_S", 0.05)
    monkeypatch.setattr(setup_command, "LOOK_S", 0.01)

    def go(*args, before=None, answer=None):
        def call(method, path, body=None, timeout=15.0):
            if answer is None:
                raise setup_command.NotReady("closed")
            return (200, before or {"state": "none"}) if method == "GET" and before is not False else answer
        monkeypatch.setattr(setup_command, "call", call)
        return setup_command.main(list(args)), capsys.readouterr().out
    return go


ASK = ("--app", "codex", "--voice", "light")


def test_the_exit_code_is_0_only_with_the_app_connected(run, monkeypatch):
    done = going(state="done", connection={"state": "connected"})
    code, said = run(*ASK, answer=(200, done))
    assert code == 0 and "Codex is connected" in said and "voice is downloading (4%, 1.3 GB in all)" in said
    assert "can start a chat in Fire whenever they like" in said
    code, said = run(*ASK, before={"state": "done"}, answer=(200, done))
    assert code == 0 and "Nothing was changed" in said and "still" not in said
    assert run(*ASK, before={"state": "done"}, answer=(200, {**done, "connection": {"state": "stopped"}}))[0] == 1
    code, said = run(*ASK, before=False, answer=(200, going()))
    assert code == 3 and "run the same command again" in said
    assert run(*ASK)[0] == 3  # Fire closed, or still preparing
    for action, words in (("sign-in", "sign in to Codex"), ("retry", "run the same command again"), ("quota", "usage limit")):
        code, said = run(*ASK, answer=(200, going(connection={"state": "step", "action": action, "reason": REASONS[action]})))
        assert code == 1 and words in said, said
    # An app that can't connect: the sentence setup shows, its button named as this command, and the machine's words.
    refused = {"state": "step", "action": "retry", "reason": BUTTON["unsafe"].format(name="Codex"), "details": "codex waiting: Not started: homes\nFire 1, here"}
    code, said = run(*ASK, answer=(200, going(connection=refused)))
    assert code == 1 and "still connecting" not in said
    assert "Other accounts on this computer can change Codex’s connection" in said and "then run the same command again." in said
    assert "press Try again" not in said and "  codex waiting: Not started: homes" in said
    code, said = run(*ASK, answer=(200, going(connection={"state": "failed", "reason": ""})))
    assert code == 1 and "Fire doesn’t know why" in said
    monkeypatch.setattr(setup_command, "PATIENCE_S", 0.0)
    code, said = run(*ASK, answer=(200, going(connection={"state": "connecting", "reason": "Codex didn’t start. Fire is trying again."})))
    assert code == 3 and "Codex is still connecting. Codex didn’t start. Fire is trying again." in said
    assert run(*ASK, answer=(409, {"code": "already-set-up", "connected": "OpenCode"}))[0] == 1
    assert run("--voice", "light")[0] == 2


def test_the_microphone_line_promises_no_question_the_system_may_not_ask(monkeypatch, capsys):
    """Linux, and Windows for desktop apps, never ask: the same words must be true on every system."""
    monkeypatch.setattr(setup_command, "voice_lines", lambda state: None)
    assert setup_command.finished({"app": {"name": "Codex"}}, already=False) == 0
    said = capsys.readouterr().out
    assert "If the system asks whether Fire may use the microphone, they press Allow." in said
    assert "the system asks whether" not in said.replace("If the system asks whether", "")


def test_an_app_that_did_not_take_fires_window_is_said_once_it_is_known(run, fire, monkeypatch, capsys):
    said = "Fire couldn’t add fire_window to OpenCode’s settings, so only chats started in Fire can use Fire’s window."
    fire.connections.tools = lambda key: {"state": "failed", "said": said} if key == "opencode" else None
    fire.press("opencode")
    assert settle(fire, "connected")["tools"]["said"] == said
    done = going(state="done", connection={"state": "connected"})
    assert said in run(*ASK, answer=(200, {**done, "tools": {"state": "failed", "said": said}}))[1]
    assert "couldn’t add" not in run(*ASK, answer=(200, {**done, "tools": None}))[1]
    # Connected, the app's settings not looked at yet: the command waits for that answer, and no longer than its patience.
    for later, told in (({"state": "failed", "said": said}, True), ({"state": "coming"}, False)):
        answers = iter([{"state": "none"}, {**done, "tools": {"state": "coming"}}])
        monkeypatch.setattr(setup_command, "call", lambda *a, _later=later, _answers=answers, **k: (200, next(_answers, {**done, "tools": _later})))
        assert setup_command.main(list(ASK)) == 0
        assert (said in capsys.readouterr().out) is told


def test_the_sizes_show_the_add_on_and_the_same_line_comes_back_with_it(run):
    here = {"voices": [{"id": "light", "bytes": 1_253_418_811, "addOnBytes": 868_000_000, "error": None},
                       {"id": "better", "bytes": 4_758_024_839, "addOnBytes": 868_000_000, "error": None}],
            "languageAddOn": {"languages": ["Danish", "Hindi", "Turkish", "Swahili"], "ticked": True}}
    code, said = run("--voice", before=False, answer=(200, here))
    assert code == 0 and "light: 1.3 GB" in said and "better: 4.8 GB" in said
    assert "adds Danish, Hindi, Turkish, Swahili: 868 MB on top" in said and "Fire brings it here" in said
    code, said = run(*ASK, "--no-language-add-on", before=False, answer=(200, going(addOn=False)))
    assert code == 3 and "--voice light --no-language-add-on" in said
    code, said = run(*ASK, "--language-add-on", before=False, answer=(200, going(addOn=False)))
    assert "The language add-on stays out" in said


def test_on_windows_the_lines_to_run_work_in_powershell_too(run, monkeypatch):
    from fire_engine import desktop_platform

    monkeypatch.setenv(setup_command.SELF_ENV, r"C:\Users\Ana Reis\Fire\connect\setup.cmd")
    code, said = run(*ASK, before=False, answer=(200, going()))
    assert code == 3 and r'"C:\Users\Ana Reis\Fire\connect\setup.cmd" --app codex --voice light' in said and "In PowerShell, type &" in said
    assert r'setup.cmd" --voice' in run("--voice")[1]
    monkeypatch.setenv(setup_command.SELF_ENV, "/fire/connect/setup")
    assert "PowerShell" not in run(*ASK, before=False, answer=(200, going()))[1]
    assert desktop_platform.command_line([r"C:\apps\codex.cmd", "login"], windows=True) == r"C:\apps\codex.cmd login"
    assert desktop_platform.command_line(["/my apps/codex", "login"], windows=False) == "'/my apps/codex' login"


def test_the_launcher_runs_by_itself(tmp_path):
    """As the engine writes it, from a plain shell: no engine package, no environment."""
    programs = setup_command.programs(tmp_path, "http://127.0.0.1:9")
    (name, text), = programs.items()
    target = tmp_path / "connect" / name
    target.parent.mkdir()
    target.write_text(text)
    target.chmod(0o700)
    run = subprocess.run([str(target), "--help"], capture_output=True, text=True, timeout=30, cwd="/",
                         env={"PATH": os.environ["PATH"], **({"SYSTEMROOT": os.environ["SYSTEMROOT"]} if "SYSTEMROOT" in os.environ else {})})
    assert run.returncode == 0 and "--voice" in run.stdout, run.stderr


def test_the_sizes_include_the_packages_fire_itself_still_needs(monkeypatch):
    """The window's own Python gets its turn packages with the first voice: their bytes are in the total."""
    from fire_engine.boxes import libraries

    sizes = {}
    for missing in ((), ("turn",)):
        monkeypatch.setattr(libraries, "missing_for", lambda *a, _m=missing, **k: _m)
        sizes[missing] = first_run.installation_plan(["core", "kitten"], True, ["core", "kitten"])["totalBytes"]
    assert sizes[("turn",)] - sizes[()] > 10_000_000


@pytest.mark.parametrize("answer, state, line", [
    # The command says what the one answer says (voice_ready.py), never a state of its own.
    ({"state": "downloading", "percent": 40, "works": None}, "coming", "The Better voice is downloading (40%, 300 MB in all). Until it is ready, chats work in text."),
    ({"state": "downloading", "percent": 40, "works": {"id": "kitten", "name": "Light"}}, "coming",
     "The Better voice is downloading (40%, 300 MB in all). Fire already listens, and speaks with the Light voice until then."),
    ({"state": "checking", "percent": None, "works": None}, "coming", "The Better voice has downloaded and is being checked. Until it is ready, chats work in text."),
    ({"state": "ready", "percent": None, "works": None}, "ready", "The Better voice is ready."),
    ({"state": "failed", "percent": None, "works": None, "error": "HTTP 404"}, "failed", "The Better voice didn't download: HTTP 404"),
    ({"state": "missing", "percent": None, "works": None}, "failed", "The Better voice didn't download: It was stopped."),
])
def test_the_command_says_what_the_one_answer_says(tmp_path, monkeypatch, answer, state, line):
    from fire_engine import setup_command, voice_ready

    asked = []
    monkeypatch.setattr(voice_ready, "answer", lambda pipeline, language: asked.append(pipeline) or {"error": None, **answer})
    outside = outside_setup.OutsideSetup(tmp_path, Connections())
    outside.record = {"voice": "better", "pipeline": "chatterbox_unified_pvad"}
    download = outside._download()
    assert download["state"] == state and asked == ["chatterbox_unified_pvad"]
    said = []
    monkeypatch.setattr(setup_command, "say", said.append)
    setup_command.voice_lines({"download": download, "label": "Better", "bytes": 300_000_000})
    assert said[0] == line
