"""An update opens Fire without internet, and nobody loses their voice.

Until now the window's sync asked the index again for packages uv held, took the voice's libraries out, and had thrown the
stamp away before it began: without internet neither the new release nor the last one opened. Here the Mac's real
``engine/bootstrap`` and ``engine/start`` run with a made-up uv that keeps uv's rules (what 0.11 does: ``--offline`` finds
only what the cache holds, a sync prepares everything before it changes anything, and takes out what it isn't told)."""

from __future__ import annotations

import hashlib
import json
import os
import py_compile
import shutil
import subprocess
import sys
import textwrap
from itertools import combinations
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from fire_engine import desktop_bootstrap
from fire_engine.boxes import libraries, runner, said, steps

ENGINE = Path(__file__).resolve().parents[1]
mac = pytest.mark.skipif(sys.platform != "darwin", reason="engine/bootstrap's Mac branch")

UV = '''#!@PYTHON@
import json, os, re, shutil, sys
from pathlib import Path
args, world = sys.argv[1:], Path("@WORLD@")
with (world / "calls").open("a") as log: log.write(json.dumps(args) + "\\n")
online, offline = (world / "internet").exists(), "--offline" in args
def dead(words):
    print(words, file=sys.stderr); sys.exit(2)
DEAD = "error: Failed to fetch: `https://pypi.org/simple/a/`\\n  Caused by: dns error"
if args[:2] == ["python", "install"]:
    if not (world / "python").exists():
        if offline or not online: dead(DEAD)
        (world / "python").write_text("")
elif args[0] == "venv":
    folder = Path(args[-1] if not args[-1].startswith("--") else args[-2])
    shutil.rmtree(folder, ignore_errors=True)
    (folder / "bin").mkdir(parents=True)
    python = folder / "bin/python"
    python.write_text('#!/bin/sh\\ncase "$*" in "-I -V") echo "Python 3.12.13" ;; *) exec @PYTHON@ "$@" ;; esac\\n'); python.chmod(0o755)
    (folder / "lib/python3.12/site-packages").mkdir(parents=True)
elif args[:2] == ["pip", "sync"]:
    cache = set((world / "cache").read_text().split())
    want = {}
    for name in args[2:]:
        if name.endswith((".txt", ".lock")):
            want.update(re.findall(r"^([a-z0-9-]+)==(\\S+)", Path(name).read_text(), re.M))
    missing = [f"{n}=={v}" for n, v in want.items() if f"{n}=={v}" not in cache]
    target = args[args.index("--target") + 1] if "--target" in args else None
    venv = Path(args[args.index("--python") + 1]).parent.parent
    site = Path(target) if target else venv / "lib/python3.12/site-packages"
    have = {} if target else {f.name[:-10].split("-")[0].replace("_", "-"): f.name[:-10].split("-")[1] for f in site.glob("*.dist-info")}
    missing = [one for one in missing if tuple(one.split("==")) not in have.items()]
    if not offline and not online: dead(DEAD)
    if "--dry-run" in args:
        if missing: print(f"Would download {len(missing)} packages", file=sys.stderr)
        sys.exit(0)
    if missing and offline: dead("error: Network connectivity is disabled")
    (world / "cache").write_text("\\n".join(cache | set(missing)))
    if not target and (world / "stop-half-way").exists():
        for f in list(site.glob("*.dist-info"))[:1]: f.rmdir()
        (world / "stop-half-way").unlink()
        os.kill(os.getppid(), 9); sys.exit(9)
    for f in site.glob("*.dist-info"): f.rmdir()
    for n, v in want.items(): (site / f"{n.replace('-', '_')}-{v}.dist-info").mkdir(parents=True)
'''
WINDOW = {"fastapi": "1", "numpy": "2"}
TURN = {"transformers": "5"}


def lock(pins: dict) -> str:
    return "".join(f"{name}=={version}\n" for name, version in pins.items())


