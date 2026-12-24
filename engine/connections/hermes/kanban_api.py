"""Hermes's shared board store and dashboard commands, run by the installed Hermes Python."""
from contextlib import redirect_stdout
import json
import sys

from fastapi import HTTPException
from hermes_cli import kanban_db as db
from hermes_cli.kanban_workflow import DEFAULT_WORKFLOW as WORKFLOW
from plugins.kanban.dashboard import plugin_api as dashboard

from world import call, database, row

PREFIX = "hermes~kanban/"
LIMIT = 2000


def board_address(slug):
    return PREFIX + slug


def card_address(slug, task_id):
    return f"{board_address(slug)}/{task_id}"


def allowed_moves(task):
    if task.status != "archived" and not WORKFLOW.column(task.status):
        return []
    has_completion_evidence = task.status == "review" or bool((task.result or "").strip())
    return [lane.key for lane in WORKFLOW
            if lane.drag_target and WORKFLOW.can_move(task.status, lane.key)
            and (lane.key != "done" or has_completion_evidence)]


def card_footers(conn, tasks):
    """Project the native card footer from one read transaction."""
    orchestration = dashboard.get_orchestration_settings()
    fallback = orchestration["default_assignee"]
    orchestrator = orchestration["resolved_orchestrator_profile"]
    comments = {row["task_id"]: row["count"] for row in conn.execute(
        "SELECT task_id, COUNT(*) AS count FROM task_comments GROUP BY task_id")}
    links = {row["task_id"]: row["count"] for row in conn.execute(
        "SELECT task_id, COUNT(*) AS count FROM (SELECT parent_id AS task_id FROM task_links "
        "UNION ALL SELECT child_id FROM task_links) GROUP BY task_id")}
    progress = {row["parent_id"]: (row["done"], row["total"]) for row in conn.execute(
        "SELECT l.parent_id, SUM(t.status = 'done') AS done, COUNT(*) AS total "
        "FROM task_links l JOIN tasks t ON t.id = l.child_id GROUP BY l.parent_id")}
    diagnostics = dashboard._compute_task_diagnostics(conn, [task.id for task in tasks if task.status != "archived"])
    footers = {}
    for task in tasks:
        is_ready = task.status == "ready"
        owner = task.assignee or (fallback if is_ready else orchestrator if task.status == "triage" else None)
        queued = task.status in {"triage", "review"} or (is_ready and bool(owner))
        done, total = progress.get(task.id, (0, 0))
        warnings = dashboard._warnings_summary_from_diagnostics(diagnostics.get(task.id, [])) or {}
        footers[task.id] = {
            "cardOwner": owner, "ownerMarkOnly": bool(owner) and not queued,
            "ownerInferred": bool(owner) and not task.assignee,
            "wontRun": is_ready and not owner, "commentCount": comments.get(task.id, 0),
            "linkCount": links.get(task.id, 0), "subtasksDone": done, "subtasksTotal": total,
            "warningCount": warnings.get("count", 0),
            "ageAt": task.created_at * 1000 if task.created_at and not (task.assignee or is_ready) else None,
        }
    return footers


def board_rows(slug, kinds):
    boards = db.list_boards(include_archived=False)
    current = db.get_current_board()
    available = {board["slug"] for board in boards}
    current = current if current in available else db.DEFAULT_BOARD
    lanes = [{"id": lane.key, "label": lane.label} for lane in WORKFLOW]
    lanes.append({"id": "archived", "label": "Archived"})
    rows = [row("kanbanBoard", board_address(board["slug"]), name=board["name"],
                current=board["slug"] == current, lanes=lanes) for board in boards] if "kanbanBoard" in kinds else []
    unavailable = []
    if "kanbanCard" not in kinds:
        return {"rows": rows, "unavailable": unavailable}
    slug = slug or current
    if slug not in available:
        return {"rows": rows, "unavailable": [{"source": "Kanban", "status": 404,
                                               "reason": "The selected Hermes board no longer exists."}]}
    path = board_path(slug)
    if not path.is_file():
        return {"rows": rows, "unavailable": unavailable}
    with database(path) as conn:
        tasks = db.list_tasks(conn, include_archived=True, limit=LIMIT + 1)
        if len(tasks) > LIMIT:
            tasks = tasks[:LIMIT]
            unavailable.append({"source": "Kanban", "status": 206, "reason": "The board has more than 2,000 tasks."})
        summaries = db.latest_summaries(conn, [task.id for task in tasks])
        footers = card_footers(conn, tasks)
    done = sorted((task for task in tasks if task.status == "done"),
                  key=lambda task: (task.completed_at is not None, task.completed_at or 0, task.id), reverse=True)
    for task in [*(task for task in tasks if task.status != "done"), *done]:
        preview = summaries.get(task.id) or task.body or ""
        rows.append(row("kanbanCard", card_address(slug, task.id), nativeId=task.id, board=board_address(slug),
                        title=task.title, status=task.status, assignee=task.assignee, tenant=task.tenant,
                        moves=allowed_moves(task), preview=preview[:200], body=task.body[:24000] if task.body else None,
                        **footers[task.id]))
    return {"rows": rows, "unavailable": unavailable}


