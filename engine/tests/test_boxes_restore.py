"""A new release on Windows and Linux starts in its own environment folder (desktop_bootstrap.paths): the box venvs of
the release before stay where they were, for a rollback, and the models and receipts are shared. A box installed before
gets its own venv back by itself (fire_engine/boxes/runner.py, ``Downloads.restore_venvs``): in a new folder it makes
itself, from its lock and uv's cache, then its self-check and its receipt, listed while it runs; no model downloads,
nothing of the old folder changes, nothing else at that place is ever written or removed, and the box isn't ready on
the old receipt until its own self-check passed on the new venv."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from boxes_fakes import FakeServer, make_venv, tiny_recipe
from fire_engine import desktop_vcrt, editions
from fire_engine.boxes import receipts, runner, said, steps
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.layout import Layout

#: What a sentence calls the box here: its label, or alpha's own word for it (the public export runs as alpha).
SAID = editions.box_name("kitten", "Tiny")


def ok_check(*_args) -> dict:
    return {"ok": True, "kind": "speak", "seconds": 0.6}


def release_layout(tmp: Path, version: str) -> Layout:
    """One release's layout: its venvs in ``rt/environments/<version>``, the models, cache and receipts shared."""
    root = tmp / "rt" / "environments" / version
    venvs = {"core": root / ".venv", "kitten": root / ".venv-kitten", "asr-latest": root / ".venv-asr-latest",
             "convert": tmp / "models" / ".staging" / "convert-venv"}
    return Layout(engine=tmp / "payloads" / version / "engine", models=tmp / "models", hub=tmp / "hf" / "hub",
                  voices=tmp / "models" / "voices", venvs=venvs, uv_home=tmp / "uv")


class FakeUv:
    """``uv venv`` makes the interpreter, ``uv pip sync`` succeeds (or fails with ``fail``); every command kept."""

    def __init__(self, fail: str | None = None) -> None:
        self.calls: list[list[str]] = []
        self.fail = fail

    def __call__(self, cmd, ctx, **_kw) -> None:
        cmd = [str(c) for c in cmd]
        self.calls.append(cmd)
        if cmd[1] == "venv":
            python = Path(cmd[-1]) / "bin" / "python"
            python.parent.mkdir(parents=True, exist_ok=True)
            python.write_text("#!/bin/sh\n")
        elif cmd[1:3] == ["pip", "sync"] and self.fail:
            raise steps.StepError(self.fail)

    def verbs(self) -> list[str]:
        return [c[1] if c[1] == "venv" else " ".join(c[1:3]) for c in self.calls]


class Checks:
    """The self-check: ok, unless the box is in ``failing``; every box checked kept."""

    def __init__(self, *failing: str) -> None:
        self.failing, self.seen = set(failing), []

    def __call__(self, lay, recipe, *_args) -> dict:
        self.seen.append(recipe.id)
        return {"ok": False, "error": "it spoke 0.00 s"} if recipe.id in self.failing else ok_check()


def protected(folder: Path) -> Path:
    """A folder that isn't Fire's: it must come out of every test exactly as it went in."""
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "keep.txt").write_text("the user's")
    return folder


def install_under(tmp_path, monkeypatch, *recipes_, venv: str):
    """``recipes_`` installed under release ``old`` on ``venv``; the shell now starts release ``new``."""
    monkeypatch.setenv("FIRE_PAYLOAD_VERSION", "new")
    monkeypatch.setattr(runner, "per_release_venvs", lambda: True)  # Windows and Linux; this test runs anywhere
    old, new = release_layout(tmp_path, "old"), release_layout(tmp_path, "new")
    server = recipes_[0]._server
    make_venv(old, "core")
    make_venv(old, venv, ours=True)
    for recipe in recipes_:
        runner.install(recipe, old, opener=server, check=ok_check)
    make_venv(new, "core")  # the splash's own, built by desktop_bootstrap
    by_id = {r.id: r for r in recipes_}
    real = rc.load
    monkeypatch.setattr(rc, "load", lambda box_id: by_id.get(box_id) or real(box_id))
    monkeypatch.setattr(rc, "all_recipes", lambda: list(recipes_))
    uv = FakeUv()
    monkeypatch.setattr(steps, "run_command", uv)
    (tmp_path / "uv").write_text("")
    return old, new, uv


