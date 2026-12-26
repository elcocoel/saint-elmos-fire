"""The voice picker: the chat's language first, then a voice.

The language picks the ears (the recogniser) and the voices offered; the voice picks its engine (Kokoro or
Chatterbox); together they pick the pipeline. "All chats" sets the default (each engine's in
its store's default); a chat with its own pick keeps it. The voice box chosen in Voice settings (now under
"Advanced") stays the base: its recogniser hears English, and its engine speaks a chat that nobody gave a voice.
"""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

import fire_engine.chatterbox as cb
from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStackSession, run
from fire_engine import chat_speech as cs
from fire_engine.app import create_app
from fire_engine.chat_speech import ChatSpeech, SpeechVoices, UnknownLanguage
from fire_engine.chat_voices import ChatVoices, UnknownVoice
from fire_engine.chatterbox import ChatterboxVoices
from fire_engine.lane import ChatLane

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
NAMES = ("en-ada", "en-ben", "en-nora")
ADA = "chatterbox:en-ada"
OTHER = "claude_00000000_0000_0000_0000_000000000001"


@pytest.fixture
def voices_dir(tmp_path, monkeypatch):
    folder = tmp_path / "chatterbox-voices"
    folder.mkdir()
    for name in NAMES:
        (folder / f"{name}.wav").write_bytes(b"RIFF")
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(folder))
    return folder


@pytest.fixture
def speech(tmp_path, voices_dir):
    kokoro = ChatVoices(tmp_path)
    return ChatSpeech({"kokoro": kokoro, "chatterbox": ChatterboxVoices(tmp_path)}, tmp_path,
                      available=lambda engine: True, hears=lambda ears: True)


# ── the languages and the voices ────────────────────────────────────────────


