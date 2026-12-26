"""The shipped recipes as data (every file pinned with its size and sha256, measured download sizes), what each served
pipeline needs, and the three routes the first run calls (fire_engine/boxes/routes.py), through the engine's app."""

from __future__ import annotations

import re

import pytest
from fastapi.testclient import TestClient

from boxes_fakes import FakeServer, layout as make_layout, make_venv, tiny_recipe
from conftest import THROWAWAY, FakeOrcaChat, FakeResources
from fire_engine import editions
from fire_engine import voice_boxes as vb
from fire_engine.app import create_app
from fire_engine.boxes import receipts, routes, runner, steps
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.layout import Layout
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}


def test_every_recipe_is_pinned_data_with_its_measured_size():
    sizes = {r.id: r.bytes_total for r in rc.all_recipes()}
    every = {"core": 104_008_757, "kokoro": 352_711_221,
             "parakeet": 2_474_055_680, "chatterbox": 3_207_973_708,
             "unified": 744_466_777, "whisper": 868_345_830,
             # the voice engines (tests/test_voice_engines.py); VoxCPM2's counts its seeds
             "voxcpm2": 2_321_365_153, "kitten": 146_636_123, "fish": 23_781_114_058}
    assert sizes == {box: size for box, size in every.items() if editions.allows_box(box)}  # alpha: no dev-only box
    for recipe in rc.all_recipes():
        assert recipe.licences and recipe.check["kind"] in ("load", "transcribe", "speak")
        # VoxCPM2 still names a step from before the voice packs; the runner skips it.
        assert all(step in steps.STEPS or step == "chatterbox-roster" for step in recipe.steps)
        assert rc.lock_path(recipe.venv).read_text().count("--hash=sha256:") > 100
        for f in recipe.files:
            assert re.fullmatch(r"[0-9a-f]{64}", f["sha256"]) and f["size"] > 0
            assert rc.url(f).startswith("https://")
            if f["source"] == "hf":
                assert re.fullmatch(r"[0-9a-f]{40}", f["rev"])  # a revision, never a branch
            else:
                assert re.search(r"/[0-9a-f]{40}/", f["url"])  # a commit, never a tag
        if recipe.check["kind"] == "transcribe":
            if "worker" in recipe.check:  # the box's own entry file, as its stack starts it
                assert (rc.HERE.parents[1] / "tools" / recipe.check["worker"]).is_file()
            else:  # no stack yet: the generic check worker on the recipe's repo
                assert recipe.check["model"] in {f.get("repo") for f in recipe.files}
            assert (rc.SAMPLES / recipe.check["clip"]).is_file()
        # Every file of a box has its own place while it is staged (two repos may share a file name).
        assert len({rc.stage_key(f) for f in recipe.files}) == len(recipe.files)


def test_what_must_be_here_leaves_out_inputs_and_seeds():
    lay = Layout.for_engine()
    parakeet = rc.load("parakeet").required(lay)
    assert [p.name for p, _ in parakeet] == ["config.json", "model.safetensors", "tokenizer.model", "vocab.txt"]
    assert all("parakeet-unified-en-0.6b-mlx" in str(p) for p, _ in parakeet)  # the converted model, not the .nemo
    chatterbox = rc.load("chatterbox").required(lay)
    assert len(chatterbox) == 6 and not any(p.suffix == ".wav" for p, _ in chatterbox)  # voices seed the user's roster


def test_each_pipeline_needs_its_own_ears_and_voice(monkeypatch, tmp_path):
    lay = make_layout(tmp_path)
    monkeypatch.setattr(Layout, "for_engine", classmethod(lambda cls, env=None, **kw: lay))
    assert receipts.stack_ready("whisper", "kokoro") == (
        False, "The voice models every box needs aren't on this computer yet: Download · 104 MB.")
    asked: list[list[str]] = []
    monkeypatch.setattr(receipts, "boxes_ready", lambda ids, layout=None: asked.append(list(ids)) or (True, None))
    receipts.stack_ready("parakeet", "chatterbox")
    receipts.stack_ready(None, "kokoro")  # the 30B is no box
    receipts.stack_ready("whisper", None)  # the ears alone
    assert asked == [["core", "parakeet", "chatterbox"], ["core", "kokoro"], ["core", "whisper"]]


