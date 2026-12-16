"""Every voice made for a box ships with its download (fire_engine/boxes/voice_packs.py): one archive per
cloning box, every file in it checked by its hash before it is placed. A fresh Download brings the voices with the model;
an install that has the model but not the voices (one from before the packs) gets the archive alone, its model never
fetched or checked again; a folder that already holds the voices only gets its receipt. Nothing here touches the
network or engine/models."""

from __future__ import annotations

import hashlib
import io
import json
import re
import tarfile
from dataclasses import replace
from pathlib import Path

import pytest

from boxes_fakes import FakeServer, layout as make_layout, make_venv, sha, tiny_recipe
from fire_engine import editions
from fire_engine.boxes import receipts, runner, voice_packs
from fire_engine.boxes import recipes as rc

URL = "https://github.com/test-org/releases/releases/download/voices-1/tiny-voices.tar"


def ok_check(*_args) -> dict:
    return {"ok": True, "kind": "speak", "seconds": 0.6}


def tar_of(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tar:
        for name in sorted(files):
            info = tarfile.TarInfo(name)
            info.size = len(files[name])
            tar.addfile(info, io.BytesIO(files[name]))
    return buf.getvalue()


def with_pack(recipe: rc.Recipe, server: FakeServer, files: dict[str, bytes], *, folder="chatterbox-voices",
              seeds=False, aside=True) -> rc.Recipe:
    blob = tar_of(files)
    server.serve(URL, blob)
    pack = {"box": recipe.id, "folder": folder, **({"aside": f"{folder}-aside"} if aside else {}),
            "archive": {"url": URL, "size": len(blob), "sha256": sha(blob)},
            "files": [{"path": p, "size": len(d), "sha256": sha(d)} for p, d in sorted(files.items())]}
    pack["digest"] = sha(json.dumps(pack).encode())
    extra = ()
    if seeds:
        seed = {"source": "url", "url": "https://example.test/start.wav", "dest": "chatterbox-voices/start.wav",
                "size": 4, "sha256": sha(b"RIFF"), "role": "seed"}
        server.serve(seed["url"], b"RIFF")
        extra = (seed,)
    return replace(recipe, files=recipe.files + extra, voices=pack,
                   steps=("chatterbox-roster",) if seeds else recipe.steps)


VOICES = {"Ada.wav": b"RIFF-ada" * 50, "Bo.wav": b"RIFF-bo" * 40, "roster.json": b'{"default": "Ada"}\n'}


@pytest.fixture
def lay(tmp_path):
    out = make_layout(tmp_path)
    make_venv(out, "core", ours=True)
    return out


def fake_manager(lay, server, recipe, monkeypatch):
    real = rc.load
    monkeypatch.setattr(rc, "load", lambda box_id: recipe if box_id == recipe.id else real(box_id))
    monkeypatch.setattr(rc, "all_recipes", lambda: [recipe])
    return runner.Downloads(layout=lay, opener=server, uv=None, check=ok_check)


def install_model(lay, server, recipe) -> None:
    """The model's files, here with their receipt: an install from before the packs."""
    runner.install(replace(recipe, voices=None, steps=()), lay, opener=server, check=ok_check)
    server.requests.clear()


def test_a_fresh_download_brings_the_voices_with_the_model_and_no_starting_voices(lay):
    server = FakeServer()
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server, VOICES, seeds=True)
    runner.install(recipe, lay, opener=server, check=ok_check)
    assert sorted(p.name for p in lay.voices.iterdir()) == ["Ada.wav", "Bo.wav", "roster.json"]
    assert (lay.voices / "Ada.wav").read_bytes() == VOICES["Ada.wav"]
    urls = [u for u, _ in server.requests]
    assert URL in urls and "https://example.test/start.wav" not in urls  # the pack is its voices: no seeds
    assert voice_packs.installed(lay, recipe) and receipts.status(lay, recipe).state == "ready"
    assert voice_packs.receipt(lay, "chatterbox")["downloaded"] is True
    assert not (lay.staging / "chatterbox.partial").exists() and not (lay.staging / "chatterbox.voices-unpack").exists()