@pytest.mark.usefixtures("every_language")
def test_the_languages_on_offer_are_the_ones_this_install_can_hear_and_speak(tmp_path, voices_dir):
    stores = {"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}
    every = ChatSpeech(stores, tmp_path, available=lambda engine: True, hears=lambda ears: True)
    codes = [row["code"] for row in every.languages()]
    # English first, then the languages a voice is recorded in, then the ones with none yet.
    assert codes[:6] == ["en", "es", "fr", "hi", "it", "pt"] and len(codes) == 23
    rows = {row["code"]: row for row in every.languages()}
    assert rows["en"]["name"] == "English" and rows["fr"]["native"] == "Français"
    assert rows["fr"]["voices"] == 1 and rows["en"]["voices"] == 23 + 3 and rows["de"]["voices"] == 0
    assert rows["fr"]["engines"] == ["kokoro", "chatterbox"] and rows["de"]["engines"] == ["chatterbox"]
    assert rows["ja"]["engines"] == [] and rows["ja"]["voices"] == 0  # heard, with no voice: the picker says so
    # Without Chatterbox only Kokoro's languages are spoken; without a recogniser for them, only English.
    no_box = ChatSpeech(stores, tmp_path, available=lambda engine: engine == "kokoro", hears=lambda ears: True)
    assert [row["code"] for row in no_box.languages() if row["engines"]] == ["en", "es", "fr", "hi", "it", "pt"]
    english_ears = ChatSpeech(stores, tmp_path, available=lambda engine: True, hears=lambda ears: ears == "parakeet")
    assert [row["code"] for row in english_ears.languages()] == ["en"]


def test_each_voice_carries_its_language_and_its_engine(speech, voices_dir):
    by_id = {v["id"]: v for v in speech.voices()}
    assert by_id["af_heart"]["lang"] == "en" and by_id["af_heart"]["engine"] == "kokoro"
    assert by_id["ef_dora"]["lang"] == "es" and by_id["pf_dora"]["lang"] == "pt" and by_id["ff_siwis"]["lang"] == "fr"
    # Chatterbox's from Kitten's file: the name, the sex and the language are that voice's.
    assert by_id[ADA] | {"lang": "en", "engine": "chatterbox", "name": "Ada (Female, Direct)", "gender": "female",
                         "description": ""} == by_id[ADA]
    (voices_dir / "pt-ana.wav").write_bytes(b"RIFF")
    ana = {v["id"]: v for v in speech.voices()}["chatterbox:pt-ana"]
    assert (ana["lang"], ana["language"], ana["description"]) == ("pt", "Portuguese", "Brazilian Portuguese")


# ── language -> recogniser -> pipeline ──────────────────────────────────────


def test_the_language_picks_the_ears_and_the_voice_picks_the_engine():
    assert cs.pipeline_for("parakeet_unified_pvad", "en", "kokoro") == "parakeet_unified_pvad"
    assert cs.pipeline_for("parakeet_unified_pvad", "en", "chatterbox") == "chatterbox_parakeet_pvad"
    assert cs.pipeline_for("chatterbox_parakeet_pvad", "en", "kokoro") == "parakeet_unified_pvad"
    # Parakeet (newest) hears only English: any other language is heard as on v1's box (Unified, or Whisper for its own).
    assert cs.pipeline_for("parakeet_unified_pvad", "fr", "kokoro") == "unified_pvad"
    assert cs.pipeline_for("chatterbox_parakeet_pvad", "de", "chatterbox") == "chatterbox_unified_pvad"
    assert cs.pipeline_for("chatterbox_parakeet_pvad", "sv", "chatterbox") == "chatterbox_whisper_pvad"
    # A chat or setting still on a removed box (Nemotron 3.5, the 30B) hears with Unified.
    assert cs.pipeline_for("nemotron_pvad_candidate", "en", "chatterbox") == "chatterbox_unified_pvad"
    assert cs.pipeline_for("chatterbox_nemotron_pvad", "en", "kokoro") == "unified_pvad"
    assert cs.pipeline_for(None, "en", "kokoro") == "unified_pvad"  # v1's ears are the default
    assert cs.pipeline_for(None, "sv", "kokoro") == "whisper_pvad"
    assert cs.pipeline_for("nemotron_transcribe_pvad", "fr", "kokoro") == "unified_pvad"
    # A box that is not served is left as asked.
    assert cs.pipeline_for("nope", "en", "kokoro") == "nope"


def test_the_two_new_boxes_are_served_and_listed():
    # Listed since the voice boxes: Voice settings picks ears and voice apart, and Fire's preference drops a
    # box /api/speech-pipelines doesn't list.
    from fire_engine.stacks import STACKS, fire_recipe_for, resolve_stack, served_pipeline_catalog, voice_engine_of

    listed = [row["id"] for row in served_pipeline_catalog()]
    assert listed == ["unified_pvad", "chatterbox_unified_pvad", "whisper_pvad", "chatterbox_whisper_pvad",
                      "parakeet_unified_pvad", "chatterbox_parakeet_pvad",
                      # every new voice engine on every set of ears (tests/test_voice_engines.py)
                      *[f"{e}_{ears}_pvad" for e in ("voxcpm2", "kitten", "fish")
                        for ears in ("unified", "whisper", "parakeet")]]
    for pipeline in ("chatterbox_unified_pvad", "chatterbox_whisper_pvad"):
        assert resolve_stack(pipeline) is STACKS[pipeline] and voice_engine_of(pipeline) == "chatterbox"
        assert fire_recipe_for(pipeline) == "nemotron_pvad_candidate"


# ── what a chat speaks in ───────────────────────────────────────────────────


def test_a_chat_nobody_gave_a_voice_speaks_as_before(speech):
    # A new install's box (Nemotron, Kokoro): Kokoro's default, Heart.
    fresh = speech.effective(THROWAWAY, "whisper_pvad")
    assert (fresh.language, fresh.voice, fresh.engine, fresh.pipeline, fresh.own) == (
        "en", "af_heart", "kokoro", "whisper_pvad", False)
    # On the Chatterbox box (the user's), Ada, the shipped default; a chat's old Chatterbox pick is still its own.
    on_box = speech.effective(THROWAWAY, "chatterbox_parakeet_pvad")
    assert (on_box.voice, on_box.engine, on_box.pipeline) == (ADA, "chatterbox", "chatterbox_parakeet_pvad")
    speech.stores["chatterbox"].set(THROWAWAY, "chatterbox:en-ben")
    picked = speech.effective(THROWAWAY, "chatterbox_parakeet_pvad")
    assert picked.voice == "chatterbox:en-ben" and picked.own is True


def test_the_box_chosen_in_voice_settings_wins_for_every_chat(speech):
    # A box picked in Voice settings applies to every chat, or the user picks Chatterbox and still
    # hears Kokoro. A chat's voice resolves inside that box; a voice of the other engine gives way to the box's default.
    speech.choose(THROWAWAY, "chat", voice=ADA)
    on_kokoro = speech.effective(THROWAWAY, "parakeet_unified_pvad")
    assert (on_kokoro.voice, on_kokoro.engine, on_kokoro.pipeline, on_kokoro.own) == (
        "af_heart", "kokoro", "parakeet_unified_pvad", False)
    on_box = speech.effective(THROWAWAY, "chatterbox_parakeet_pvad")
    assert (on_box.voice, on_box.engine, on_box.pipeline, on_box.own) == (ADA, "chatterbox", "chatterbox_parakeet_pvad", True)
    speech.choose(THROWAWAY, "chat", voice="bf_emma")
    assert speech.effective(THROWAWAY, "chatterbox_parakeet_pvad").voice == ADA  # the box's default
    assert speech.effective(THROWAWAY, "whisper_pvad").voice == "bf_emma"
    # Parakeet (newest) hears English only: a French chat on its box is heard by v1's ears, with the box's voice.
    speech.choose(THROWAWAY, "chat", language="fr")
    assert speech.effective(THROWAWAY, "parakeet_unified_pvad").pipeline == "unified_pvad"
    # Each engine still keeps the chat's own pick.
    assert speech.stores["chatterbox"].get(THROWAWAY) == ADA
    with pytest.raises(UnknownVoice):
        speech.choose(THROWAWAY, "chat", voice="zz_nobody")


def test_alpha_offers_every_voice_on_the_box_as_dev_does(speech, monkeypatch):
    # Alpha offers every voice made, never a few per language.
    from fire_engine import editions

    dev = [v["id"] for v in speech.voices("chatterbox_unified_pvad")]
    monkeypatch.setattr(editions, "current", lambda: "alpha")
    assert [v["id"] for v in speech.voices("chatterbox_unified_pvad")] == dev and len(dev) == len(NAMES)


@pytest.mark.usefixtures("every_language")
def test_the_picker_offers_the_boxs_own_voices_and_languages(speech):
    on_box = speech.view(THROWAWAY, "chatterbox_parakeet_pvad")
    assert {v["engine"] for v in on_box["voices"]} == {"chatterbox"} and len(on_box["languages"]) == 23
    on_kokoro = speech.view(THROWAWAY, "whisper_pvad")
    assert {v["engine"] for v in on_kokoro["voices"]} == {"kokoro"}
    assert [row["code"] for row in on_kokoro["languages"] if row["engines"]] == ["en", "es", "fr", "hi", "it", "pt"]


def test_the_language_is_just_the_language(speech):
    # Language, voice boxes and voices are three separate things. A chat with no voice of its own
    # speaks one recorded in its language; a chat that picked a voice keeps it in any language.
    speech.choose(OTHER, "chat", language="fr", base="whisper_pvad")
    french = speech.effective(OTHER, "whisper_pvad")
    assert (french.language, french.voice, french.pipeline, french.own) == ("fr", "ff_siwis", "whisper_pvad", False)
    speech.choose(THROWAWAY, "chat", voice="bf_emma")
    speech.choose(THROWAWAY, "chat", language="fr", base="whisper_pvad")
    kept = speech.effective(THROWAWAY, "whisper_pvad")
    assert (kept.language, kept.voice, kept.own) == ("fr", "bf_emma", True)
    assert speech.stores["kokoro"].get(THROWAWAY) == "bf_emma"
    # "All chats" sets only the default language too.
    speech.choose(THROWAWAY, "all", language="it", base="whisper_pvad")
    assert speech.stores["kokoro"].default_voice() == "af_heart" and speech.default_language() == "it"
    # German's clips aren't on this disk: Chatterbox's default voice speaks it with its accent. Kokoro can't.
    speech.choose(OTHER, "chat", language="de", base="chatterbox_parakeet_pvad")
    german = speech.effective(OTHER, "chatterbox_parakeet_pvad")
    assert (german.language, german.voice, german.engine) == ("de", ADA, "chatterbox")
    with pytest.raises(UnknownVoice):
        speech.choose(OTHER, "chat", voice="af_heart")  # Kokoro has no German
    with pytest.raises(UnknownLanguage):
        speech.choose(THROWAWAY, "chat", language="xx")
    speech.choose(OTHER, "chat", language="de", base="whisper_pvad")  # the Kokoro box has no voice for it: text only
    assert speech.effective(OTHER, "whisper_pvad").voice == ""


def test_all_chats_sets_the_default_and_a_chat_with_its_own_pick_keeps_it(speech, voices_dir, tmp_path):
    speech.choose(OTHER, "chat", voice="bf_emma")
    speech.choose(THROWAWAY, "all", voice="chatterbox:en-ben")
    assert json.loads((tmp_path / cb.DEFAULT_FILE).read_text()) == {"default": "chatterbox:en-ben"}
    assert speech.effective(THROWAWAY, "chatterbox_parakeet_pvad").voice == "chatterbox:en-ben"
    assert speech.effective(THROWAWAY, "whisper_pvad").voice == "af_heart"  # the box wins
    assert speech.effective(OTHER, "whisper_pvad").voice == "bf_emma"
    # Kokoro's in its store's default.
    speech.choose(THROWAWAY, "all", voice="am_michael")
    assert speech.stores["kokoro"].default_voice() == "am_michael"
    assert json.loads((tmp_path / "chat_voices_default.json").read_text()) == {"default": "am_michael"}
    assert speech.effective(THROWAWAY, "whisper_pvad").voice == "am_michael"
    assert speech.effective(THROWAWAY, "chatterbox_parakeet_pvad").voice == "chatterbox:en-ben"
    # The default language: a chat without its own follows it, with a voice recorded in it.
    speech.choose(THROWAWAY, "all", language="es", base="whisper_pvad")
    spanish = speech.effective(THROWAWAY, "whisper_pvad")
    assert (spanish.language, spanish.voice) == ("es", "ef_dora")
    # A chat that picked its own voice keeps it, and the language it picked it in.
    other = speech.effective(OTHER, "whisper_pvad")
    assert (other.language, other.voice) == ("en", "bf_emma")
    view = speech.view(THROWAWAY, "whisper_pvad")
    assert view["default"] == {"language": "es", "voice": "ef_dora", "engine": "kokoro"}
    assert view["own"] == {"language": None, "voice": None} and view["fallback"] == "ef_dora"


def _better(tmp_path, *, available=lambda engine: True):
    """Better (Chatterbox) with Kitten beside it, as the public edition has them."""
    from fire_engine import voice_engines as ve

    stores = {"chatterbox": ChatterboxVoices(tmp_path), "kitten": ve.EngineVoices(ve.ENGINES["kitten"], tmp_path)}
    return ChatSpeech(stores, tmp_path, available=available, hears=lambda ears: True)


BETTER = "chatterbox_unified_pvad"


@pytest.fixture
def kitten_here(monkeypatch):
    """Every Kitten voice counts as on this disk."""
    from fire_engine import voice_engines as ve

    languages = json.loads(cb.OUR_VOICES.read_text())["languages"]
    rows = [{"id": f"kitten:{lang}.{v['key']}", "name": v["name"], "description": "", "lang": lang, "gender": v["sex"],
             "key": v["key"]} for lang, voices in languages.items() for v in voices]
    monkeypatch.setattr(type(ve.ENGINES["kitten"]), "voices", lambda self: rows)


@pytest.mark.usefixtures("every_language")
def test_on_better_kitten_speaks_danish_finnish_and_swahili(tmp_path, voices_dir, kitten_here):
    speech = _better(tmp_path)
    rows = {row["code"]: row for row in speech.languages(BETTER)}
    for code in ("da", "fi", "sw"):
        speech.choose(THROWAWAY, "chat", language=code, base=BETTER)
        now = speech.effective(THROWAWAY, BETTER)
        assert (now.language, now.engine) == (code, "kitten") and now.voice.startswith(f"kitten:{code}."), code
        assert rows[code]["engines"] == ["kitten"] and rows[code]["voices"] > 0
    assert speech.effective(THROWAWAY, BETTER).pipeline.startswith("kitten_")
    # One of Kitten's own in that language can be picked, and the chat stays on Better for the rest.
    speech.choose(THROWAWAY, "chat", voice="kitten:sw.omari", base=BETTER)
    assert speech.effective(THROWAWAY, BETTER).voice == "kitten:sw.omari"
    speech.choose(THROWAWAY, "chat", language="en", base=BETTER)
    assert speech.effective(THROWAWAY, BETTER).voice == ADA
    # Nothing of Kitten's is offered where Better has its own voices.
    assert {v["lang"] for v in speech.voices(BETTER) if v["engine"] == "kitten"} == {"da", "fi", "sw"}


def test_a_language_with_no_voice_is_listed_with_none_and_is_not_spoken(tmp_path, voices_dir, kitten_here):
    speech = _better(tmp_path)
    for base in (BETTER, "kitten_unified_pvad"):
        rows = {row["code"]: row for row in speech.languages(base)}
        for code in ("ja", "ko", "pl", "no", "el", "ar", "he", "ms", "zh"):
            assert (rows[code]["voices"], rows[code]["engines"]) == (0, []), code
            speech.choose(THROWAWAY, "chat", language=code, base=base)
            assert speech.effective(THROWAWAY, base).voice == "", code
            assert not [v for v in speech.voices(base) if v["lang"] == code]


@pytest.mark.usefixtures("every_language")
def test_a_chat_whose_recording_is_gone_speaks_with_one_of_ours_in_its_language(tmp_path, voices_dir, kitten_here):
    (tmp_path / cb.STATE_FILE).write_text(json.dumps({
        "c-fr": "chatterbox:CB-FR-M-001", "c-br": "chatterbox:CB-BR-F-002", "c-da": "chatterbox:CB-DA-F-001",
        "c-pl": "chatterbox:CB-PL-F-001", "c-new": "chatterbox:en-ben"}))
    chats = {"c-fr": "fr", "c-br": "pt", "c-da": "da", "c-pl": "pl", "c-new": "en"}
    (tmp_path / "chat_speech.json").write_text(json.dumps({
        "default": {"language": "en", "engine": "chatterbox"},
        "chats": {chat: {"language": lang, "engine": "chatterbox"} for chat, lang in chats.items()}}))
    (voices_dir / "roster.json").write_text(json.dumps({"default": "CB-EN-M-003"}))  # "All chats", as it was kept
    for name in cb.our_voices():
        (voices_dir / f"{name}.wav").write_bytes(b"RIFF")
    for _ in range(2):  # and the same after a restart
        speech = _better(tmp_path)
        said = {chat: speech.effective(chat, BETTER).voice for chat in chats}
        assert said == {"c-fr": "chatterbox:fr-hugo", "c-br": "chatterbox:pt-ana", "c-da": "kitten:da.ida", "c-pl": "",
                        "c-new": "chatterbox:en-ben"}
        assert speech.effective("another chat", BETTER).voice == "chatterbox:en-ben"
    # "All chats" changed since: the old file says nothing any more.
    speech.choose("", "all", voice="chatterbox:en-nora", base=BETTER)
    assert _better(tmp_path).effective("another chat", BETTER).voice == "chatterbox:en-nora"


@pytest.mark.usefixtures("every_language")
def test_a_chat_keeps_the_users_own_recording_before_and_after_our_voices_arrive(tmp_path, voices_dir, kitten_here):
    own = {"c-en": ("CB-EN-M-003", "en"), "c-da": ("CB-DA-F-002", "da"), "c-pl": ("CB-PL-F-001", "pl"),
           "c-accent": ("CB-EN-M-003", "ja"), "c-accent-da": ("CB-EN-M-003", "fi")}
    stored = json.dumps({chat: f"chatterbox:{name}" for chat, (name, _) in own.items()})
    (tmp_path / cb.STATE_FILE).write_text(stored)
    (tmp_path / "chat_speech.json").write_text(json.dumps({
        "default": {"language": "en", "engine": "chatterbox"},
        "chats": {chat: {"language": lang, "engine": "chatterbox"} for chat, (_, lang) in own.items()}}))
    for wav in voices_dir.glob("*.wav"):
        wav.unlink()  # the first start after the update: only what was there before
    for name in ("CB-EN-F-001", "CB-SV-F-001", *(name for name, _ in own.values())):
        (voices_dir / f"{name}.wav").write_bytes(b"RIFF")
    (voices_dir / "roster.json").write_text(json.dumps({"default": "CB-EN-M-003"}))
    for ours in (False, True):
        if ours:  # the pack has arrived
            for name in cb.our_voices():
                (voices_dir / f"{name}.wav").write_bytes(b"RIFF")
        speech = _better(tmp_path)
        for chat, (name, lang) in own.items():
            now = speech.effective(chat, BETTER)
            assert (now.voice, now.language, now.engine, now.own) == (f"chatterbox:{name}", lang, "chatterbox", True), (chat, ours)
        # Chats that chose nothing keep the voice they had: "All chats", and a language's first.
        assert speech.effective("another chat", BETTER).voice == "chatterbox:CB-EN-M-003"
        assert speech.default_voice("sv", BETTER) == ("chatterbox:CB-SV-F-001", "chatterbox")
        ids = {v["id"] for v in speech.voices(BETTER)}
        assert {f"chatterbox:{name}" for name, _ in own.values()} <= ids
        assert len([i for i in ids if i.startswith("chatterbox:")]) == 5 + (77 if ours else 0)
        speech.choose("c-new", "chat", language="pl", base=BETTER)
        speech.choose("c-new", "chat", voice="chatterbox:CB-PL-F-001", base=BETTER)  # and any of them can be picked
        assert speech.effective("c-new", BETTER).voice == "chatterbox:CB-PL-F-001"
        speech.choose("c-new", "chat", voice=None, base=BETTER)
        assert json.loads((tmp_path / cb.STATE_FILE).read_text()) == json.loads(stored)
    # A recording taken away speaks with ours; back again, so is the chat's choice.
    (voices_dir / "CB-EN-M-003.wav").rename(tmp_path / "away.wav")
    assert speech.effective("c-en", BETTER).voice == "chatterbox:en-ben"
    (tmp_path / "away.wav").rename(voices_dir / "CB-EN-M-003.wav")
    assert speech.effective("c-en", BETTER).voice == "chatterbox:CB-EN-M-003"


def test_without_the_new_voices_kitten_speaks_and_the_picker_says_so(tmp_path, voices_dir, kitten_here):
    speech = _better(tmp_path, available=lambda engine: engine == "kitten")
    view = speech.view(THROWAWAY, BETTER)
    assert view["engine"] == "kitten" and view["voice"].startswith("kitten:en.") and view["voices"] == []
    assert view["waiting"]["engine"] == "chatterbox" and view["waiting"]["speaking"]["engine"] == "kitten"


def test_default_returns_a_chat_to_the_default_voice(speech):
    speech.choose(THROWAWAY, "chat", voice="bf_emma")
    speech.choose(THROWAWAY, "chat", voice=None)
    back = speech.effective(THROWAWAY, "whisper_pvad")
    assert (back.voice, back.own) == ("af_heart", False) and speech.stores["kokoro"].get(THROWAWAY) is None


def test_the_store_survives_a_restart(tmp_path, voices_dir):
    def fresh():
        return ChatSpeech({"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}, tmp_path,
                          available=lambda engine: True, hears=lambda ears: True)

    fresh().choose(THROWAWAY, "chat", language="it")
    fresh().choose(THROWAWAY, "all", voice=ADA)
    again = fresh()
    assert again.effective(THROWAWAY, "whisper_pvad").language == "it"
    assert again.view(THROWAWAY, "x")["default"]["engine"] == "chatterbox"
    assert json.loads((tmp_path / "chat_speech.json").read_text())["chats"] == {THROWAWAY: {"language": "it"}}


# ── what the speech path reads, per phrase ──────────────────────────────────


def test_the_speech_path_reads_the_voice_and_the_language_per_phrase(speech):
    voices = SpeechVoices(speech, "whisper_pvad")
    # A chat on the default voice asks for nothing, so the stack speaks exactly as before.
    assert voices.get(THROWAWAY) is None and voices.effective(THROWAWAY) == "af_heart"
    speech.choose(THROWAWAY, "chat", language="fr")
    assert voices.get(THROWAWAY) == "ff_siwis" and speech.language_for(THROWAWAY) == "fr"
    assert voices.resolve(ADA) == ADA and voices.resolve(None) == "af_heart"
    # Kokoro speaks the chat's language with a voice recorded in another one (its accent), and its own otherwise.
    assert cs.kokoro_lang_code("fr", "af_heart") == "f" and cs.kokoro_lang_code("fr", "ff_siwis") is None
    assert cs.kokoro_lang_code("en", "bf_emma") is None and cs.kokoro_lang_code("en", "ff_siwis") == "a"


def test_the_pipeline_passes_a_chats_other_language_to_its_ears_and_voice(speech):
    from test_pipeline import Harness

    class Session(FakeStackSession):
        def __init__(self):
            super().__init__(["bonjour"])
            self.heard_in, self.spoken_in = [], []

        async def transcribe(self, audio, sample_rate, language=None):
            self.heard_in.append(language)
            return await super().transcribe(audio, sample_rate)

        async def speak(self, text, *, generation, send_media, cancelled, voice_id=None, language=None):
            self.spoken_in.append(language)
            return await super().speak(text, generation=generation, send_media=send_media, cancelled=cancelled,
                                       voice_id=voice_id)

    async def scenario():
        async with Harness() as h:
            session = Session()
            h.pipeline._stack_session = session
            h.pipeline.speech_language = lambda: speech.language_for(THROWAWAY)
            await h.pipeline._transcribe_audio(b"")
            await h.pipeline._send_tts("Hello.", generation=h.pipeline._tts_generation)
            speech.choose(THROWAWAY, "chat", language="fr")
            await h.pipeline._transcribe_audio(b"")
            await h.pipeline._send_tts("Salut.", generation=h.pipeline._tts_generation)
            return session

    session = run(scenario())
    # English goes exactly as before (no language named); French is named to both.
    assert session.heard_in == [None, "fr"] and session.spoken_in == [None, "fr"]


def test_a_live_pipeline_swaps_its_box_and_keeps_its_capture(speech):
    from conftest import FakeStack
    from test_pipeline import Harness

    async def scenario():
        async with Harness() as h:
            new_session = FakeStackSession()
            old = h.pipeline._stack_session
            await h.pipeline.swap_stack(FakeStack("nemotron_pvad_candidate", session=new_session), new_session)
            swapped = h.pipeline._stack_session is new_session and old.closed
            with pytest.raises(ValueError):
                await h.pipeline.swap_stack(FakeStack("unserved_box"), FakeStackSession())
            return swapped, h.pipeline._stack_session is new_session

    assert run(scenario()) == (True, True)


# ── the routes ──────────────────────────────────────────────────────────────


@pytest.fixture
def client(tmp_path, voices_dir, monkeypatch):
    monkeypatch.setattr(cb, "availability", lambda: (True, None))
    monkeypatch.setattr(cs, "_ears_installed", lambda ears: True)
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False,
                            chat_voices=ChatVoices(tmp_path))
    with TestClient(guard, base_url=BASE) as c:
        yield c, app, tmp_path


def test_the_picker_reads_a_chats_language_voice_and_what_is_on_offer(client):
    c, _, _ = client
    body = c.get(f"/api/chats/{THROWAWAY}/speech?pipeline=chatterbox_parakeet_pvad").json()
    assert body["sessionId"] == THROWAWAY
    assert (body["language"], body["voice"], body["engine"], body["pipeline"]) == (
        "en", ADA, "chatterbox", "chatterbox_parakeet_pvad")
    assert body["own"] == {"language": None, "voice": None}
    assert body["default"] == {"language": "en", "voice": ADA, "engine": "chatterbox"}
    assert body["languages"][0]["code"] == "en" and {v["engine"] for v in body["voices"]} == {"chatterbox"}
    assert c.get("/api/chats/opencode_not_allowed/speech").status_code == 403


def test_the_picker_writes_this_chat_or_all_chats(client, monkeypatch):
    c, app, root = client
    # Kokoro's voices are picked here: say its box is on this machine, as a release archive (no engine/models) has none.
    monkeypatch.setattr(cs, "_engine_available", lambda engine: True)
    q = "?pipeline=nemotron_pvad_candidate"
    chose = c.post(f"/api/chats/{THROWAWAY}/speech{q}", json={"scope": "chat", "language": "fr"}, headers=ORIGIN)
    assert chose.status_code == 200 and chose.json()["ok"] is True
    assert (chose.json()["language"], chose.json()["voice"]) == ("fr", "ff_siwis")
    chose = c.post(f"/api/chats/{THROWAWAY}/speech{q}", json={"scope": "all", "voice": "am_michael"}, headers=ORIGIN).json()
    assert chose["default"]["voice"] == "am_michael" and chose["voice"] == "ff_siwis"  # the chat keeps its own
    for bad in ({"scope": "chat", "language": "xx"}, {"scope": "chat", "voice": "zz"}, {"scope": "nowhere"}, {}):
        refused = c.post(f"/api/chats/{THROWAWAY}/speech{q}", json=bad, headers=ORIGIN)
        assert refused.status_code == 400 and refused.json()["ok"] is False
    assert c.post(f"/api/chats/{THROWAWAY}/speech{q}", json={"scope": "chat", "voice": None}).status_code == 403  # Origin


def test_a_sample_can_be_heard_in_the_chats_language(client, monkeypatch):
    c, _, _ = client
    asked = []

    async def render(resources, text, voice_id, language=None):
        asked.append((text, voice_id, language))
        return b"OggS"

    monkeypatch.setattr(cb, "render_bytes", render)
    assert c.get("/api/voices/af_heart/preview?language=fr").status_code == 200
    assert c.get("/api/voices/af_heart/preview").status_code == 200
    assert asked[0][1:] == ("af_heart", "fr") and asked[0][0].startswith("Bonjour")
    assert asked[1] == (asked[1][0], "af_heart", None) and asked[1][0].startswith("Hello")


# ── the live socket follows a pick ──────────────────────────────────────────


def test_a_socket_opens_on_the_box_asked_for_whatever_the_chats_voice(tmp_path, voices_dir, monkeypatch, only_kokoro):
    import fire_engine.app as app_module
    import fire_engine.stacks as stacks_module
    from conftest import FakeStack

    monkeypatch.setattr(cb, "availability", lambda: (True, None))
    monkeypatch.setattr(cs, "_ears_installed", lambda ears: True)

    def fake(pipeline_id):
        stack = FakeStack("nemotron_pvad_candidate", session=FakeStackSession())
        stack.id = pipeline_id
        return stack

    served = {pid: fake(pid) for pid in ("nemotron_pvad_candidate", "chatterbox_nemotron_pvad",
                                          "parakeet_unified_pvad", "chatterbox_parakeet_pvad")}
    lookup = lambda sid: served.get((sid or "nemotron_pvad_candidate").lower())
    monkeypatch.setattr(app_module, "resolve_stack", lookup)
    monkeypatch.setattr(stacks_module, "resolve_stack", lookup)
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False,
                            chat_voices=ChatVoices(tmp_path))
    ws_headers = {"Origin": BASE, "Host": f"127.0.0.1:{PORT}"}
    with TestClient(guard, base_url=BASE) as c:
        assert c.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN).status_code == 200
        # The chat speaks Ada (Chatterbox) and Voice settings has Parakeet's Kokoro box: the box wins.
        c.post(f"/api/chats/{THROWAWAY}/speech?pipeline=chatterbox_parakeet_pvad",
               json={"scope": "chat", "voice": ADA}, headers=ORIGIN)
        url = f"/api/ws?instance={THROWAWAY}&conversation_id={THROWAWAY}&speech_pipeline=parakeet_unified_pvad"
        with c.websocket_connect(url, headers=ws_headers) as ws:
            assert ws.receive_json()["event"] == "state"
            pipeline = app.state.voice.pipeline
            assert pipeline.stack_id == "parakeet_unified_pvad" and app.state.voice.engine == "kokoro"
            assert pipeline.chat_voices.effective(THROWAWAY) == "af_heart"
            # A language pick keeps the box (and the socket) as they are.
            c.post(f"/api/chats/{THROWAWAY}/speech?pipeline=parakeet_unified_pvad",
                   json={"scope": "chat", "language": "fr"}, headers=ORIGIN)
            assert pipeline.stack_id == "parakeet_unified_pvad" and app.state.voice.pipeline is pipeline
            assert pipeline.speech_language() == "fr"
        url = f"/api/ws?instance={THROWAWAY}&conversation_id={THROWAWAY}&speech_pipeline=chatterbox_parakeet_pvad"
        with c.websocket_connect(url, headers=ws_headers) as ws:
            assert ws.receive_json()["event"] == "state"
            assert app.state.voice.pipeline.stack_id == "chatterbox_parakeet_pvad"
            assert app.state.voice.pipeline.chat_voices.effective(THROWAWAY) == ADA