class Mac:
    """A Mac with a release that worked, and its data folder."""

    def __init__(self, tmp_path: Path) -> None:
        self.world, self.data = tmp_path / "world", tmp_path / "data"
        self.world.mkdir()
        self.data.mkdir()
        self.payloads = self.data / "payload"
        (self.world / "cache").write_text("")
        self.uv = self.world / "uv"
        self.uv.write_text(UV.replace("@PYTHON@", sys.executable).replace("@WORLD@", str(self.world)))
        self.uv.chmod(0o755)
        self.port = 18890
        (self.data / "port").write_text(str(self.port))

    def internet(self, on: bool) -> None:
        (self.world / "internet").write_text("") if on else (self.world / "internet").unlink(missing_ok=True)

    def release(self, name: str, window: dict, turn: dict = TURN) -> Path:
        """The real scripts, a small lock, and an engine that says which release it is."""
        engine = self.payloads / name / "engine"
        layers = engine / "fire_engine/boxes/locks/layers"
        layers.mkdir(parents=True)
        (self.payloads / name / "web").mkdir()
        (self.payloads / name / "web/index.html").write_text("")
        for script in ("start", "bootstrap"):
            shutil.copy(ENGINE / script, engine / script)
        (engine / "requirements.lock").write_text(lock(window))
        (layers / "turn.txt").write_text(lock(turn))
        (engine / "nothing.py").write_text("")
        py_compile.compile(str(engine / "nothing.py"), cfile=str(engine / "fire_engine/__init__.pyc"))
        (engine / "fire_engine/boxes/libraries.py").write_text(textwrap.dedent('''
            import sys
            from pathlib import Path
            print("turn" if list(Path(sys.argv[1]).glob("lib/*/site-packages/transformers-*")) else "")
        '''))
        return engine

    def current(self, name: str, *also: str) -> None:
        for link in ("current", *also):
            (self.payloads / link).unlink(missing_ok=True)
            (self.payloads / link).symlink_to(name)

    def start(self) -> subprocess.CompletedProcess:
        """What the shell runs; the engine itself is replaced by a line that names the release."""
        name = os.readlink(self.payloads / "current")
        engine = self.payloads / name / "engine"
        for release in self.payloads.glob("*/engine/start"):  # the run ends where the engine would begin
            if "ENGINE RUNS" not in release.read_text():
                body = release.read_text()
                end = '[[ "$result" == 0 ]] || exit 78\n'
                at = body.index("fi\n", body.index(end)) + 3
                release.write_text(body[:at] + 'echo "ENGINE RUNS $FIRE_PAYLOAD_VERSION $(basename "$root")"; exit 0\n')
        (self.world / "calls").write_text("")
        env = {"PATH": "/usr/bin:/bin", "HOME": str(self.world), "FIRE_UV": str(self.uv), "FIRE_DIR": str(self.data),
               "FIRE_LOG_DIR": str(self.data / "logs"), "FIRE_SESSION_SECRET": "x", "FIRE_SHELL_VERSION": "1",
               "FIRE_PAYLOAD_VERSION": name}
        return subprocess.run([str(engine / "start")], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                              timeout=60)

    def window(self) -> dict:
        return {name: version for name, version in libraries.installed(self.data / "rt/.venv").items()}

    def stamp(self) -> str | None:
        path = self.data / "rt/.venv/.fire-bootstrap"
        return path.read_text().strip() if path.exists() else None

    def calls(self) -> list[list[str]]:
        return [json.loads(line) for line in (self.world / "calls").read_text().splitlines()]


def stamped(window: dict) -> str:
    return f"3.12.13 {hashlib.sha256(lock(window).encode()).hexdigest()}  requirements.lock"