def test_a_voice_that_fails_its_hash_places_nothing(lay):
    server = FakeServer()
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server, VOICES)
    pack = dict(recipe.voices)
    pack["files"] = [dict(f) for f in pack["files"]]
    pack["files"][0]["sha256"] = "0" * 64
    with pytest.raises(voice_packs.PackError, match="Ada.wav"):
        runner.install(replace(recipe, voices=pack), lay, opener=server, check=ok_check)
    assert not lay.voices.exists() or not any(lay.voices.iterdir())
    assert receipts.read(lay, "chatterbox") is None


def test_an_install_with_the_model_gets_the_voices_alone_and_its_model_is_never_fetched(lay, monkeypatch):
    server = FakeServer()
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server, VOICES)
    install_model(lay, server, recipe)  # the model and its receipt: an install from before the packs
    lay.voices.mkdir(parents=True, exist_ok=True)
    (lay.voices / "CB-EN-F-001.wav").write_bytes(b"RIFF-old")  # a recording from before
    (lay.voices / "roster.json").write_text('{"default": "CB-EN-F-001"}')  # a note the pack replaces
    (lay.voices / "Mine.wav").write_bytes(b"RIFF-mine")  # the user's own
    model_receipt = receipts.read(lay, "chatterbox")
    assert voice_packs.needs_top_up(lay, recipe)
    mgr = fake_manager(lay, server, recipe, monkeypatch)
    assert mgr.top_up_voices() == ["chatterbox"]
    listed = mgr.list()
    assert listed and listed[0]["id"] == "chatterbox" and listed[0]["bytesTotal"] == recipe.voices["archive"]["size"]
    assert mgr.wait_idle(5)
    assert mgr.list()[0]["state"] == "ready"
    assert [u for u, _ in server.requests] == [URL]  # the archive alone
    assert sorted(p.name for p in lay.voices.iterdir()) == [
        "Ada.wav", "Bo.wav", "CB-EN-F-001.wav", "Mine.wav", "roster.json"]  # the rest stays on the disk
    assert json.loads((lay.voices / "roster.json").read_text()) == {"default": "Ada"}
    aside = lay.voices.parent / "chatterbox-voices-aside"
    assert sorted(p.name for p in aside.iterdir()) == ["roster.json"]  # moved, never deleted
    assert receipts.read(lay, "chatterbox") == model_receipt and not voice_packs.needs_top_up(lay, recipe)
    assert mgr.top_up_voices() == []


def test_a_changed_recipe_is_adopted_once_the_new_voices_are_here(lay, monkeypatch):
    # An update changed the box's recipe and its voices: adopting first would check a box with nothing to speak with.
    server = FakeServer()
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server, VOICES)
    install_model(lay, server, recipe)
    recipe = replace(recipe, digest="a new recipe")
    assert receipts.status(lay, recipe).state == "adoptable"
    mgr = fake_manager(lay, server, recipe, monkeypatch)
    assert mgr.adopt_all() == [] and mgr.top_up_voices() == ["chatterbox"] and mgr.wait_idle(5)
    assert [u for u, _ in server.requests] == [URL] and receipts.status(lay, recipe).available
    assert mgr.adopt_all() == ["chatterbox"] and mgr.wait_idle(5)
    assert receipts.status(lay, recipe).state == "ready" and [u for u, _ in server.requests] == [URL]


def test_voices_already_here_get_their_receipt_and_nothing_downloads(lay, monkeypatch):
    server = FakeServer()
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server, VOICES)
    install_model(lay, server, recipe)
    lay.voices.mkdir(parents=True, exist_ok=True)
    for name, data in VOICES.items():
        (lay.voices / name).write_bytes(data)  # a folder copied by hand
    mgr = fake_manager(lay, server, recipe, monkeypatch)
    assert mgr.top_up_voices() == ["chatterbox"] and mgr.wait_idle(5)
    assert server.requests == [] and mgr.list() == []  # not shown: nothing to download
    assert voice_packs.receipt(lay, "chatterbox")["downloaded"] is False and voice_packs.installed(lay, recipe)


