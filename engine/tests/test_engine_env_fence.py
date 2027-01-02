"""No test or tool starts the installed Orca: every engine they start takes its environment from tools/engine_env.py.

Left to its defaults an engine turns Orca's live connection on, keeps Orca's headless server and finds Orca in
/Applications, so a test engine ran the installed Orca.app as Node and left that server running. These tests hold the
helper to what it promises, and fail when a file starts an engine without it.
"""
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.append(str(ROOT / "tools"))
import engine_env  # noqa: E402

#: What starts an engine: ``python -m fire_engine`` (from Python or a shell), its ``__main__``, or its app under uvicorn.
STARTS = re.compile(r"""-m(?:['"]\s*,\s*['"]|\s+)fire_engine(?![\w.])|run_module\(\s*['"]fire_engine['"]"""
                    r"""|fire_engine\.__main__|from fire_engine import app\b|fire_engine\.app:""")
#: Files that start an engine on purpose without the helper, and why.
EXEMPT = {
    "apps/fire/run.sh": "Fire itself, run by the user or a developer (AGENTS.md, Build and run)",
    "engine/start": "the payload's own launcher, run by the installed app",
    "tools/scratch-orca.sh": "the scratch world: its engine runs against the world's offer and copy of Orca.app",
}
#: Folders whose files are not run as tests or tools.
SKIP = ("engine/fire_engine/", "docs/")


def _tracked() -> list[str]:
    try:
        out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        pytest.skip("not a git checkout")
    return [name for name in out.decode().split("\0") if name]


def test_every_file_that_starts_an_engine_takes_the_fenced_environment():
    unfenced = []
    for name in _tracked():
        if name.startswith(SKIP) or name.endswith(".md") or name in EXEMPT:
            continue
        path = ROOT / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 2_000_000:
            continue
        text = path.read_bytes().decode("utf-8", "ignore")
        if not STARTS.search(text):
            continue
        if name.startswith("engine/tests/"):
            continue  # conftest fences this process; every engine these tests start inherits it (checked below)
        if "engine_env" not in text:
            unfenced.append(name)
    assert not unfenced, (f"these start an engine without tools/engine_env.py, so it can start the installed Orca: "
                          f"{unfenced}; build its environment with engine_env(...) or call fence() first")


def test_the_unit_tests_and_the_scratch_world_are_fenced_too():
    assert "fence(world=False)" in (ROOT / "engine/tests/conftest.py").read_text()
    world = (ROOT / "tools/scratch-orca.sh").read_text()
    assert '"FIRE_ORCA_LIVE_APP=$CLONE"' in world and "FIRE_ORCA_KEEP" not in world


def test_this_process_is_fenced():
    assert os.environ["FIRE_ORCA_LIVE"] == "0" and "FIRE_ORCA_KEEP" not in os.environ
    assert os.environ["FIRE_ORCA_LIVE_APP"] == engine_env.NOWHERE and os.environ["FIRE_ORCA_APPS"] == ""


def test_outside_a_world_live_keep_and_the_installed_app_are_off():
    env = engine_env.engine_env({"FIRE_ORCA_LIVE": "1", "FIRE_ORCA_KEEP": "1", "FIRE_ORCA_LIVE_APP": "/Applications/Orca.app",
                                 "FIRE_ORCA_APPS": "/Applications/Orca.app"}, FIRE_STATE="/tmp/x")
    assert env == {"FIRE_ORCA_LIVE": "0", "FIRE_ORCA_LIVE_APP": engine_env.NOWHERE, "FIRE_ORCA_APPS": "",
                   "FIRE_ORCA_RUNTIME": engine_env.NO_RUNTIME, "FIRE_STATE": "/tmp/x",
                   "FIRE_FENCE_CHOSEN": "FIRE_STATE", "FIRE_BOXES_ADOPT": "0", "FIRE_ORCA_CONNECTED": "1",
                   "FIRE_OTHER_PROGRAM": "0", "FIRE_NOTIFY_URL": ""}
    assert engine_env.engine_env({})["FIRE_ORCA_APPS"] == ""
    assert not Path(engine_env.NO_RUNTIME).exists()
    # a runtime file the caller (or a scratch world) names stays, through the engine's own fence too
    named = engine_env.engine_env({}, FIRE_ORCA_RUNTIME="/tmp/world/orca-runtime.json")
    assert engine_env.fence(dict(named), world=False)["FIRE_ORCA_RUNTIME"] == "/tmp/world/orca-runtime.json"
    # an app the caller names outside the app folders stays: a test can point at nothing, or at its own copy
    assert engine_env.engine_env({"FIRE_ORCA_APPS": "/tmp/nowhere/Orca.app"})["FIRE_ORCA_APPS"] == "/tmp/nowhere/Orca.app"


def test_a_scratch_world_keeps_its_live_connection_on_its_copy(tmp_path):
    copy = tmp_path / "Orca.app"
    copy.mkdir()
    world = {"FIRE_SCRATCH": "1", "FIRE_ORCA_LIVE": str(tmp_path / "serve.out"), "FIRE_ORCA_LIVE_APP": str(copy),
             "FIRE_ORCA_APPS": "", "FIRE_ORCA_KEEP": "1"}
    env = engine_env.engine_env(world)
    assert env["FIRE_ORCA_LIVE"] == str(tmp_path / "serve.out") and env["FIRE_ORCA_LIVE_APP"] == str(copy)
    assert "FIRE_ORCA_KEEP" not in env
    # ...but never a world that names the installed app, and never for the engine's unit tests
    assert engine_env.engine_env({**world, "FIRE_ORCA_LIVE_APP": "/Applications/Orca.app"})["FIRE_ORCA_LIVE"] == "0"
    assert engine_env.fence(dict(world), world=False)["FIRE_ORCA_LIVE"] == "0"
    assert engine_env.engine_env(world, world=False)["FIRE_ORCA_LIVE_APP"] == engine_env.NOWHERE  # a no-Orca fixture