@pytest.fixture
def client(tmp_path, monkeypatch):
    lay = make_layout(tmp_path)
    make_venv(lay, "core", ours=True)
    server = FakeServer()
    recipe = tiny_recipe(server, box_id="kitten")  # a box in every edition, its files tiny
    real = rc.load
    monkeypatch.setattr(rc, "load", lambda box_id: recipe if box_id == "kitten" else real(box_id))
    manager = runner.Downloads(layout=lay, opener=server, uv=None, check=lambda *_: {"ok": True})
    monkeypatch.setattr(routes, "_downloads", manager)
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, _ = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False, chat_voices=ChatVoices(tmp_path))
    with TestClient(guard, base_url=BASE) as c:
        yield c, manager


def test_the_routes_start_list_and_cancel_a_download(client):
    c, manager = client
    assert c.get("/api/voice-boxes/downloads").json() == []
    started = c.post("/api/voice-boxes/kitten/download", headers=ORIGIN).json()
    assert started["id"] == "kitten" and started["state"] in ("queued", "downloading", "verifying", "setting-up", "ready")
    assert started["bytesTotal"] == 8000
    assert manager.wait_idle(5)
    assert c.get("/api/voice-boxes/downloads").json() == [
        {"id": "kitten", "label": editions.box_name("kitten", "Tiny"), "kind": "voice", "group": "small", "state": "ready", "bytesDone": 8000,
         "bytesTotal": 8000}]
    assert c.post("/api/voice-boxes/kitten/download", headers=ORIGIN).json()["state"] == "ready"
    assert c.post("/api/voice-boxes/kitten/cancel", headers=ORIGIN).json() == {"id": "kitten", "cancelled": False}
    assert c.post("/api/voice-boxes/nope/download", headers=ORIGIN).status_code == 404
    assert c.post("/api/voice-boxes/kitten/download").status_code == 403  # the engine's Origin guard, as for every POST


def test_voice_settings_rows_carry_their_download(client, monkeypatch):
    c, manager = client
    c.post("/api/voice-boxes/kitten/download", headers=ORIGIN)
    assert manager.wait_idle(5)
    rows = {row["id"]: row for row in c.get("/api/voice-boxes").json()["boxes"]}
    assert rows["kitten"]["download"]["state"] == "ready" and rows["whisper"]["download"] is None
    assert vb.rows(None, memory_gb=128)["boxes"][0]["download"] is None


def test_removing_a_box_needs_the_persons_confirmation_and_takes_only_what_fire_downloaded(client, tmp_path):
    """Setup's page one removes an installed box: never without {"confirm": true}; only the
    files the runner placed under Fire's download folders and its runtime; never the user's own files."""
    c, manager = client
    c.post("/api/voice-boxes/kitten/download", headers=ORIGIN)
    assert manager.wait_idle(5)
    lay = manager.layout()
    recipe = rc.load("kitten")
    files = [rc.target(lay, f) for f in recipe.files]
    assert all(path.exists() for path in files)
    # The user's own file, named in the receipt as if placed (it never is): kept whatever the receipt says.
    own = tmp_path / "voice-id" / "enrolment.npy"
    own.parent.mkdir(parents=True)
    own.write_bytes(b"mine")
    receipt = receipts.read(lay, "kitten")
    receipts.write(lay, recipe, check=receipt["check"], venv=receipt.get("venv"), placed=[*receipt["placed"], str(own)], adopted=False)

    for body in (None, {}, {"confirm": False}, {"confirm": "yes"}):
        refused = c.post("/api/voice-boxes/kitten/remove", headers=ORIGIN, json=body)
        assert refused.status_code == 400 and all(path.exists() for path in files)
    refused = c.post("/api/voice-boxes/kitten/remove", headers=ORIGIN, content='{"confirm":')
    assert refused.status_code == 400 and all(path.exists() for path in files)
    assert c.post("/api/voice-boxes/kitten/remove", json={"confirm": True}).status_code == 403  # the Origin guard
    done = c.post("/api/voice-boxes/kitten/remove", headers=ORIGIN, json={"confirm": True})
    assert done.status_code == 200 and done.json()["id"] == "kitten"
    assert not any(path.exists() for path in files) and receipts.read(lay, "kitten") is None
    assert own.read_bytes() == b"mine" and str(own) not in done.json()["removed"]
    assert c.get("/api/voice-boxes/downloads").json() == []  # gone from the list too
    assert c.post("/api/voice-boxes/nope/remove", headers=ORIGIN, json={"confirm": True}).status_code == 404
    assert c.post("/api/voice-boxes/core/remove", headers=ORIGIN, json={"confirm": True}).status_code == 409


