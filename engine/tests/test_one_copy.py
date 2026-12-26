"""A box's self-check and that box's own workers never hold its model in memory together (fire_engine/boxes/one_copy.py),
with real processes standing in for the two copies: a check waits while the voice or the ears are loaded, gives way at
once when they load, and runs when they have closed. And a check that fails once by chance is run once more, never in a
circle."""

from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np
import pytest

from boxes_fakes import FakeServer, layout as make_layout, make_venv, tiny_recipe
from fire_engine import chatterbox, voice_engines
from fire_engine.boxes import one_copy, receipts, runner
from fire_engine.boxes import recipes as rc
from fire_engine.stacks import newest_asr
from fire_engine.worker_process import group_options, kill_session

#: A worker as Fire's are: ready, then an answer to each question (the ears' words, or a voice's samples).
WORKER = """
import json, sys
import numpy as np
print(json.dumps({"event": "ready"}), flush=True)
for line in sys.stdin:
    ask = json.loads(line)
    if "out" in ask:
        np.save(ask["out"], np.full(2400, 0.2, dtype=np.float32))
    print(json.dumps({"id": ask["id"], "text": "hello", "sample_rate": 24000}), flush=True)
"""
#: A check as Fire's is: a process whose model is in a worker of its own, in a process group of its own.
CHECK = """
import subprocess, sys, time
from pathlib import Path
from fire_engine.worker_process import group_options
model = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(20)"], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, **group_options())
Path(sys.argv[1]).write_text(str(model.pid))
time.sleep(20)
"""


def alive(pid: int) -> bool:
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(state) and not state.startswith("Z")


def until(true, seconds: float = 5.0) -> bool:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if true():
            return True
        time.sleep(0.01)
    return bool(true())


class World:
    """An install whose voice (or ears) works and has no receipt, so its check comes in the background."""

    def __init__(self, tmp_path, monkeypatch, box: str) -> None:
        self.tmp, self.box = tmp_path, box
        self.lay = make_layout(tmp_path)
        make_venv(self.lay, "core", ours=True)
        self.server = FakeServer()
        self.recipe = tiny_recipe(self.server, box_id=box)
        real = rc.load
        monkeypatch.setattr(rc, "load", lambda b: self.recipe if b == box else real(b))
        monkeypatch.setattr(rc, "all_recipes", lambda: [self.recipe])
        self.script = tmp_path / "worker.py"
        self.script.write_text(WORKER)
        self.checks: list[str] = []
        self.model = tmp_path / "model.pid"
        self.check = self.quick
        self.manager = runner.Downloads(layout=self.lay, opener=self.server, uv=None, start_reason=lambda _b: None,
                                        check=lambda *a: self.check(*a))

    def here(self) -> None:
        for f in self.recipe.files:
            path = rc.target(self.lay, f)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(self.server.files[rc.url(f)])

    def worker(self):
        if self.box == "unified":
            ears = newest_asr.Ears(python_path=Path(sys.executable), worker_path=self.script, startup_timeout_s=20,
                                   response_timeout_s=20)
            ears.box = "unified"
            return ears
        if self.box == "chatterbox":
            return chatterbox.ChatterboxTTS(python_path=Path(sys.executable), worker_path=self.script)

        class Kitten(type(voice_engines.ENGINES["kitten"])):
            def warm_request(self):
                return None

            def request(self, voice, lang):
                return {}

        return voice_engines.WorkerTTS(Kitten(), python_path=Path(sys.executable), model=self.tmp, worker_path=self.script)

    def use(self, worker) -> bool:
        """One phrase spoken, or heard; whether it came through."""
        if self.box == "unified":
            return worker.transcribe(np.zeros(1600, dtype=np.float32)) == "hello"
        voice = {"ref": self.script} if self.box == "chatterbox" else {}
        return worker.render("Hello.", "a voice", **voice)[0].size == 2400

    def quick(self, *_args) -> dict:
        self.checks.append("ran")
        return {"ok": True}

    def whole(self, _layout, _recipe, abort, _background) -> dict:
        """A check that holds a second copy until it is stopped, through the runner's own way of stopping one."""
        self.checks.append("began")
        code = Path(__file__).resolve().parents[1]
        proc = subprocess.Popen([sys.executable, "-c", CHECK, str(self.model)], cwd=code, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, **group_options(session=True))
        detach = abort.on_abort(lambda: kill_session(proc))
        proc.communicate()
        detach()
        if abort.aborted:
            raise runner.Aborted("Aborted")
        return {"ok": True}


