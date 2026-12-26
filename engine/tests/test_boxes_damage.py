"""A voice or listener whose file is damaged at its right size (fire_engine/boxes/damage.py): when it won't load, Fire
finds the file by its hash, takes it away, and fetches it again, shown like any download."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from boxes_fakes import FakeServer, layout as make_layout, make_venv, tiny_recipe
from fire_engine import voice_engines
from fire_engine.boxes import damage, receipts, runner
from fire_engine.boxes import recipes as rc
from fire_engine.resources import Resources


def ok_check(*_args) -> dict:
    return {"ok": True, "kind": "speak", "seconds": 0.6}


@pytest.fixture
def world(tmp_path, monkeypatch):
    lay = make_layout(tmp_path)
    make_venv(lay, "core", ours=True)
    lay.own = tmp_path  # the installed app's own folder
    server = FakeServer()
    recipe = tiny_recipe(server)
    monkeypatch.setattr(rc, "load", lambda box_id, platform=None: recipe)
    monkeypatch.setattr(damage, "_sound", {})
    runner.install(recipe, lay, opener=server, check=ok_check)
    server.requests.clear()
    manager = runner.Downloads(layout=lay, opener=server, uv=None, check=ok_check, rank=lambda box_id: (0,),
                               start_reason=lambda box_id: None)
    return SimpleNamespace(lay=lay, server=server, recipe=recipe, manager=manager,
                           path=rc.target(lay, recipe.files[0]))


def look(world):
    damage.suspect(world.recipe.id, world.manager).join(10)
    assert world.manager.wait_idle(10)


def test_a_file_damaged_at_its_size_is_fetched_again_and_the_download_shows(world):
    good = world.path.read_bytes()
    world.path.write_bytes(b"\0" * len(good))
    assert receipts.status(world.lay, world.recipe).state == "ready"  # sizes alone can't tell
    look(world)
    assert world.path.read_bytes() == good
    assert [url for url, _ in world.server.requests] == [rc.url(world.recipe.files[0])]  # that file, no other
    assert [row["id"] for row in world.manager.list()] == [world.recipe.id]


def test_a_box_whose_files_are_sound_is_left_alone_and_read_once(world, monkeypatch):
    reads = []
    real = damage.sha256_of
    monkeypatch.setattr(damage, "sha256_of", lambda path, abort: reads.append(path) or real(path, abort))
    look(world)
    look(world)
    assert len(reads) == len(world.recipe.files) and world.server.requests == [] and world.manager.list() == []


def test_a_disk_that_damages_it_again_downloads_nothing_more_over_a_restart_too(world, monkeypatch):
    world.path.write_bytes(b"\0" * world.path.stat().st_size)
    look(world)
    assert len(world.server.requests) == 1
    for _start in range(3):
        world.path.write_bytes(b"\0" * world.path.stat().st_size)
        monkeypatch.setattr(damage, "_sound", {})  # what a new start of Fire knows
        look(world)
    assert len(world.server.requests) == 1
    assert world.path.exists()  # left as it is, never taken away without being fetched


def test_a_source_that_sends_it_damaged_is_asked_once_and_stops(world, monkeypatch):
    url = rc.url(world.recipe.files[0])
    size = world.path.stat().st_size
    world.server.serve(url, b"\1" * size)
    world.path.write_bytes(b"\0" * size)
    look(world)
    asked = len(world.server.requests)
    assert asked <= 2  # the download's own second try of a file that came damaged
    for _start in range(3):
        monkeypatch.setattr(damage, "_sound", {})
        look(world)
    assert len(world.server.requests) == asked
    assert not receipts.status(world.lay, world.recipe).available


def test_each_file_has_its_own_once(world, monkeypatch):
    other = rc.target(world.lay, world.recipe.files[1])
    for path in (world.path, other):
        good = path.read_bytes()
        path.write_bytes(b"\0" * len(good))
        monkeypatch.setattr(damage, "_sound", {})
        look(world)
        assert path.read_bytes() == good
    assert len(world.server.requests) == 2


@pytest.fixture
def two(world, monkeypatch):
    """The box every voice needs, installed, beside the installed voice."""
    core = tiny_recipe(world.server, box_id="core", dest=True)
    monkeypatch.setattr(rc, "load", lambda box_id, platform=None: core if box_id == "core" else world.recipe)
    runner.install(core, world.lay, opener=world.server, check=ok_check)
    world.server.requests.clear()
    world.core = core
    world.core_path = rc.target(world.lay, core.files[0])
    return world


def test_download_on_a_voice_brings_back_what_every_voice_needs(two):
    good = two.core_path.read_bytes()
    two.core_path.write_bytes(good[:10])
    two.manager.start(two.recipe.id)  # the voice itself is whole: before, this press did nothing
    assert two.manager.wait_idle(10)
    assert two.core_path.read_bytes() == good
    assert [url for url, _ in two.server.requests] == [rc.url(two.core.files[0])]


def test_what_every_voice_needs_comes_back_at_a_start_once(two):
    good = two.core_path.read_bytes()
    two.core_path.unlink()
    assert two.manager.top_up_core() and two.manager.wait_idle(10)
    assert two.core_path.read_bytes() == good
    assert not two.manager.top_up_core()  # whole
    two.core_path.unlink()
    assert not two.manager.top_up_core()  # a disk that keeps losing it
    assert len(two.server.requests) == 1


def test_a_machine_that_never_had_a_voice_downloads_nothing_at_a_start(world):
    assert not world.manager.top_up_core() and world.server.requests == []


def test_a_file_outside_fires_own_folder_is_never_touched(world):
    world.lay.own = None
    world.path.write_bytes(b"\0" * world.path.stat().st_size)
    look(world)
    assert world.path.read_bytes().strip(b"\0") == b"" and world.server.requests == []


def test_every_voice_and_listener_that_fails_to_load_is_looked_at(monkeypatch):
    asked = []
    monkeypatch.setattr(damage, "suspect", lambda box_id, manager=None: asked.append(box_id))
    for engine_id in voice_engines.NEW:
        engine = voice_engines.ENGINES[engine_id]
        failing = SimpleNamespace(warm_in_background=lambda on_status: (on_status("loading"), on_status("error: it broke")))
        engine.warm(SimpleNamespace(sibling=lambda key, make: failing, warm_status={}))
    from fire_engine.stacks import chatterbox

    monkeypatch.setattr(chatterbox.chatterbox, "tts_for", lambda resources: failing)
    chatterbox._warm_chatterbox(SimpleNamespace(warm_status={}))
    assert asked == [*voice_engines.NEW, "chatterbox"]
    asked.clear()

    async def ears() -> None:
        resources = Resources()
        def broken(*_args):
            raise RuntimeError("it broke")
        resources.siblings["whisper_pvad"] = SimpleNamespace(available=True, transcribe=broken)
        resources.warm_sibling("whisper_pvad")
        await resources._sibling_warm["whisper_pvad"]

    asyncio.run(ears())
    assert asked == ["whisper"]