def test_voices_here_with_other_notes_come_in_quietly(lay, monkeypatch):
    # The recordings are here, a note differs (another list beside the recordings): the pack is
    # fetched without a row in the list, and the old note moves aside.
    server = FakeServer()
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server, VOICES)
    install_model(lay, server, recipe)
    lay.voices.mkdir(parents=True, exist_ok=True)
    for name, data in VOICES.items():
        (lay.voices / name).write_bytes(data if name != "roster.json" else b'{"default": "Bo", "mine": true}')
    mgr = fake_manager(lay, server, recipe, monkeypatch)
    assert mgr.top_up_voices() == ["chatterbox"] and mgr.wait_idle(5)
    assert mgr.list() == [] and [u for u, _ in server.requests] == [URL]
    assert (lay.voices / "roster.json").read_bytes() == VOICES["roster.json"]
    assert (lay.voices.parent / "chatterbox-voices-aside" / "roster.json").read_bytes() == b'{"default": "Bo", "mine": true}'


def test_a_download_asked_for_a_ready_box_without_its_voices_brings_the_voices(lay, monkeypatch):
    server = FakeServer()
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server, VOICES)
    install_model(lay, server, recipe)
    mgr = fake_manager(lay, server, recipe, monkeypatch)
    first = mgr.start("chatterbox")
    assert first["bytesTotal"] == recipe.voices["archive"]["size"]
    assert mgr.wait_idle(5) and mgr.list()[0]["state"] == "ready"
    assert [u for u, _ in server.requests] == [URL] and (lay.voices / "Bo.wav").is_file()


def test_the_voices_wait_while_the_model_is_missing(lay, monkeypatch):
    server = FakeServer()
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server, VOICES)
    mgr = fake_manager(lay, server, recipe, monkeypatch)
    assert not voice_packs.needs_top_up(lay, recipe) and mgr.top_up_voices() == []


def test_a_pack_outside_its_folder_is_refused(lay):
    with pytest.raises(voice_packs.PackError):
        voice_packs._safe("../escape.wav")
    with pytest.raises(voice_packs.PackError):
        voice_packs._safe("/etc/passwd")


# ── the shipped packs ──────────────────────────────────────────────────────────────


def pinned_pack(box: str, folder: str, voices: int, tag: str = r"voices-\d+") -> list[str]:
    """The box's pack is whole and pinned on the releases repo; its files' paths."""
    recipe = rc.load(box)
    pack = recipe.voices
    assert pack is not None and pack["box"] == box and pack["folder"] == folder and pack["voices"] == voices
    assert re.fullmatch(rf"https://github\.com/[\w.-]+/fire-releases/releases/download/{tag}/{box}-voices-"
                        r"[0-9a-f]{12}\.tar", pack["archive"]["url"])
    assert pack["archive"]["url"].endswith(pack["archive"]["sha256"][:12] + ".tar") and pack["archive"]["size"] > 0
    wavs = [f for f in pack["files"] if f["path"].endswith(".wav")]
    assert len(wavs) == pack["voices"] and all(re.fullmatch(r"[0-9a-f]{64}", f["sha256"]) and f["size"] > 0 for f in pack["files"])
    for f in pack["files"]:
        voice_packs._safe(f["path"])
    # The pack is out of the model's digest: a box installed before the packs stays ready.
    source = rc.RECIPES / f"{box}.json"
    assert recipe.digest == hashlib.sha256(source.read_bytes()).hexdigest()
    return [f["path"] for f in pack["files"]]


def test_chatterbox_ships_its_77_voices_pinned_on_the_releases_repo():
    from fire_engine import chatterbox

    # Exactly the voices the engine names, and nothing else.
    assert set(pinned_pack("chatterbox", "chatterbox-voices", 77, tag=r"v0\.2\.74")) == {f"{name}.wav" for name in chatterbox.our_voices()}
    assert not [f for f in rc.load("chatterbox").files if f.get("role") == "seed"]


