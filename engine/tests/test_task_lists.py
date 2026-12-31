"""An app's to-do list, in one form whatever app sends it (saint_elmo_kit/task_list.py), and in view for all of a long turn."""
import json
import sys
from pathlib import Path

import pytest

from fire_engine.homes.chat import page_of
from fire_engine.lane import live_page
from fire_engine.orca_chat import normalize_item
from saint_elmo_kit.task_list import TASKS, tasks_part

CONNECTIONS = Path(__file__).parents[1] / "connections"
STEPS = [{"id": "1", "content": "Read it", "status": "completed"}, {"id": "2", "content": "Count it", "status": "cancelled"},
         {"id": "3", "content": "Say it", "status": "in_progress"}]
SAID = {"steps": [{"title": "Read it", "status": "completed"}, {"title": "Count it", "status": "skipped"}, {"title": "Say it", "status": "in_progress"}]}


@pytest.fixture
def its_own(monkeypatch):
    def of(app, name):
        monkeypatch.syspath_prepend(str(CONNECTIONS / app))
        monkeypatch.delitem(sys.modules, name, raising=False)
        module = __import__(name)
        monkeypatch.delitem(sys.modules, name)
        return module
    return of


def _turn(*parts):
    return {"id": "t", "startedAt": "2026-12-30T10:00:00Z", "message": {"text": "go"}, "responseParts": [part for part in parts if part]}


def test_a_list_is_told_once_and_an_empty_one_takes_it_away():
    part = tasks_part(STEPS)
    assert part["_meta"][TASKS] == SAID
    assert tasks_part(STEPS, turns=[_turn(part), _turn()]) is None
    assert tasks_part([], turns=[_turn(part)])["_meta"][TASKS] == {"steps": []}
    assert tasks_part([{"title": 1}]) is None and tasks_part(None) is None


def test_codex_and_hermes_say_it_in_that_form(its_own):
    part = its_own("codex", "notices").of_message("turn/plan/updated", {"explanation": "Why", "plan": [{"step": "Read it", "status": "inProgress"}]})
    assert part["_meta"][TASKS] == {"steps": [{"title": "Read it", "status": "in_progress"}], "explanation": "Why"}
    gateway = its_own("hermes", "gateway_client")
    call = {"name": "tool_call", "arguments": json.dumps({"calls": [{"name": "todo_list", "arguments": {"todos": STEPS}}]})}
    kept = [{"role": "user", "content": "go"}, {"role": "assistant", "content": "", "tool_calls": [{"id": "c", "function": call}]},
            {"role": "tool", "tool_call_id": "c", "content": json.dumps({"todos": STEPS, "revision": 1})}]
    plans = [update["entries"] for update, _, _ in gateway.history(kept) if update["sessionUpdate"] == "plan"]
    assert [tasks_part(entries)["_meta"][TASKS] for entries in plans] == [SAID]


def test_a_long_turns_list_stays_in_view():
    words = [{"kind": "markdown", "id": f"m{n}", "content": "…"} for n in range(40)]
    items = page_of({"turns": [], "activeTurn": _turn(tasks_part(STEPS), *words)})["items"]
    assert len(items) == 31 and items[0]["body"]["input"] == SAID
    assert items[0]["sequence"] is None and "turnScope" not in items[0]  # moves no row, and ends no reply being read aloud
    items = page_of({"turns": [], "activeTurn": _turn(*words, tasks_part(STEPS))})["items"]
    assert len(items) == 30 and items[-1]["body"]["kind"] == "tasks"


def test_orcas_own_list_comes_whole_and_stays_in_view():
    todos = {"todos": [{"content": "Read it " * 40, "status": "pending"}] * 20}
    call = {"itemId": "c", "sequence": 0, "revision": 1, "body": {"kind": "tool-call", "name": "TodoWrite", "state": "completed", "input": todos}}
    rows = {f"m{n}": {"itemId": f"m{n}", "sequence": n, "revision": 1, "body": {"kind": "message", "role": "assistant", "blocks": []}} for n in range(1, 41)}
    assert json.loads(normalize_item(call)["orca"]["body"]["input"]) == todos
    page = live_page({"items": {"c": call, **rows}})
    assert [item["itemId"] for item in page["items"]][0] == "c:list" and len(page["items"]) == 31
    assert normalize_item(page["items"][0])["orca"]["body"]["input"] == todos