def board_path(slug):
    path = db.kanban_db_path(board=slug).absolute()
    if path.resolve() != path:
        raise HTTPException(409, "This Hermes board database is redirected.")
    return path


def require_task(conn, task_id):
    task = db.get_task(conn, task_id)
    if not task:
        raise HTTPException(404, "This Hermes task no longer exists.")
    return task


def detail(path, task_id):
    if not path.is_file():
        raise HTTPException(404, "This Hermes task no longer exists.")
    with database(path) as conn:
        task = require_task(conn, task_id)

        def linked(column, other):
            links = conn.execute(f"SELECT {column} FROM task_links WHERE {other} = ? ORDER BY {column}", (task_id,))
            tasks = (db.get_task(conn, link[0]) for link in links)
            return [{"title": item.title, "label": (WORKFLOW.column(item.status).label
                     if WORKFLOW.column(item.status) else "Archived")} for item in tasks if item]
        return {"body": task.body, "parents": linked("parent_id", "child_id"), "children": linked("child_id", "parent_id"),
                "runs": [{"outcome": (run.outcome or run.status).replace("_", " ").capitalize(),
                          "profile": run.profile, "summary": run.summary} for run in db.list_runs(conn, task_id)]}


def execute(query):
    operation, slug, args = query["operation"], query["profile"], query["arguments"]
    if operation == "list":
        return board_rows(slug, args["kinds"])
    if not db.board_exists(slug) or db.read_board_metadata(slug).get("archived"):
        raise HTTPException(404, "The selected Hermes board no longer exists.")
    path = board_path(slug)
    task_id = query["native"]
    if operation == "detail":
        return detail(path, task_id)
    if operation == "create":
        result = call(dashboard.create_task, dashboard.CreateTaskBody(
            title=args["title"], body=args.get("body") or None, assignee=args.get("assignee") or None,
            tenant=args.get("tenant") or None, idempotency_key=args.get("requestId"), triage=True), board=slug)
        return {"id": card_address(slug, result["task"]["id"])}
    if operation == "move":
        if not path.is_file():
            raise HTTPException(404, "This Hermes task no longer exists.")
        with database(path) as conn:
            task = require_task(conn, task_id)
            if task.status != args["expectedStatus"]:
                raise HTTPException(409, "The task status changed. Refresh the board and try again.")
            if args["status"] not in allowed_moves(task):
                raise HTTPException(409, "Hermes does not allow that move from the current status.")
        status = args["status"]
        payload = dashboard.UpdateTaskBody(status=status, result=task.result if status == "done" else None)
        updated = call(dashboard.update_task, task_id, payload, board=slug)
        return {"status": updated["task"]["status"]}
    raise ValueError("Unknown Kanban operation.")


if __name__ == "__main__":
    try:
        with redirect_stdout(sys.stderr):
            result = execute(json.load(sys.stdin))
        answer = {"result": result}
    except HTTPException as exc:
        # Hermes' own words. The bridge drops one with a task's id in it; one with a file's path stays here.
        said = exc.detail if isinstance(exc.detail, str) and "/" not in exc.detail else None
        answer = {"status": exc.status_code, "message": "Hermes could not complete the board action.", "said": said}
    print(json.dumps(answer))
