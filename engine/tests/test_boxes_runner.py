"""A voice box from nothing to ready (fire_engine/boxes/runner.py, Orca's ModelManager flow): staged in .partial, every hash
checked before anything moves, one fetch again then failed, the venv and steps, the self-check, then the receipt; the
engine's queue (one at a time, join in flight, cancel at once, resume), and adoption of an install with no receipt."""

from __future__ import annotations

import json
import threading
import time
import types

import pytest

from boxes_fakes import FakeServer, Reply, layout as make_layout, make_venv, tiny_recipe
from fire_engine import editions
from fire_engine.boxes import receipts, runner, said, steps
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.download import Aborted


def ok_check(*_args) -> dict:
    return {"ok": True, "kind": "speak", "seconds": 0.6}


@pytest.fixture
def lay(tmp_path):
    out = make_layout(tmp_path)
    make_venv(out, "core", ours=True)
    return out


def states_of(recipe, lay, server, **kw):
    seen: list[str] = []

    def report(state, done, total):
        if not seen or seen[-1] != state:
            seen.append(state)
    receipt = runner.install(recipe, lay, opener=server, check=kw.pop("check", ok_check), report=report, **kw)
    return seen, receipt


def test_a_box_installs_into_the_hugging_face_cache_with_its_receipt(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    seen, receipt = states_of(recipe, lay, server)
    assert seen == ["downloading", "verifying", "downloading", "verifying", "setting-up", "verifying", "ready"]
    snapshot = lay.hub / "models--test-org--tiny" / "snapshots" / ("a" * 40)
    assert (snapshot / "weights/part0.bin").stat().st_size == 3000 and (snapshot / "weights/part1.bin").is_file()
    assert (lay.hub / "models--test-org--tiny" / "refs" / "main").read_text() == "a" * 40
    assert receipt["recipe"] == recipe.digest and receipt["check"]["ok"] and len(receipt["placed"]) == 2
    assert json.loads((lay.receipts / "kokoro.json").read_text())["adopted"] is False
    assert not (lay.staging / "kokoro.partial").exists()
    assert receipts.status(lay, recipe).state == "ready"


def test_two_repos_with_the_same_file_name_each_get_their_own(lay):
    # The Clean build's Chatterbox: its model and its tokenizer both have config.json and model.safetensors.
    server = FakeServer()
    recipe = tiny_recipe(server, two_repos=True)
    runner.install(recipe, lay, opener=server, check=ok_check)
    for f in recipe.files:
        assert rc.target(lay, f).read_bytes() == server.files[rc.url(f)]


def test_a_file_can_land_in_another_repos_cache_folder(lay):
    # Kokoro's voices: mlx-community's bytes, where mlx-audio's KokoroPipeline reads them (prince-canuma/Kokoro-82M).
    server = FakeServer()
    recipe = tiny_recipe(server)
    moved = rc.Recipe(**{**recipe.__dict__, "files": tuple(
        {**f, "as": {"repo": "other/voices", "rev": "c" * 40}} for f in recipe.files)})
    runner.install(moved, lay, opener=server, check=ok_check)
    home = lay.hub / "models--other--voices"
    assert (home / "refs" / "main").read_text() == "c" * 40
    assert (home / "snapshots" / ("c" * 40) / "weights/part0.bin").is_file()
    assert not (lay.hub / "models--test-org--tiny").exists()


def test_someone_elses_file_in_the_way_is_never_replaced_and_nothing_downloads(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    path = rc.target(lay, recipe.files[1])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"theirs")
    with pytest.raises(runner.BoxError, match="already on this computer with other bytes; left as it is"):
        runner.install(recipe, lay, opener=server, check=ok_check)
    assert path.read_bytes() == b"theirs" and server.requests == []


def test_files_with_a_dest_land_in_models(lay):
    server = FakeServer()
    recipe = tiny_recipe(server, dest=True)
    runner.install(recipe, lay, opener=server, check=ok_check)
    assert (lay.models / "tiny/part0.bin").is_file() and not (lay.hub / "models--test-org--tiny").exists()


def test_a_file_that_fails_its_hash_is_fetched_once_more(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    first = recipe.files[0]
    good = server.files[rc.url(first)]
    server.script(rc.url(first), Reply(200, b"x" * len(good), {"Content-Length": str(len(good))}),
                  Reply(200, good, {"Content-Length": str(len(good))}))
    runner.install(recipe, lay, opener=server, check=ok_check)
    assert receipts.status(lay, recipe).state == "ready" and len(server.ranges(rc.url(first))) == 2


def test_failing_twice_fails_the_box_names_its_source_and_installs_nothing(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    second = recipe.files[1]
    server.script(rc.url(second), Reply(200, b"x" * second["size"], {"Content-Length": str(second["size"])}))
    with pytest.raises(runner.BoxError, match=r"weights/part1.bin from huggingface.co/test-org/tiny @ aaaaaaaaaa "
                                              r"didn't match its recipe's hash twice; nothing was installed"):
        runner.install(recipe, lay, opener=server, check=ok_check)
    assert not (lay.hub / "models--test-org--tiny" / "snapshots").exists()  # nothing half-made moved into place
    assert receipts.read(lay, "kokoro") is None and receipts.status(lay, recipe).state == "missing"


def test_how_long_a_voices_own_check_took_is_kept_for_the_report(lay, monkeypatch):
    noted = []
    monkeypatch.setattr(runner.speech_numbers, "note_check", lambda *one: noted.append(one))
    recipe = types.SimpleNamespace(id="kitten", kind="voice")
    check = lambda *_: {"ok": True, "seconds_taken": 2.5}  # noqa: E731
    assert runner.prove(lay, recipe, runner.Abort(), False, check)["ok"] and noted == [("kitten", 2.5)]


def test_a_failed_self_check_writes_no_receipt(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    with pytest.raises(runner.BoxError, match="self-check failed: it spoke 0.00 s"):
        runner.install(recipe, lay, opener=server, check=lambda *_: {"ok": False, "error": "it spoke 0.00 s"})
    assert receipts.read(lay, "kokoro") is None


def test_files_already_here_are_hash_checked_in_place_and_never_downloaded(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    for f in recipe.files:
        path = rc.target(lay, f)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(server.files[rc.url(f)])
    receipt = runner.install(recipe, lay, opener=server, check=ok_check)
    assert server.requests == [] and receipt["placed"] == []


def test_a_file_here_with_the_wrong_bytes_fails_and_is_left_as_it_is(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    path = rc.target(lay, recipe.files[0])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"y" * recipe.files[0]["size"])
    for f in recipe.files[1:]:
        rc.target(lay, f).write_bytes(server.files[rc.url(f)])
    with pytest.raises(runner.BoxError, match="doesn't match the recipe's hash; left as it is"):
        runner.install(recipe, lay, opener=server, check=ok_check)
    assert path.read_bytes() == b"y" * recipe.files[0]["size"]


def test_fires_own_damaged_files_are_fetched_again(tmp_path):
    """In the installed app's own folder nothing else puts files: a cut-off file, one with other bytes and an older
    Fire's revision mark are replaced, and only what is damaged is downloaded."""
    lay = make_layout(tmp_path)
    lay.own = tmp_path
    make_venv(lay, "core", ours=True)
    server = FakeServer()
    recipe = tiny_recipe(server, sizes=(3000, 5000, 700))
    runner.install(recipe, lay, opener=server, check=ok_check)
    short, other, whole = (rc.target(lay, f) for f in recipe.files)
    short.write_bytes(b"half")
    other.write_bytes(b"y" * 5000)
    ref = lay.hub / "models--test-org--tiny" / "refs" / "main"
    ref.write_text("b" * 40)
    assert receipts.status(lay, recipe).state == "missing"
    server.requests.clear()
    runner.install(recipe, lay, opener=server, check=ok_check)
    assert [p.read_bytes() for p in (short, other, whole)] == [server.files[rc.url(f)] for f in recipe.files]
    assert ref.read_text() == "a" * 40 and receipts.status(lay, recipe).state == "ready"
    assert sorted(url for url, _ in server.requests) == sorted(rc.url(f) for f in recipe.files[:2])


def test_a_folder_linked_into_fires_own_is_still_someone_elses(tmp_path):
    lay = make_layout(tmp_path)
    lay.own = tmp_path / "own"
    lay.own.mkdir()
    theirs = tmp_path / "theirs"
    theirs.mkdir()
    (lay.own / "hf").symlink_to(theirs)
    assert lay.owns(lay.own / "models" / "x") and not lay.owns(lay.own / "hf" / "x") and not make_layout(tmp_path).owns(tmp_path / "x")


def test_another_revision_in_the_cache_is_not_overwritten(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    ref = lay.hub / "models--test-org--tiny" / "refs" / "main"
    ref.parent.mkdir(parents=True)
    ref.write_text("b" * 40)
    with pytest.raises(runner.BoxError, match="points test-org/tiny at another revision"):
        runner.install(recipe, lay, opener=server, check=ok_check)
    assert ref.read_text() == "b" * 40 and server.requests == []


def test_too_little_disk_is_said_before_anything_downloads(lay, monkeypatch):
    server = FakeServer()
    recipe = tiny_recipe(server)
    monkeypatch.setattr(runner, "_free_bytes", lambda path: 1000)
    with pytest.raises(runner.BoxError, match=r"^Needs 0 MB, only 0 MB free$"):
        runner.install(recipe, lay, opener=server, check=ok_check)
    assert server.requests == []


def test_the_venv_is_built_from_its_lock_and_a_hand_made_one_is_never_synced(tmp_path):
    lay = make_layout(tmp_path)
    calls: list[list[str]] = []

    def fake_run(cmd, cwd=None, env=None):
        calls.append([str(c) for c in cmd])
        if cmd[1] == "venv":
            make_venv(lay, "kitten")
        assert env["UV_CACHE_DIR"].startswith(str(lay.uv_home)) and env["UV_PYTHON_PREFERENCE"] == "only-managed"

    ctx = steps.Ctx(layout=lay, abort=runner.Abort(), uv=tmp_path / "uv", run=fake_run)
    (tmp_path / "uv").write_text("")
    assert steps.ensure_venv(ctx, "kitten") == "built"
    assert [c[1:3] for c in calls] == [["venv", "--clear"], ["pip", "sync"]]
    assert "--require-hashes" in calls[1] and calls[1][-1].endswith("locks/kitten.txt")
    assert steps.venv_state(lay, "kitten") == "ours" and steps.ensure_venv(ctx, "kitten") == "present"

    calls.clear()
    make_venv(lay, "asr-latest")  # made by hand (no marker): the dev setup's
    assert steps.venv_state(lay, "asr-latest") == "theirs" and steps.ensure_venv(ctx, "asr-latest") == "kept"
    assert calls == []


def test_parakeets_prompt_fix_is_byte_for_byte_the_setup_scripts(tmp_path):
    config = tmp_path / "config.json"
    config.write_text(json.dumps({"a": 1, "prompt": {"num_prompts": 128}}))
    steps.prompt_off(config)
    assert config.read_text() == json.dumps(
        {"a": 1, "prompt": {"num_prompts": 0, "prompt_hidden": 0, "prompt_dictionary": {}}}, indent=2)


# ── the queue ───────────────────────────────────────────────────────────────────────


def manager(lay, server, recipe, monkeypatch, check=ok_check):
    real = rc.load
    monkeypatch.setattr(rc, "load", lambda box_id: recipe if box_id == recipe.id else real(box_id))
    return runner.Downloads(layout=lay, opener=server, uv=None, check=check)


def test_the_queue_downloads_joins_in_flight_and_lists_progress(lay, monkeypatch):
    server = FakeServer()
    recipe = tiny_recipe(server)
    hold = threading.Event()
    data = server.files[rc.url(recipe.files[0])]
    server.script(rc.url(recipe.files[0]), Reply(200, data, {"Content-Length": str(len(data))}, hold=hold))
    mgr = manager(lay, server, recipe, monkeypatch)
    first = mgr.start("kokoro")
    assert first["state"] in ("queued", "downloading") and first["bytesTotal"] == 8000
    time.sleep(0.1)
    assert mgr.start("kokoro")["id"] == "kokoro" and len(server.requests) == 1  # joined, not started twice
    hold.set()
    assert mgr.wait_idle(5)
    assert mgr.list() == [{"id": "kokoro", "state": "ready", "bytesDone": 8000, "bytesTotal": 8000}]
    assert mgr.start("kokoro")["state"] == "ready"


def test_a_voice_is_never_ready_before_its_own_check_passed(lay, monkeypatch):
    server = FakeServer()
    recipe = tiny_recipe(server)
    hold, during = threading.Event(), []
    data = server.files[rc.url(recipe.files[0])]
    server.script(rc.url(recipe.files[0]), Reply(200, data, {"Content-Length": str(len(data))}, hold=hold))

    def check(*args):  # every file is in place here, and its environment too
        during.append(receipts.status(lay, recipe))
        return ok_check(*args)

    mgr = manager(lay, server, recipe, monkeypatch, check=check)
    mgr.start("kokoro")
    assert receipts.status(lay, recipe) == receipts.Status("missing", "Still downloading")
    hold.set()
    assert mgr.wait_idle(5)
    assert during == [receipts.Status("missing", "Still setting up")]
    assert receipts.status(lay, recipe).state == "ready" and not receipts.is_coming(lay, "kokoro")


def test_a_cancelled_or_failed_download_offers_itself_again(lay, monkeypatch):
    server = FakeServer()
    recipe = tiny_recipe(server)
    server.script(rc.url(recipe.files[0]), Reply(404))
    mgr = manager(lay, server, recipe, monkeypatch)
    mgr.start("kokoro")
    assert mgr.wait_idle(5)
    assert receipts.status(lay, recipe).reason == "Tiny isn’t here yet: Download · 0 MB"


def test_alpha_calls_a_voice_what_the_person_picked_and_a_failure_names_the_model(lay, monkeypatch):
    server = FakeServer()
    recipe = tiny_recipe(server, box_id="kitten", venv="kitten")
    monkeypatch.setattr(editions, "current", lambda: "alpha")
    assert receipts.status(lay, recipe).reason == "Light isn’t here yet: Download · 0 MB"
    monkeypatch.setattr(runner, "_free_bytes", lambda path: 0)
    with pytest.raises(runner.BoxError, match="^Needs 2 GB, only"):
        runner.install(recipe, lay, opener=server, check=ok_check)


def test_cancel_stops_at_once_drops_the_entry_and_the_next_download_resumes(lay, monkeypatch):
    server = FakeServer()
    recipe = tiny_recipe(server, sizes=(20000,))
    url = rc.url(recipe.files[0])
    data = server.files[url]
    hold = threading.Event()
    server.script(url, Reply(200, data, {"Content-Length": str(len(data))}, cut_after=8192, hold=None),
                  Reply(206, data[8192:], {"Content-Range": f"bytes 8192-{len(data) - 1}/{len(data)}"}, hold=hold))
    mgr = manager(lay, server, recipe, monkeypatch)
    mgr.start("kokoro")
    deadline = time.monotonic() + 5
    while len(server.requests) < 2 and time.monotonic() < deadline:
        time.sleep(0.02)
    assert mgr.cancel("kokoro") is True and mgr.list() == []
    assert mgr.wait_idle(3)
    part = lay.staging / "kokoro.partial" / rc.stage_key(recipe.files[0])
    assert part.stat().st_size == 8192  # kept for the resume
    server.scripts.clear()
    mgr.start("kokoro")
    assert mgr.wait_idle(5) and mgr.list()[0]["state"] == "ready"
    assert server.ranges(url)[-1] == "bytes=8192-"


@pytest.mark.parametrize("last_moment", ["the check just passed", "its receipt is next"])
def test_a_cancel_after_the_last_byte_never_leaves_the_voice_installed(lay, monkeypatch, last_moment):
    """Everything is here, and Cancel lands between the self-check and the receipt: it is cancelled, or it is installed,
    and what the cancel answered is what the machine says from then on."""
    server = FakeServer()
    recipe = tiny_recipe(server)
    said = []
    mgr = manager(lay, server, recipe, monkeypatch)
    if last_moment == "the check just passed":
        monkeypatch.setattr(mgr, "_check", lambda *a: (said.append(mgr.cancel("kokoro")), ok_check(*a))[1])
    else:
        write = receipts.write
        monkeypatch.setattr(receipts, "write", lambda *a, **k: (said.append(mgr.cancel("kokoro")), write(*a, **k))[1])
    mgr.start("kokoro")
    assert mgr.wait_idle(5)
    installed = receipts.status(lay, recipe).available
    assert said == [not installed]
    assert installed == (last_moment == "its receipt is next")
    assert [row["state"] for row in mgr.list()] == (["ready"] if installed else [])
    if not installed:  # nothing begins it again by itself; a press does, from the files that are here
        assert receipts.read(lay, "kokoro") is None and receipts.begun(lay) == []
        monkeypatch.setattr(mgr, "_check", ok_check)
        fetched = len(server.requests)
        mgr.start("kokoro")
        assert mgr.wait_idle(5) and receipts.status(lay, recipe).state == "ready" and len(server.requests) == fetched


def test_one_at_a_time_and_a_failure_is_the_rows_one_line(lay, monkeypatch):
    server = FakeServer()
    recipe = tiny_recipe(server)
    server.script(rc.url(recipe.files[0]), Reply(404))
    mgr = manager(lay, server, recipe, monkeypatch)
    mgr.start("kokoro")
    assert mgr.wait_idle(5)
    (entry,) = mgr.list()
    host = rc.url(recipe.files[0]).split("/")[2]
    assert entry["state"] == "failed" and entry["error"] == said.GONE.format(name="Tiny", host=host)
    assert "HTTP 404" in entry["errorDetails"]
    assert mgr.cancel("kokoro") is True and mgr.list() == []
    with pytest.raises(KeyError):
        mgr.start("no-such-box")


# ── adoption: an install with no receipt keeps working, and gets its receipt once ────


def test_an_install_with_no_receipt_is_available_and_adopted_in_the_background(lay, monkeypatch):
    server = FakeServer()
    recipe = tiny_recipe(server)
    for f in recipe.files:
        path = rc.target(lay, f)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(server.files[rc.url(f)])
    assert receipts.status(lay, recipe).state == "adoptable" and receipts.status(lay, recipe).available
    monkeypatch.setattr(rc, "all_recipes", lambda: [recipe])
    mgr = manager(lay, server, recipe, monkeypatch)
    assert mgr.adopt_all() == ["kokoro"]
    assert mgr.wait_idle(5) and mgr.list() == []  # nobody asked: not listed
    receipt = receipts.read(lay, "kokoro")
    assert receipt["adopted"] is True and receipt["placed"] == [] and server.requests == []
    assert receipts.status(lay, recipe).state == "ready" and mgr.adopt_all() == []


def test_a_failed_adoption_keeps_the_box_working_and_isnt_retried(lay, monkeypatch):
    server = FakeServer()
    recipe = tiny_recipe(server)
    for f in recipe.files:
        path = rc.target(lay, f)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(server.files[rc.url(f)])
    monkeypatch.setattr(rc, "all_recipes", lambda: [recipe])
    mgr = manager(lay, server, recipe, monkeypatch, check=lambda *_: {"ok": False, "error": "no"})
    mgr.adopt_all()
    assert mgr.wait_idle(5) and mgr.list() == []
    assert receipts.status(lay, recipe).available and receipts.adopt_failed(lay, recipe)
    assert mgr.adopt_all() == []


def test_adopting_never_downloads_or_builds(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    with pytest.raises(runner.BoxError, match="Download"):
        runner.install(recipe, lay, adopt=True, opener=server, check=ok_check)
    assert server.requests == []


def test_a_missing_file_or_venv_is_never_available(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    assert receipts.status(lay, recipe) == receipts.Status("missing", "Tiny isn’t here yet: Download · 0 MB")
    runner.install(recipe, lay, opener=server, check=ok_check)
    rc.target(lay, recipe.files[1]).unlink()
    assert receipts.status(lay, recipe).state == "missing"  # a receipt alone proves nothing


def test_remove_takes_only_what_the_runner_placed(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    runner.install(recipe, lay, opener=server, check=ok_check)
    runner.remove(recipe, lay, log=lambda line: None)
    assert all(not rc.target(lay, f).exists() for f in recipe.files) and receipts.read(lay, "kokoro") is None
    assert not lay.venvs["core"].exists()  # the runner made it and no other installed box runs on it

    adopted = tiny_recipe(server, box_id="kitten", venv="kitten")
    make_venv(lay, "kitten")  # made by hand
    for f in adopted.files:
        rc.target(lay, f).parent.mkdir(parents=True, exist_ok=True)
        rc.target(lay, f).write_bytes(server.files[rc.url(f)])
    runner.install(adopted, lay, adopt=True, opener=server, check=ok_check)
    runner.remove(adopted, lay, log=lambda line: None)
    assert all(rc.target(lay, f).exists() for f in adopted.files) and lay.python("kitten").exists()


def test_a_cancelled_install_raises_aborted(lay):
    server = FakeServer()
    recipe = tiny_recipe(server)
    abort = runner.Abort()
    abort.trigger()
    with pytest.raises(Aborted):
        runner.install(recipe, lay, opener=server, check=ok_check, abort=abort)


def test_remove_leaves_a_linked_windows_venv_and_its_target(lay, tmp_path, monkeypatch):
    recipe = tiny_recipe(FakeServer(), box_id="kitten", venv="kitten")
    make_venv(lay, "kitten", ours=True)
    folder = lay.venvs["kitten"]
    target = tmp_path / "user-venv"
    folder.rename(target)
    keep = target / "keep.txt"
    keep.write_text("user file", encoding="utf-8")
    try:
        folder.symlink_to(target, target_is_directory=True)
    except OSError:
        pytest.skip("directory symlinks are unavailable")
    monkeypatch.setattr(runner, "per_release_venvs", lambda: True)
    monkeypatch.setattr(rc, "all_recipes", lambda: [recipe])

    runner.remove(recipe, lay, log=lambda line: None)

    assert folder.is_symlink()
    assert keep.read_text(encoding="utf-8") == "user file"


# ── an update changed a box venv's lock: re-synced once, in the background ─────────


def _installed_on_a_stale_venv(lay, server, monkeypatch, check=ok_check):
    recipe = tiny_recipe(server, venv="kitten")
    make_venv(lay, "kitten", ours=True)
    runner.install(recipe, lay, opener=server, check=ok_check)
    (lay.venvs["kitten"] / ".fire-venv.json").write_text(json.dumps({"lock": "an older lock"}))
    assert steps.venv_state(lay, "kitten") == "stale" and receipts.status(lay, recipe).state == "ready"
    monkeypatch.setattr(rc, "all_recipes", lambda: [recipe])
    return recipe, manager(lay, server, recipe, monkeypatch, check=check)


def test_a_stale_box_venv_is_resynced_once_in_the_background(lay, monkeypatch, tmp_path):
    server = FakeServer()
    recipe, mgr = _installed_on_a_stale_venv(lay, server, monkeypatch)
    calls: list[list[str]] = []
    monkeypatch.setattr(steps, "run_command", lambda cmd, ctx, **kw: calls.append([str(c) for c in cmd]))
    (tmp_path / "uv").write_text("")
    mgr._uv = tmp_path / "uv"
    requests = len(server.requests)
    assert mgr.resync_stale() == ["kokoro"]
    assert mgr.wait_idle(5) and mgr.list() == []  # nobody asked: not listed
    assert [c[1:3] for c in calls] == [["pip", "sync"]] and calls[0][-1].endswith("locks/kitten.txt")
    assert steps.venv_state(lay, "kitten") == "ours" and receipts.read(lay, "kokoro")["venv"]["how"] == "synced"
    assert len(server.requests) == requests and mgr.resync_stale() == []


def test_a_failed_resync_keeps_the_box_and_isnt_retried(lay, monkeypatch):
    server = FakeServer()
    recipe, mgr = _installed_on_a_stale_venv(lay, server, monkeypatch)  # uv=None: the sync can't run
    assert mgr.resync_stale() == ["kokoro"]
    assert mgr.wait_idle(5) and mgr.list() == []
    assert receipts.status(lay, recipe).available and receipts.resync_failed(lay, "kitten")
    assert mgr.resync_stale() == []


def test_the_windows_own_venv_is_never_resynced_by_the_queue(lay, monkeypatch):
    server = FakeServer()
    recipe = tiny_recipe(server)  # venv "core"
    runner.install(recipe, lay, opener=server, check=ok_check)
    (lay.venvs["core"] / ".fire-venv.json").write_text(json.dumps({"lock": "an older lock"}))
    monkeypatch.setattr(rc, "all_recipes", lambda: [recipe])
    assert manager(lay, server, recipe, monkeypatch).resync_stale() == []


def test_page_one_offers_remove_only_where_fire_placed_the_files(lay):
    """An adopted install (files Fire didn't place) gets no Remove: runner.remove would leave its files."""
    from fire_engine import first_run

    server = FakeServer()
    placed = tiny_recipe(server, box_id="chatterbox")  # a box in every edition
    runner.install(placed, lay, opener=server, check=ok_check)
    assert first_run.removable(lay, "chatterbox") is True

    adopted = tiny_recipe(server, box_id="kitten", venv="kitten")
    make_venv(lay, "kitten")
    for f in adopted.files:
        rc.target(lay, f).parent.mkdir(parents=True, exist_ok=True)
        rc.target(lay, f).write_bytes(server.files[rc.url(f)])
    runner.install(adopted, lay, adopt=True, opener=server, check=ok_check)
    assert first_run.removable(lay, "kitten") is False
    assert first_run.removable(lay, "whisper") is False  # no receipt at all