def tiny(server, box_id, venv):
    recipe = tiny_recipe(server, box_id=box_id, venv=venv)
    object.__setattr__(recipe, "_server", server)
    return recipe


@pytest.fixture
def updated(tmp_path, monkeypatch):
    """Kitten (its own venv) installed under release ``old``; the shell now starts release ``new``."""
    server = FakeServer()
    recipe = tiny(server, "kitten", "kitten")
    old, new, uv = install_under(tmp_path, monkeypatch, recipe, venv="kitten")
    return {"server": server, "recipe": recipe, "old": old, "new": new, "uv": uv, "uv_path": tmp_path / "uv",
            "tmp": tmp_path}


def downloads(case, *, check=ok_check, start_reason=lambda _box: None) -> runner.Downloads:
    return runner.Downloads(layout=case["new"], opener=case["server"], uv=case["uv_path"], check=check,
                            start_reason=start_reason)


def test_an_installed_box_gets_its_venv_back_in_the_new_release_with_no_model_download(updated):
    recipe, old, new, server = updated["recipe"], updated["old"], updated["new"], updated["server"]
    before = receipts.read(new, "kitten")
    old_marker = (old.venvs["kitten"] / steps.VENV_MARKER).read_text()
    requests = len(server.requests)
    assert receipts.status(new, recipe).state == "missing"  # what the update did

    mgr = downloads(updated)
    assert mgr.restore_venvs() == ["kitten"]
    assert mgr.wait_idle(5)
    assert mgr.list() == [{"id": "kitten", "state": "ready", "bytesDone": 8000, "bytesTotal": 8000}]  # listed
    assert updated["uv"].verbs() == ["venv", "pip sync"] and updated["uv"].calls[1][-1] == str(rc.lock_path("kitten"))
    assert len(server.requests) == requests  # no model file fetched again
    assert steps.venv_state(new, "kitten") == "ours" and receipts.status(new, recipe).state == "ready"
    after = receipts.read(new, "kitten")
    assert after["venv"]["path"] == str(new.venvs["kitten"]) and after["venv"]["how"] == "built"
    assert after["placed"] == before["placed"] and after["adopted"] is False and after["files"] == before["files"]
    assert not receipts.restore_path(new, "kitten").exists()  # proven: the mark is gone with the new receipt
    # The release before keeps its own venv, untouched, for a rollback.
    assert old.python("kitten").exists() and (old.venvs["kitten"] / steps.VENV_MARKER).read_text() == old_marker
    assert receipts.status(old, recipe).state == "ready"
    assert mgr.restore_venvs() == []  # once back, nothing more


def test_a_download_meanwhile_joins_the_restore(updated):
    mgr = downloads(updated)
    with mgr._lock:  # hold the queue so the restore is still waiting when the person presses Download
        assert mgr.restore_venvs() == ["kitten"]
        assert mgr.start("kitten") == {"id": "kitten", "state": "queued", "bytesDone": 0, "bytesTotal": 8000}
        assert len(mgr._queue) + (mgr._current is not None) == 1
    assert mgr.wait_idle(5) and mgr.list()[0]["state"] == "ready"
    assert updated["uv"].verbs() == ["venv", "pip sync"]


# ── the self-check decides, box by box, on the new venv ─────────────────────────────


def test_a_failed_self_check_keeps_the_box_missing_not_ready_on_its_old_receipt(updated):
    recipe, old, new = updated["recipe"], updated["old"], updated["new"]
    before = receipts.read(new, "kitten")
    mgr = downloads(updated, check=Checks("kitten"))
    assert mgr.restore_venvs() == ["kitten"]
    assert mgr.wait_idle(5)
    (row,) = mgr.list()
    assert row == {"id": "kitten", "state": "failed", "bytesDone": 8000, "bytesTotal": 8000,
                   "error": said.CHECK.format(name="Tiny"), "errorDetails": row["errorDetails"], "errorShort": "Downloaded, but it didn’t work."}
    assert "Tiny's self-check failed after the rebuild: it spoke 0.00 s" in row["errorDetails"]
    assert steps.venv_state(new, "kitten") == "ours"  # a finished venv is kept for the next try
    # Unchanged recipe digest, old receipt, a new interpreter: still not ready, and it says why.
    assert receipts.read(new, "kitten") == before and before["recipe"] == recipe.digest
    assert receipts.status(new, recipe) == receipts.Status(
        "missing", f"{SAID} isn't set up again after the update: Download · 0 MB.")
    assert receipts.status(old, recipe).state == "ready"  # the release before: its own venv, its receipt, untouched
    # The next start checks it again, on the venv already there (no rebuild), and it comes back.
    updated["uv"].calls.clear()
    again = downloads(updated)
    assert again.restore_venvs() == ["kitten"]
    assert again.wait_idle(5) and again.list()[0]["state"] == "ready"
    assert updated["uv"].calls == [] and receipts.status(new, recipe).state == "ready"
    assert not receipts.restore_path(new, "kitten").exists()


