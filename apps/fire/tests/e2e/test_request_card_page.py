"""The card an agent asks the user with, on the real page: its question and its answers are in view together.

    .venv/bin/python -m pytest apps/fire/tests/e2e/test_request_card_page.py

One engine without Orca, with the stand-in Claude Code (``fake_claude.py``: no app, no account, no model) that asks with very
long contents: a command with many arguments beside it, a plan, a form with thirteen fields and an app's long words; and with a
server and a tool whose names are one long word.
``request_card_e2e.mjs`` looks at each in a low window, in a narrow split pane and on a phone, also with its keyboard up.
``REQUEST_CARD_SHOTS``: where the pictures go.

A second look, in Chromium and WebKit: a double-click and a double tap answer what they began on, once: a question, a question of
two steps, and a permission with another one waiting behind it. A third, on a made-up page: the workers' prompts over the
message box, whose Allow, Not now and Show can bring another prompt to the same place.
"""
from __future__ import annotations

import contextlib
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from test_same_as_orca import APP, ROOT, _engine, _folder
import every_connection
from test_acp_recordings import made_up_model

PORT = int(os.environ.get("FIRE_REQUEST_CARD_PORT", "8889"))
COMMAND = "\n".join(f"cp notes/page-{n:02}.md archive/page-{n:02}.md" for n in range(1, 61))
MANY = {f"p{n:02}": f"Value number {n} of the call, with some words behind it" for n in range(1, 41)}
PLAN = "# Move the pages\n\n" + "\n".join(f"{n}. Move page {n}, then check its links." for n in range(1, 51))
WORDS = " ".join(["Each of these facts is on the last page of your account."] * 12)
FIELDS = ["Paper", "Name", "Email", "Street", "City", "Postcode", "Country", "Phone", "Cover title", "Size", "Pages", "Gift wrap", "Note"]
FORM = {"type": "object", "properties": {f"f{n}": {"type": "string", "title": title} for n, title in enumerate(FIELDS)}}
FORM["properties"]["f0"]["enum"] = [f"Paper number {n}" for n in range(1, 16)]

SERVER = "acme/notes_and_pages_of_every_team_in_the_whole_company_archive_server"
TOOL = "archive/find_every_page_that_links_to_this_one_and_move_them_all_to_the_archive"


def _asks(name: str, given: dict) -> str:
    return "ASKS_TOOL " + json.dumps({"name": name, "input": given})


CARDS = {"two long contents": _asks("Bash", {"command": COMMAND, "description": "Copy every page", **MANY}),
         "a plan": _asks("ExitPlanMode", {"plan": PLAN}),
         # one word without a space, as a server may name its tool, and its own name as long
         "a long name": _asks(f"mcp__{SERVER}__{TOOL}", {"page": "https://notes.example/plan"}),
         "a form": "SERVER_ASKS " + json.dumps({"mode": "form", "message": WORDS, "requested_schema": FORM})}


#: The stand-in Claude Code, which also asks for two permissions at once ("ASKS_TWO") and writes each answer it gets to a file.
ASKS_TWO = """
import json, sys, uuid
sys.path.insert(0, {folder!r})
import fake_claude as fake

plain_read, plain_ask = fake.read, fake.ask_cli

def heard(given, answer):
    with open({answers!r}, "a") as out:
        out.write(json.dumps({{"given": given, "answer": answer}}) + "\\n")

def ask_cli(request):
    out = plain_ask(request)
    heard(request.get("input"), out.get("response"))
    return out

def two(message):
    if "--replay-user-messages" in sys.argv:
        fake.send({{**message, "session_id": fake.SESSION, "isReplay": True}})
    waiting = {{}}
    for name in ("one", "two"):
        given, request = {{"command": f"touch {{name}}"}}, "cli_" + uuid.uuid4().hex[:8]
        tool, _ = fake.call("Bash", given, ask=False)
        waiting[request] = given
        fake.send({{"type": "control_request", "request_id": request, "request": {{
            "subtype": "can_use_tool", "tool_name": "Bash", "input": given, "tool_use_id": tool, "permission_suggestions": []}}}})
    while waiting and (answer := plain_read()) is not None:
        said = answer.get("response") or {{}}
        if answer.get("type") == "control_response" and said.get("request_id") in waiting:
            heard(waiting.pop(said["request_id"]), said.get("response"))
    fake.reply("both answered", [message["uuid"]] if message.get("uuid") else [])

def read():
    while (message := plain_read()) is not None:
        if message.get("type") != "user" or "ASKS_TWO" not in json.dumps(message["message"]["content"]):
            return message
        two(message)

fake.read, fake.ask_cli = read, ask_cli
fake.main()
"""


