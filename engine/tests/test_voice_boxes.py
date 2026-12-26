"""The voice boxes in Voice settings (fire_engine/voice_boxes.py): Orca's Speech Model list for our boxes, Ears and Voice as
separate rows, with real sizes and memory; greyed with "Download · <size>" until installed; locked on a Mac that can't run
them; picking a row sets that box."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from conftest import DEV_EDITION, THROWAWAY, FakeOrcaChat, FakeResources, dev_edition
from fire_engine import editions
from fire_engine import voice_boxes as vb
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"


@pytest.fixture
def installed(monkeypatch):
    present = {"unified": True, "whisper": True, "nemotron": True, "parakeet": True, "kokoro": True, "chatterbox": True,
               "voxcpm2": True, "kitten": True, "fish": True}  # the voice engines (tests/test_voice_engines.py)
    boxes = tuple(vb.Box(**{**box.__dict__, "installed": (lambda key=box.id: present[key])}) for box in vb.BOX_LIST)
    monkeypatch.setattr(vb, "BOX_LIST", boxes)
    return present


def test_the_rows_are_our_boxes_ears_then_voice_with_their_real_sizes(installed):
    listed = vb.rows("chatterbox_parakeet_pvad", memory_gb=128)
    rows = {row["id"]: row for row in listed["boxes"]}
    every = ["unified", "whisper", "parakeet", "kitten", "kokoro", "chatterbox", "voxcpm2", "fish"]
    # the voice engines (test_voice_engines.py); alpha lists none of the dev edition's boxes
    assert [row["id"] for row in listed["boxes"]] == [box for box in every if editions.allows_box(box)]
    assert rows["unified"]["tags"] == ["Ears", "offline", "recommended"] and rows["parakeet"]["tags"] == ["Ears", "offline"]
    assert "nemotron" not in rows  # Nemotron 3.5 is no longer offered
    assert rows["kitten"]["tags"] == ["Voice", "offline", "recommended"] and rows["chatterbox"]["tags"] == ["Voice", "offline"]
    if DEV_EDITION:
        assert rows["kokoro"]["tags"] == ["Voice", "offline"]  # Kitten is the default voice, Kokoro a row to pick
    sizes = {"unified": "744 MB", "whisper": "868 MB", "parakeet": "2.5 GB", "kokoro": "345 MB", "chatterbox": "3.1 GB"}
    assert {k: rows[k]["size"] for k in sizes if k in rows} == {
        k: size for k, size in sizes.items() if editions.allows_box(k)}  # Parakeet's: its recipe's download, as every row's
    assert rows["parakeet"]["line"] == ("English only; every other language is heard as on Nemotron Unified. "
                                        "About 1.5 GB of memory while loaded.")
    assert "5-6 GB of memory" in rows["chatterbox"]["line"]
    # Only boxes that exist: no Nemotron (newest), no GPT Realtime.
    assert not any("newest) +" in row["label"] or "Realtime" in row["label"] for row in listed["boxes"])


def test_the_chosen_ears_and_voice_are_marked_and_a_row_makes_its_box(installed):
    listed = vb.rows("chatterbox_parakeet_pvad", memory_gb=128)
    assert (listed["ears"], listed["voice"]) == ("parakeet", "chatterbox")
    rows = {row["id"]: row for row in listed["boxes"]}
    assert [k for k, row in rows.items() if row["selected"]] == ["parakeet", "chatterbox"]
    # Picking a row changes its own kind and keeps the other's pick.
    assert rows["whisper"]["select"] == "chatterbox_whisper_pvad" and rows["unified"]["select"] == "chatterbox_unified_pvad"
    fresh = {row["id"]: row for row in vb.rows(None, memory_gb=128)["boxes"]}  # a new install: Nemotron Unified + Kitten
    assert fresh["unified"]["selected"] and fresh["kitten"]["selected"]
    assert fresh["chatterbox"]["select"] == "chatterbox_unified_pvad"
    # A box of its own kind (none today) marks nothing; a pick starts from Nemotron Unified and Kitten.
    realtime = {row["id"]: row for row in vb.rows("a_box_of_its_own", memory_gb=128)["boxes"]}
    assert not any(row["selected"] for row in realtime.values())
    assert realtime["parakeet"]["select"] == "kitten_parakeet_pvad"


@dev_edition("Kokoro is the dev edition's box")
def test_kokoros_row_makes_the_pipeline_without_a_voice_name(installed):
    rows = {row["id"]: row for row in vb.rows("chatterbox_parakeet_pvad", memory_gb=128)["boxes"]}
    assert rows["kokoro"]["select"] == "parakeet_unified_pvad"
    fresh = {row["id"]: row for row in vb.rows(None, memory_gb=128)["boxes"]}
    assert not fresh["kokoro"]["selected"] and fresh["kokoro"]["select"] == "unified_pvad"
    realtime = {row["id"]: row for row in vb.rows("a_box_of_its_own", memory_gb=128)["boxes"]}
    assert realtime["kokoro"]["select"] == "unified_pvad"


def test_a_box_not_installed_says_so_and_names_its_setup(installed):
    installed["chatterbox"] = False
    row = {r["id"]: r for r in vb.rows(None, memory_gb=128)["boxes"]}["chatterbox"]
    assert row["installed"] is False and row["setup"] == vb._INSTALL.format("chatterbox") and row["size"] == "3.1 GB"


def test_a_box_over_half_this_macs_memory_is_advice_never_a_lock(installed):
    """Voice settings never refuses a voice for its memory. The row downloads and picks as any other;
    one sentence says what it uses (only a program that can't start locks a row: tests/test_fish_windows_start.py)."""
    for key in installed:
        installed[key] = False  # nothing here yet: an installed box needs no advice
    small = {row["id"]: row for row in vb.rows(None, memory_gb=8)["boxes"]}
    assert not any(row["locked"] for row in small.values())
    assert small["chatterbox"]["memoryNote"] == "Chatterbox uses 5-6 GB of memory while it speaks. This computer has 8 GB in all."
    assert small["chatterbox"]["lockReason"] is None
    assert not any(small[k]["memoryNote"] for k in ("unified", "whisper", "parakeet", "kokoro") if k in small)
    # Every box fits 16 GB but Fish Audio Drama 3 (28 GB, for 64 GB Macs; tests/test_voice_engines.py), dev's only.
    assert [row["id"] for row in vb.rows(None, memory_gb=16)["boxes"] if row["memoryNote"]] == (["fish"] if DEV_EDITION else [])
    assert vb.lock_reason(vb.BY_ID["whisper"], 2) == "Whisper (turbo) uses 2.2 GB of memory while it hears. This computer has 2 GB in all."
    assert vb.this_macs_memory_gb() > 0


def test_the_route_answers_for_the_box_asked(installed, tmp_path):
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, _ = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False, chat_voices=ChatVoices(tmp_path))
    with TestClient(guard, base_url=BASE) as c:
        body = c.get("/api/voice-boxes?pipeline=kitten_parakeet_pvad").json()
    assert (body["ears"], body["voice"]) == ("parakeet", "kitten") and body["memoryGb"] > 0
    assert len(body["boxes"]) == (8 if DEV_EDITION else 5)  # alpha has no Fish, VoxCPM2 or Kokoro


def test_every_box_a_row_can_make_is_served_and_listed(installed):
    # The page keeps the chosen box in Fire's preference, which drops an id /api/speech-pipelines doesn't list.
    from fire_engine.stacks import STACKS, served_pipeline_catalog

    listed = {row["id"] for row in served_pipeline_catalog()}
    for pipeline in ("unified_pvad", "chatterbox_whisper_pvad", "chatterbox_parakeet_pvad",
                     "a_box_of_its_own"):
        for row in vb.rows(pipeline, memory_gb=128)["boxes"]:
            assert row["select"] in STACKS and row["select"] in listed