# ── the chip follows the box, even before it can speak ──────────────────


def _waiting_speech(tmp_path, *, available, downloads=lambda: [], why=None):
    stores = {"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}
    return ChatSpeech(stores, tmp_path, available=available, hears=lambda ears: True,
                      why=why or (lambda engine: f"{engine} has no voice on this machine yet."), downloads=downloads)


@pytest.mark.usefixtures("every_language")
def test_a_box_that_cant_speak_lists_none_of_anyone_elses_voices_and_says_why(tmp_path, voices_dir):
    # A fresh install: the box picked in Voice settings has no voice here yet. Before the fix the chip fell back to
    # every engine's voices (202 on the installed app, for Fish) with nothing saying Kokoro was speaking.
    speech = _waiting_speech(tmp_path, available=lambda engine: engine == "kokoro",
                             why=lambda engine: "Chatterbox has no voice on this machine yet.")
    view = speech.view(THROWAWAY, "chatterbox_parakeet_pvad")
    assert view["voices"] == []  # none of Kokoro's (or anyone else's)
    assert {tuple(row["engines"]) for row in view["languages"]} == {("chatterbox",), ()} and len(view["languages"]) == 23
    assert all(row["voices"] == 0 for row in view["languages"])
    # The light voice speaks meanwhile, and the view names it.
    assert (view["engine"], view["voice"]) == ("kokoro", "af_heart")
    assert view["waiting"] == {"engine": "chatterbox", "label": "Chatterbox",
                               "reason": "Chatterbox has no voice on this machine yet.", "download": None,
                               "speaking": {"engine": "kokoro", "label": "Kokoro", "voice": "af_heart", "name": "Heart"}}
    # The same box, once it can speak: its own voices, and no line.
    ready = _waiting_speech(tmp_path, available=lambda engine: True).view(THROWAWAY, "chatterbox_parakeet_pvad")
    assert ready["waiting"] is None and {v["engine"] for v in ready["voices"]} == {"chatterbox"}


def test_a_box_still_downloading_lists_no_voices_and_carries_its_download(tmp_path, voices_dir):
    entry = {"id": "chatterbox", "state": "downloading", "bytesDone": 1_000_000_000, "bytesTotal": 3_100_000_000}
    speech = _waiting_speech(tmp_path, available=lambda engine: engine == "kokoro",
                             downloads=lambda: [{"id": "kokoro", "state": "ready", "bytesDone": 1, "bytesTotal": 1}, entry])
    view = speech.view(THROWAWAY, "chatterbox_parakeet_pvad")
    assert view["voices"] == [] and view["waiting"]["download"] == entry
    assert view["waiting"]["speaking"]["name"] == "Heart"


def test_with_no_voice_here_at_all_the_view_says_nothing_speaks(tmp_path, voices_dir):
    # Kokoro last in the queue (a clean install picking every box): neither the box nor the light voice is here yet.
    speech = _waiting_speech(tmp_path, available=lambda engine: False)
    view = speech.view(THROWAWAY, "chatterbox_parakeet_pvad")
    assert view["voices"] == [] and view["waiting"]["speaking"] is None
    # Kokoro's own box downloading: the chip lists no voice of anyone else's either.
    kokoro = speech.view(THROWAWAY, "parakeet_unified_pvad")
    assert kokoro["voices"] == [] and kokoro["waiting"]["engine"] == "kokoro" and kokoro["waiting"]["speaking"] is None


@pytest.mark.parametrize("box, speaks", [
    ("kitten_unified_pvad", "kitten"),  # Light still downloading
    ("chatterbox_unified_pvad", "chatterbox"),  # Better, with Light not here either
    ("unified_pvad", "kitten"),  # a box this edition doesn't have, kept from before
])
def test_alpha_with_no_voice_here_stays_on_a_voice_it_has(tmp_path, voices_dir, kitten_here, monkeypatch, box, speaks):
    # The listener ready and no voice yet: alpha has no Kokoro, so a chat never goes to it and the talk wheel never says
    # "kokoro is not in Fire's alpha edition".
    from fire_engine import editions
    from fire_engine.stacks import resolve_stack, voice_engine_of

    monkeypatch.setattr(editions, "current", lambda: "alpha")
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    _guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False, chat_voices=ChatVoices(tmp_path))
    speech = app.state.chat_speech
    monkeypatch.setattr(speech, "_available", lambda engine: False)
    now = speech.effective(THROWAWAY, box)
    assert (now.engine, voice_engine_of(now.pipeline)) == (speaks, speaks)
    assert speech.view(THROWAWAY, box)["engine"] == speaks
    ready, reason = resolve_stack(now.pipeline).availability()
    assert not ready and "edition" not in reason