@pytest.fixture
def machine(tmp_path):
    """A working Fire: release one, its voice's libraries in the window's environment, everything in the cache."""
    it = Mac(tmp_path)
    it.internet(True)
    it.release("one", WINDOW)
    it.current("one", "last-good")
    ran = it.start()
    assert "ENGINE RUNS one one" in ran.stdout, ran.stderr
    (it.data / "rt/.venv/lib/python3.12/site-packages/transformers-5.dist-info").mkdir()
    (it.world / "cache").write_text((it.world / "cache").read_text() + "\ntransformers==5\n")
    return it


def have(it: Mac, *pins: str) -> None:
    (it.world / "cache").write_text((it.world / "cache").read_text() + "\n" + "\n".join(pins) + "\n")


MORE = {**WINDOW, "httpx": "3"}


@mac
def test_one_package_more_opens_without_internet_when_the_cache_has_it(machine):
    machine.release("two", MORE)
    machine.current("two")
    have(machine, "httpx==3")
    machine.internet(False)
    ran = machine.start()
    assert "ENGINE RUNS two two" in ran.stdout, ran.stdout + ran.stderr
    assert machine.window() == {**MORE, **TURN}  # the voice's libraries never left
    assert machine.stamp() == stamped(MORE)
    assert "stopped:" not in ran.stdout and "progress:" not in ran.stdout  # nothing to say
    assert all("--offline" in call for call in machine.calls())


@mac
def test_a_package_the_voice_brought_already_needs_neither_cache_nor_internet(machine):
    machine.release("two", {**WINDOW, **TURN})
    machine.current("two")
    (machine.world / "cache").write_text("")
    machine.internet(False)
    assert "ENGINE RUNS two two" in machine.start().stdout


@mac
def test_without_internet_and_without_the_package_the_last_release_goes_on_at_once(machine):
    machine.release("two", MORE)
    machine.current("two")
    machine.internet(False)
    before = machine.window(), machine.stamp()
    ran = machine.start()
    assert "ENGINE RUNS one one" in ran.stdout, ran.stdout + ran.stderr
    assert (machine.window(), machine.stamp()) == before  # its environment is whole
    assert os.readlink(machine.payloads / "current") == "one"  # so the shell offers the update again
    assert os.readlink(machine.payloads / "last-good") == "one"
    machine.current("two")
    machine.internet(True)
    ran = machine.start()
    assert "ENGINE RUNS two two" in ran.stdout
    assert "progress: Updating… 100%" in ran.stdout and "First-time" not in ran.stdout
    assert machine.window() == {**MORE, **TURN} and machine.stamp() == stamped(MORE)


@mac
def test_with_nothing_to_go_back_to_the_shell_hears_why(machine):
    machine.release("two", MORE)
    machine.current("two", "last-good")
    machine.internet(False)
    ran = machine.start()
    assert ran.returncode == 78 and "stopped: No internet" in ran.stdout
    assert machine.stamp() == stamped(WINDOW)


@mac
def test_it_never_goes_back_to_a_release_the_environment_is_not_for(machine):
    machine.release("zero", {"fastapi": "0"})
    machine.release("two", MORE)
    machine.current("two")
    (machine.payloads / "last-good").unlink()
    (machine.payloads / "last-good").symlink_to("zero")
    machine.internet(False)
    assert machine.start().returncode == 78 and os.readlink(machine.payloads / "current") == "two"


@mac
def test_a_voices_new_library_that_is_not_here_comes_after_the_window(machine):
    machine.release("two", MORE, turn={"transformers": "6"})
    machine.current("two")
    ran = machine.start()
    assert "ENGINE RUNS two two" in ran.stdout and machine.window() == MORE  # the engine's top-up brings 6
    machine.current("one")
    assert "ENGINE RUNS one" in machine.start().stdout


@mac
def test_without_internet_a_voices_missing_library_keeps_the_last_release(machine):
    machine.release("two", MORE, turn={"transformers": "6"})
    machine.current("two")
    have(machine, "httpx==3")
    machine.internet(False)
    assert "ENGINE RUNS one one" in machine.start().stdout and machine.window() == {**WINDOW, **TURN}


