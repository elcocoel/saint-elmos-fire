"""However many chats an app has, on the real page: the newest in the panel, older ones on a scroll, one found by its words,
and that one a chat like any other: a message, Find, the mark for an unheard reply, found again once its tab is closed.

    .venv/bin/python -m pytest apps/fire/tests/e2e/test_older_chats_page.py

One engine without Orca, with one app connected to its stand-in, which makes up 100,000 old chats
(``engine/tests/fake_apps/many_chats.py``; an app whose chats are files gets them from ``test_any_number_of_chats.py``). The gate has the half that needs no browser, for every app:
``engine/tests/test_any_number_of_chats.py``. ``OLDER_CHATS_APP`` picks another app; ``OLDER_CHATS_SHOTS``: where the pictures go.
"""
from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

from test_same_as_orca import APP, ROOT, _engine, _folder, needs_the_speech_file
import every_connection
import test_any_number_of_chats

PORT = int(os.environ.get("FIRE_OLDER_CHATS_PORT", "8887"))


@pytest.mark.parametrize("script", ["older_chats_e2e.mjs", "older_chats_one_e2e.mjs"], ids=["the list", "a chat from far down"])
def test_older_chats_come_when_the_user_goes_looking(script, tmp_path, monkeypatch):
    from fire_engine.connections import Library

    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    if not (APP / "dist/index.html").is_file():
        pytest.skip(f"{APP / 'dist'} is not built")
    if script == "older_chats_one_e2e.mjs":
        needs_the_speech_file()
    app = os.environ.get("OLDER_CHATS_APP", "codex")
    if app == "hermes" and script == "older_chats_one_e2e.mjs":
        pytest.skip("its stand-in's gateway does not have the made-up chats of its store, so none of them opens")
    shots = Path(os.environ.get("OLDER_CHATS_SHOTS") or tmp_path / "shots").resolve()
    with _folder() as folder:
        work = folder / "work"
        work.mkdir()
        program, env = every_connection.install(app, folder / "apps" / app, work)
        if app in test_any_number_of_chats.FILES:
            test_any_number_of_chats.FILES[app](folder / "apps" / app, work, range(100_000))
        assert Library(folder).connect(app, program=str(program))[0] == 200
        recipe = folder / "homes" / f"{app}.json"
        entry = json.loads(recipe.read_text())
        entry["recipe"]["env"].update(env, FIRE_MANY_CHATS="100000")
        recipe.write_text(json.dumps(entry))
        (folder / "own").mkdir()
        world = {"orca": False, "FIRE_USER_FOLDER": str(work), "FIRE_ACP_TRY": "all", "HOME": str(folder / "own")}
        voice = (str(Path(__file__).with_name("made_up_voice_engine.py")),)  # no speech model, no sound
        with _engine(PORT, tmp_path / "engine", folder, program=voice, **world) as base:
            said = subprocess.run(["node", str(Path(__file__).with_name(script)), base, app, str(shots)], cwd=ROOT,
                                  capture_output=True, text=True, timeout=300)
            print(said.stdout[-8000:], said.stderr[-3000:])
    assert said.returncode == 0, f"{script} failed; the engine's log is in {tmp_path}"