def test_removing_a_voice_box_closes_its_running_worker():
    """A worker left running would keep the removed model in memory and, after a new download, speak from the old files."""
    from types import SimpleNamespace

    from fire_engine import voice_engines

    closed = []
    process = SimpleNamespace(poll=lambda: None)
    tts = SimpleNamespace(_process=process, close=lambda: closed.append("kitten"))
    resources = SimpleNamespace(siblings={voice_engines.ENGINES["kitten"].sibling_key: tts}, warm_status={})
    assert voice_engines.close_engine(resources, "kitten") is True and closed == ["kitten"]
    assert resources.warm_status[voice_engines.ENGINES["kitten"].sibling_key] == "idle"
    assert voice_engines.close_engine(resources, "fish") is False  # none runs
    assert voice_engines.close_engine(resources, "unified") is False  # not a voice engine's worker


def test_after_a_removal_the_chats_ask_the_disk_again_at_once():
    """The chats' availability check is cached for seconds (it runs per phrase); a removal clears it."""
    import asyncio

    from fire_engine import chat_speech

    here = {"kitten": True}
    asked = []
    cached = chat_speech._Cached(lambda engine: asked.append(engine) or here[engine])
    assert cached("kitten") is True
    here["kitten"] = False
    assert cached("kitten") is True  # still the cached answer
    speech = chat_speech.ChatSpeech.__new__(chat_speech.ChatSpeech)
    speech._available, speech._listeners = cached, []
    told = []
    speech._listeners.append(lambda: asyncio.sleep(0, told.append("told")))
    asyncio.run(speech.boxes_changed())
    assert cached("kitten") is False and asked == ["kitten", "kitten"] and told == ["told"]


def test_removing_an_ears_box_closes_its_speech_to_text_workers():
    """Unified's workers (its own pipeline and Chatterbox's on it) close; Whisper's and a voice's stay."""
    from types import SimpleNamespace

    from fire_engine import voice_engines

    closed = []

    def worker(name, running=True):
        return SimpleNamespace(_process=SimpleNamespace(poll=lambda: None if running else 0),
                               close=lambda: closed.append(name))

    resources = SimpleNamespace(siblings={
        "unified_pvad": worker("unified_pvad"), "chatterbox_unified_pvad": worker("chatterbox_unified_pvad"),
        "whisper_pvad": worker("whisper_pvad"), "parakeet_unified_pvad": worker("parakeet", running=False),
        voice_engines.ENGINES["kitten"].sibling_key: worker("kitten"),
    }, warm_status={})
    assert sorted(voice_engines.close_box_workers(resources, "unified")) == ["chatterbox_unified_pvad", "unified_pvad"]
    assert sorted(closed) == ["chatterbox_unified_pvad", "unified_pvad"]
    assert resources.warm_status == {"unified_pvad": "idle", "chatterbox_unified_pvad": "idle"}
    assert voice_engines.close_box_workers(resources, "parakeet") == []  # its worker isn't running
    assert voice_engines.close_box_workers(resources, "kitten") == [voice_engines.ENGINES["kitten"].sibling_key]
    assert sorted(closed) == ["chatterbox_unified_pvad", "kitten", "unified_pvad"]