def _installed_fire_shell(real: Path) -> dict[str, str]:
    """What a shell inside the installed app inherits from its engine (apps/mac Contract.swift, engine/start)."""
    data, rt = real / "Library/Application Support/Fire", real / "Library/Application Support/Fire/rt"
    return {"HF_HOME": str(rt / "hf"), "FIRE_DIR": str(data), "FIRE_STATE": str(data / "state"),
            "FIRE_LOG_DIR": str(real / "Library/Logs/Fire"), "FIRE_UV": "/Applications/Fire.app/Contents/Helpers/uv",
            "FIRE_UV_HOME": str(rt / "uv"), "FIRE_WEB_DIST": str(rt / "payload/web"),
            "FIRE_KITTEN_PYTHON": str(rt / ".venv-kitten/bin/python"),
            "FIRE_ASR_LATEST_PYTHON": str(rt / ".venv-asr-latest/bin/python"), "FIRE_SHELL_VERSION": "0.2.57",
            "FIRE_PAYLOAD_VERSION": "0.2.57", "FIRE_SESSION_SECRET": "s", "FIRE_PARENT_PID": "1", "FIRE_PORT": "18848"}


def _reaches_the_installed_fire(env: dict, real: Path) -> list[str]:
    """Every value that points into the installed app or this machine's own Fire folders (its hub among them)."""
    places = (str(real / "Library/Application Support/Fire"), str(real / "Library/Logs/Fire"), "/Applications/Fire.app")
    return [k for k, v in env.items() if any(place in v for place in places)]


def test_a_shell_inside_the_installed_fire_hands_none_of_it_to_an_engine(tmp_path, monkeypatch):
    """A test run from a shell the installed app launched: its engines got the app's hub (HF_HOME), its data folder
    and venvs, so one began the first run's voice-box install into the user's folders. engine_env and fence() pass on
    none of it, while a test's own settings pass."""
    real = engine_env._real_home()
    shell = _installed_fire_shell(real)
    for name, value in shell.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("FIRE_USER_FOLDER", str(tmp_path / "fire"))  # a test's own, set in its process

    child = engine_env.engine_env(FIRE_STATE=str(tmp_path / "state"))
    assert _reaches_the_installed_fire(child, real) == []
    assert not {"HF_HOME", "FIRE_SHELL_VERSION", "FIRE_PAYLOAD_VERSION", "FIRE_SESSION_SECRET", "FIRE_PARENT_PID",
                "FIRE_PORT"} & set(child)
    assert child["FIRE_STATE"] == str(tmp_path / "state") and child["FIRE_USER_FOLDER"] == str(tmp_path / "fire")
    assert child["FIRE_BOXES_ADOPT"] == "0"  # and no voice-box install starts
    # chosen, a value into the installed Fire still never passes
    assert "FIRE_DIR" not in engine_env.engine_env(FIRE_DIR=shell["FIRE_DIR"])

    # a launcher that built a plain environment, and the engine fences itself (fence() in its own process)
    plain = {**shell, "FIRE_STATE": str(tmp_path / "state"), "FIRE_TEST_HOME": str(tmp_path / "home")}
    own = dict(engine_env.fence(dict(plain), world=False))
    assert _reaches_the_installed_fire(own, real) == []
    assert not {"HF_HOME", "FIRE_SHELL_VERSION", "FIRE_SESSION_SECRET", "FIRE_PORT"} & set(own)
    assert own["FIRE_STATE"] == str(tmp_path / "state") and own["FIRE_TEST_HOME"] == str(tmp_path / "home")


def test_what_a_caller_chose_passes_down_through_every_fence(tmp_path):
    """A hub or port a test chooses (outside the installed Fire) passes engine_env, and the engine's own fence() keeps
    it: FIRE_FENCE_CHOSEN names it."""
    child = engine_env.engine_env(HF_HOME=str(tmp_path / "hf"), FIRE_PORT="9012")
    assert child["HF_HOME"] == str(tmp_path / "hf") and child["FIRE_PORT"] == "9012"
    again = dict(engine_env.fence(dict(child), world=False))
    assert again["HF_HOME"] == str(tmp_path / "hf") and again["FIRE_PORT"] == "9012"
    assert {"HF_HOME", "FIRE_PORT"} <= set(again[engine_env.CHOSEN].split(","))
    assert engine_env.engine_env(FIRE_BOXES_ADOPT="1")["FIRE_BOXES_ADOPT"] == "1"  # a test that wants the downloads
    assert engine_env.engine_env(FIRE_ORCA_CONNECTED="0")["FIRE_ORCA_CONNECTED"] == "0"  # one that wants a new install


@pytest.mark.parametrize("line, starts", [
    ('subprocess.Popen([python, "-m", "fire_engine", "--door", "fire=1"])', True),
    ("exec ../.venv/bin/python -m fire_engine \"$@\"", True),
    ("    from fire_engine.__main__ import main", True),
    ("from fire_engine import app as routes", True),
    ('runpy.run_module("fire_engine", run_name="__main__")', True),
    ('subprocess.Popen([sys.executable, "-u", "-m", "fire_engine.desktop_start"])', False),  # the desktop shell
    ("from fire_engine import apps_list", False),
    ("from fire_engine import connections", False),
])
def test_what_counts_as_starting_an_engine(line, starts):
    assert bool(STARTS.search(line)) is starts
