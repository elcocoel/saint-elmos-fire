"""The card an agent asks the user with, on the real page: its question and its answers are in view together.

    .venv/bin/python -m pytest apps/fire/tests/e2e/test_request_card_page.py

One engine without Orca, with the stand-in Claude Code (``fake_claude.py``: no app, no account, no model) that asks with very
long contents: a command with many arguments beside it, a plan, a form with thirteen fields and an app's long words; and with a
server and a tool whose names are one long word.
``request_card_e2e.mjs`` looks at each in a low window, in a narrow split pane and on a phone, also with its keyboard up.
``REQUEST_CARD_SHOTS``: where the pictures go.
"""
from __future__ import annotations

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


def test_a_cards_question_and_answers_are_in_view_together(tmp_path):
    from fire_engine.connections import Library

    if not (APP / "dist/index.html").is_file():
        pytest.skip(f"{APP / 'dist'} is not built")
    with _folder() as folder, made_up_model(folder / "work", tmp_path / "model.jsonl") as model:
        work = folder / "work"
        program, env = every_connection.install("claude-code", folder / "apps" / "claude-code", work, model)
        status, said = Library(folder).connect("claude-code", program=str(program))
        assert status == 200, said
        recipe = folder / "homes" / "claude-code.json"
        entry = json.loads(recipe.read_text())
        entry["recipe"]["env"].update(env)
        recipe.write_text(json.dumps(entry))
        (folder / "own").mkdir()
        with _engine(PORT, tmp_path / "engine", folder, orca=False, FIRE_USER_FOLDER=str(work), HOME=str(folder / "own")) as base:
            plan = tmp_path / "plan.json"
            plan.write_text(json.dumps({"base": base, "app": "claude-code", "cards": CARDS, "shots": os.environ.get("REQUEST_CARD_SHOTS")}))
            seen = subprocess.run(["node", str(Path(__file__).with_name("request_card_e2e.mjs")), str(plan)], cwd=ROOT, capture_output=True, text=True, timeout=600)
    print(seen.stdout[-20000:])
    print(seen.stderr[-4000:], file=sys.stderr)
    assert seen.returncode == 0, f"request_card_e2e.mjs failed; the engine's log is in {tmp_path}"