@pytest.fixture(params=["chatterbox", "kitten", "unified"])
def world(request, tmp_path, monkeypatch):
    return World(tmp_path, monkeypatch, request.param)


def test_a_check_waits_while_its_own_worker_is_loaded_and_runs_once_that_has_closed(world):
    world.here()
    worker = world.worker()
    try:
        assert world.use(worker)
        assert world.manager.adopt_all() == [world.box] and world.manager.wait_idle(5)
        assert world.checks == [] and worker._process.poll() is None  # no second copy, and the voice was left alone
        assert receipts.status(world.lay, world.recipe).available and not receipts.adopt_failed(world.lay, world.recipe)
        assert world.manager.list() == [] and world.manager.look_again() == [] and world.use(worker)
    finally:
        worker.close()
    assert world.manager.look_again() == [world.box] and world.manager.wait_idle(5)
    assert world.checks == ["ran"] and receipts.status(world.lay, world.recipe).state == "ready"
    assert world.manager.look_again() == []


def test_a_voice_that_loads_during_its_check_stops_it_at_once_and_loses_no_phrase(world):
    world.here()
    world.check = world.whole
    world.manager.adopt_all()
    assert until(world.model.is_file) and until(lambda: world.model.read_text() != "")
    second = int(world.model.read_text())
    assert alive(second)
    worker, seen = world.worker(), []
    start = type(worker)._start_worker if hasattr(worker, "_start_worker") else None
    if start is not None:
        worker._start_worker = lambda: (seen.append(alive(second)), start(worker))
    began = time.monotonic()
    try:
        assert world.use(worker)  # the first phrase, asked for in the middle of the check
        assert time.monotonic() - began < 4  # it never waited for the check to end (20 s)
        assert not alive(second) and seen in ([], [False])  # the check's copy was gone before the voice's own loaded
        assert world.manager.wait_idle(5) and world.checks == ["began"]
        assert receipts.status(world.lay, world.recipe).available and not receipts.adopt_failed(world.lay, world.recipe)
    finally:
        worker.close()
    world.check = world.quick
    assert world.manager.look_again() == [world.box] and world.manager.wait_idle(5)
    assert receipts.status(world.lay, world.recipe).state == "ready"


def test_a_download_asked_for_closes_what_an_old_worker_still_holds(tmp_path, monkeypatch):
    """Its files were gone and come again: that worker speaks for nobody, and the check runs without it."""
    world = World(tmp_path, monkeypatch, "chatterbox")
    worker = world.worker()
    assert world.use(worker)
    world.manager.start("chatterbox")
    assert world.manager.wait_idle(10)
    assert world.checks == ["ran"] and worker._process is None
    assert receipts.status(world.lay, world.recipe).state == "ready"


def test_a_cancelled_check_ends_with_everything_it_started(tmp_path, monkeypatch):
    world = World(tmp_path, monkeypatch, "chatterbox")
    world.check = world.whole
    world.manager.start("chatterbox")
    assert until(world.model.is_file) and until(lambda: world.model.read_text() != "")
    second = int(world.model.read_text())
    assert world.manager.cancel("chatterbox") and world.manager.wait_idle(5)
    assert not alive(second)


