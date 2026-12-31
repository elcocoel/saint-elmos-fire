"""The to-do list an app keeps for a chat: its steps, and how far each one is. A bridge adds ``tasks_part`` to the turn each
time the app sends the list, whole; the newest one is the chat's list, and an empty one takes it away. The page draws it above
the message box, as Orca draws its own (packages/transcript/src/orca/components/native-chat/OrcaDockedTaskList.tsx). An app
that sends no list adds nothing."""
from __future__ import annotations

#: _meta of a systemNotification part: the list (schema/saint-elmo.schema.json, TasksMeta).
TASKS = "saint-elmo/tasks"
#: What the apps call the same thing: Codex "inProgress", Hermes "cancelled".
STATUSES = {"pending": "pending", "in_progress": "in_progress", "inProgress": "in_progress", "completed": "completed",
            "cancelled": "skipped", "skipped": "skipped", "failed": "failed"}


def tasks_part(steps, *, title: str = "content", explanation=None, turns=()) -> dict | None:
    """The turn's part for one list; None when it is none, or the one the chat's ``turns`` so far say already (Grok
    Build sends its list again when a chat is loaded). ``steps``: the app's own entries; ``title``: what it calls a step's words."""
    if not isinstance(steps, list):
        return None
    said = [{"title": step[title].strip(), "status": STATUSES.get(step.get("status"), "pending")}
            for step in steps if isinstance(step, dict) and isinstance(step.get(title), str) and step[title].strip()]
    if steps and not said:
        return None
    words = explanation.strip() if isinstance(explanation, str) else ""
    tasks = {"steps": said, **({"explanation": words} if words else {})}
    last = next((part["_meta"][TASKS] for turn in reversed(turns) for part in reversed(turn.get("responseParts") or [])
                 if TASKS in (part.get("_meta") or {})), None)
    return None if tasks == last else {"kind": "systemNotification", "content": "", "_meta": {TASKS: tasks}}
