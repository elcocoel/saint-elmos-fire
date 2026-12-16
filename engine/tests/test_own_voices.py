"""The user's own voices have a folder of their own, ``<Fire folder>/voices`` (fire_engine/own_voices.py): read in place,
added to from Voice settings, and left byte for byte as it is by an update, a voice download and a removed box. Every
recording here is a tone made by the test."""

from __future__ import annotations

import io
import json
from dataclasses import replace

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

import fire_engine.chatterbox as cb
from boxes_fakes import FakeServer, layout as make_layout, make_venv, tiny_recipe
from conftest import THROWAWAY, FakeOrcaChat, FakeResources
from fire_engine import desktop_platform, own_voices, voice_engines
from fire_engine.app import create_app
from fire_engine.boxes import runner
from fire_engine.chat_speech import ChatSpeech
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane
from test_chat_speech import kitten_here  # noqa: F401  (a fixture)
from test_voice_packs import fake_manager, install_model, ok_check, with_pack

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}
BOX = "chatterbox_unified_pvad"


def tone(seconds: float = 8, kind: str = "WAV", subtype: str | None = None, rate: int = 24_000) -> bytes:
    samples = 0.2 * np.sin(2 * np.pi * 220 * np.arange(int(seconds * rate)) / rate)
    out = io.BytesIO()
    sf.write(out, samples, rate, format=kind, subtype=subtype)
    return out.getvalue()


def tree(folder) -> dict:
    """Every file under a folder: its bytes and when it was written."""
    return {str(p.relative_to(folder)): (p.read_bytes(), p.stat().st_mtime_ns) for p in folder.rglob("*") if p.is_file()}


@pytest.fixture
def folders(tmp_path, monkeypatch):
    """(the downloaded folder, with two voices of ours and a recording of the user's; the user's own folder)"""
    old, own = tmp_path / "models" / "chatterbox-voices", tmp_path / "Fire" / "voices"
    old.mkdir(parents=True)
    for name in ("en-ada", "de-paul", "Opa"):
        (old / f"{name}.wav").write_bytes(b"RIFF-" + name.encode())
    (old / cb.ROSTER_FILE).write_text(json.dumps({"voices": {"Opa": {"label": "Opa", "gender": "male", "language": "nl"}}}))
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(old))
    monkeypatch.setenv("FIRE_DIR", str(tmp_path / "Fire"))
    monkeypatch.setattr(cb, "availability", lambda: (True, None))
    return old, own


def app_client(tmp_path, door: str = "fire") -> TestClient:
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False, name=door,
                          chat_voices=ChatVoices(tmp_path / "state"))
    return TestClient(guard, base_url=BASE)


def put(client, data: bytes, **fields):
    return client.post("/api/own-voices", params={"name": "Anna", "language": "en", **fields}, content=data, headers=ORIGIN)


# ── the folder ──────────────────────────────────────────────────────────────


def test_any_recording_in_the_folder_is_the_users_own_read_in_place(folders):
    old, own = folders
    before = cb.voice_ids()
    assert cb.own_folder() == own and before == [f"chatterbox:{n}" for n in ("Opa", "en-ada", "de-paul")]
    own.mkdir(parents=True)
    for name in ("CB-DE-F-001", "Grandma (garden)", "Nils"):
        (own / f"{name}.wav").write_bytes(b"RIFF")
    (own / cb.ROSTER_FILE).write_text(json.dumps({"voices": {"Nils": {"label": "Nils Ø", "gender": "male", "language": "sv"}}},
                                                 ensure_ascii=False), encoding="utf-8")
    kept = tree(own)
    rows = {r["id"].removeprefix("chatterbox:"): (r["name"], r["langCode"], r["gender"]) for r in cb.voice_catalog() if cb.is_own(r["id"])}
    assert rows == {"Opa": ("Opa", "nl", "male"), "CB-DE-F-001": ("CB-DE-F-001", "de", "female"),
                    "Grandma (garden)": ("Grandma", "en", ""), "Nils": ("Nils Ø", "sv", "male")}
    assert cb.ref_path("chatterbox:Nils") == own / "Nils.wav" and cb.ref_path("chatterbox:Opa") == old / "Opa.wav"
    # The voices that were here keep their places, so a chat that chose none keeps the one it had.
    assert cb.voice_ids()[:3] == before and cb.shipped_default() == "chatterbox:en-ada"
    assert tree(own) == kept