@mac
def test_stopped_half_way_it_carries_no_stamp_and_the_next_start_makes_it_right(machine):
    machine.release("two", MORE)
    machine.current("two")
    have(machine, "httpx==3")
    machine.internet(False)
    (machine.world / "stop-half-way").write_text("")
    assert "ENGINE RUNS" not in machine.start().stdout
    assert machine.stamp() is None and machine.window() not in ({**WINDOW, **TURN}, {**MORE, **TURN})
    ran = machine.start()
    assert "ENGINE RUNS two two" in ran.stdout, ran.stdout + ran.stderr
    assert machine.window() == {**MORE, **TURN} and machine.stamp() == stamped(MORE)
    assert not (machine.data / "rt/.venv-changing").exists()


@mac
def test_a_list_left_beside_a_whole_environment_is_not_believed(machine):
    """Stopped after the list was written and before the stamp went: nothing had changed yet."""
    machine.release("two", MORE)
    machine.current("two")
    have(machine, "httpx==3")
    machine.internet(False)
    (machine.data / "rt/.venv-changing").write_text("")
    assert "ENGINE RUNS two two" in machine.start().stdout and machine.window() == {**MORE, **TURN}


@mac
def test_the_update_after_it_and_the_way_back_need_no_internet_either(machine):
    machine.release("two", MORE)
    machine.release("three", {**MORE, "fastapi": "2"})
    have(machine, "httpx==3", "fastapi==2")
    machine.internet(False)
    for name in ("two", "three", "one"):
        machine.current(name)
        assert f"ENGINE RUNS {name} {name}" in machine.start().stdout


# ── Windows and Linux ──────────────────────────────────────────────────────────────


@pytest.fixture
def desktop(tmp_path, monkeypatch):
    """desktop_bootstrap with a uv that answers from a cache, on a machine where release one ran."""
    from fire_engine.boxes import recipes

    engine, data = tmp_path / "engine", tmp_path / "data"
    env = {"FIRE_DIR": str(data), "FIRE_PAYLOAD_VERSION": "two", "FIRE_UV": "uv", "FIRE_UV_HOME": str(data / "uv"),
           "FIRE_LOG_DIR": str(data / "logs")}
    window = engine / "fire_engine/boxes/locks/desktop/linux-arm64/core.txt"
    window.parent.mkdir(parents=True)
    window.write_text(lock(MORE))
    monkeypatch.setattr(desktop_bootstrap, "target", lambda: "linux-arm64")
    monkeypatch.setattr(desktop_bootstrap, "ensure_vcrt", lambda *args, **kw: "")
    monkeypatch.setattr(desktop_bootstrap, "sys",
                        SimpleNamespace(version_info=(3, 12, 13), executable=sys.executable, stderr=sys.stderr))
    layer = tmp_path / "turn.txt"
    layer.write_text(lock(TURN))
    monkeypatch.setattr(libraries, "held", lambda venv: ["turn"] if "one" in str(venv) else [])
    monkeypatch.setattr(libraries, "lock_path", lambda name: layer)
    kitten = tmp_path / "kitten.txt"
    kitten.write_text("kittentts==1\n")
    monkeypatch.setattr(recipes, "lock_path", lambda name: kitten)
    monkeypatch.setattr(steps, "index_env", lambda name: {})
    old = data / "rt/environments/one"
    (old / ".venv").mkdir(parents=True)
    (old / ".venv/.fire-bootstrap").write_text("old")
    (old / ".venv-kitten").mkdir()
    (old / ".venv-kitten" / steps.VENV_MARKER).write_text("{}")
    it = SimpleNamespace(env=desktop_bootstrap.environment(engine, env), engine=engine, online=False, calls=[], old=old,
                         cache={"fastapi==1", "numpy==2", "transformers==5", "httpx==3", "kittentts==1"}, synced=None,
                         stamp=data / "rt/environments/two/.venv/.fire-bootstrap")

    def run(cmd, env=None, **kw):
        cmd = [str(part) for part in cmd]
        it.calls.append(cmd)
        if cmd[1] == "venv":
            folder = Path(cmd[-1])
            (folder / "bin").mkdir(parents=True, exist_ok=True)
            (folder / "bin/python").write_text("")
            return SimpleNamespace(returncode=0, stdout="")
        wanted = {line for path in cmd if path.endswith(".txt") for line in Path(path).read_text().split()}
        missing = wanted - it.cache
        if "--offline" not in cmd and not it.online:
            return SimpleNamespace(returncode=2, stdout="error: Failed to fetch\n  Caused by: dns error")
        if "--dry-run" in cmd:
            return SimpleNamespace(returncode=0, stdout=f"Would download {len(missing)} packages" if missing else "")
        if missing and "--offline" in cmd:
            return SimpleNamespace(returncode=2, stdout="error: Network connectivity is disabled")
        it.synced = wanted
        return SimpleNamespace(returncode=0, stdout="")

    def step(cmd, env):
        done = run(cmd, env)
        if done.returncode:
            raise desktop_bootstrap.Stopped(done.stdout)

    monkeypatch.setattr(desktop_bootstrap.subprocess, "run", run)
    monkeypatch.setattr(desktop_bootstrap, "step", step)
    return it


