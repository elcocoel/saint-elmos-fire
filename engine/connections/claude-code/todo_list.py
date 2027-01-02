"""Claude Code's to-do list, from what its list tools answer (``sdk-tools.d.ts``: TaskCreateOutput, TaskUpdateOutput,
TaskListOutput), live and in its transcript alike. It tells one step at a time; Fire's form is the whole list."""

from __future__ import annotations

import re

from saint_elmo_kit.task_list import tasks_part


def list_after(todo: dict[str, dict], name: str, tool_input: dict, answer) -> dict | None:
    """The chat's list after one call, as the turn's part; None when the call left it as it was. ``todo``: the chat's
    steps so far, by Claude Code's own ids, kept up here."""
    if not isinstance(answer, dict):
        return None
    before = {key: dict(step) for key, step in todo.items()}
    if name == "TaskCreate" and isinstance(task := answer.get("task"), dict):
        todo[task["id"]] = {"content": task["subject"], "status": "pending"}
    elif name == "TaskUpdate" and answer.get("success") and (step := todo.get(answer.get("taskId"))):
        if "subject" in (answer.get("updatedFields") or []):
            step["content"] = tool_input.get("subject") or step["content"]
        step["status"] = (answer.get("statusChange") or {}).get("to") or step["status"]
        if step["status"] == "deleted":
            del todo[answer["taskId"]]
    elif name == "TaskList" and isinstance(tasks := answer.get("tasks"), list):
        todo.clear()
        todo.update({task["id"]: {"content": task["subject"], "status": task["status"]} for task in tasks})
    return tasks_part(list(todo.values())) if todo != before else None


def answer_said(name: str, tool_input: dict, said: str) -> dict | None:
    """The same answer out of the sentence Claude Code gives its model for it: all that Orca keeps of a call."""
    if name == "TaskCreate" and (made := re.match(r"Task #(\d+) created successfully: (.+)", said)):
        return {"task": {"id": made[1], "subject": made[2]}}
    if name == "TaskUpdate" and (changed := re.match(r"Updated task #(\d+)(.*)", said)):
        return {"success": True, "taskId": changed[1], "updatedFields": re.findall(r"\w+", changed[2]),
                "statusChange": {"to": tool_input.get("status")}}
    return None