def test_the_same_name_in_both_folders_is_the_one_in_the_users_folder(folders):
    old, own = folders
    own.mkdir(parents=True)
    (own / "Opa.wav").write_bytes(b"RIFF-new")
    (own / "de-paul.wav").write_bytes(b"RIFF-mine")  # even under a name of ours
    (own / cb.ROSTER_FILE).write_text(json.dumps({"voices": {"Opa": {"label": "Grandad", "language": "de"}}}))
    assert cb.voice_ids() == [f"chatterbox:{n}" for n in ("Opa", "en-ada", "de-paul")]  # listed once, in its old place
    assert cb.ref_path("chatterbox:Opa") == own / "Opa.wav" and cb.voice_meta("Opa") == {"label": "Grandad", "gender": "", "language": "de"}
    assert cb.ref_path("chatterbox:de-paul") == own / "de-paul.wav" and cb.is_own("chatterbox:de-paul") and not cb.is_own("chatterbox:en-ada")
    assert (old / "Opa.wav").read_bytes() == b"RIFF-Opa"
    (own / "Opa.wav").unlink()
    assert cb.ref_path("chatterbox:Opa") == old / "Opa.wav" and cb.voice_meta("Opa")["label"] == "Opa"


def test_a_folder_moved_whole_keeps_its_default(folders):
    old, own = folders
    own.mkdir(parents=True)
    (old / "Opa.wav").rename(own / "Opa.wav")
    (own / cb.ROSTER_FILE).write_text(json.dumps({"default": "Opa", "voices": {}}))
    assert cb.shipped_default() == "chatterbox:Opa"


def test_an_added_voice_changes_no_chat_that_chose_none(folders, tmp_path, monkeypatch):
    stores = {"chatterbox": cb.ChatterboxVoices(tmp_path / "state")}
    speech = ChatSpeech(stores, tmp_path / "state", available=lambda engine: engine in stores, hears=lambda ears: True)
    speech.choose(THROWAWAY, "chat", base=BOX, language="de")
    assert speech.effective(THROWAWAY, BOX).voice == "chatterbox:de-paul"
    for name, language in (("Anna", "de"), ("Adam", "en")):
        own_voices.add(tone(), name, language)
    assert speech.effective(THROWAWAY, BOX).voice == "chatterbox:de-paul"
    assert speech.effective("another", BOX).voice == "chatterbox:en-ada"
    speech.choose(THROWAWAY, "chat", base=BOX, voice="chatterbox:Anna")
    assert speech.effective(THROWAWAY, BOX).voice == "chatterbox:Anna"


@pytest.mark.parametrize("where", ["added", "downloaded"])
def test_a_recording_in_an_add_on_language_offers_it_and_an_added_one_moves_no_chat(folders, tmp_path, monkeypatch, where):
    """A Danish machine whose language add-on the user took off: its chats speak English."""
    from fire_engine import editions, first_run, language_addon

    old, _ = folders
    monkeypatch.setattr(editions, "current", lambda: "alpha")
    monkeypatch.setattr(language_addon, "_path", lambda: tmp_path / "state/language_addon.json")
    monkeypatch.setattr(first_run, "system_language_tags", lambda: ("da-DK",))
    language_addon.keep(False)
    stores = {"chatterbox": cb.ChatterboxVoices(tmp_path / "state")}
    speech = ChatSpeech(stores, tmp_path / "state", available=lambda engine: engine in stores, hears=lambda ears: True)
    assert speech.language_for(THROWAWAY) == "en" and "da" not in [row["code"] for row in speech.languages(BOX)]
    if where == "downloaded":
        (old / "CB-DA-F-001.wav").write_bytes(b"RIFF")
        assert speech.language_for(THROWAWAY) == "da", "a recording in the old folder speaks as it did"
        return
    own_voices.add(tone(), "Anna", "da")
    assert "da" in [row["code"] for row in speech.languages(BOX)]
    assert {"chatterbox:Anna", "chatterbox:en-ada"} <= {row["id"] for row in speech.voices(BOX)}
    assert speech.effective(THROWAWAY, BOX).voice == "chatterbox:en-ada"
    speech.choose(THROWAWAY, "chat", base=BOX, language="da")
    speech.choose(THROWAWAY, "chat", base=BOX, voice="chatterbox:Anna")
    assert speech.effective(THROWAWAY, BOX).voice == "chatterbox:Anna"
    assert speech.effective("another", BOX).voice == "chatterbox:en-ada", "one chat's pick moves no other"


LIGHT = "kitten_unified_pvad"


@pytest.fixture
def better(folders, tmp_path, kitten_here):
    """Better with the light voice beside it: ``better()`` reads the state again, as a restart does."""
    def build() -> ChatSpeech:
        stores = {"chatterbox": cb.ChatterboxVoices(tmp_path / "state"),
                  "kitten": voice_engines.EngineVoices(voice_engines.ENGINES["kitten"], tmp_path / "state")}
        return ChatSpeech(stores, tmp_path / "state", available=lambda engine: True, hears=lambda ears: True)

    return build