def test_the_picker_route_on_a_box_with_no_voices_names_the_reason_and_the_speaking_voice(tmp_path, voices_dir,
                                                                                         kitten_here, monkeypatch):
    # GET /api/chats/<id>/speech?pipeline=fish_unified_pvad must not answer engine kokoro with the voices of four
    # engines: no voices, Fish's own line, and Kokoro's Heart named as the voice speaking.
    from fire_engine import voice_engines as ve

    monkeypatch.setattr(cb, "availability", lambda: (True, None))
    monkeypatch.setattr(cs, "_ears_installed", lambda ears: True)
    here = {"kokoro", "chatterbox"}
    monkeypatch.setattr(cs, "_engine_available", lambda engine: engine in here)
    monkeypatch.setattr(cs, "_engine_reason", lambda engine: ve.ENGINES[engine].no_voice_line())
    monkeypatch.setattr(cs, "_box_downloads", lambda: [])

    def view() -> dict:
        lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
        guard, _app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False,
                                 chat_voices=ChatVoices(tmp_path))
        with TestClient(guard, base_url=BASE) as c:
            return c.get(f"/api/chats/{THROWAWAY}/speech?pipeline=fish_unified_pvad").json()

    body = view()
    here.add("kitten")  # the light voice the first launch brings: it speaks meanwhile
    light = view()
    assert light["voices"] == [] and light["engine"] == "kitten" and light["waiting"]["engine"] == "fish"
    assert light["waiting"]["speaking"]["engine"] == "kitten" and light["waiting"]["speaking"]["label"] == "KittenTTS 2 mini"
    assert body["voices"] == [] and body["engine"] == "kokoro"
    assert {tuple(row["engines"]) for row in body["languages"]} == {("fish",)}
    assert body["waiting"]["engine"] == "fish" and body["waiting"]["label"] == "Fish Audio Drama 3"
    assert body["waiting"]["reason"] == ve.ENGINES["fish"].no_voice_line()
    assert body["waiting"]["speaking"] == {"engine": "kokoro", "label": "Kokoro", "voice": "af_heart", "name": "Heart"}