def test_the_boxes_without_voices_of_their_own_have_no_pack():
    boxes = [box for box in ("core", "kokoro", "kitten", "unified", "whisper") if editions.allows_box(box)]
    assert boxes and all(rc.load(box).voices is None for box in boxes)  # alpha has no Kokoro


def wav(samples: bytes, info: bytes | None = None) -> bytes:
    """A tiny WAVE file: its format, its samples and, when given, an INFO list."""
    import struct

    fmt = b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, 16000, 32000, 2, 16)
    data = b"data" + struct.pack("<I", len(samples)) + samples + (b"\0" if len(samples) & 1 else b"")
    extra = b""
    if info is not None:
        body = b"INFO" + b"INAM" + struct.pack("<I", len(info)) + info + (b"\0" if len(info) & 1 else b"")
        extra = b"LIST" + struct.pack("<I", len(body)) + body
    body = b"WAVE" + fmt + extra + data
    return b"RIFF" + struct.pack("<I", len(body)) + body


def tool(name: str = "voice-packs"):
    import importlib.util

    spec = importlib.util.spec_from_file_location("voice_packs_tool", Path(__file__).resolve().parents[2] / f"tools/release/{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_a_copy_of_a_pack_voice_under_another_name_moves_aside(lay, monkeypatch):
    # The same sound under another name (and with a note in it): the copy moves aside, so each voice is listed once.
    server = FakeServer()
    sound = bytes(range(200)) * 4
    files = {"en-ada.wav": wav(sound)}
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server, files)
    install_model(lay, server, recipe)
    lay.voices.mkdir(parents=True, exist_ok=True)
    (lay.voices / "Copy of Ada.wav").write_bytes(wav(sound, b"a note"))
    (lay.voices / "Mine.wav").write_bytes(wav(b"other sound"))  # the user's own: another sound, stays
    mgr = fake_manager(lay, server, recipe, monkeypatch)
    assert mgr.top_up_voices() == ["chatterbox"] and mgr.wait_idle(5)
    assert sorted(p.name for p in lay.voices.iterdir()) == ["Mine.wav", "en-ada.wav"]
    assert (lay.voices.parent / "chatterbox-voices-aside" / "Copy of Ada.wav").is_file()
    assert voice_packs.sound_of(lay.voices / "en-ada.wav") == voice_packs.sound_of(
        lay.voices.parent / "chatterbox-voices-aside" / "Copy of Ada.wav")


def test_chatterboxs_pack_moves_nothing_in_the_users_folder(lay, monkeypatch):
    # Every recording already there is the user's own: an old one, a copy of one of ours, even one under a name of ours.
    server = FakeServer()
    sound = bytes(range(200)) * 4
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server,
                       {"en-ada.wav": wav(sound), "en-ben.wav": wav(b"ben" * 60)}, aside=False)
    install_model(lay, server, recipe)
    recipe = replace(recipe, digest="a new recipe")
    lay.voices.mkdir(parents=True, exist_ok=True)
    mine = {"CB-EN-F-001.wav": wav(b"old"), "Copy of Ada.wav": wav(sound, b"a note"), "en-ben.wav": wav(b"my own ben"),
            "roster.json": b'{"default": "CB-EN-F-001"}'}
    for name, data in mine.items():
        (lay.voices / name).write_bytes(data)
    older = lay.voices.parent / "chatterbox-voices-older"  # an earlier update's
    older.mkdir()
    (older / "CB-EN-F-002.wav").write_bytes(b"RIFF")
    mgr = fake_manager(lay, server, recipe, monkeypatch)
    assert mgr.adopt_all() == [] and mgr.top_up_voices() == ["chatterbox"] and mgr.wait_idle(5)
    assert {p.name: p.read_bytes() for p in lay.voices.iterdir()} == {**mine, "en-ada.wav": wav(sound)}
    assert [p.name for p in older.iterdir()] == ["CB-EN-F-002.wav"]
    assert [p.name for p in lay.voices.parent.iterdir() if "voices-" in p.name] == ["chatterbox-voices-older"]
    # Placed once: the box is adopted at the next start, and nothing downloads again.
    assert voice_packs.installed(lay, recipe) and mgr.top_up_voices() == []
    assert mgr.adopt_all() == ["chatterbox"] and mgr.wait_idle(5)
    assert receipts.status(lay, recipe).state == "ready" and [u for u, _ in server.requests] == [URL]
    assert "aside" not in rc.load("chatterbox").voices