def spoken(speech, chats, base=BOX) -> dict:
    return {chat: speech.effective(chat, base) for chat in chats}


def listed(speech, language) -> list[str]:
    return [v["id"] for v in speech.voices(BOX) if v["lang"] == language]


@pytest.mark.parametrize("language", sorted(cb.LANGUAGES))
@pytest.mark.usefixtures("every_language")
def test_an_added_voice_changes_no_chat_in_any_language_until_it_is_picked(better, language):
    speech = better()
    for chat in ("plain", "picked", "accent", "new"):
        speech.choose(chat, "chat", base=BOX, language="en")
    speech.choose("accent", "chat", base=BOX, voice="chatterbox:en-ada")  # picked in English, then the language changed
    for chat in ("plain", "picked", "accent", "new"):
        speech.choose(chat, "chat", base=BOX, language=language)
    built_in = listed(speech, language)
    if built_in:
        speech.choose("picked", "chat", base=BOX, voice=built_in[-1])
    chats = ("plain", "picked", "accent")
    was = {base: spoken(speech, chats, base) for base in (BOX, LIGHT)}
    own_voices.add(tone(), "Anna", language)
    for now in (speech, better()):
        assert {base: spoken(now, chats, base) for base in (BOX, LIGHT)} == was
        assert set(listed(now, language)) == {*built_in, "chatterbox:Anna"}
    # Picked for one chat, then for all of them: it speaks those, on Better's box.
    speech.choose("new", "chat", base=BOX, voice="chatterbox:Anna")
    for now in (speech, better()):
        new = now.effective("new", BOX)
        assert (new.voice, new.engine, new.own) == ("chatterbox:Anna", "chatterbox", True) and new.pipeline.startswith("chatterbox_")
        assert spoken(now, chats) == was[BOX]
    speech.choose("", "all", base=BOX, language=language)
    speech.choose("", "all", base=BOX, voice="chatterbox:Anna")
    for now in (speech, better()):
        plain = now.effective("plain", BOX)
        assert (plain.voice, plain.engine) == ("chatterbox:Anna", "chatterbox") and plain.pipeline.startswith("chatterbox_")
        assert now.view("plain", BOX)["default"]["voice"] == "chatterbox:Anna"
        if built_in:
            assert now.effective("picked", BOX) == was[BOX]["picked"]
    if built_in:  # and back to a built-in one
        speech.choose("", "all", base=BOX, voice=built_in[0])
        speech.choose("new", "chat", base=BOX, voice=built_in[-1])
        assert speech.effective("plain", BOX).voice == built_in[0] and speech.effective("new", BOX).voice == built_in[-1]


@pytest.mark.parametrize("language", ["da", "fi", "sw", "pl", "de"])
def test_a_chat_on_a_recording_from_the_old_folder_keeps_it(folders, better, language):
    old, _ = folders
    (old / "Farmor.wav").write_bytes(b"RIFF")
    roster = json.loads((old / cb.ROSTER_FILE).read_text())
    roster["voices"]["Farmor"] = {"label": "Farmor", "language": language}
    (old / cb.ROSTER_FILE).write_text(json.dumps(roster))
    speech = better()
    for chat in ("plain", "picked", "light"):
        speech.choose(chat, "chat", base=BOX, language=language)
    speech.choose("picked", "chat", base=BOX, voice="chatterbox:Farmor")
    kitten = [v["id"] for v in speech.voices(LIGHT) if v["lang"] == language]
    if kitten:
        speech.choose("light", "chat", base=LIGHT, voice=kitten[0])  # a pick from the light voice's own box
    was = spoken(speech, ("plain", "picked", "light"))
    assert {now.voice for now in was.values()} == {"chatterbox:Farmor"}
    assert "chatterbox:Farmor" in listed(speech, language)
    if language in ("da", "fi", "sw"):
        assert set(kitten) < set(listed(speech, language))  # the built-in ones are listed as well
    own_voices.add(tone(), "Anna", language)
    for now in (speech, better()):
        assert spoken(now, ("plain", "picked", "light")) == was
    if language in ("da", "fi", "sw"):
        speech.choose("plain", "chat", base=BOX, voice=kitten[0])
        for now in (speech, better()):
            plain = now.effective("plain", BOX)
            assert (plain.voice, plain.engine, plain.own) == (kitten[0], "kitten", True) and plain.pipeline.startswith("kitten_")
        speech.choose("plain", "chat", base=BOX, voice=None)
        assert speech.effective("plain", BOX) == was["plain"]


