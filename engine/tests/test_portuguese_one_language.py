"""Portuguese is one language: the chat has one "pt"; Chatterbox's Portuguese is its Brazilian
voices; VoxCPM2 lists Portugal's and Brazil's together; each Portuguese voice's quiet line says exactly which one."""

from __future__ import annotations

import json

from conftest import dev_edition
from fire_engine import chatterbox as cb
from fire_engine import voice_engines as ve
from fire_engine.boxes import recipes as rc
from fire_engine.chat_speech import BY_CODE, ChatSpeech
from fire_engine.chat_voices import ChatVoices
from fire_engine.chatterbox import ChatterboxVoices


def _voices(tmp_path, monkeypatch):
    folder = tmp_path / "chatterbox-voices"
    folder.mkdir()
    for name in ("pt-ana", "en-ada"):
        (folder / f"{name}.wav").write_bytes(b"RIFF")
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(folder))
    return folder


def test_one_portuguese_chat_language():
    assert "pt" in BY_CODE and "pt-PT" not in BY_CODE and "pt-BR" not in BY_CODE


def test_chatterbox_speaks_brazils_voices_only_and_says_so(tmp_path, monkeypatch):
    _voices(tmp_path, monkeypatch)
    rows = {row["id"]: row for row in cb.voice_catalog()}
    assert rows["chatterbox:pt-ana"]["description"] == "Brazilian Portuguese" and rows["chatterbox:pt-ana"]["locale"] == "pt"
    assert rows["chatterbox:en-ada"]["description"] == ""


def test_chatterbox_recipe_downloads_no_portugal_pack():
    recipe = rc.load("chatterbox")
    assert not [f for f in recipe.files if f.get("role") == "part"]
    assert not any("pt-pt" in str(f.get("repo", "")).lower() for f in recipe.files)


def test_the_catalog_names_the_portuguese_each_box_speaks():
    from fire_engine import box_catalog as bc

    by_id = bc.CATALOG.by_id
    assert bc.covers(by_id["kitten"], bc.Lang("BR", "pt", "pt-BR")) and not bc.covers(by_id["kitten"], bc.Lang("PT", "pt", "pt-PT"))


@dev_edition("VoxCPM2 is the dev edition's box")
def test_voxcpm2_speaks_both_portugueses():
    from fire_engine import box_catalog as bc

    by_id = bc.CATALOG.by_id
    assert bc.covers(by_id["voxcpm2"], bc.Lang("PT", "pt", "pt-PT")) and bc.covers(by_id["voxcpm2"], bc.Lang("BR", "pt", "pt-BR"))


def test_vox_lists_both_portuguese_each_named_exactly():
    assert ve.GROUP_NOTE == {"PT": "European Portuguese", "BR": "Brazilian Portuguese"}
    assert ve.GROUP_LANGUAGE["PT"] == ve.GROUP_LANGUAGE["BR"] == "pt"


def test_a_chat_stored_in_the_split_days_reads_as_pt(tmp_path, monkeypatch):
    _voices(tmp_path, monkeypatch)
    (tmp_path / "chat_speech.json").write_text(json.dumps({"default": {"language": "pt-PT"},
                                                           "chats": {"c1": {"language": "pt-BR"}}}))
    stores = {"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}
    speech = ChatSpeech(stores, tmp_path, available=lambda engine: True, hears=lambda ears: True)
    assert speech.default_language() == "pt" and speech.language_for("c1") == "pt"