def test_a_pack_at_a_new_address_downloads_nothing_where_its_voices_are(lay, monkeypatch):
    # The archive moved to another release, the same file: an install with all its voices fetches nothing again.
    server = FakeServer()
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server,
                       {"en-ada.wav": wav(b"ada" * 60), "en-ben.wav": wav(b"ben" * 60)}, aside=False)
    runner.install(recipe, lay, opener=server, check=ok_check)
    mine = {"Mine.wav": wav(b"my own"), "Copy of Ada.wav": wav(b"ada" * 60, b"a note"), "notes.txt": b"mine"}
    for name, data in mine.items():
        (lay.voices / name).write_bytes(data)
    before = {p.name: (p.read_bytes(), p.stat().st_mtime_ns, p.stat().st_ino) for p in lay.voices.iterdir()}
    siblings = sorted(p.name for p in lay.voices.parent.iterdir())
    server.requests.clear()
    moved = {**recipe.voices, "archive": {**recipe.voices["archive"], "url": URL.replace("voices-1", "v9.9.9")}}
    moved["digest"] = sha(json.dumps(moved).encode())  # as the engine reads it: the address is in the pack's digest
    recipe = replace(recipe, voices=moved)
    assert not voice_packs.installed(lay, recipe)
    mgr = fake_manager(lay, server, recipe, monkeypatch)
    assert mgr.top_up_voices() == ["chatterbox"] and mgr.wait_idle(5)
    assert server.requests == [] and mgr.list() == []  # nothing fetched, nothing shown
    assert voice_packs.installed(lay, recipe) and voice_packs.receipt(lay, "chatterbox")["downloaded"] is False
    assert {p.name: (p.read_bytes(), p.stat().st_mtime_ns, p.stat().st_ino) for p in lay.voices.iterdir()} == before
    assert sorted(p.name for p in lay.voices.parent.iterdir()) == siblings  # nothing moved aside
    assert mgr.top_up_voices() == []


def test_the_tool_adds_the_archive_to_fires_release_and_makes_none(tmp_path):
    t = tool()
    made = t.pack("chatterbox", {"en-ada.wav": wav(b"ada")}, **t.CHATTERBOX)
    t.write(made, tmp_path / "out", tmp_path / "manifests")
    commands = [line for line in (tmp_path / "out/upload.sh").read_text().splitlines() if line.startswith("gh ")]
    assert commands == [f'gh release upload v0.2.74 --repo {t.REPO} "{tmp_path / "out" / made["name"]}"']
    shipped = rc.load("chatterbox").voices["archive"]["url"]  # the tool and the shipped manifest name one release
    assert json.loads(made["manifest"])["archive"]["url"].rsplit("/", 1)[0] == shipped.rsplit("/", 1)[0]


def test_the_tool_stages_one_clip_of_each_kitten_voice_as_its_sound_alone(tmp_path):
    from fire_engine import chatterbox

    t, clip = tool(), wav(b"a clip" * 20, b"a note")
    for name in (*chatterbox.our_voices(), "da-ida"):  # Danish stays with Kitten
        (tmp_path / f"{name}-base.wav").write_bytes(clip)
    files = t.chatterbox(tmp_path)
    assert set(files) == {f"{name}.wav" for name in chatterbox.our_voices()} and len(files) == 77
    assert files["en-ada.wav"] == wav(b"a clip" * 20)
    made = t.pack("chatterbox", files, **t.CHATTERBOX)
    assert made["blob"] == t.pack("chatterbox", files, **t.CHATTERBOX)["blob"]  # the same files, the same archive
    manifest = json.loads(made["manifest"])
    assert manifest["archive"]["sha256"] == sha(made["blob"]) and manifest["voices"] == 77 and "aside" not in manifest