def test_windows_and_linux_open_from_the_cache_with_the_voices_libraries(desktop, capfd):
    assert desktop_bootstrap.setup(desktop.engine, desktop.env) is not None
    assert desktop.synced == {"fastapi==1", "numpy==2", "httpx==3", "transformers==5"}
    assert desktop.stamp.is_file() and all("--offline" in call for call in desktop.calls if call[1] == "pip")
    assert capfd.readouterr().out == "progress: Updating…\n"


def test_only_a_first_setup_on_windows_and_linux_says_it_is_one(desktop, capfd):
    shutil.rmtree(desktop.old)
    desktop.online = True
    assert desktop_bootstrap.setup(desktop.engine, desktop.env) is not None
    assert capfd.readouterr().out == "progress: First-time setup…\n"


@pytest.mark.parametrize("gone", ["httpx==3", "transformers==5", "kittentts==1"])
def test_windows_and_linux_keep_the_last_release_when_a_part_is_not_here(desktop, capfd, gone):
    """The window's, a library's, or the voice's own environment: no stamp, the reason said, the old folder untouched."""
    desktop.cache.discard(gone)
    assert desktop_bootstrap.setup(desktop.engine, desktop.env) is None
    assert "stopped: No internet" in capfd.readouterr().out
    assert not desktop.stamp.exists() and (desktop.old / ".venv/.fire-bootstrap").read_text() == "old"
    desktop.online = True
    assert desktop_bootstrap.setup(desktop.engine, desktop.env) is not None and desktop.stamp.is_file()
    assert ("transformers==5" in desktop.synced) == (gone != "transformers==5")  # a new one comes after the window


# ── what makes it hold ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize("folder", ["layers", "desktop/win-x64/layers", "desktop/linux-x64/layers",
                                    "desktop/linux-arm64/layers"])
def test_the_voices_libraries_share_every_version_so_one_sync_can_hold_them_all(folder):
    locks = {path.stem: {name: version for name, version, _ in libraries.pins(path)}
             for path in (ENGINE / "fire_engine/boxes/locks" / folder).glob("*.txt")}
    assert set(locks) == set(libraries.LAYERS)
    for one, other in combinations(locks.values(), 2):
        assert all(one[name] == other[name] for name in one.keys() & other.keys())


def test_what_a_venv_holds_is_read_by_the_layers_own_requirements(tmp_path):
    site = tmp_path / "lib/python3.12/site-packages"
    site.mkdir(parents=True)
    for name in libraries.top_level("voice-id"):
        (site / f"{name.replace('-', '_')}-0.dist-info").mkdir()
    assert libraries.held(tmp_path) == ["voice-id"]


