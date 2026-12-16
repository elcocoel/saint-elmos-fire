"""Private doors: a door the user keeps on this machine, named by FIRE_PRIVATE_DOORS, never in this repo.

Off unless the setting is there; a shipped door's name can't be taken; a wrong entry is skipped, never fatal; the
module file is loaded only when a door that names it is served. No engine is started here.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

import fire_engine.doors as doors


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    monkeypatch.delenv(doors.PRIVATE_ENV, raising=False)
    monkeypatch.setattr(doors, "_private_cache", {})
    monkeypatch.setattr(doors, "MODULES", dict(doors.MODULES))


def _write(tmp_path: Path, entries: dict) -> Path:
    path = tmp_path / "doors.json"
    path.write_text(json.dumps(entries))
    return path


def test_without_the_setting_there_are_no_private_doors():
    assert doors.kind_of("desk") is None
    assert doors.kind_of("fire") is doors.REGISTRY["fire"]
    with pytest.raises(ValueError, match="not a door"):
        doors.make_door("desk")


def test_a_private_door_is_served_like_a_shipped_one(tmp_path, monkeypatch):
    page = tmp_path / "page"
    module = tmp_path / "desk_module.py"
    module.write_text(
        "class Desk:\n"
        "    name = 'desk'\n"
        "    def __init__(self, engine): self.engine = engine\n"
        "    def mount(self, app): pass\n"
        "    def close(self): pass\n"
        "def make(engine):\n"
        "    return Desk(engine)\n"
    )
    monkeypatch.setenv(doors.PRIVATE_ENV, str(_write(tmp_path, {"desk": {"port": 8899, "page": str(page), "module": str(module)}})))
    kind = doors.kind_of("desk")
    assert kind is not None and kind.port == 8899 and kind.modules == ("private:desk",)
    door = doors.make_door("desk", 8898)
    assert (door.kind, door.port, door.web_dist) == ("desk", 8898, page)
    assert "private:desk" not in doors.MODULES  # loaded only when served
    made = doors.module_factory("private:desk")("the engine")
    assert made.name == "desk" and made.engine == "the engine"
    assert doors.MODULES["private:desk"] is doors.module_factory("private:desk")  # loaded once


def test_wrong_entries_are_skipped_and_shipped_names_cannot_be_taken(tmp_path, monkeypatch, caplog):
    page = str(tmp_path / "page")
    monkeypatch.setenv(doors.PRIVATE_ENV, str(_write(tmp_path, {
        "fire": {"port": 8899, "page": page},             # a shipped door's name
        "relative": {"port": 8899, "page": "apps/x"},     # page not absolute
        "noport": {"page": page},
        "badmodule": {"port": 8899, "page": page, "module": "x.txt"},
        "not-a-name": {"port": 8899, "page": page},
        "plain": {"port": 8897, "page": page},            # no module: fine
    })))
    assert set(doors._private_kinds()) == {"plain"}
    assert doors.kind_of("fire") is doors.REGISTRY["fire"]
    assert doors.kind_of("plain").modules == ()
    assert caplog.text.count("skipping") == 5


def test_an_unreadable_file_means_no_private_doors(tmp_path, monkeypatch):
    monkeypatch.setenv(doors.PRIVATE_ENV, str(tmp_path / "absent.json"))
    assert doors._private_kinds() == {}
    with pytest.raises(KeyError):
        doors.module_factory("private:desk")


def test_doors_json_can_ask_for_a_private_door(tmp_path, monkeypatch):
    page = tmp_path / "page"
    monkeypatch.setenv(doors.PRIVATE_ENV, str(_write(tmp_path, {"desk": {"port": 8899, "page": str(page)}})))
    data = tmp_path / "data"
    data.mkdir()
    (data / "doors.json").write_text(json.dumps({"desk": {"port": 8896}}))
    [door] = doors.extra_doors({"FIRE_DIR": str(data)})
    assert (door.kind, door.port, door.web_dist) == ("desk", 8896, page)


def test_a_door_kept_in_the_checkout_is_found_beside_its_app(tmp_path):
    """apps/<app>/door/door.json: found in a checkout, its module loaded once when served; a wrong file or a
    shipped name is skipped; a checkout with no such app (the public repository, the payload) has no such door."""
    (tmp_path / "public").mkdir()
    assert doors._checkout(tmp_path / "public") == ({}, {})
    door = tmp_path / "apps" / "desk" / "door"
    door.mkdir(parents=True)
    (door / "desk_door.py").write_text("def make(engine):\n    return ('desk module', engine)\n")
    (door / "door.json").write_text(json.dumps({"name": "desk", "port": 8897, "page_env": "DESK_WEB_DIST",
                                                "page": "apps/desk/dist", "module": "desk_door.py"}))
    fire = tmp_path / "apps" / "fire" / "door"
    fire.mkdir(parents=True)
    (fire / "door.json").write_text(json.dumps({"name": "fire", "port": 8898, "page": "apps/fire/dist"}))
    broken = tmp_path / "apps" / "broken" / "door"
    broken.mkdir(parents=True)
    (broken / "door.json").write_text(json.dumps({"name": "broken", "port": 8899, "page": "x", "module": "../x.py"}))
    kinds, files = doors._checkout(tmp_path)
    assert list(kinds) == ["desk"]
    assert kinds["desk"] == doors.DoorKind("desk", 8897, "DESK_WEB_DIST", "apps/desk/dist", modules=("door:desk",))
    assert files == {"door:desk": door / "desk_door.py"}
