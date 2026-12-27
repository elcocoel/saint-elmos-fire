"""Fire closes (a quit, a restart, an update that replaces the app) while a voice is being installed: what the install
started stops with it, nothing is written down as failed or cancelled, and the next start goes on where it stopped, with
the internet off once everything is here (fire_engine/boxes/runner.py, ``Downloads.close``)."""

from __future__ import annotations

import json
import threading
import time

import pytest

from boxes_fakes import FakeServer, Reply, layout as make_layout, make_venv, tiny_recipe
from conftest import FakeOrcaChat, FakeResources, own_port
from fire_engine.boxes import receipts, routes, runner, steps
from fire_engine.boxes import recipes as rc
from fire_engine.doors import Door, Engine
from test_door_folder import _page, _Running, stacks  # noqa: F401 - the fixture
from test_one_copy import World, alive, until


def no_internet(url, headers):
    raise AssertionError(f"nothing is fetched again: {url}")


def next_start(world, check) -> runner.Downloads:
    """The new Fire's queue on the same folders, with the internet off."""
    manager = runner.Downloads(layout=world.lay, opener=no_internet, uv=None, start_reason=lambda _b: None, check=check)
    assert manager.carry_on() == [world.box] and manager.wait_idle(10)
    return manager


def checking(world) -> int:
    """A person's Download, up to the middle of its self-check: the pid of the model the check holds."""
    world.check = world.whole
    world.manager.start(world.box)
    assert until(world.model.is_file) and until(lambda: world.model.read_text() != "")
    return int(world.model.read_text())


def test_a_check_stops_with_fire_and_the_next_start_finishes_the_install(tmp_path, monkeypatch):
    world = World(tmp_path, monkeypatch, "kitten")
    model = checking(world)
    assert alive(model)
    world.manager.close()
    assert not alive(model)  # nothing of it is left to work beside the next Fire's own check
    assert world.checks == ["began"]  # and it wasn't tried once more
    assert receipts.check_failed(world.lay, world.recipe) is None and receipts.begun(world.lay) == ["kitten"]
    manager = next_start(world, lambda *_a: {"ok": True})
    assert manager.list()[0]["state"] == "ready" and receipts.status(world.lay, world.recipe).state == "ready"


def test_the_engine_stops_it_first_as_it_shuts_down(tmp_path, monkeypatch, stacks):  # noqa: F811
    world = World(tmp_path, monkeypatch, "kitten")
    port = own_port()
    engine = Engine([Door("fire", "fire", port, _page(tmp_path, "fire"))], resources=FakeResources(), orca=FakeOrcaChat(),
                    allowed=set(), warm=False, folder=None)
    monkeypatch.setattr(routes, "_downloads", world.manager)
    seen = []
    engine.resources.close = lambda: seen.append(alive(model))
    with _Running(engine, port):
        model = checking(world)
    assert seen == [False] and receipts.begun(world.lay) == ["kitten"]


def test_a_check_that_dies_as_fire_closes_is_no_failure(tmp_path, monkeypatch):
    world = World(tmp_path, monkeypatch, "kitten")
    began, end = threading.Event(), threading.Event()

    def killed(*_args) -> dict:  # the system ended its process, not the abort
        began.set()
        end.wait(5)
        return {"ok": False, "error": "the self-check stopped (-9)"}

    world.check = killed
    world.manager.start("kitten")
    assert began.wait(5)
    threading.Timer(0.2, end.set).start()
    world.manager.close()
    assert world.manager.wait_idle(5)
    assert receipts.check_failed(world.lay, world.recipe) is None and receipts.begun(world.lay) == ["kitten"]


def test_a_download_goes_on_from_its_last_byte_and_what_waited_starts_too(tmp_path, monkeypatch):
    lay = make_layout(tmp_path)
    make_venv(lay, "core", ours=True)
    server = FakeServer()
    first, second = tiny_recipe(server, sizes=(20000,)), tiny_recipe(server, box_id="chatterbox", dest=True, two_repos=True)
    both = {"kokoro": first, "chatterbox": second}
    real = rc.load
    monkeypatch.setattr(rc, "load", lambda b: both.get(b) or real(b))
    monkeypatch.setattr(rc, "all_recipes", lambda: list(both.values()))
    url = rc.url(first.files[0])
    data = server.files[url]
    server.script(url, Reply(200, data, {"Content-Length": str(len(data))}, cut_after=8192),
                  Reply(206, data[8192:], {"Content-Range": f"bytes 8192-{len(data) - 1}/{len(data)}"}, hold=threading.Event()))

    def queue() -> runner.Downloads:
        return runner.Downloads(layout=lay, opener=server, uv=None, start_reason=lambda _b: None,
                                rank=lambda b: (b != "kokoro",), check=lambda *_a: {"ok": True})

    manager = queue()
    manager.start("kokoro")
    manager.start("chatterbox")
    assert until(lambda: len(server.requests) >= 2)
    began = time.monotonic()
    manager.close()
    assert time.monotonic() - began < 2 and not (lay.models / "tiny").exists()  # the one waiting never began
    manager.start("chatterbox")
    assert manager.wait_idle(1) and not (lay.models / "tiny").exists()  # and nothing starts any more
    assert sorted(receipts.begun(lay)) == ["chatterbox", "kokoro"]
    server.scripts.clear()
    after = queue()
    assert sorted(after.carry_on()) == ["chatterbox", "kokoro"] and after.wait_idle(10)
    assert {row["state"] for row in after.list()} == {"ready"} and server.ranges(url)[-1] == "bytes=8192-"


@pytest.mark.parametrize("cut", ["by Fire's end", "by an error"])
def test_an_environment_cut_off_halfway_is_finished_at_the_next_try(tmp_path, cut):
    """Without its mark it counted as the person's own from then on: kept as it was, and never finished, by Retry too."""
    lay, calls = make_layout(tmp_path), []
    (tmp_path / "uv").write_text("")

    def uv(cmd, cwd=None, env=None):
        calls.append(cmd[1])
        if cmd[1] == "venv":
            make_venv(lay, "kitten")
        elif len(calls) == 2:
            raise runner.Aborted("Aborted") if cut == "by Fire's end" else steps.StepError("uv pip failed (1)")

    ctx = steps.Ctx(layout=lay, abort=runner.Abort(), uv=tmp_path / "uv", run=uv)
    with pytest.raises((runner.Aborted, steps.StepError)):
        steps.ensure_venv(ctx, "kitten")
    assert steps.venv_state(lay, "kitten") == "stale"
    assert steps.ensure_venv(ctx, "kitten") == "synced" and calls == ["venv", "pip", "pip"]
    assert json.loads((lay.venvs["kitten"] / steps.VENV_MARKER).read_text())["lock"] == rc.lock_digest("kitten")