def test_uv_asks_the_internet_only_for_what_is_not_here(monkeypatch):
    calls = []

    def run(cmd, ctx, **kw):
        calls.append(cmd)
        if "--offline" in cmd and len(calls) > 1:
            raise steps.StepError("not here")

    monkeypatch.setattr(steps, "run_command", run)
    ctx = SimpleNamespace(run=None, log=lambda line: None)
    steps.run_uv(["uv", "pip", "sync", "x.txt"], ctx)
    assert calls == [["uv", "pip", "sync", "--offline", "x.txt"]]
    steps.run_uv(["uv", "venv", "folder"], ctx)
    assert calls[1:] == [["uv", "venv", "--offline", "folder"], ["uv", "venv", "folder"]]


def test_a_voice_whose_new_environment_only_lacked_the_internet_is_tried_again():
    away = steps.StepError("uv failed")
    away.output = "error: Failed to fetch\n  Caused by: dns error"
    broken = steps.StepError("uv failed")
    broken.output = "error: Hash mismatch for `six==1`"
    assert said.offline(away) and not said.offline(broken) and runner.offline is said.offline


# ── Voice ID ───────────────────────────────────────────────────────────────────────


def test_voice_id_comes_back_as_the_engine_starts(monkeypatch, tmp_path):
    from fire_engine import voice_id_controller as vc

    asked = []
    state = {"enabled": True, "enrolled": [0.1], "here": False}
    monkeypatch.setattr(vc, "voice_id_state_root", lambda: tmp_path)
    monkeypatch.setattr(vc._vid, "is_enabled", lambda *a: state["enabled"])
    monkeypatch.setattr(vc._vid, "load_embedding", lambda *a: state["enrolled"])
    monkeypatch.setattr(vc._vid, "encoder_available", lambda: state["here"])
    monkeypatch.setattr(vc, "encoder_offered", lambda: True)
    monkeypatch.setattr(vc, "fetch_encoder", lambda: asked.append(1))
    assert vc.bring_back() and asked == [1]
    for change in ({"enabled": False}, {"enrolled": None}, {"here": True}):
        state.update({"enabled": True, "enrolled": [0.1], "here": False, **change})
        assert not vc.bring_back() and asked == [1]


def test_a_session_that_began_before_its_libraries_gets_voice_id_when_they_come(monkeypatch, tmp_path):
    import asyncio
    import threading

    from fire_engine import voice_id_controller as vc

    here, sent, gates = threading.Event(), [], []
    monkeypatch.setattr(vc._vid, "is_enabled", lambda *a: True)
    monkeypatch.setattr(vc._vid, "load_embedding", lambda *a: np.ones((1, 192), dtype=np.float32))
    monkeypatch.setattr(vc._vid, "get_threshold", lambda *a: 0.3)
    monkeypatch.setattr(vc._vid, "encoder_available", here.is_set)
    monkeypatch.setattr(vc._vid, "_get_encoder", lambda: None)
    monkeypatch.setattr(vc, "encoder_offered", lambda: True)
    monkeypatch.setattr(vc, "fetch_encoder", lambda: here)
    detector = SimpleNamespace(voice_id_strategy="faithful_pvad", speaker_gate=None, _voice_id_candidate=[],
                               _voice_id_candidate_prefix=[])

    def gate(value):
        detector.speaker_gate = value
        gates.append(value)

    detector.set_speaker_gate = gate

    async def session():
        async def send(frame):
            sent.append(frame)

        controller = vc.VoiceIdController(send_json=send, state_root=tmp_path)
        assert controller.install_gate(detector) is False and detector.speaker_gate is None
        here.set()
        await asyncio.wait_for(controller._following, 5)

    asyncio.run(session())
    assert detector.speaker_gate is not None and sent[-1]["active"] and "error" not in sent[-1]