def test_the_other_engine_on_chatterboxs_folder_reads_each_recording_where_it_is(folders, tmp_path, monkeypatch):
    monkeypatch.setattr(voice_engines, "voice_library", lambda: tmp_path / "none")
    own_voices.add(tone(), "Anna", "en")
    refs = {v["id"]: v["ref"] for v in voice_engines.ENGINES["voxcpm2"].voices()}
    assert refs["voxcpm:Anna"] == str(folders[1] / "Anna.wav") and refs["voxcpm:Opa"] == str(folders[0] / "Opa.wav")


# ── adding one ──────────────────────────────────────────────────────────────


def test_a_voice_is_added_listed_at_once_playable_and_selectable(folders, tmp_path, monkeypatch):
    class Says:
        def render_bytes(self, text, voice_id, lang="en"):
            return f"OggS {voice_id} {lang}".encode()

    monkeypatch.setattr(cb, "tts_for", lambda resources: Says())
    old, own = folders
    was, data = tree(old), tone()
    with app_client(tmp_path) as client:
        answer = put(client, data, name="  Anna  Ørsted ", language="de")
        assert answer.json() == {"ok": True, "id": "chatterbox:Anna Ørsted", "name": "Anna Ørsted", "language": "de"}
        assert (own / "Anna Ørsted.wav").read_bytes() == data  # a WAV is copied as it is
        voices = client.get(f"/api/voices?pipeline={BOX}").json()["voices"]
        assert [(v["name"], v["langCode"]) for v in voices if v["id"] == answer.json()["id"]] == [("Anna Ørsted", "de")]
        assert client.get("/api/voices/chatterbox%3AAnna%20%C3%98rsted/preview").content == "OggS chatterbox:Anna Ørsted de".encode()
        chosen = client.post(f"/api/chats/{THROWAWAY}/voice?pipeline={BOX}", json={"voice": answer.json()["id"]}, headers=ORIGIN)
        assert chosen.json()["effective"] == answer.json()["id"]
    assert tree(old) == was and sorted(p.name for p in own.iterdir()) == ["Anna Ørsted.wav", cb.ROSTER_FILE]


@pytest.mark.parametrize("kind, subtype", [("MP3", None), ("FLAC", None), ("OGG", None), ("AIFF", None), ("WAV", "ULAW")])
def test_another_format_is_kept_as_a_plain_wav(folders, kind, subtype):
    own_voices.add(tone(7, kind, subtype), "Anna", "en")
    kept = sf.info(str(folders[1] / "Anna.wav"))
    assert (kept.format, kept.subtype, kept.samplerate) == ("WAV", "PCM_16", 24_000) and abs(kept.duration - 7) < 0.2


def test_what_cannot_be_used_is_said_plainly_and_nothing_is_written(folders, tmp_path):
    with app_client(tmp_path) as client:
        for data, fields, status, line in (
            (b"not audio", {}, 400, own_voices.UNUSABLE), (b"", {}, 400, own_voices.UNUSABLE),
            (b"\0\0\0\x20ftypM4A " + bytes(4000), {}, 400, own_voices.UNUSABLE), (tone(5.9), {}, 400, own_voices.TOO_SHORT),
            (tone(301, rate=8000), {}, 400, own_voices.TOO_LONG), (tone(), {"name": " "}, 400, "Give the voice a name of at most 60 characters."),
            (tone(), {"language": "xx"}, 400, "Choose the voice's language."),
        ):
            answer = put(client, data, **fields)
            assert (answer.status_code, answer.json()) == (status, {"ok": False, "error": line})
    assert not folders[1].exists()


def test_a_voice_never_takes_the_place_of_another(folders):
    _, own = folders
    own_voices.add(tone(), "Anna", "en")
    (own / "By hand.wav").write_bytes(b"RIFF")
    kept = tree(own)
    for name in ("Anna", "ANNA", "by hand", "Opa", "en-ada", cb.our_voices()["en-ada"]["label"]):
        with pytest.raises(own_voices.Refused, match="already a voice"):
            own_voices.add(tone(9), name, "en")
    assert tree(own) == kept


