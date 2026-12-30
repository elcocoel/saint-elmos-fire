"""What a voice box needs to speak on a graphics card, beside its own files: ``recipes/graphics/<box>.json`` names the model's
files and, for each platform that has them, the libraries of one release of its maker, all by size and sha256. They lie in one
folder of Fire's own, never in a cache that other programs share, so they can go again with the box.

It lies out of the box's recipe, whose digest it would change: the box works without it, and nobody's voice is set up again
for it. It downloads in the background (``runner.Downloads.top_up_parts``), only for a person who chose this voice and whose
computer has a card to speak on (``missing``).

Stdlib only."""
from __future__ import annotations

import dataclasses
import functools
import hashlib
import json
import shutil
import tarfile
import zipfile
from pathlib import Path

from fire_engine.boxes import parts
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.layout import Layout


@functools.cache
def recipe(box_id: str) -> dict | None:
    try:
        return json.loads((rc.RECIPES / "graphics" / f"{box_id}.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None


def _library(box_id: str) -> dict | None:
    """This platform's libraries; None where it has none, or an NVIDIA card makes the voice already."""
    from fire_engine import desktop_gpu, platform_data
    here = platform_data.here()
    return recipe(box_id)["library"].get(here) if recipe(box_id) and desktop_gpu.profile(box_id, here)[1] == "cpu" else None


def _folder(layout: Layout, box_id: str) -> Path:
    return layout.models / recipe(box_id)["library"]["folder"]


def here(box_id: str) -> dict | None:
    """``{"model", "sound", "libraries"}``, the libraries in the order they load; None while one of them is missing."""
    layout, said, library = Layout.for_engine(), recipe(box_id), _library(box_id)
    if library is None or _missing(box_id, layout):
        return None
    return {**{name: rc.target(layout, said[name]) for name in ("model", "sound")},
            "libraries": [_folder(layout, box_id) / name for name in library["load"]]}


def _missing(box_id: str, layout: Layout) -> list[dict]:
    """The libraries come in their maker's archive, which goes once they are out of it."""
    said, library, folder = recipe(box_id), _library(box_id), _folder(layout, box_id)
    files = [said[name] for name in ("model", "sound") if not parts._at_size(rc.target(layout, said[name]), said[name]["size"])]
    if all(parts._at_size(folder / name, file["size"]) for name, file in library["files"].items()):
        return files
    return [*files, {"source": "url", "dest": f".staging/{Path(library['url']).name}", **{key: library[key] for key in ("url", "size", "sha256")}}]


def _chosen() -> str:
    """The voice in Fire's settings."""
    from fire_engine import fire_settings
    from fire_engine.stacks import voice_engine_of
    from voice.capabilities import DEFAULT_STATE_ROOT
    return voice_engine_of(fire_settings.store(DEFAULT_STATE_ROOT).view()["values"].get(fire_settings.VOICE_BOX))


def missing(box_id: str, layout: Layout) -> list[dict]:
    """What is still to download here. Blocking, the first time (``graphics.card``)."""
    from fire_engine.boxes import graphics
    if _library(box_id) is None or box_id != _chosen() or not graphics.is_on() or not graphics.card():
        return []
    return _missing(box_id, layout)


def fetch(box: rc.Recipe, layout: Layout, **how) -> None:
    """Download what is missing (``how``: as for ``parts.top_up``)."""
    files = missing(box.id, layout)
    parts.top_up(dataclasses.replace(box, files=tuple({**file, "role": parts.ROLE} for file in files)), layout, **how)
    for archive in (rc.target(layout, file) for file in files if file["source"] == "url"):
        _unpack(archive, _library(box.id), _folder(layout, box.id))
        archive.unlink()


def _unpack(archive: Path, library: dict, folder: Path) -> None:
    """Only the files the recipe names, each checked, and all of them or none."""
    new = folder.with_name(folder.name + ".new")
    shutil.rmtree(new, ignore_errors=True)
    new.mkdir(parents=True)
    with zipfile.ZipFile(archive) if archive.suffix == ".zip" else tarfile.open(archive) as packed:
        for name, file in library["files"].items():
            data = packed.read(file["member"]) if archive.suffix == ".zip" else packed.extractfile(file["member"]).read()
            if hashlib.sha256(data).hexdigest() != file["sha256"]:
                raise parts.PartError(f"{name} in {archive.name} is not the one the recipe names")
            (new / name).write_bytes(data)
    shutil.rmtree(folder, ignore_errors=True)
    new.replace(folder)


def remove(box_id: str, layout: Layout) -> None:
    if recipe(box_id) is not None:
        shutil.rmtree(_folder(layout, box_id).parent, ignore_errors=True)
