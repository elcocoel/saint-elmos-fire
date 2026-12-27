"""An app connected on its own shows what the same app shows through Orca, on the real page, in a scratch Orca world only.

Run it inside the world: ``tools/scratch-orca.sh run .venv/bin/python -m pytest apps/fire/tests/e2e/test_same_as_orca.py``
after ``SCRATCH_ORCA_CODEX=fixture tools/scratch-orca.sh up`` and ``npm run build``. Outside a scratch HOME it skips.

Two engines: one with the scratch Orca and the test Codex in it, which is the reference; and one without Orca at all, as a
person has it, with Codex, OpenCode, Hermes, Copilot, Gemini CLI and Pi connected directly by their shipped bridges. Codex is the
same fixture there. The others are recordings of the real apps (engine/tests/recordings), so no app is installed and no
model is called; with ``REAL_ACP_APPS`` (engine/tests/real_acp_apps.py) the real apps run, against the made-up model.
OpenCode's chats run on its own server; ``SAME_AS_ORCA_OPENCODE=acp`` plays them over ACP, its fallback.

``same_as_orca_e2e.mjs`` plays one script in every chat (a question, a file change, an approval of a change and of a command,
a command's output, the context, the order of words and tools, words into a running turn, the "/" list, a stop, the chat
opened again), writes down what the page shows at each step, and compares. Every behaviour an app's features.json calls
``yes`` must look as it does through Orca. Then the engine starts afresh without its own copy of those chats, and each old
chat, as its app plays it back, must still show its tools.
"""

from __future__ import annotations

import contextlib
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
ROOT = APP.parents[1]
sys.path.append(str(ROOT / "tools"))
sys.path[:0] = [str(ROOT / "engine"), str(ROOT / "engine/tests")]
from engine_env import engine_env  # noqa: E402
import e2e_chats  # noqa: E402
import opencode_worlds  # noqa: E402
import real_acp_apps  # noqa: E402
from fire_engine import connection_features  # noqa: E402

WORLD = Path(os.environ.get("SCRATCH_ORCA_DIR") or ROOT / ".gate/scratch-orca").resolve()
# The run's chat in the scratch repo's own workspace, so the engine lists it with the other app's (no allowlist).
e2e_chats.WORKSPACE = str(WORLD / "repo")
CLI = WORLD / "app/Orca.app/Contents/Resources/bin/orca"
PORT = int(os.environ.get("FIRE_SAME_AS_ORCA_PORT", "8874"))  # Orca's; the engine without Orca takes the next one


def needs_the_speech_file() -> None:
    """For a page check that turns the voice on: the engine hears with this file, which git doesn't have. Without it the
    voice's socket closes, and the check fails as if the app did. Not a skip: that reads as a pass."""
    file = ROOT / "engine/models/silero_vad.onnx"
    if not file.is_file():
        pytest.fail(f"{file} is missing (2 MB; its address and sum are in engine/fire_engine/boxes/recipes/core.json)", pytrace=False)


def _in_world() -> bool:
    return str(Path.home().resolve()).startswith(str(WORLD)) and CLI.exists() and bool(os.environ.get("FIRE_E2E_CODEX_FIXTURE"))


FOLDER = {"gemini": "gemini-cli"}
#: What an app leaves out when it plays an old chat back, by the fact it shows in.
WITHOUT: dict[str, list[str]] = {}
#: What an app cannot say: Pi's dialogs ask for the user's own words, without choices beside them.
UNLIKE = {"pi": ["questionOptions"]}
#: Gaps this script found and nobody has closed yet, by the fact they show in, each with its reason.
BEHIND: dict[str, dict[str, str]] = {}


def _yes(app: str) -> list[str]:
    features = connection_features.load(ROOT / "engine/connections" / FOLDER.get(app, app) / "features.json")
    return [name for section in connection_features.SECTIONS for name, (answer, _) in features[section].items() if answer == "yes"]


def _connect(folder: Path, work: Path, model: str) -> None:
    """Each app as the "+" card connects it: Codex's program is the fixture, the others' the recording (or the real app)."""
    from fire_engine.connections import Library

    home = folder / "home"
    (home / ".codex").mkdir(parents=True)
    codex = home / "codex"
    codex.write_text(f"#!/bin/zsh\nexport HOME={home}\n"
                     f"exec {ROOT}/.venv/bin/python {ROOT}/engine/tests/fake_apps/scratch_codex.py \"$@\"\n")
    codex.chmod(0o700)
    programs = {"codex": (codex, {"CODEX_HOME": str(home / ".codex")})}
    for app in real_acp_apps.APPS:
        programs[app] = real_acp_apps.install(app, folder / "apps" / app, work, model)[:2]
    if os.environ.get("SAME_AS_ORCA_OPENCODE") != "acp":  # its chats run on its own server; "acp": the fallback
        here = real_acp_apps.real().get("opencode") or {"version": opencode_worlds.FULL[-1], "program": None}
        programs["opencode"] = opencode_worlds.install(here["version"], folder / "apps" / "opencode-server", work, model, here["program"])[:2]
    for app, (program, env) in programs.items():
        status, said = Library(folder).connect(app, program=str(program))
        assert status == 200, said
        recipe = folder / "homes" / f"{app}.json"
        entry = json.loads(recipe.read_text())
        entry["recipe"]["env"].update(env)
        recipe.write_text(json.dumps(entry))


@contextlib.contextmanager
def _model(work: Path):
    """The made-up model, for the real apps only."""
    if not real_acp_apps.real():
        yield "http://127.0.0.1:9"  # nothing answers there, and nothing asks
        return
    process = subprocess.Popen([sys.executable, str(ROOT / "engine/tests/fake_apps/made_up_model.py"), str(PORT + 2), str(work)])
    try:
        yield f"http://127.0.0.1:{PORT + 2}"
    finally:
        process.terminate()
        process.wait(10)


