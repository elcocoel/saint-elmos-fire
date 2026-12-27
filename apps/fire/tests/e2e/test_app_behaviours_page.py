"""Fire's own behaviours on the real page, for every app Fire connects: the standing check a new app has to pass.

    .venv/bin/python -m pytest apps/fire/tests/e2e/test_app_behaviours_page.py

One engine without Orca, with every app that ``engine/tests/every_connection.py`` finds connected to its stand-in, as in
``test_message_box_row_page.py``. ``app_behaviours_e2e.mjs`` opens a chat with each app, tries every behaviour in
``engine/tests/app_behaviours.json`` as a user would, and writes a picture of each (``APP_BEHAVIOURS_SHOTS``: where to). A gap
fails with the app's name, unless the app's features.json says why it is there. The engine's voice is made up
(``made_up_voice_engine.py``): no speech model, no sound.

The gate has the half that needs no browser: ``engine/tests/test_app_behaviours.py``. ``APP_BEHAVIOURS_APPS`` picks apps,
``APP_BEHAVIOURS`` behaviours, ``REAL_ACP_APPS`` real apps to play with the made-up model (real_acp_apps.py).
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from test_same_as_orca import APP, ROOT, _engine, _folder, needs_the_speech_file
import every_connection
import real_acp_apps
from test_acp_recordings import made_up_model

PORT = int(os.environ.get("FIRE_APP_BEHAVIOURS_PORT", "8890"))


def _apps() -> list[str]:
    only = os.environ.get("APP_BEHAVIOURS_APPS", "").split()
    return only or [app for app in every_connection.apps() if not every_connection.features(app)["messageBox"].get("notPlayed")]


def test_every_app_has_fires_own_behaviours_on_the_page(tmp_path, monkeypatch):
    from fire_engine.connections import SHIPPED, Library

    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    if not (APP / "dist/index.html").is_file():
        pytest.skip(f"{APP / 'dist'} is not built")
    needs_the_speech_file()
    shots = Path(os.environ.get("APP_BEHAVIOURS_SHOTS") or tmp_path / "shots").resolve()
    behaviours = os.environ.get("APP_BEHAVIOURS", "").split() or list(every_connection.BEHAVIOURS)
    out = tmp_path / "found.json"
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
        plan = tmp_path / "plan.json"
        with _engine(PORT, tmp_path / "engine", folder, program=(str(Path(__file__).with_name("made_up_voice_engine.py")),), **world) as base:
            plan.write_text(json.dumps({"base": base, "shots": str(shots), "out": str(out), "behaviours": behaviours,
                                        "apps": [{"app": app, "name": SHIPPED[app].name} for app in _apps()]}))
            said = subprocess.run(["node", str(Path(__file__).with_name("app_behaviours_e2e.mjs")), str(plan)], cwd=ROOT,
                                  capture_output=True, text=True, timeout=1500)
    print(said.stdout[-30000:])
    print(said.stderr[-4000:], file=sys.stderr)
    assert said.returncode == 0, f"app_behaviours_e2e.mjs stopped; the engine's log is in {tmp_path}"
    wrong = []
    for app, seen in json.loads(out.read_text()).items():
        wrong += [f"{app}: {seen['stopped']}"] if "stopped" in seen else []
        wrong += [f"{app}: a page error: {error}" for error in seen.pop("errors", [])]
        wrong += every_connection.missing(app, {name: works for name, works in seen.items() if name != "stopped"})
    assert wrong == [], f"the pictures are in {shots}, the engine's log in {tmp_path}"