def test_a_shared_venv_with_one_good_and_one_failing_box(tmp_path, monkeypatch):
    server = FakeServer()
    whisper, unified = tiny(server, "whisper", "asr-latest"), tiny(server, "unified", "asr-latest")
    old, new, uv = install_under(tmp_path, monkeypatch, unified, whisper, venv="asr-latest")
    requests = len(server.requests)
    checks = Checks("unified")
    mgr = runner.Downloads(layout=new, opener=server, uv=tmp_path / "uv", check=checks, start_reason=lambda _b: None)
    assert sorted(mgr.restore_venvs()) == ["unified", "whisper"]
    assert mgr.wait_idle(5)
    assert uv.verbs() == ["venv", "pip sync"]  # built once, by whichever ran first
    assert sorted(checks.seen) == ["unified", "unified", "whisper"]  # the failing one once more by itself
    assert {r["id"]: r["state"] for r in mgr.list()} == {"unified": "failed", "whisper": "ready"}
    assert receipts.status(new, whisper).state == "ready" and receipts.status(new, unified).state == "missing"
    assert steps.venv_state(new, "asr-latest") == "ours"  # whisper speaks on it
    assert receipts.status(old, unified).state == "ready" and receipts.status(old, whisper).state == "ready"
    # Retry: only the failing box, no rebuild, and whisper is never touched.
    checks.failing.clear()
    checks.seen.clear()
    assert mgr.restore_venvs() == ["unified"]
    assert mgr.wait_idle(5) and checks.seen == ["unified"] and uv.verbs() == ["venv", "pip sync"]
    assert receipts.status(new, unified).state == "ready" and len(server.requests) == requests


def test_a_box_whose_restore_never_ran_is_still_missing_and_runs_next_start(updated):
    """Marked when queued: an engine that stops before the job runs leaves the box missing, not ready."""
    recipe, new = updated["recipe"], updated["new"]
    mgr = downloads(updated)
    with mgr._lock:
        assert mgr.restore_venvs() == ["kitten"]
        mgr._queue.clear()  # the engine stops here
    make_venv(new, "kitten", ours=True)  # say a sibling box built the shared venv meanwhile
    assert receipts.status(new, recipe).state == "missing"
    again = downloads(updated)
    assert again.restore_venvs() == ["kitten"] and again.wait_idle(5)
    assert receipts.status(new, recipe).state == "ready"


def test_a_download_after_a_failed_restore_clears_its_mark(updated):
    recipe, new, server = updated["recipe"], updated["new"], updated["server"]
    mgr = downloads(updated, check=Checks("kitten"))
    mgr.restore_venvs()
    assert mgr.wait_idle(5) and receipts.status(new, recipe).state == "missing"
    requests = len(server.requests)
    runner.install(recipe, new, opener=server, check=ok_check)  # the person's Download: files checked in place
    assert receipts.status(new, recipe).state == "ready" and not receipts.restore_path(new, "kitten").exists()
    assert len(server.requests) == requests


# ── never anyone else's folder ─────────────────────────────────────────────────────


def test_a_link_at_the_venvs_place_is_never_written_or_removed(updated):
    target = protected(updated["tmp"] / "the user's folder")
    updated["new"].venvs["kitten"].symlink_to(target, target_is_directory=True)
    mgr = downloads(updated)
    assert mgr.restore_venvs() == []
    assert mgr.wait_idle(1) and updated["uv"].calls == []
    assert sorted(p.name for p in target.iterdir()) == ["keep.txt"]


