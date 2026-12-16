"""A box whose platform_data.json cell is only a reason (``{"reason": ...}``: the build check allows it) is a legal gap:
that platform has no such box. Setup, Voice settings, a direct download and the receipt answer it in the reason's words
and carry on with every other box; none of them answers 500, none reads another platform's recipe."""
from __future__ import annotations

import copy
import json
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from boxes_fakes import FakeServer
from conftest import DEV_EDITION, dev_edition
from fire_engine import editions
from fire_engine import box_catalog as bc
from fire_engine import first_run as fr
from fire_engine import platform_data
from fire_engine import voice_boxes as vb
from fire_engine.boxes import recipes, routes, runner, tiers
from fire_engine.boxes.layout import Layout

ENGINE = Path(__file__).resolve().parents[1]
REASON = "This voice runs in the speech-recognition environment here, so it has none of its own."
GAP = "chatterbox"  # the Windows desktop recipe set loses it in these tests; every other box stays


@pytest.fixture
def gap(monkeypatch):
    """This machine is win-x64 and its table says it has no Chatterbox."""
    data = copy.deepcopy(json.loads(platform_data.DATA.read_text("utf-8")))
    data["boxes"][GAP]["win-x64"] = {"reason": "runs-on-asr-latest"}
    monkeypatch.setattr(platform_data, "data", lambda: data)
    monkeypatch.setattr(platform_data, "platform_key", lambda: "win-x64")
    recipes.load.cache_clear()
    bc._recipe_gb.cache_clear()
    yield
    monkeypatch.undo()
    recipes.load.cache_clear()
    bc._recipe_gb.cache_clear()  # sizes read while this machine was Windows


@pytest.fixture
def layout(tmp_path, monkeypatch):
    out = Layout.for_engine({"HF_HOME": str(tmp_path / "hf")}, engine=tmp_path / "engine")  # Windows' own venvs too
    monkeypatch.setattr(Layout, "for_engine", lambda *a, **k: out)
    return out


def manager(layout):
    mgr = runner.Downloads(layout=layout, opener=FakeServer(), uv=None, check=lambda *a: {"ok": True})
    mgr._kick = lambda: None
    return mgr


def test_the_platform_has_every_box_but_the_gap(gap):
    assert not recipes.has(GAP) and recipes.has("kitten") and not recipes.has("nonsense")
    assert GAP not in recipes.available() and len(recipes.available()) == len(
        [box for box in recipes.ORDER if editions.allows_box(box)]) - 1
    assert [r.id for r in recipes.all_recipes()] == list(recipes.available())
    with pytest.raises(platform_data.PlatformGap, match="speech-recognition environment"):
        recipes.load(GAP)  # never the Mac's recipe in its place
    assert recipes.load(GAP, "mac-arm64").id == GAP  # another platform's cell is its own


def test_a_direct_download_says_why_and_fetches_nothing(gap, layout):
    app = FastAPI()
    mgr = manager(layout)
    routes.mount(app, mgr)
    client = TestClient(app, headers={"Origin": "http://127.0.0.1"})
    answer = client.post(f"/api/voice-boxes/{GAP}/download")
    assert answer.status_code == 409 and answer.json() == {"error": REASON, "locked": True}
    assert not mgr._queue and client.get("/api/voice-boxes/downloads").json() == []
    assert client.post("/api/voice-boxes/nonsense/download").status_code == 404
    removal = client.post(f"/api/voice-boxes/{GAP}/remove", json={"confirm": True})
    assert removal.status_code == 409 and removal.json() == {"error": REASON}
    assert client.post("/api/voice-boxes/kitten/download").status_code == 200  # the other boxes are untouched


def test_the_first_launch_leaves_the_gap_out_and_starts_the_rest(gap, layout):
    mgr = manager(layout)
    started = mgr.first_launch(lambda: {"language": "en", "group": "EN", "boxes": ["core", GAP, "unified"]})
    assert started == ["core", "unified"] and GAP not in tiers.pending(layout)
    assert GAP in tiers.read(layout)["dropped"]


