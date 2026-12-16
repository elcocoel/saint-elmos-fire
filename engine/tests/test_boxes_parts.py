"""A box's parts (fire_engine/boxes/parts.py, Chatterbox's Portugal pack): they download with a fresh install,
never make the box unavailable, are left alone by an adoption, and come alone, in the background, to an install from
before them."""

from __future__ import annotations

import json
from dataclasses import replace

import pytest

from boxes_fakes import FakeServer, layout as make_layout, make_venv, sha, tiny_recipe
from fire_engine.boxes import parts, receipts, runner
from fire_engine.boxes import recipes as rc


def ok_check(*_args) -> dict:
    return {"ok": True, "kind": "speak", "seconds": 0.6}


@pytest.fixture
def lay(tmp_path):
    out = make_layout(tmp_path)
    make_venv(out, "core", ours=True)
    return out


def with_part(server: FakeServer, recipe: rc.Recipe, size: int = 4000) -> rc.Recipe:
    data = bytes((j * 7) % 251 for j in range(size))
    part = {"source": "hf", "repo": "test-org/pack", "rev": "b" * 40, "path": "t3_pack.safetensors", "size": size,
            "sha256": sha(data), "role": "part"}
    server.serve(rc.url(part), data)
    return replace(recipe, files=(*recipe.files, part), digest=recipe.digest + "-with-part")


def place_all(lay, server, recipe, *, skip_parts: bool) -> None:
    for f in recipe.files:
        if skip_parts and f.get("role") == "part":
            continue
        path = rc.target(lay, f)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(server.files[rc.url(f)])


def test_a_fresh_install_brings_its_parts(lay):
    server = FakeServer()
    recipe = with_part(server, tiny_recipe(server))
    runner.install(recipe, lay, opener=server, check=ok_check)
    part = parts.files(recipe)[0]
    assert rc.target(lay, part).read_bytes() == server.files[rc.url(part)] and parts.missing(lay, recipe) == []
    assert (rc.repo_dir(lay, "test-org/pack") / "refs" / "main").read_text() == "b" * 40


def test_a_missing_part_never_makes_the_box_unavailable_and_an_adoption_leaves_it(lay):
    server = FakeServer()
    recipe = with_part(server, tiny_recipe(server))
    place_all(lay, server, recipe, skip_parts=True)
    assert receipts.missing_files(lay, recipe) == [] and receipts.status(lay, recipe).available
    runner.install(recipe, lay, adopt=True, opener=server, check=ok_check)
    assert server.requests == [] and receipts.status(lay, recipe).state == "ready"
    assert parts.missing(lay, recipe) == parts.files(recipe)


def test_an_install_from_before_its_parts_gets_them_alone_in_the_background(lay, monkeypatch):
    server = FakeServer()
    old = tiny_recipe(server)
    runner.install(old, lay, opener=server, check=ok_check)
    recipe = with_part(server, old)  # an update adds the part to the recipe
    receipts.write(lay, recipe, check=ok_check(), venv="ours", placed=[], adopted=False)
    asked = len(server.requests)
    real = rc.load
    monkeypatch.setattr(rc, "load", lambda box_id: recipe if box_id == recipe.id else real(box_id))
    monkeypatch.setattr(rc, "all_recipes", lambda: [recipe])
    mgr = runner.Downloads(layout=lay, opener=server, uv=None, check=ok_check)
    assert mgr.top_up_parts() == ["kokoro"]
    assert mgr.wait_idle(5) and mgr.list() == []  # quiet: the box speaks meanwhile
    part = parts.files(recipe)[0]
    fetched = [url for url, _ in server.requests[asked:]]
    assert set(fetched) == {rc.url(part)}  # the part alone: the model's files are never fetched again
    assert rc.target(lay, part).read_bytes() == server.files[rc.url(part)] and mgr.top_up_parts() == []


def test_a_part_that_fails_its_hash_twice_is_never_placed(lay):
    server = FakeServer()
    recipe = with_part(server, tiny_recipe(server))
    part = parts.files(recipe)[0]
    server.serve(rc.url(part), b"x" * part["size"])
    with pytest.raises(parts.PartError):
        parts.top_up(recipe, lay, opener=server)
    assert not rc.target(lay, part).exists()