def test_a_folder_already_there_with_no_interpreter_is_left_as_it_is(updated):
    target = protected(updated["new"].venvs["kitten"])
    mgr = downloads(updated)
    assert mgr.restore_venvs() == []
    assert updated["uv"].calls == [] and sorted(p.name for p in target.iterdir()) == ["keep.txt"]


def test_a_junction_or_reparse_point_counts_as_a_link(updated, monkeypatch):
    target = protected(updated["new"].venvs["kitten"])
    monkeypatch.setattr(runner.os.path, "isjunction", lambda path: Path(path) == target)
    assert runner.linked(target)
    monkeypatch.setattr(runner.os.path, "isjunction", lambda path: False)
    real = os.lstat

    class Attrs:
        def __init__(self, st):
            self.st_file_attributes = runner.REPARSE_POINT
            self.st_mode = st.st_mode

    monkeypatch.setattr(runner.os, "lstat", lambda path: Attrs(real(path)) if Path(path) == target else real(path))
    assert runner.linked(target) and not runner.linked(target.parent)


def test_a_linked_environment_folder_is_never_built_into(updated, monkeypatch, tmp_path):
    new = updated["new"]
    elsewhere = protected(tmp_path / "elsewhere")
    home = new.venvs["core"].parent
    (elsewhere / ".venv").mkdir()
    real = runner.linked
    monkeypatch.setattr(runner, "linked", lambda path: Path(path) == home or real(path))
    mgr = downloads(updated)
    assert mgr.restore_venvs() == []
    assert updated["uv"].calls == [] and not new.venvs["kitten"].exists()


def test_a_folder_that_appears_before_the_job_runs_is_never_taken(updated):
    new = updated["new"]
    mgr = downloads(updated)
    with mgr._lock:
        assert mgr.restore_venvs() == ["kitten"]
        target = protected(new.venvs["kitten"])  # someone's, between the queue and the job
    assert mgr.wait_idle(5)
    (row,) = mgr.list()
    assert row["state"] == "failed" and row["error"] == said.IN_THE_WAY.format(name="Tiny")
    assert "is already on this machine; left as it is" in row["errorDetails"]
    assert updated["uv"].calls == [] and sorted(p.name for p in target.iterdir()) == ["keep.txt"]
    assert receipts.status(new, updated["recipe"]).state == "missing"


def test_a_failed_build_removes_only_the_folder_it_made_and_is_tried_again(updated):
    recipe, new = updated["recipe"], updated["new"]
    before = receipts.read(new, "kitten")
    updated["uv"].fail = "uv pip sync failed (2): no network and no cached wheel for onnxruntime"
    mgr = downloads(updated)
    assert mgr.restore_venvs() == ["kitten"]
    assert mgr.wait_idle(5)
    (row,) = mgr.list()
    assert row["state"] == "failed" and row["error"] == said.SETUP.format(name="Tiny")
    assert "no cached wheel for onnxruntime" in row["errorDetails"]
    assert not os.path.lexists(new.venvs["kitten"])  # gone, not a venv that would look ready
    assert receipts.status(new, recipe).state == "missing" and receipts.read(new, "kitten") == before
    assert not receipts.resync_failed(new, "kitten")  # resync_stale's own once-per-lock mark is not this one's
    updated["uv"].fail = None
    assert mgr.restore_venvs() == ["kitten"]  # the next start (or a Download) tries again
    assert mgr.wait_idle(5) and mgr.list()[0]["state"] == "ready"
    assert receipts.status(new, recipe).state == "ready"


def test_a_folder_swapped_for_a_link_during_the_build_is_never_removed(updated, monkeypatch):
    new = updated["new"]
    target = protected(updated["tmp"] / "the user's folder")

    def swap_then_fail(cmd, ctx, **kw):
        updated["uv"](cmd, ctx, **kw)
        if str(cmd[1]) == "pip":
            import shutil
            shutil.rmtree(new.venvs["kitten"])
            new.venvs["kitten"].symlink_to(target, target_is_directory=True)
            raise steps.StepError("uv pip sync failed")

    monkeypatch.setattr(steps, "run_command", swap_then_fail)
    mgr = downloads(updated)
    mgr.restore_venvs()
    assert mgr.wait_idle(5) and mgr.list()[0]["state"] == "failed"
    assert sorted(p.name for p in target.iterdir()) == ["keep.txt"]


