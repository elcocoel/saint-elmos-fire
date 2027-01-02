"""An app's to-do list, in one form whatever app sends it (saint_elmo_kit/task_list.py), and in view for all of a long turn."""
import json
import sys
from pathlib import Path

import pytest

from fire_engine.homes.chat import page_of
from fire_engine.lane import live_page
from fire_engine.orca_chat import normalize_item
from fire_engine.task_lists import _steps, told_list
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


def test_claude_code_tells_its_list_one_step_at_a_time(its_own):
    """Its tools' own answers, as Claude Code 2.1.358 gave them: live and in its transcript they are the same."""
    list_after, todo = its_own("claude-code", "todo_list").list_after, {}

    def after(name, answer, **given):
        part = list_after(todo, name, given, answer)
        return part and [(step["title"], step["status"]) for step in part["_meta"][TASKS]["steps"]]
    moved = lambda key, was, now: {"success": True, "taskId": key, "updatedFields": ["status"], "statusChange": {"from": was, "to": now}}
    assert after("TaskCreate", {"task": {"id": "1", "subject": "Read it"}}) == [("Read it", "pending")]
    assert after("TaskCreate", {"task": {"id": "2", "subject": "Say it"}}) == [("Read it", "pending"), ("Say it", "pending")]
    assert after("TaskUpdate", moved("1", "pending", "in_progress")) == [("Read it", "in_progress"), ("Say it", "pending")]
    assert after("TaskUpdate", {"success": True, "taskId": "2", "updatedFields": ["subject"]}, subject="Tell it")[1] == ("Tell it", "pending")
    assert after("TaskUpdate", {"success": False, "taskId": "9", "updatedFields": [], "error": "Task not found"}) is None
    assert after("TaskList", {"tasks": [{"id": "1", "subject": "Read it", "status": "in_progress", "blockedBy": []},
                                        {"id": "2", "subject": "Tell it", "status": "pending", "blockedBy": []}]}) is None
    assert after("TaskUpdate", moved("1", "in_progress", "completed")) == [("Read it", "completed"), ("Tell it", "pending")]
    assert after("TaskUpdate", {**moved("2", "pending", "deleted"), "updatedFields": ["deleted"]}) == [("Read it", "completed")]
    assert after("Read", "text") is None


def test_a_long_turns_list_stays_in_view():
    words = [{"kind": "markdown", "id": f"m{n}", "content": "…"} for n in range(40)]
    items = page_of({"turns": [], "activeTurn": _turn(tasks_part(STEPS), *words)})["items"]
    assert len(items) == 31 and items[0]["body"]["input"] == SAID
    assert items[0]["sequence"] is None and "turnScope" not in items[0]  # moves no row, and ends no reply being read aloud
    items = page_of({"turns": [], "activeTurn": _turn(*words, tasks_part(STEPS))})["items"]
    assert len(items) == 30 and items[-1]["body"]["kind"] == "tasks"


def test_the_finished_steps_come_in_the_order_they_were_finished():
    """Of the list's earlier states in the chat, also of those the page is not given; else in the app's order."""
    states = [("in_progress", "pending", "pending"), ("in_progress", "pending", "completed"), ("completed", "in_progress", "completed")]
    told = [[{"content": words, "status": status} for words, status in zip(("Read", "Count", "Say"), state)] for state in states]
    words = [{"kind": "markdown", "id": f"m{n}", "content": "…"} for n in range(40)]
    listed = lambda *parts: [item["body"] for item in page_of({"turns": [], "activeTurn": _turn(*parts)})["items"] if item["body"]["kind"] == "tasks"][-1]
    parts = [tasks_part(steps) for steps in told]
    assert listed(*parts, *words)["finished"] == listed(*parts[:2], *words, parts[2])["finished"] == ["Say", "Read"]
    assert "finished" not in listed(parts[2])  # nothing tells
    assert "finished" not in listed(*parts, tasks_part([{"content": "Read", "status": "completed"}, {"content": "Say", "status": "pending"}]))

    def orcas(*bodies):
        items = [{"itemId": f"c{n}", "sequence": n, "revision": 1, "body": body} for n, body in enumerate(bodies)]
        return normalize_item(live_page({"items": {item["itemId"]: item for item in items}})["items"][-1])["orca"]["body"]
    calls = [{"kind": "tool-call", "name": "TodoWrite", "state": "completed", "input": json.dumps({"todos": steps})} for steps in told]
    assert orcas(*calls)["finished"] == ["Say", "Read"]
    frames = [{"kind": "status", "text": "", "providerFrame": {"provider": "codex", "kind": "notification:turn/plan/updated", "payload": {
        "head": json.dumps({"plan": [{"step": step["content"], "status": step["status"]} for step in steps]}), "truncated": False}}} for steps in told]
    assert orcas(*frames)["finished"] == ["Say", "Read"]


def test_orcas_own_list_comes_whole_and_stays_in_view():
    todos = {"todos": [{"content": "Read it " * 40, "status": "pending"}] * 20}
    call = {"itemId": "c", "sequence": 0, "revision": 1, "body": {"kind": "tool-call", "name": "TodoWrite", "state": "completed", "input": todos}}
    rows = {f"m{n}": {"itemId": f"m{n}", "sequence": n, "revision": 1, "body": {"kind": "message", "role": "assistant", "blocks": []}} for n in range(1, 41)}
    assert json.loads(normalize_item(call)["orca"]["body"]["input"]) == todos
    page = live_page({"items": {"c": call, **rows}})
    assert [item["itemId"] for item in page["items"]][0] == "c:list" and len(page["items"]) == 31
    assert normalize_item(page["items"][0])["orca"]["body"]["input"] == todos


