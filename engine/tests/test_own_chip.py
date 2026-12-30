"""On Windows on ARM, which translates Fire, the listener runs as a program for ARM (fire_engine/boxes/own_chip.py): in an
environment beside the box's own, only after it heard the self-check's words, and whatever fails leaves the box as it is on
every other computer. There nothing changes: no command, no download, no file."""
from __future__ import annotations

import json
import logging
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

import made_up_machines as made
from boxes_fakes import FakeServer, make_venv, tiny_recipe
from fire_engine import desktop_platform, first_run, platform_data, support_facts, this_machine
from fire_engine.boxes import own_chip, receipts, runner, steps
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.layout import Layout
from fire_engine.stacks import newest_asr
from test_ears_late_answer import WORKER
from test_boxes_restore import FakeUv

ARM, ORDINARY = "qualcomm, translated", "intel, mixed, windows"
BOTH = "listener-arm64"
SOUND = np.zeros(1600, dtype=np.float32)


@pytest.fixture
def fire(tmp_path, monkeypatch):
    """``fire(kind)``: Fire's Windows build on that made-up machine, with a listener's box to install."""
    monkeypatch.setattr(own_chip, "_off", set())
    monkeypatch.setattr(platform_data, "here", lambda: "win-x64")
    for name in ("FIRE_MODELS", "FIRE_ASR_LATEST_PYTHON", "FIRE_KITTEN_PYTHON", "FIRE_UV_HOME"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("FIRE_RUNTIME", str(tmp_path / "rt"))
    monkeypatch.setenv("FIRE_MODELS", str(tmp_path / "models"))
    monkeypatch.setenv("FIRE_UV_HOME", str(tmp_path / "uv-home"))
    monkeypatch.setenv("HF_HUB_CACHE", str(tmp_path / "hub"))
    (tmp_path / "uv").write_text("")

    def on(kind, *boxes, uv=None):
        machine = made.lay(monkeypatch, tmp_path / "machine", kind)
        monkeypatch.setattr(this_machine, "this", lambda: machine)
        server, uv = FakeServer(), uv or Uv()
        recipes = [tiny_recipe(server, box_id=box, venv="asr-latest") for box in boxes or ("unified",)]
        real = rc.load
        monkeypatch.setattr(rc, "load", lambda box, *a: next((r for r in recipes if r.id == box), None) or real(box, *a))
        monkeypatch.setattr(rc, "all_recipes", lambda *_a: recipes)
        monkeypatch.setattr(steps, "run_command", uv)
        layout = Layout.for_engine()
        make_venv(layout, "core")
        return SimpleNamespace(layout=layout, uv=uv, server=server, recipes=recipes, recipe=recipes[0], uv_path=tmp_path / "uv",
                               downloads=lambda check: runner.Downloads(layout=layout, opener=server, uv=tmp_path / "uv", check=check,
                                                                        start_reason=lambda _box: None),
                               install=lambda check, box=0: runner.install(recipes[box], layout, opener=server, uv=tmp_path / "uv", check=check))
    return on


class Uv(FakeUv):
    """``without``: what it can't make, as when the internet is away. Keeps each command's environment."""

    def __init__(self, without: str | None = None) -> None:
        super().__init__()
        self.without, self.envs = without, []

    def __call__(self, cmd, ctx, **kw) -> None:
        self.envs.append(kw.get("env") or {})
        super().__call__(cmd, ctx, **kw)
        if self.without and any(self.without in str(part) for part in cmd):
            raise steps.StepError("error sending request")

    def pythons(self) -> list[str]:
        return [call[call.index("--python") + 1] for call in self.calls if call[1] == "venv"]


class Hears:
    """The self-check: which listener it heard with, and which of the two fail. It is a process of its own: it knows nothing of
    ``_off``, only what is on the disk."""

    def __init__(self, *failing: str) -> None:
        self.failing, self.used = failing, []

    def __call__(self, layout, recipe, *_args) -> dict:
        off, own_chip._off = own_chip._off, set()
        used = "arm" if own_chip.python(recipe.id, layout, trying=True) else "x64"
        own_chip._off = off
        self.used.append(used)
        return {"ok": False, "error": "it heard ''"} if used in self.failing else {"ok": True, "seconds_taken": 1.0}


# ── the machine and the file ────────────────────────────────────────────────────────


@pytest.mark.parametrize("kind, level, arm", [(ARM, "avx2", "dotprod"), ("qualcomm, no dotprod", "baseline", "baseline")])
def test_windows_on_arm_has_a_level_for_each_kind_of_program(fire, kind, level, arm):
    fire(kind)
    machine = this_machine.this()
    assert (machine.translated, machine.architecture, machine.level, machine.level_for("arm64")) == (True, "x64", level, arm)


@pytest.mark.parametrize("kind, file", [(ARM, "libparakeet-arm64-dotprod.dll"), ("qualcomm, no dotprod", "libparakeet-arm64.dll")])
def test_the_arm_program_loads_the_file_for_arm(fire, tmp_path, monkeypatch, kind, file):
    fire(kind)
    native = tmp_path / "engine" / "native"
    native.mkdir(parents=True)
    for name in json.loads((Path(__file__).resolve().parents[2] / "apps/desktop/scripts/parakeet-pins.json").read_text())["win-x64"]:
        (native / name).write_bytes(b"x")
    monkeypatch.setattr(desktop_platform, "__file__", str(tmp_path / "engine" / "fire_engine" / "desktop_platform.py"))
    monkeypatch.setattr(desktop_platform, "os", SimpleNamespace(name="nt"))
    translated = desktop_platform.native_library("parakeet").name
    assert "arm64" not in translated and desktop_platform.native_library("parakeet", own_chip=True).name == file
    # In the listener's own process: Python for ARM on Windows.
    monkeypatch.setattr(desktop_platform, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(desktop_platform, "build_chip", lambda *_a: "ARM64")
    assert desktop_platform.native_library("parakeet").name == file


def test_a_python_for_arm_still_finds_the_model(monkeypatch, tmp_path):
    """The x64 Fire's ARM listener reads the model's name as win-arm64, and that Fire carries no lock for win-arm64."""
    sys.path.insert(0, str(Path(newest_asr.TOOLS)))
    import desktop_speech

    monkeypatch.setattr(platform_data, "here", lambda: "win-arm64")
    lock = rc.lock_path
    monkeypatch.setattr(rc, "lock_path", lambda venv, platform=None: lock(venv, platform) if platform == "win-x64" else Path("not carried"))
    machine = made.lay(monkeypatch, tmp_path / "machine", ORDINARY)
    monkeypatch.setattr(this_machine, "this", lambda: machine)
    monkeypatch.setenv("HF_HUB_CACHE", str(tmp_path / "hub"))
    for box in ("unified", "parakeet"):
        assert desktop_speech.snapshot(box).name == next(f for f in rc.load(box, "win-x64").files if f.get("repo") and not f.get("dest"))["rev"]


# ── setting it up ───────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("kind", [ARM, "qualcomm, no dotprod"])
def test_windows_on_arm_gets_it_beside_the_other(fire, kind):
    it, check = fire(kind), Hears()
    it.install(check)
    assert check.used == ["arm"] and it.uv.pythons() == ["3.12.13", "cpython-3.12.13-windows-aarch64-none"]
    assert it.uv.calls[3][-1].endswith("win-x64/listener-arm64.txt") and "--require-hashes" in it.uv.calls[3]
    # Its Python never stands where the shell looks for Fire's own.
    assert [Path(env["UV_PYTHON_INSTALL_DIR"]).name for env in it.uv.envs] == ["python", "python", "python-arm64", "python-arm64"]
    assert own_chip.python("unified") == it.layout.python(BOTH) and steps.venv_state(it.layout, "asr-latest") == "ours"
    assert receipts.status(it.layout, it.recipe).state == "ready"


@pytest.mark.parametrize("kind", [ORDINARY, "intel, old", "amd", "arm, linux", "apple"])
def test_every_other_computer_does_what_it_did(fire, kind):
    it, check = fire(kind), Hears()
    it.install(check)
    assert check.used == ["x64"] and it.uv.verbs() == ["venv", "pip sync"] and it.uv.pythons() == ["3.12.13"]
    assert not it.layout.venvs[BOTH].exists() and own_chip.python("unified") is None
    downloads = it.downloads(check)
    assert downloads.resync_stale() == [] and len(it.uv.calls) == 2


@pytest.mark.parametrize("kind, more", [(ARM, 1), (ORDINARY, 0)])
def test_setups_size_counts_it_once_and_only_there(fire, kind, more):
    fire(kind, "unified", "parakeet")
    size, plan = first_run.runtime_download_bytes, first_run.installation_plan(["unified", "parakeet"], False)
    assert not plan.get("error") and plan["runtimeBytes"] == size("asr-latest") + more * size(BOTH) and size(BOTH) > 10_000_000
    assert len(plan["runtimes"]) == 1  # no new line on the page


def test_one_that_does_not_load_leaves_the_other(fire):
    it, check = fire(ARM), Hears("arm")
    it.install(check)
    assert check.used == ["arm", "arm", "x64"]  # a check that fails is run once more, as every one is
    assert own_chip.python("unified") is None and receipts.status(it.layout, it.recipe).state == "ready"
    own_chip._off.clear()  # Fire starts again
    assert own_chip.python("unified") is None and it.downloads(check).resync_stale() == []


def test_a_fault_of_both_is_not_held_against_it(fire):
    it = fire(ARM)
    with pytest.raises(runner.CheckFailed):
        it.install(Hears("arm", "x64"))
    it.install(check := Hears())
    assert check.used == ["arm"] and own_chip.python("unified")


def test_one_that_can_not_be_made_leaves_the_other_and_comes_at_a_later_start(fire):
    it, check = fire(ARM, uv=Uv(without="listener-arm64")), Hears()
    it.install(check)
    assert check.used == ["x64"] and receipts.status(it.layout, it.recipe).state == "ready"
    it.uv.without = None
    downloads = it.downloads(check)
    assert downloads.resync_stale() == ["unified"] and downloads.wait_idle(5)
    assert check.used == ["x64", "arm"] and own_chip.python("unified") and receipts.status(it.layout, it.recipe).state == "ready"
    assert downloads.resync_stale() == []


def test_a_start_without_internet_asks_nothing_of_a_listener_that_works(fire):
    it, check = fire(ARM, uv=Uv(without="listener-arm64")), Hears()
    it.install(check)
    downloads = it.downloads(check)
    assert downloads.resync_stale() == ["unified"] and downloads.wait_idle(5)
    assert check.used == ["x64"] and receipts.status(it.layout, it.recipe).state == "ready" and not receipts.resync_failed(it.layout, "asr-latest")


def test_a_fire_set_up_before_this_gets_it_in_the_background(fire):
    """The environment made for x64 is there and stays as it is."""
    it, check = fire(ARM, "unified", "parakeet"), Hears()
    machine, own = this_machine.this(), own_chip.environment
    own_chip.environment = lambda _box: None  # as the version before
    try:
        it.install(check), it.install(check, 1)
    finally:
        own_chip.environment = own
    marker = (it.layout.venvs["asr-latest"] / steps.VENV_MARKER).read_text()
    assert machine.translated and check.used == ["x64", "x64"]
    downloads = it.downloads(check)
    assert downloads.resync_stale() == ["unified", "parakeet"] and downloads.wait_idle(5)
    assert check.used[2:] == ["arm", "arm"] and it.uv.verbs() == ["venv", "pip sync"] * 2  # made once, for both
    assert (it.layout.venvs["asr-latest"] / steps.VENV_MARKER).read_text() == marker


def test_an_environment_of_another_kind_of_processor_is_made_anew(fire):
    it = fire(ARM)
    make_venv(it.layout, BOTH, ours=True)  # today's lock, and no word that it is for ARM
    assert steps.venv_state(it.layout, BOTH) == "missing"
    it.install(Hears())
    assert "--clear" in it.uv.calls[2] and json.loads((it.layout.venvs[BOTH] / steps.VENV_MARKER).read_text())["chip"] == "arm64"
    assert steps.venv_state(it.layout, BOTH) == "ours"


def test_what_it_proved_counts_for_its_lock_alone(fire, monkeypatch):
    it = fire(ARM)
    it.install(Hears())
    real = rc.lock_digest
    monkeypatch.setattr(rc, "lock_digest", lambda name, *a: "newer" if name == BOTH else real(name, *a))
    assert own_chip.python("unified") is None and own_chip.wanting(it.layout, "unified")


def test_it_goes_with_the_last_box_that_uses_it(fire):
    it, check = fire(ARM, "unified", "parakeet"), Hears()
    it.install(check), it.install(check, 1)
    runner.remove(it.recipes[0], it.layout)
    assert it.layout.venvs[BOTH].is_dir()
    runner.remove(it.recipes[1], it.layout)
    assert not it.layout.venvs[BOTH].exists()


# ── hearing ─────────────────────────────────────────────────────────────────────────


@pytest.fixture
def ears(fire, tmp_path):
    """Two workers: the first Python's follows a plan, the other's always answers. ``ears(step)`` -> the ears."""
    it = fire(ARM)
    it.install(Hears())
    worker = tmp_path / "worker" / "worker.py"
    worker.parent.mkdir()
    worker.write_text(WORKER)
    arm = it.layout.python(BOTH)
    made_ears = []

    def make(*plan, x64=0, runs=True):
        (worker.parent / "plan").write_text(json.dumps(plan))
        arm.write_text(f'#!/bin/sh\necho arm >> "{worker.parent}/who"\nexec "{sys.executable}" "$@"\n' if runs else "no program")
        other = tmp_path / "x64"
        other.write_text(f'#!/bin/sh\necho x64 >> "{worker.parent}/who"\nexec "{sys.executable}" "$@"\n' if not x64 else "#!/bin/sh\nexit 1\n")
        arm.chmod(0o755), other.chmod(0o755)
        made_ears.append(newest_asr.Ears(python_path=other, worker_path=worker, startup_timeout_s=10, response_timeout_s=1))
        made_ears[-1].box = "unified"
        made_ears[-1].who = lambda: (worker.parent / "who").read_text().split()
        return made_ears[-1]

    yield make
    for one in made_ears:
        one.close()


def test_it_hears(ears):
    hears = ears()
    assert [hears.transcribe(SOUND) for _ in range(2)] == ["sentence 1", "sentence 2"] and hears.who() == ["arm"]


@pytest.mark.parametrize("step", [{"dies": True}, {"error": "it does not load"}, {"late": 2}])
def test_a_sentence_it_fails_at_is_heard_by_the_other(ears, step, caplog):
    hears = ears({}, step)
    hears.transcribe(SOUND)
    with caplog.at_level(logging.WARNING):
        assert hears.transcribe(SOUND) == "sentence 3"
    assert hears.transcribe(SOUND) == "sentence 4" and hears.who() == ["arm", "x64"]
    assert "the other one hears now" in caplog.text


def test_one_that_does_not_start_costs_no_sentence(ears):
    hears = ears(runs=False)
    assert hears.transcribe(SOUND) == "sentence 1" and hears.who() == ["x64"]


def test_a_sentence_neither_can_hear_is_the_sentences_fault(ears):
    hears = ears({}, {"error": "no such file"}, {"error": "no such file"})
    hears.transcribe(SOUND)
    with pytest.raises(RuntimeError, match="no such file"):
        hears.transcribe(SOUND)
    assert own_chip.python("unified")


def test_closing_it_is_no_fault_of_its(ears):
    import threading

    hears, errors = ears({}, {"late": 5}), []
    hears.response_timeout_s = 20
    hears.transcribe(SOUND)

    def ask():
        try:
            hears.transcribe(SOUND)
        except Exception as error:  # noqa: BLE001
            errors.append(error)

    asking = threading.Thread(target=ask)
    asking.start()
    while not (hears.worker_path.parent / "count").read_text() == "2":
        pass
    hears.close()
    asking.join(10)
    assert errors and hears.who() == ["arm"] and own_chip.python("unified")


def test_the_report_names_what_runs(fire, monkeypatch):
    it = fire(ARM)
    monkeypatch.setattr(desktop_platform, "mlx_runtimes", lambda: False)
    it.install(Hears())
    assert support_facts._runs("unified", "listener")["listenerLibrary"].startswith("libparakeet-arm64")