def test_an_earlier_restores_half_made_folder_is_its_own_to_replace(updated, monkeypatch):
    """That very folder (its recorded identity): rebuilt next start."""
    target = _half_made_by_a_restore(updated, monkeypatch)
    (target / "half").write_text("")
    again = downloads(updated)
    assert again.restore_venvs() == ["kitten"] and again.wait_idle(5)
    assert again.list()[0]["state"] == "ready" and not (target / "half").exists()


def test_a_folder_whose_identity_cant_be_read_is_never_removed(updated, monkeypatch):
    """A file system with no file id: the restore builds in the folder it made, but never removes it."""
    monkeypatch.setattr(runner, "folder_identity", lambda path: None)
    updated["uv"].fail = "uv pip sync failed (2)"
    mgr = downloads(updated)
    assert mgr.restore_venvs() == ["kitten"] and mgr.wait_idle(5) and mgr.list()[0]["state"] == "failed"
    target = updated["new"].venvs["kitten"]
    assert target.is_dir()  # left, not removed unverified
    assert json.loads(receipts.restore_path(updated["new"], "kitten").read_text())["made"] is None
    updated["uv"].fail = None
    again = downloads(updated)
    assert again.restore_venvs() == ["kitten"] and again.wait_idle(5)
    (row,) = again.list()
    assert row["state"] == "failed" and row["error"] == said.IN_THE_WAY.format(name="Tiny")
    assert "is already on this machine; left as it is" in row["errorDetails"]
    assert receipts.status(updated["new"], updated["recipe"]).state == "missing"


def test_a_plain_folder_swapped_in_during_the_build_is_never_removed(updated, monkeypatch):
    new = updated["new"]
    target = new.venvs["kitten"]

    def swap_then_fail(cmd, ctx, **kw):
        updated["uv"](cmd, ctx, **kw)
        if str(cmd[1]) == "pip":
            target.rename(updated["tmp"] / "the restore's, kept aside")  # its inode stays taken
            protected(target)
            raise steps.StepError("uv pip sync failed")

    monkeypatch.setattr(steps, "run_command", swap_then_fail)
    mgr = downloads(updated)
    mgr.restore_venvs()
    assert mgr.wait_idle(5) and mgr.list()[0]["state"] == "failed"
    assert sorted(p.name for p in target.iterdir()) == ["keep.txt"]


def test_a_cancelled_rebuild_leaves_no_half_made_venv(updated, monkeypatch):
    new = updated["new"]
    mgr = downloads(updated)

    def cancel_during_sync(cmd, ctx, **_kw):
        updated["uv"](cmd, ctx)
        if str(cmd[1]) == "pip":
            mgr.cancel("kitten")
            raise runner.Aborted("Aborted")

    monkeypatch.setattr(steps, "run_command", cancel_during_sync)
    assert mgr.restore_venvs() == ["kitten"]
    assert mgr.wait_idle(5) and mgr.list() == []
    assert not new.venvs["kitten"].exists() and receipts.status(new, updated["recipe"]).state == "missing"


def test_a_restore_cancelled_before_it_runs_says_so(updated):
    recipe, new = updated["recipe"], updated["new"]
    mgr = downloads(updated)
    with mgr._lock:
        assert mgr.restore_venvs() == ["kitten"]
        assert receipts.status(new, recipe).reason == f"{SAID} is setting up again after the update."
        assert mgr.cancel("kitten") is True
    assert mgr.wait_idle(5) and updated["uv"].calls == []
    assert receipts.status(new, recipe) == receipts.Status(
        "missing", f"{SAID} isn't set up again after the update: Download · 0 MB.")
    assert mgr.restore_venvs() == ["kitten"] and mgr.wait_idle(5)  # the next start brings it back
    assert receipts.status(new, recipe).state == "ready"