def test_the_real_check_stops_with_its_whole_tree(tmp_path, monkeypatch):
    """``run_check`` itself, on a stand-in for the check's program."""
    lay = make_layout(tmp_path)
    python = lay.python("core")
    python.parent.mkdir(parents=True)
    python.write_text(f"#!{sys.executable}\n" + CHECK.replace("sys.argv[1]", repr(str(tmp_path / "model.pid")))
                      .replace("import subprocess", f"import sys; sys.path.insert(0, {str(Path(runner.__file__).parents[2])!r})\nimport subprocess", 1))
    python.chmod(0o755)
    lay.engine.mkdir(exist_ok=True)
    abort, model, ended = runner.Abort(), tmp_path / "model.pid", []

    def run() -> None:
        try:
            runner.run_check(lay, tiny_recipe(FakeServer()), abort)
        except runner.Aborted:
            ended.append(time.monotonic())

    thread = threading.Thread(target=run)
    thread.start()
    assert until(model.is_file, 10) and until(lambda: model.read_text() != "")
    second, asked = int(model.read_text()), time.monotonic()
    abort.trigger()
    thread.join(10)
    assert ended and ended[0] - asked < 3 and not alive(second)


# ── once more, never in a circle ────────────────────────────────────────────────────


def answers(world, *oks) -> None:
    left = list(oks)

    def check(*_args) -> dict:
        world.checks.append("ran")
        ok = left.pop(0) if left else False
        return {"ok": ok, **({} if ok else {"error": "it spoke 0.12 s at a level of 0.0000"})}

    world.check = check


@pytest.mark.parametrize("how", ["press", "background"])
def test_a_check_that_fails_once_by_chance_is_run_once_more_by_itself(tmp_path, monkeypatch, how):
    world = World(tmp_path, monkeypatch, "chatterbox")
    answers(world, False, True)
    if how == "press":
        world.manager.start("chatterbox")
    else:
        world.here()
        world.manager.adopt_all()
    assert world.manager.wait_idle(5) and world.checks == ["ran", "ran"]
    assert receipts.status(world.lay, world.recipe).state == "ready" and not receipts.is_unproven(world.lay, "chatterbox")


def test_a_check_that_fails_twice_is_said_and_left_to_the_person(tmp_path, monkeypatch):
    world = World(tmp_path, monkeypatch, "chatterbox")
    answers(world)
    world.manager.start("chatterbox")
    assert world.manager.wait_idle(5) and world.checks == ["ran", "ran"]
    assert world.manager.list()[0]["state"] == "failed"
    for _ in range(3):  # Fire starts again and again: it says so, and loads nothing
        manager = runner.Downloads(layout=world.lay, opener=world.server, uv=None, start_reason=lambda _b: None,
                                   check=lambda *a: world.check(*a))
        assert manager.carry_on() == [] and manager.wait_idle(5)
        (row,) = manager.list()
        assert row["state"] == "failed" and "it spoke 0.12 s" in row["error"] and len(world.checks) == 2
    answers(world, True)
    assert manager.start("chatterbox")["state"] == "queued" and manager.wait_idle(5)  # their Retry
    assert receipts.status(world.lay, world.recipe).state == "ready" and receipts.begun(world.lay) == []


def test_a_new_recipe_is_tried_again_by_itself(tmp_path, monkeypatch):
    world = World(tmp_path, monkeypatch, "chatterbox")
    receipts.mark_unproven(world.lay, "chatterbox", failed=(world.recipe, "it spoke 0.12 s"))
    assert receipts.check_failed(world.lay, world.recipe)
    path = receipts.unproven_path(world.lay, "chatterbox")
    path.write_text(json.dumps({**json.loads(path.read_text()), "recipe": "an older one"}))
    assert receipts.check_failed(world.lay, world.recipe) is None
    assert world.manager.carry_on() == ["chatterbox"] and world.manager.wait_idle(5)
    assert receipts.status(world.lay, world.recipe).state == "ready"
