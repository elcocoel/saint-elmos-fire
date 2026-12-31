"""Fire deletes its own old versions (fire_engine/old_versions.py): what goes, what stays, on the Mac's links and on the
versions.json of Windows and Linux. All in temporary folders, with programs this test starts itself."""

import asyncio
import json
import os
import shutil
import subprocess
import sys

import pytest

from fire_engine import machine_readings, models_on_machine, old_versions
from fire_engine.desktop_platform import programs_folder

OLDEST, OLD, BEFORE, NOW, NEXT = (letter * 40 for letter in "abcde")
ALL = (OLDEST, OLD, BEFORE, NOW, NEXT)


class Machine:
    """Fire's data folder with five versions; ``record`` writes what the app keeps of them."""

    def __init__(self, root, kind):
        self.data, self.kind = root / "Fire", kind
        self.payloads = self.data / programs_folder("payload")
        self.environments = self.data / "rt" / programs_folder("environments")
        self.shared = self.data / "rt" / "engine" / "models"
        self.shared.mkdir(parents=True)
        (self.shared / "voice.bin").write_text("a voice")
        for name in ("state", "homes", "logs"):
            (self.data / name).mkdir()
            (self.data / name / "kept.json").write_text("{}")
        for version in ALL:
            (self.payloads / version / "engine").mkdir(parents=True)
            (self.payloads / version / "engine" / "part.py").write_text(version)
            if kind == "links":  # the Mac's version folders link to what every version shares
                (self.payloads / version / "engine" / "models").symlink_to(self.shared)
            else:
                (self.environments / version / ".venv").mkdir(parents=True)
        self.record(current=NOW, good=NOW, previous=BEFORE, staged=NEXT)

    def record(self, **names):
        if self.kind == "versions.json":
            (self.payloads / "versions.json").write_text(json.dumps(names))
            return
        for name, link in (("current", "current"), ("good", "last-good"), ("previous", "previous"), ("staged", "pending")):
            (self.payloads / link).unlink(missing_ok=True)
            if names.get(name):
                (self.payloads / link).symlink_to(names[name])

    def left(self, place=None):
        return {entry.name for entry in (place or self.payloads).iterdir() if entry.is_dir() and not entry.is_symlink()}


@pytest.fixture(params=["links", "versions.json"])
def machine(request, tmp_path):
    return Machine(tmp_path, request.param)


def test_the_older_versions_go_and_everything_else_stays(machine):
    (machine.payloads / "notes").mkdir()
    (machine.payloads / "rejected").write_text(OLDEST)
    outside = machine.data.parent / "outside"
    outside.mkdir()
    (outside / "file").write_text("mine")
    (machine.payloads / ("f" * 40)).symlink_to(outside)
    assert sorted(old_versions.clean(machine.data, NOW)) == sorted([OLDEST, OLD] * (1 if machine.kind == "links" else 2))
    assert machine.left() == {BEFORE, NOW, NEXT, "notes"}
    if machine.kind == "versions.json":
        assert machine.left(machine.environments) == {BEFORE, NOW, NEXT}
    assert (machine.payloads / "rejected").is_file() and (outside / "file").read_text() == "mine"
    assert (machine.payloads / ("f" * 40)).is_symlink(), "a link is no version folder"
    assert (machine.shared / "voice.bin").read_text() == "a voice", "links out of a version are never followed"
    assert all((machine.data / name / "kept.json").is_file() for name in ("state", "homes", "logs"))
    assert old_versions.clean(machine.data, NOW) == []


def test_nothing_goes_before_the_new_version_has_worked(machine):
    machine.record(current=NOW, good=BEFORE, previous=OLD)
    assert old_versions.clean(machine.data, NOW) == []
    machine.record(current=NOW)
    assert old_versions.clean(machine.data, NOW) == []
    assert machine.left() == set(ALL)