@contextlib.contextmanager
def _engine(port: int, root: Path, folder: Path, *, orca: bool, program: tuple[str, ...] = ("-m", "fire_engine"), **extra: str):
    """One engine on the built page: with the scratch Orca, or with the apps in ``folder`` connected directly and no Orca."""
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            pytest.fail(f"port {port} is busy")
    root.mkdir(parents=True, exist_ok=True)
    state, log = root / "state", root / "engine.log"
    state.mkdir(exist_ok=True)
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state), "FIRE_DIR": str(folder),
           "FIRE_LIBRARY": "off", "FIRE_NO_OPEN": "1", "FIRE_WEB_DIST": str(APP / "dist"), **extra}
    for name in ("FIRE_ALLOWED_CHATS", "FIRE_PORT"):
        env.pop(name, None)
    if not orca:
        env = {**{k: v for k, v in env.items() if not k.startswith(("ORCA_", "FIRE_ORCA_"))}, "FIRE_ORCA_CONNECTED": "0"}
    with open(log, "a") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), *program, "--door", f"fire={port}", "--no-warm"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env, world=orca),
                                start_new_session=True)
    try:
        for _ in range(240):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/tree", timeout=2) as response:
                    if response.status == 200:
                        break
            except OSError:
                time.sleep(0.5)
        else:
            pytest.fail(f"engine did not start; see {log}")
        yield f"http://127.0.0.1:{port}"
    finally:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)


@contextlib.contextmanager
def _folder():
    """A short one: a bridge's unix socket path must stay under 104 bytes."""
    folder = Path(tempfile.mkdtemp(prefix="same-", dir="/tmp"))
    folder.chmod(0o700)
    try:
        yield folder
    finally:
        real_acp_apps.close(folder / "apps" / "hermes")
        shutil.rmtree(folder, ignore_errors=True)


def _play(tmp_path: Path, **plan) -> subprocess.CompletedProcess:
    path = tmp_path / f"{plan['phase']}.json"
    path.write_text(json.dumps({"out": str(tmp_path / "seen.json"), "shots": os.environ.get("SAME_AS_ORCA_SHOTS"), **plan}))
    out = subprocess.run(["node", str(HERE / "same_as_orca_e2e.mjs"), str(path)], cwd=ROOT, capture_output=True, text=True, timeout=1200, env=os.environ)
    print(out.stdout[-24000:])
    print(out.stderr[-4000:], file=sys.stderr)
    return out


def test_an_app_connected_directly_shows_what_orca_shows(tmp_path, monkeypatch):
    monkeypatch.setenv("FIRE_ACP_TRY", "all")  # Copilot and Gemini CLI are not in the user's list yet
    if not _in_world():
        pytest.skip("runs only inside a scratch Orca world with the Codex fixture (tools/scratch-orca.sh run …)")
    if not (APP / "dist/index.html").is_file():
        pytest.skip(f"{APP / 'dist'} is not built")
    only = os.environ.get("SAME_AS_ORCA_APPS", "codex " + " ".join(real_acp_apps.real() or real_acp_apps.APPS)).split()
    chat = e2e_chats.launch(**e2e_chats.MAIN)
    with _folder() as orcas, _folder() as folder:
        work = folder / "work"
        (work / "notes").mkdir(parents=True)
        for name in ("first.md", "second.md", "third.md"):
            (work / "notes" / name).write_text("")
        direct = {"orca": False, "FIRE_USER_FOLDER": str(work), "FIRE_ACP_TRY": "all"}
        with _model(work) as model:
            _connect(folder, work, model)
            with _engine(PORT, tmp_path / "orca", orcas, orca=True) as orca, _engine(PORT + 1, tmp_path / "direct", folder, **direct) as base:
                targets = [{"name": "orca", "base": orca, "home": None, "chat": chat, "yes": None},
                           *({"name": app, "base": base, "home": app, "chat": None, "yes": _yes(app), "behind": BEHIND.get(app, {}),
                              "without": UNLIKE.get(app, [])} for app in only)]
                played = _play(tmp_path, phase="chat", work=str(work), targets=targets)
            real_acp_apps.leave_to_the_app(folder, folder / "apps", folder / "apps" / "pi")
            seen = json.loads((tmp_path / "seen.json").read_text())
            with _engine(PORT + 1, tmp_path / "direct", folder, **direct) as base:
                old = [targets[0]]
                for target in targets[1:]:
                    # The test Codex has no list of old chats; its bridge's own tests have that.
                    if target["name"] != "codex":
                        old.append({**target, "base": base, "without": WITHOUT.get(target["name"], []),
                                    "chat": _listed(base, target["name"], seen[target["name"]]["chat"])})
                again = _play(tmp_path, phase="old", targets=old)
    assert played.returncode == 0 and again.returncode == 0, f"same_as_orca_e2e.mjs failed; engine logs in {tmp_path}"


def _listed(base: str, app: str, chat: str) -> str:
    """The chat, under the id it has in the app's own list: its own, or the one that list gives it."""
    for _ in range(120):
        with contextlib.suppress(urllib.error.HTTPError):  # not connected yet
            with urllib.request.urlopen(f"{base}/api/homes/{app}/tree", timeout=5) as response:
                found = [row["sessionId"] for project in json.load(response)["projects"] for place in project["workspaces"] for row in place["chats"]]
            if found:
                return chat if chat in found else found[0]
        time.sleep(0.5)
    pytest.fail(f"{app} does not list its old chat ({chat})")
