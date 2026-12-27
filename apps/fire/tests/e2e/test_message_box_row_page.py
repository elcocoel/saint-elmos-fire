"""The message box's control row on the real page, for every app Fire connects: the standing check a new app has to pass.

    .venv/bin/python -m pytest apps/fire/tests/e2e/test_message_box_row_page.py

One engine without Orca, with every app that ``engine/tests/every_connection.py`` finds connected to its stand-in: a
recording of the real app, or a fake of its protocol. No app is installed, no account, no model; with ``REAL_ACP_APPS`` a real
app plays instead, with the made-up model (real_acp_apps.py). The row is written down
once, in ``engine/tests/message_box_row.json``; ``message_box_row_e2e.mjs`` holds each app to it at each moment of a chat and
at each step of the ladder, and writes the rows of all apps under each other (``MESSAGE_BOX_ROW_SHOTS``: where to).

The gate has the half that needs no browser: ``engine/tests/test_message_box_row.py``. ``MESSAGE_BOX_ROW_APPS`` picks apps.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from test_same_as_orca import APP, ROOT, _engine, _folder, _listed
import every_connection
import real_acp_apps
from test_acp_recordings import made_up_model

PORT = int(os.environ.get("FIRE_MESSAGE_BOX_ROW_PORT", "8886"))


def _apps() -> list[str]:
    only = os.environ.get("MESSAGE_BOX_ROW_APPS", "").split()
    return only or [app for app in every_connection.apps() if not every_connection.features(app)["messageBox"].get("notPlayed")]


def test_every_apps_row_is_the_one_row(tmp_path, monkeypatch):
    from fire_engine.connections import SHIPPED, Library

    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    if not (APP / "dist/index.html").is_file():
        pytest.skip(f"{APP / 'dist'} is not built")
    shots = Path(os.environ.get("MESSAGE_BOX_ROW_SHOTS") or tmp_path / "shots").resolve()
    out, failed = tmp_path / "chats.json", []

    def play(phase, base, apps):
        plan = tmp_path / f"{phase}.json"
        plan.write_text(json.dumps({"phase": phase, "base": base, "row": str(every_connection.HERE / "message_box_row.json"), "shots": str(shots),
                                    "out": str(out) if phase == "chat" else None, "apps": apps}))
        said = subprocess.run(["node", str(Path(__file__).with_name("message_box_row_e2e.mjs")), str(plan)], cwd=ROOT, capture_output=True, text=True, timeout=1500)
        print(said.stdout[-30000:])
        print(said.stderr[-4000:], file=sys.stderr)
        if said.returncode:
            failed.append(phase)

    with _folder() as folder, made_up_model(folder / "work", tmp_path / "model.jsonl") as model:
        work = folder / "work"
        (work / "notes").mkdir(parents=True)
        for name in ("first.md", "second.md", "third.md"):
            (work / "notes" / name).write_text("")
        for app in _apps():
            program, env = every_connection.install(app, folder / "apps" / app, work, model)
            status, said = Library(folder).connect(app, program=str(program))
            assert status == 200, said
            recipe = folder / "homes" / f"{app}.json"
            entry = json.loads(recipe.read_text())
            entry["recipe"]["env"].update(env)
            recipe.write_text(json.dumps(entry))
        (folder / "own").mkdir()
        world = {"orca": False, "FIRE_USER_FOLDER": str(work), "FIRE_ACP_TRY": "all", "HOME": str(folder / "own")}
        rows = [{"app": app, "name": SHIPPED[app].name, "chat": None,
                 "empty": {moment: list(every_connection.reasons(app, moment)) for moment in every_connection.ROW["moments"]}} for app in _apps()]
        with _engine(PORT, tmp_path / "engine", folder, **world) as base:
            play("chat", base, rows)
        real_acp_apps.leave_to_the_app(folder, folder / "apps", folder / "apps" / "pi")
        chats = json.loads(out.read_text())
        with _engine(PORT, tmp_path / "engine", folder, **world) as base:
            play("old", base, [{**row, "chat": _listed(base, row["app"], chats[row["app"]])} for row in rows if row["app"] in chats])
    assert not failed, f"message_box_row_e2e.mjs failed; the engine's log is in {tmp_path}"