def test_a_version_a_program_runs_from_or_works_in_stays_until_it_ends(machine):
    wait = "import sys; print(flush=True); sys.stdin.read()"
    named = subprocess.Popen([sys.executable, "-c", wait, str(machine.payloads / OLDEST / "engine" / "part.py")],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    inside = subprocess.Popen([sys.executable, "-c", wait], cwd=machine.payloads / OLD / "engine",
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        for child in (named, inside):
            child.stdout.readline()
        assert old_versions.clean(machine.data, NOW) == []
        assert machine.left() == set(ALL)
        assert named.poll() is None and inside.poll() is None
    finally:
        for child in (named, inside):
            child.communicate()
    old_versions.clean(machine.data, NOW)
    assert machine.left() == {BEFORE, NOW, NEXT}


def test_a_version_a_bridge_record_names_stays(machine):
    record = machine.data / "homes" / "codex.owner.json"
    record.write_text(json.dumps({"pid": 1, "folder": str(machine.payloads / OLD / "engine")}))
    old_versions.clean(machine.data, NOW)
    assert machine.left() == {OLD, BEFORE, NOW, NEXT}
    record.unlink()
    old_versions.clean(machine.data, NOW)
    assert machine.left() == {BEFORE, NOW, NEXT}


def test_this_engines_own_version_stays_when_only_the_page_moved_on(machine):
    """Two page-only updates later the record no longer names the version this engine runs from."""
    old_versions.clean(machine.data, OLD)
    assert machine.left() == {OLD, BEFORE, NOW, NEXT}


@pytest.mark.parametrize("broken", ["process_table", "working_folders"])
def test_nothing_goes_when_the_running_programs_cannot_be_read(machine, monkeypatch, broken):
    monkeypatch.setattr(machine_readings, broken, lambda: {} if broken == "process_table" else [])
    assert old_versions.clean(machine.data, NOW) == []
    assert machine.left() == set(ALL)


def test_a_record_that_cannot_be_read_deletes_nothing(tmp_path):
    machine = Machine(tmp_path, "versions.json")
    (machine.payloads / "versions.json").write_text("{half")
    assert old_versions.clean(machine.data, NOW) == []
    assert machine.left() == set(ALL)


def test_a_failed_delete_is_left_for_next_time_and_the_others_still_go(machine, monkeypatch):
    real = shutil.rmtree

    def refuse(folder, *args, **kw):
        if OLDEST in str(folder):
            raise PermissionError("in use")
        real(folder, *args, **kw)

    monkeypatch.setattr(old_versions.shutil, "rmtree", refuse)
    assert set(old_versions.clean(machine.data, NOW)) == {OLD}
    assert machine.left() == {old_versions.ASIDE + OLDEST, BEFORE, NOW, NEXT}, "half deleted, it never passes for a version"
    monkeypatch.setattr(old_versions.shutil, "rmtree", real)
    assert set(old_versions.clean(machine.data, NOW)) == {OLDEST}
    assert machine.left() == {BEFORE, NOW, NEXT}


def test_one_clean_each_time_a_version_has_newly_worked(machine):
    env = {"FIRE_DIR": str(machine.data), "FIRE_PAYLOAD_VERSION": NOW}
    versions = old_versions.OldVersions(env, machine.payloads / NOW)
    machine.record(current=NOW, good=BEFORE, previous=OLD)
    assert versions.look() is None, "still on probation"
    machine.record(current=NOW, good=NOW, previous=BEFORE)
    thread = versions.look()
    thread.join(30)
    assert thread.daemon and machine.left() == {BEFORE, NOW}
    assert versions.look() is None
    machine.record(current=BEFORE, good=BEFORE, previous=NOW)
    versions.look().join(30)


def test_a_checkouts_engine_never_cleans(machine):
    env = {"FIRE_DIR": str(machine.data), "FIRE_PAYLOAD_VERSION": NOW}
    assert old_versions.OldVersions(env).look() is None, "this checkout is not the version it is told"
    assert old_versions.OldVersions({"FIRE_DIR": str(machine.data)}, machine.payloads / NOW).look() is None
    assert old_versions.OldVersions({}).look() is None
    assert machine.left() == set(ALL)


def test_the_engines_pass_looks():
    looked = []

    class Models:
        def idle_pass(self):
            pass

    async def run():
        task = asyncio.create_task(models_on_machine.policy_loop(Models(), every=0.01, tidy=lambda: looked.append(1)))
        await asyncio.sleep(0.2)
        task.cancel()

    asyncio.run(run())
    assert looked


def test_the_working_folders_of_running_programs_are_read(tmp_path):
    child = subprocess.Popen([sys.executable, "-c", "import sys; print(flush=True); sys.stdin.read()"], cwd=tmp_path,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        child.stdout.readline()
        assert os.path.realpath(tmp_path) in {os.path.realpath(folder) for folder in machine_readings.working_folders()}
    finally:
        child.communicate()


def test_a_voice_brought_by_a_version_that_is_gone_is_still_removed_whole(tmp_path):
    """The Mac's receipts name a model through the version folder of that day, a link to the shared models."""
    from fire_engine.boxes import receipts, recipes, runner
    from fire_engine.boxes.layout import Layout

    data, shared = tmp_path / "Fire", tmp_path / "Fire" / "rt" / "engine" / "models"
    engine = data / programs_folder("payload") / NOW / "engine"
    old = data / programs_folder("payload") / OLDEST
    (shared / "a-voice").mkdir(parents=True)
    engine.mkdir(parents=True)
    (engine / "models").symlink_to(shared)
    (shared / "a-voice" / "model").write_text("large")
    (shared / "kept").write_text("another voice's")
    (data / "state").mkdir()
    (data / "state" / "mine").write_text("the user's")
    layout = Layout.for_engine({"FIRE_DIR": str(data), "FIRE_RUNTIME": str(data / "rt"), "HF_HOME": str(data / "rt" / "hf")},
                               engine=engine)
    recipe = recipes.load("parakeet")
    receipt = receipts.receipt_path(layout, recipe.id)
    receipt.parent.mkdir()
    outside = str(old / "engine" / "models" / ".." / ".." / ".." / "state" / "mine")
    receipt.write_text(json.dumps({"placed": [
        str(old / "engine" / "models" / "a-voice" / "model"), outside,
        str(data / "state" / "mine"), str(old / "engine" / "models")]}))
    runner.remove(recipe, layout)
    assert not (shared / "a-voice" / "model").exists() and not receipt.exists()
    assert (shared / "kept").is_file() and (data / "state" / "mine").is_file()