def _choice(question: str, *labels: str) -> dict:
    return {"question": question, "header": question.strip("?"), "multiSelect": False, "options": [{"label": label} for label in labels]}


DRINK, FOOD = _choice("Drink?", "Tea", "Coffee"), _choice("Food?", "Soup", "Bread")
PRESSES = {"one question": _asks("AskUserQuestion", {"questions": [DRINK]}),
           "two questions": _asks("AskUserQuestion", {"questions": [DRINK, FOOD]}),
           "two permissions": "ASKS_TWO"}


@contextlib.contextmanager
def _asking(tmp_path: Path, answers: Path):
    """An engine with the stand-in Claude Code connected."""
    from fire_engine.connections import Library

    if not (APP / "dist/index.html").is_file():
        pytest.skip(f"{APP / 'dist'} is not built")
    with _folder() as folder, made_up_model(folder / "work", tmp_path / "model.jsonl") as model:
        work = folder / "work"
        program, env = every_connection.install("claude-code", folder / "apps" / "claude-code", work, model)
        fake, own = ROOT / "engine/tests/fake_apps/fake_claude.py", tmp_path / "asks_two.py"
        own.write_text(ASKS_TWO.format(folder=str(fake.parent), answers=str(answers)))
        program.write_text(program.read_text().replace(str(fake), str(own)))
        status, said = Library(folder).connect("claude-code", program=str(program))
        assert status == 200, said
        recipe = folder / "homes" / "claude-code.json"
        entry = json.loads(recipe.read_text())
        entry["recipe"]["env"].update(env)
        recipe.write_text(json.dumps(entry))
        (folder / "own").mkdir()
        with _engine(PORT, tmp_path / "engine", folder, orca=False, FIRE_USER_FOLDER=str(work), HOME=str(folder / "own")) as base:
            yield base


def _play(tmp_path: Path, plan: Path) -> None:
    seen = subprocess.run(["node", str(Path(__file__).with_name("request_card_e2e.mjs")), str(plan)], cwd=ROOT, capture_output=True, text=True, timeout=600)
    print(seen.stdout[-20000:])
    print(seen.stderr[-4000:], file=sys.stderr)
    assert seen.returncode == 0, f"request_card_e2e.mjs failed; the engine's log is in {tmp_path}"


def _look(tmp_path: Path, **more) -> None:
    answers = tmp_path / "answers.jsonl"
    answers.touch()
    with _asking(tmp_path, answers) as base:
        plan = tmp_path / "plan.json"
        plan.write_text(json.dumps({"base": base, "app": "claude-code", "answers": str(answers), "shots": os.environ.get("REQUEST_CARD_SHOTS"), **more}))
        _play(tmp_path, plan)


def test_a_cards_question_and_answers_are_in_view_together(tmp_path):
    _look(tmp_path, cards=CARDS)


def test_a_double_click_answers_what_it_began_on_once(tmp_path):
    _look(tmp_path, presses=PRESSES)


def test_a_double_click_reaches_one_workers_prompt(tmp_path):
    plan = tmp_path / "plan.json"
    plan.write_text(json.dumps({"workers": True}))
    _play(tmp_path, plan)