def test_a_list_the_user_wrote_is_kept_and_one_that_cant_be_read_is_never_written_over(folders):
    _, own = folders
    own.mkdir(parents=True)
    roster = own / cb.ROSTER_FILE
    roster.write_text(json.dumps({"default": "Nils", "voices": {"Nils": {"label": "Nils Ø"}}}, ensure_ascii=False), encoding="utf-8")
    own_voices.add(tone(), "Anna", "sv")
    assert json.loads(roster.read_text()) == {"default": "Nils", "voices": {"Nils": {"label": "Nils Ø"}, "Anna": {"label": "Anna", "language": "sv"}}}
    for broken in (b"{ my notes", b"[]", b'{"voices": []}'):
        roster.write_bytes(broken)
        with pytest.raises(own_voices.Refused, match="can't be read"):
            own_voices.add(tone(), "Bo", "sv")
        assert roster.read_bytes() == broken and not (own / "Bo.wav").exists()


@pytest.mark.parametrize("name, file", [("../../Anna", "Anna"), ("a/b: c?", "a b c"), ("CON", "CON voice"), ("...", "Voice"), (".hidden", "hidden"),
                                        ("100% Anna #1", "100 Anna 1")])
def test_a_name_is_a_file_name_every_platform_takes(folders, name, file):
    added = own_voices.add(tone(), name, "en")
    assert added["id"] == f"chatterbox:{file}" and (folders[1] / f"{file}.wav").is_file()
    assert cb.voice_meta(file)["label"] == name


def test_the_folder_opens_on_this_machine_and_never_from_a_phone(folders, tmp_path, monkeypatch):
    opened = []

    async def run_open(*args):
        opened.append(args)
        return 1  # as Windows' Explorer ends when it opened the folder

    monkeypatch.setattr("fire_engine.file_links.run_open", run_open)
    monkeypatch.setattr(desktop_platform, "opens_files", lambda: True)
    monkeypatch.setattr(desktop_platform, "opening_allowed", lambda: True)
    with app_client(tmp_path) as client:
        assert client.get("/api/own-voices").json() == {"ok": True, "folder": str(folders[1]), "shows": True}
        assert client.post("/api/own-voices/show", headers=ORIGIN).json() == {"ok": True}
        assert client.post("/api/own-voices/show", headers={**ORIGIN, "Authorization": "Bearer agent"}).status_code == 403
        monkeypatch.setattr(desktop_platform, "opening_allowed", lambda: False)
        assert client.post("/api/own-voices/show", headers=ORIGIN).status_code == 422
    assert opened == [(str(folders[1]),)] and folders[1].is_dir()
    monkeypatch.setattr(desktop_platform, "opening_allowed", lambda: True)
    with app_client(tmp_path, "phone") as phone:
        assert phone.get("/api/own-voices").json()["shows"] is False
        assert phone.post("/api/own-voices/show", headers=ORIGIN).status_code == 403
    assert len(opened) == 1


# ── what Fire does to it on its own: nothing ────────────────────────────────


def test_an_update_a_voice_download_and_a_removed_box_leave_the_folder_byte_for_byte(tmp_path, monkeypatch):
    lay = make_layout(tmp_path)
    make_venv(lay, "core", ours=True)
    monkeypatch.setenv("FIRE_DIR", str(tmp_path / "Fire"))
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(lay.voices))
    monkeypatch.setattr(cb, "availability", lambda: (True, None))
    own_voices.add(tone(), "Anna", "en")
    own = cb.own_folder()
    (own / "en-ada.wav").write_bytes(b"RIFF-mine")  # a name the pack has too
    (own / "notes.txt").write_text("mine")
    kept = tree(own)

    server = FakeServer()
    recipe = with_pack(tiny_recipe(server, box_id="chatterbox"), server,
                       {"en-ada.wav": b"RIFF-ours", "en-ben.wav": b"RIFF-ben"}, aside=False)
    install_model(lay, server, recipe)  # Better is here, from before its voices
    recipe = replace(recipe, digest="a new recipe")  # an update brings a new recipe and new voices
    manager = fake_manager(lay, server, recipe, monkeypatch)
    assert manager.top_up_voices() == ["chatterbox"] and manager.wait_idle(5)
    assert manager.adopt_all() == ["chatterbox"] and manager.wait_idle(5)
    assert (lay.voices / "en-ada.wav").read_bytes() == b"RIFF-ours" and tree(own) == kept
    with app_client(tmp_path) as client:  # the updated engine starts, lists and speaks them
        assert "Anna" in {v["name"] for v in client.get(f"/api/voices?pipeline={BOX}").json()["voices"]}
    assert tree(own) == kept

    runner.remove(recipe, lay)
    assert tree(own) == kept
    make_venv(lay, "core", ours=True)
    runner.install(recipe, lay, opener=server, check=ok_check)  # and a fresh download after it
    assert tree(own) == kept and cb.ref_path("chatterbox:en-ada") == own / "en-ada.wav"