@pytest.mark.parametrize("why", ["never installed", "a model file is gone", "can't start here", "the Mac"])
def test_nothing_is_restored_that_wasnt_installed_or_cant_run(updated, monkeypatch, why):
    recipe, new = updated["recipe"], updated["new"]
    start_reason = lambda _box: None  # noqa: E731
    if why == "never installed":
        receipts.receipt_path(new, "kitten").unlink()
    elif why == "a model file is gone":
        rc.target(new, recipe.files[1]).unlink()
    elif why == "can't start here":
        start_reason = lambda _box: "Kitten can't start on this machine."  # noqa: E731
    elif why == "the Mac":
        monkeypatch.undo()  # the real gate, on this Mac's test run (no FIRE_PAYLOAD_VERSION either)
        monkeypatch.setattr(steps, "run_command", updated["uv"])
    mgr = downloads(updated, start_reason=start_reason)
    assert mgr.restore_venvs() == []
    assert mgr.wait_idle(1) and mgr.list() == [] and updated["uv"].calls == []
    assert not receipts.restore_path(new, "kitten").exists()


def test_on_windows_the_rebuilt_venv_registers_the_new_payloads_cpp_runtime(updated, monkeypatch):
    new, old = updated["new"], updated["old"]
    registered: list[tuple[Path, Path, bool]] = []
    monkeypatch.setattr(desktop_vcrt, "packaged", lambda env=None: True)
    monkeypatch.setattr(desktop_vcrt, "ensure",
                        lambda venv, engine, python, run, fresh=False: registered.append((venv, Path(engine), fresh))
                        or "written")
    mgr = downloads(updated)
    assert mgr.restore_venvs() == ["kitten"]
    assert mgr.wait_idle(5) and mgr.list()[0]["state"] == "ready"
    assert registered == [(new.venvs["kitten"].resolve(), new.engine, True)]  # the payload that runs it
    assert json.loads((new.venvs["kitten"] / steps.VENV_MARKER).read_text())["lock"] == rc.lock_digest("kitten")
    assert old.engine != new.engine  # the old venv keeps its own payload's (never rewritten here)


def test_the_gate_is_the_packaged_windows_and_linux_app(monkeypatch):
    import sys
    assert runner.per_release_venvs({"FIRE_PAYLOAD_VERSION": ""}) is False  # a source run
    monkeypatch.setattr(sys, "platform", "win32")  # the platform layer answers (desktop_platform.desktop_payload)
    assert runner.per_release_venvs({"FIRE_PAYLOAD_VERSION": "1537"}) is True
    monkeypatch.setattr(sys, "platform", "darwin")
    assert runner.per_release_venvs({"FIRE_PAYLOAD_VERSION": "commit"}) is False  # the Mac app
    monkeypatch.setattr(sys, "platform", "linux")
    assert runner.per_release_venvs({"FIRE_PAYLOAD_VERSION": "1537"}) is True


def _half_made_by_a_restore(updated, monkeypatch):
    """A restore whose build failed and whose cleanup couldn't remove its folder (Windows: a file still held open)."""
    import types

    updated["uv"].fail = "uv pip sync failed (2)"
    with monkeypatch.context() as held:
        held.setattr(runner, "shutil", types.SimpleNamespace(rmtree=lambda *a, **k: None))
        mgr = downloads(updated)
        assert mgr.restore_venvs() == ["kitten"] and mgr.wait_idle(5) and mgr.list()[0]["state"] == "failed"
    updated["uv"].fail = None
    target = updated["new"].venvs["kitten"]
    assert target.is_dir() and steps.venv_state(updated["new"], "kitten") != "ours"
    return target


def test_a_plain_folder_put_in_place_of_a_half_made_one_is_never_removed(updated, monkeypatch):
    target = _half_made_by_a_restore(updated, monkeypatch)
    target.rename(updated["tmp"] / "the half-made one, kept aside")  # its inode stays taken: no reuse
    protected(target)  # the user's own folder, at the very same path
    updated["uv"].calls.clear()
    mgr = downloads(updated)
    assert mgr.restore_venvs() == ["kitten"] and mgr.wait_idle(5)
    assert sorted(p.name for p in target.iterdir()) == ["keep.txt"]  # the user's folder, as it was
    assert updated["uv"].calls == []
    (row,) = mgr.list()
    assert row["state"] == "failed" and row["error"] == said.IN_THE_WAY.format(name="Tiny")
    assert "is already on this machine; left as it is" in row["errorDetails"]
    assert receipts.status(updated["new"], updated["recipe"]).state == "missing"