def test_a_platform_without_the_core_box_plans_and_chooses_without_it(monkeypatch, layout):
    """The receipt adds ``core`` itself when the person has languages and it isn't installed; with no core cell it must not."""
    data = copy.deepcopy(json.loads(platform_data.DATA.read_text("utf-8")))
    data["boxes"]["core"]["win-x64"] = {"reason": "runs-on-asr-latest"}
    monkeypatch.setattr(platform_data, "data", lambda: data)
    monkeypatch.setattr(platform_data, "platform_key", lambda: "win-x64")
    recipes.load.cache_clear()
    bc._recipe_gb.cache_clear()
    try:
        assert not recipes.has("core") and "core" not in recipes.available()
        plan = fr.installation_plan(["unified", "kitten"], True, ["unified", "kitten"])
        assert not plan.get("error") and [row["id"] for row in plan["rows"]] == ["unified", "kitten"]
        assert "core" not in plan["ids"] and plan["coreInstalled"] is False
        assert tiers._size("core") == 0 and tiers.queue_order(["kitten", "core", "unified"], layout)  # no raise
        monkeypatch.setattr(fr, "sense_mac", lambda: {"chip": "x", "memoryGb": 16, "languages": ["en-US"]})
        app = FastAPI()

        async def listing():
            return []

        fr.mount(app, listing)
        client = TestClient(app)
        for params in ({"need": "EN"}, {"need": "EN", "mode": "mine", "picked": "unified,kitten"},
                       {"need": "EN,SV", "mode": "all"}):
            answer = client.get("/api/first-run/chooser", params=params)
            assert answer.status_code == 200, (params, answer.text)
            assert "core" not in answer.json()["installation"]["ids"]
        mgr = manager(layout)
        with pytest.raises(runner.BoxLocked, match="speech-recognition environment"):
            mgr.start("core")  # a direct start is refused with the reason, not a PlatformGap
        started = mgr.first_launch(lambda: {"language": "en", "group": "EN", "boxes": ["core", "unified", "kitten"]})
        assert started == ["unified", "kitten"] and "core" in tiers.read(layout)["dropped"]
    finally:
        monkeypatch.undo()
        recipes.load.cache_clear()
        bc._recipe_gb.cache_clear()


def test_the_receipt_and_the_chooser_carry_on_without_the_gap(gap, layout, monkeypatch):
    plan = fr.installation_plan([GAP, "unified"], True, [GAP, "unified"])
    assert not plan.get("error") and [row["id"] for row in plan["rows"]] == ["core", "unified"]
    assert GAP not in {row["id"] for row in plan["localRows"]}
    labels = fr.runtime_labels()
    assert set(labels) == {r.venv for r in recipes.all_recipes()} and GAP not in labels  # its own environment, Windows's, goes with it
    monkeypatch.setattr(fr, "sense_mac", lambda: {"chip": "x", "memoryGb": 16, "languages": ["en-US"]})
    app = FastAPI()

    async def listing():
        return []

    fr.mount(app, listing)
    client = TestClient(app)
    answer = client.get("/api/first-run/chooser", params={"need": "EN", "mode": "mine", "picked": f"{GAP},unified"})
    assert answer.status_code == 200
    assert GAP not in answer.json()["installation"]["ids"]
    assert client.get("/api/first-run/chooser", params={"need": "EN"}).status_code == 200


@pytest.mark.parametrize("box", ["kitten", pytest.param("fish", marks=dev_edition("Fish is the dev edition's box")),
                                 "unified", pytest.param("kokoro", marks=dev_edition("Kokoro is the dev edition's box"))])
def test_voice_settings_import_and_list_without_the_gap(box):
    OTHERS = 7 if DEV_EDITION else 4  # Voice settings' eight boxes, alpha's five (no Fish, VoxCPM2 or Kokoro), less the gap
    """voice_boxes sized its boxes at import: a gap in one of them stopped the engine. It is dropped from BOX_LIST."""
    code = textwrap.dedent(f"""
        import copy, json, sys
        sys.path.insert(0, {str(ENGINE)!r})
        from fire_engine import platform_data
        data = json.loads(platform_data.DATA.read_text())
        data["boxes"][{box!r}]["win-x64"] = {{"reason": "runs-on-asr-latest"}}
        platform_data.data = lambda: data
        platform_data.platform_key = lambda: "win-x64"
        from fire_engine import voice_boxes as vb
        ids = [b.id for b in vb.BOX_LIST]
        assert {box!r} not in ids and len(ids) == {OTHERS} and set(vb.BY_ID) == set(ids), ids
        print("ok")
    """)
    done = subprocess.run([sys.executable, "-I", "-c", code], capture_output=True, text=True, cwd=ENGINE)
    assert done.returncode == 0 and done.stdout.strip() == "ok", done.stderr[-600:]


@dev_edition("Fish is the dev edition's box")
def test_fishs_block_stays_a_listed_box_with_its_line(monkeypatch):
    """The Linux ARM64 Fish cell holds a recipe and a ``blocked`` reason: still listed, still locked, never a gap."""
    monkeypatch.setattr(platform_data, "platform_key", lambda: "linux-arm64")
    recipes.load.cache_clear()
    try:
        assert recipes.has("fish") and recipes.load("fish").id == "fish"
        assert vb.start_reason(vb.BY_ID["fish"]).endswith("isn't built for Linux ARM64.")
    finally:
        monkeypatch.undo()
        recipes.load.cache_clear()