def _call(n, name, given, said, **more):
    return {"itemId": f"c{n}", "sequence": n, "revision": 2, **more,
            "body": {"kind": "tool-call", "name": name, "input": given, "state": "completed", "output": {"head": said, "truncated": False}}}


def test_claude_codes_list_through_orca_is_read_from_its_steps():
    """The calls as Orca 1.4.329 passes them on: Claude Code 2.1.358's own sentences."""
    calls = [_call(1, "TaskCreate", {"subject": "Read it"}, "Task #1 created successfully: Read it"),
             _call(2, "TaskCreate", {"subject": "Say it"}, "Task #2 created successfully: Say it"),
             _call(3, "TaskUpdate", {"taskId": "1", "status": "completed"}, "Updated task #1 status"),
             _call(4, "TaskUpdate", {"taskId": "9", "status": "completed"}, "Task not found"),
             _call(5, "TaskCreate", {"subject": "A helper's"}, "Task #3 created successfully: A helper's", agentId="a")]
    told = told_list(_steps(calls))
    assert told["itemId"] == "c3:tasks" and told["body"]["input"]["steps"] == [
        {"title": "Read it", "status": "completed"}, {"title": "Say it", "status": "pending"}]
    words = [{"itemId": f"m{n}", "sequence": n, "body": {"kind": "message", "role": "assistant", "blocks": []}} for n in range(6, 50)]
    near = live_page({"items": {item["itemId"]: item for item in calls}, "told": told})["items"]
    assert near[-1] is told
    far = live_page({"items": {item["itemId"]: item for item in [*calls, *words]}, "told": told})["items"]
    assert [(item["itemId"], item["sequence"]) for item in far if item["body"]["kind"] == "tasks"] == [("c3:tasks:list", None)]
    both = [*calls[:2], _call(3, "TaskUpdate", {"taskId": "2", "status": "completed"}, "Updated task #2 status"),
            _call(4, "TaskUpdate", {"taskId": "1", "status": "completed"}, "Updated task #1 status")]
    assert told_list(_steps(both))["body"]["finished"] == ["Say it", "Read it"]
    again = _steps([*calls, _call(60, "TaskCreate", {"subject": "New"}, "Task #1 created successfully: New")])
    assert [step["title"] for step in told_list(again)["body"]["input"]["steps"]] == ["New"]


def test_claude_codes_web_search_through_orca_has_its_links():
    said = 'Web search results for query: "sails"\n\nLinks: [{"title":"How a sail is cut","url":"https://example.org/cut"}]\n\nOne page was found.'
    view = normalize_item(_call(1, "WebSearch", {"query": "sails"}, said))
    assert view["orca"]["body"]["webSearchResults"] == [{"title": "How a sail is cut", "url": "https://example.org/cut"}]


def test_claude_codes_edit_through_orca_stands_at_its_own_lines():
    edit = _call(1, "Edit", {"file_path": "/w/bus.txt", "old_string": "18:00", "new_string": "18:20"}, "The file /w/bus.txt has been updated.")
    lines = [" five", "-Last bus: 18:00", "+Last bus: 18:20", " seven"]
    edit["body"]["editPatch"] = {"filePath": "/w/bus.txt", "hunks": [{"oldStart": 5, "oldLines": 3, "newStart": 5, "newLines": 3, "lines": lines}]}
    view = normalize_item(edit)
    patch = "@@ -5,3 +5,3 @@\n" + "\n".join(lines) + "\n"
    assert view["kind"] == "diff" and view["orca"]["body"] == {
        "kind": "diff", "path": "/w/bus.txt", "patch": {"head": patch, "truncated": False, "byteLength": len(patch)}}
    new = _call(2, "Write", {"file_path": "/w/new.txt", "content": "a\n"}, "File created successfully at: /w/new.txt")
    assert normalize_item(new)["orca"]["body"]["name"] == "Write"
    edit["body"]["state"] = "failed"
    assert normalize_item(edit)["kind"] == "tool-call"


def test_a_call_a_rule_turned_away_through_orca_says_claudes_sentence_once():
    said = "Permission to use Bash with command rm -rf it has been denied."
    call = _call(1, "Bash", {"command": "rm -rf it"}, said)
    call["body"]["state"] = "failed"
    assert normalize_item(call)["orca"]["body"]["refused"] == said
    frame = {"provider": "claude", "kind": "message:system:permission_denied", "payload": {"head": '{"tool_use_id":"c1"}'}}
    again = {"itemId": "n", "sequence": 2, "body": {"kind": "status", "tone": "error", "text": said, "providerFrame": frame}}
    assert normalize_item(again)["orca"]["body"] == {"kind": "said"}
    other = {**again, "body": {**again["body"], "text": "The classifier said no."}}
    assert normalize_item(other)["orca"]["body"]["providerFrame"] == frame
    call["body"]["output"] = "rm: it: Permission denied"
    assert "refused" not in normalize_item(call)["orca"]["body"]
