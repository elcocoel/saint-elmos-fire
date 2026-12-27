"""An app's own pages on Fire's real page: the check for an app whose pages are filled by its ``pages.json``.

    .venv/bin/python -m pytest apps/fire/tests/e2e/test_app_pages_page.py

One engine without Orca, with each app connected to its stand-in (or the real app, ``REAL_ACP_APPS``), as in
``test_app_behaviours_page.py``. ``app_pages_e2e.mjs`` opens every section the app brings and writes a picture of it
(``APP_PAGES_SHOTS``: where to). What has to stand in each is in ``ROWS``. ``APP_PAGES_APPS`` picks apps.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest

from test_same_as_orca import APP, ROOT, _engine, _folder
import every_connection
import real_acp_apps
from test_acp_recordings import FOLDER, made_up_model

PORT = int(os.environ.get("FIRE_APP_PAGES_PORT", "8894"))
HOMES = ROOT / "packages/saint-elmo-contract/world/homes"
#: Words that must stand in each page, the first one a row to pick, the rest there once it is; from what the app's scratch home holds (real_acp_apps.PAGES).
ROWS = {"cursor": {"plugins": ["garden", "Helps in the garden.", "1.2.0"], "rules": ["beds.mdc", "AGENTS.md"],
                   "skills": ["planting", "Plant tulips in autumn."], "subagents": ["gardener", "Plans the beds", "fast"],
                   "hooks": ["SessionEnd"], "permissions": ["Bash(git status)", "Read(.env)"], "settings": ["Notifications", "Memory"]},
        "goose": {"context": ["Tool definitions", "System prompt"], "recipes": ["Weekly notes", "Collect the notes of this week."],
                  "skills": ["planting", "Plant tulips in autumn."], "extensions": ["Developer", "Kind"],
                  "scheduler": ["tidy", "0 30 18 * * *", "Paused"], "settings": ["Default mode", "Prompt injection detection"]}}

#: An app whose settings Fire writes into a file itself, so they are pressed with the stand-in too -> that file, in its home.
WRITTEN = {"cursor": ".grok/config.toml"}


def _form(app: str, name: str) -> dict:
    """The page as it is drawn; one whose fields come from the installed app has them in the connection's settings.json."""
    from fire_engine.connections import LIBRARY_DIR

    form = json.loads((HOMES / app / f"{name}.json").read_text())
    if form.get("fieldsFrom") == "app":
        form["groups"] = next(iter(json.loads((LIBRARY_DIR / FOLDER.get(app, app) / "settings.json").read_text()).values()))
    return form


def _without(was, now):
    """``now`` with only what was there before: a press adds, and changes nothing else."""
    return {key: _without(was[key], value) if isinstance(value, dict) else value for key, value in now.items() if key in was} if isinstance(was, dict) else now


def _apps() -> list[str]:
    from fire_engine.connections import LIBRARY_DIR

    only = os.environ.get("APP_PAGES_APPS", "").split()
    return only or [app for app in every_connection.apps() if (LIBRARY_DIR / FOLDER.get(app, app) / "pages.json").is_file()]


def test_every_page_an_app_brings_is_filled(tmp_path, monkeypatch):
    from fire_engine import acp_agents
    from fire_engine.connections import LIBRARY_DIR, Library

    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    if not (APP / "dist/index.html").is_file():
        pytest.skip(f"{APP / 'dist'} is not built")
    shots, out, plan = Path(os.environ.get("APP_PAGES_SHOTS") or tmp_path / "shots").resolve(), tmp_path / "found.json", tmp_path / "plan.json"
    with _folder() as folder, made_up_model(folder / "work", tmp_path / "model.jsonl") as model:
        work, targets = folder / "work", []
        work.mkdir()
        for app in _apps():
            program, env = every_connection.install(app, folder / "apps" / app, work, model)
            status, said = Library(folder).connect(app, program=str(program))
            assert status == 200, said
            recipe = folder / "homes" / f"{app}.json"
            entry = json.loads(recipe.read_text())
            entry["recipe"]["env"].update(env)
            recipe.write_text(json.dumps(entry))
            declared = json.loads((LIBRARY_DIR / FOLDER.get(app, app) / "sections.json").read_text())
            sections = {row["id"]: row for row in declared if row["view"] != "workspace-tree"}
            assert set(sections) == set(ROWS[app]), f"ROWS says what each of {app}'s pages has to show"
            targets.append({"app": app, "name": acp_agents.row(app)["name"], "real": app in real_acp_apps.real(), "writes": app in WRITTEN, "sections": [
                {"id": name, "label": row["label"], "placement": row.get("placement", "left"), "form": _form(app, name), "rows": ROWS[app][name]} for name, row in sections.items()]})
        (folder / "own").mkdir()
        world = {"orca": False, "FIRE_USER_FOLDER": str(work), "FIRE_ACP_TRY": "all", "HOME": str(folder / "own")}
        with _engine(PORT, tmp_path / "engine", folder, **world) as base:
            before = {app: tomllib.loads((folder / "apps" / app / "home" / WRITTEN[app]).read_text()) for app in _apps() if app in WRITTEN}
            plan.write_text(json.dumps({"base": base, "shots": str(shots), "out": str(out), "apps": targets}))
            said = subprocess.run(["node", str(Path(__file__).with_name("app_pages_e2e.mjs")), str(plan)], cwd=ROOT,
                                  capture_output=True, text=True, timeout=600)
            for app, was in before.items():
                now = tomllib.loads((folder / "apps" / app / "home" / WRITTEN[app]).read_text())
                assert now != was and _without(was, now) == was, "every press was written, and nothing else"
    print(said.stdout[-30000:])
    print(said.stderr[-4000:], file=sys.stderr)
    assert said.returncode == 0, f"app_pages_e2e.mjs stopped; the engine's log is in {tmp_path}"
    assert json.loads(out.read_text()) == {app: [] for app in _apps()}, f"the pictures are in {shots}, the engine's log in {tmp_path}"