def test_the_reason_is_the_engines_own_line(tmp_path, monkeypatch):
    # An installed Fish with no voice folder says its own no_voice_line; a box not downloaded says its download line.
    from fire_engine import voice_engines as ve
    from fire_engine.boxes import receipts

    monkeypatch.setenv("FIRE_FISH_VOICES", str(tmp_path / "no-fish-voices"))
    monkeypatch.setattr(receipts, "boxes_ready", lambda ids, layout=None: (True, None))
    assert cs._engine_reason("fish") == ve.ENGINES["fish"].no_voice_line()
    monkeypatch.setattr(receipts, "boxes_ready", lambda ids, layout=None: (False, "VoxCPM2 isn't on this computer yet: Download · 2.3 GB."))
    assert cs._engine_reason("voxcpm2") == "VoxCPM2 isn't on this computer yet: Download · 2.3 GB."


def test_a_chat_whose_engine_is_gone_keeps_its_language(tmp_path, voices_dir):
    """A removed engine's chat falls to a voice of an installed engine in the SAME language, never to another language."""
    stores = {"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}
    here = ChatSpeech(stores, tmp_path, available=lambda engine: True, hears=lambda ears: True)
    here.choose("chat-1", "chat", language="en")
    here._set_chat("chat-1", engine="chatterbox", language="en")
    gone = ChatSpeech(stores, tmp_path, available=lambda engine: engine == "kokoro", hears=lambda ears: True)
    now = gone.effective("chat-1", None)
    assert now.language == "en" and now.engine == "kokoro"


def test_with_no_choice_the_chats_speak_the_systems_language(tmp_path, monkeypatch):
    """The user's choice ("All chats"), else the system's first language Fire knows, else English."""
    from fire_engine import first_run

    stores = {"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}
    for tags, expected in (("pt-PT,en-US", "pt"), ("xx-XX", "en"), ("en-US", "en")):
        monkeypatch.setenv("FIRE_SYSTEM_LANGUAGES", tags)
        first_run.system_language_tags.cache_clear()
        speech = ChatSpeech(stores, tmp_path, available=lambda engine: True, hears=lambda ears: True)
        assert speech.default_language() == expected and speech.language_for("a-chat") == expected, tags
    speech.choose("", "all", language="it")
    assert speech.default_language() == "it" and speech.language_for("a-chat") == "it"
    first_run.system_language_tags.cache_clear()


# ── a language with no voice: the replies are text ──────────────────────────


class NoVoice(ChatVoices):
    """SpeechVoices.get returns an empty string for a language without a voice, None for the default."""

    def get(self, session_id):
        return ""


def test_a_reply_in_a_language_with_no_voice_is_text_only_and_the_turn_ends(tmp_path):
    from test_pipeline import Harness
    from test_speech_identity import _media, _page, _speak_turn

    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.chat_voices = NoVoice(tmp_path)
            await _speak_turn(h, [("a1", ["The rock is mostly granite. ", "It formed very slowly."])])
            return h.session.spoken, _media(h.frames), h.events("turn_settled")

    spoken, media, settled = run(scenario())
    assert spoken == [] and media == [] and settled
