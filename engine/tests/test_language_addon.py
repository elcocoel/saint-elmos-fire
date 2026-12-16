"""Alpha's language add-on (``language_addon.py``): when it is ticked, what stays chosen, who keeps it on an update, and
that setup's page and the ``setup`` command give one answer for its size."""

from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import editions, first_run, language_addon, outside_setup, voice_boxes

ADD_ON = ["da", "hi", "tr", "sw"]


@pytest.fixture
def alpha(monkeypatch, tmp_path):
    """A new machine: no voice, no record, the engine's own folders empty."""
    from fire_engine.boxes import routes

    monkeypatch.setattr(editions, "current", lambda: "alpha")
    monkeypatch.setattr(language_addon, "_path", lambda: tmp_path / "state/language_addon.json")
    monkeypatch.setattr(first_run, "_memory_path", lambda: tmp_path / "state/first_run.json")
    for name, value in (("FIRE_MODELS", tmp_path / "models"), ("HF_HOME", tmp_path / "hf"), ("FIRE_RUNTIME", tmp_path / "rt")):
        monkeypatch.setenv(name, str(value))
    for name in ("FIRE_ASR_LATEST_PYTHON", "FIRE_KITTEN_PYTHON", "HF_HUB_CACHE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(routes, "_downloads", None)
    yield monkeypatch


def machine(monkeypatch, *languages):
    monkeypatch.setattr(first_run, "system_language_tags", lambda: tuple(languages))
    monkeypatch.setattr(first_run, "sense_mac", lambda: {"chip": "Apple M4", "memoryGb": 16, "languages": list(languages)})


@pytest.mark.parametrize("languages, ticked", [
    (["en-US"], False), (["en-US", "pt-PT", "da-DK"], True), (["hi-IN"], True), (["sv-SE", "en"], False),
    (["en", "tr_TR"], True), (["sw"], True), ([], False)])
def test_it_is_ticked_by_any_of_the_machines_languages(alpha, languages, ticked):
    assert language_addon.ticked(languages) is ticked
    assert not language_addon.is_on(), "ticked is not on: nothing is offered before the press"


def test_the_persons_own_choice_stays(alpha):
    language_addon.keep(False)
    assert language_addon.ticked(["da-DK"]) is False
    language_addon._kept.clear()  # a restart
    assert language_addon.ticked(["da-DK"]) is False
    language_addon.keep(True)
    assert language_addon.ticked(["en"]) is True and not language_addon.is_on()
    language_addon.keep(True, on=True)
    language_addon.keep(True)
    assert language_addon.is_on()
    language_addon.keep(False)
    assert not language_addon.is_on()


@pytest.mark.parametrize("languages, listener, set_up, on", [
    (["da-DK"], False, True, True),
    (["en", "da-DK"], True, True, True),
    (["en", "da-DK"], False, True, False),
    (["da-DK"], False, False, False),  # a new machine: ticked, and nothing before the press
    (["sv-SE"], True, True, False)])
def test_a_fire_set_up_in_one_of_its_languages_goes_on_offering_them(alpha, languages, listener, set_up, on):
    machine(alpha, *languages)
    alpha.setattr(language_addon, "installed", lambda: listener)
    if set_up:
        first_run.remember(["EN"], [])
    language_addon.settle()
    assert language_addon.is_on() is on
    if not on:
        assert language_addon.record() is None


def test_a_language_a_chat_is_in_stays_whatever_the_add_on_says(alpha, tmp_path):
    (tmp_path / "state").mkdir()
    chats = tmp_path / "state/chat_speech.json"
    chats.write_text(json.dumps({"default": {}, "chats": {"c1": {"language": "da", "engine": "kitten"}}}))
    before = chats.read_bytes()
    machine(alpha, "en-US")
    language_addon.settle()
    assert editions.languages_left_out() == {"hi", "tr", "sw"} and not language_addon.is_on()
    assert not language_addon.ticked(["en-US"]), "nothing the person didn't ask for downloads"
    language_addon.keep(False)
    assert "da" not in editions.languages_left_out() and chats.read_bytes() == before


BETTER = "chatterbox_unified_pvad"


def a_fire(tmp_path):
    """Its voices and languages as a chat's picker asks for them: Better's box, the second listener there."""
    from fire_engine.chat_speech import ChatSpeech
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.chatterbox import ChatterboxVoices

    state = tmp_path / "state"
    return ChatSpeech({"kokoro": ChatVoices(state), "chatterbox": ChatterboxVoices(state)}, state,
                      available=lambda engine: engine == "chatterbox", hears=lambda ears: True)


def recordings(monkeypatch, tmp_path, *own):
    """The voices folder: every voice of ours, and the person's own recordings with the list beside them."""
    from fire_engine import chatterbox

    folder = tmp_path / "models/chatterbox-voices"
    folder.mkdir(parents=True)
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(folder))
    for name in (*chatterbox.our_voices(), *(name for name, _ in own)):
        (folder / f"{name}.wav").write_bytes(b"RIFF")
    if own:
        (folder / "roster.json").write_text(json.dumps({"voices": {name: {"label": name, "language": lang} for name, lang in own}}))
    return folder


def files(folder):
    return {str(path.relative_to(folder)): path.read_bytes() for path in sorted(folder.rglob("*")) if path.is_file()}


def test_an_update_keeps_an_own_danish_recording_and_a_danish_chat(alpha, tmp_path):
    (tmp_path / "state").mkdir()
    recordings(alpha, tmp_path, ("grandma", "da"))
    (tmp_path / "state/chat_speech.json").write_text(json.dumps({"default": {}, "chats": {"c1": {"language": "da", "engine": "chatterbox"}}}))
    (tmp_path / "state/chat_voices_chatterbox.json").write_text(json.dumps({"c1": "chatterbox:grandma"}))
    machine(alpha, "en-US")
    before = files(tmp_path)
    language_addon.settle()  # the update starts; the person never adds the languages
    speech = a_fire(tmp_path)
    now = speech.effective("c1", BETTER)
    assert (now.language, now.voice, now.own) == ("da", "chatterbox:grandma", True)
    assert "da" in [row["code"] for row in speech.languages(BETTER)] and "chatterbox:grandma" in [v["id"] for v in speech.voices(BETTER)]
    assert files(tmp_path) == before and not language_addon.is_on() and not language_addon.ticked(["en-US"])
    # Nor when they leave the box on setup's page alone, or untick it.
    language_addon.keep(False)
    assert a_fire(tmp_path).effective("c1", BETTER).voice == "chatterbox:grandma"


@pytest.mark.parametrize("chat", [True, False])
def test_either_alone_keeps_the_language(alpha, tmp_path, chat):
    (tmp_path / "state").mkdir()
    recordings(alpha, tmp_path, *(() if chat else (("grandma", "da"),)))
    if chat:
        (tmp_path / "state/chat_speech.json").write_text(json.dumps({"default": {}, "chats": {"c1": {"language": "da"}}}))
    machine(alpha, "en-US")
    speech = a_fire(tmp_path)
    assert "da" in [row["code"] for row in speech.languages(BETTER)]
    assert ("chatterbox:grandma" in [v["id"] for v in speech.voices(BETTER)]) is not chat
    assert speech.language_for("c1") == ("da" if chat else "en")


def test_a_chat_keeps_a_voice_of_ours_in_an_add_on_language(alpha, tmp_path):
    """Picked before the update for a chat in English: the list no longer has it, the chat does."""
    (tmp_path / "state").mkdir()
    recordings(alpha, tmp_path)
    from fire_engine import chatterbox

    turkish = next(f"chatterbox:{name}" for name in chatterbox.our_voices() if name.startswith("tr-"))
    (tmp_path / "state/chat_speech.json").write_text(json.dumps({"default": {}, "chats": {"c1": {"language": "en", "engine": "chatterbox"}}}))
    (tmp_path / "state/chat_voices_chatterbox.json").write_text(json.dumps({"c1": turkish}))
    machine(alpha, "en-US")
    speech = a_fire(tmp_path)
    assert speech.effective("c1", BETTER).voice == turkish and turkish not in [v["id"] for v in speech.voices(BETTER)]


def test_a_new_fire_is_offered_neither_until_the_add_on_is_on(alpha, tmp_path):
    (tmp_path / "state").mkdir()
    recordings(alpha, tmp_path)
    machine(alpha, "en-US")
    speech = a_fire(tmp_path)
    assert not {row["code"] for row in speech.languages(BETTER)} & set(ADD_ON)
    assert not {v["lang"] for v in speech.voices(BETTER)} & set(ADD_ON)
    language_addon.keep(True, on=True)
    assert {row["code"] for row in speech.languages(BETTER)} >= set(ADD_ON)
    assert {v["lang"] for v in speech.voices(BETTER)} >= {"hi", "tr"}, "ours in them"


def page(app=None):
    app = app or FastAPI()

    async def none():
        return []
    started = []

    async def start(boxes):
        started.append((list(boxes), language_addon.is_on()))
        return []
    app.state.start_voice_boxes = start
    first_run.mount(app, none)
    return TestClient(app), started


def test_the_page_and_the_command_show_one_size(alpha):
    """Light and Better, with the add-on and without: the page's number is the command's, to the byte."""
    machine(alpha, "en-US")
    client, _ = page()
    here = {row["id"]: row for row in outside_setup.voices_here()}
    for voice in ("light", "better"):
        totals = {}
        for add_on in (False, True):
            answer = client.get("/api/first-run/chooser", params={"voice": voice, "addOn": add_on}).json()
            totals[add_on] = answer["installation"]["totalBytes"]
            codes = {row["code"] for row in answer["languages"]}
            assert (set(ADD_ON) <= codes) is add_on and answer["languageAddOn"]["on"] is add_on
            assert ("whisper" in answer["picked"]) is add_on
            assert answer["choice"]["missing"] == []
        assert totals[False] == here[voice]["bytes"] and totals[True] - totals[False] == here[voice]["addOnBytes"] > 5e8


def test_a_swedish_machine_has_the_listener_once_and_claims_nothing_more(alpha):
    machine(alpha, "sv-SE")
    client, _ = page()
    answers = [client.get("/api/first-run/chooser", params={"voice": "light", "addOn": on}).json() for on in (False, True)]
    assert [("whisper" in answer["picked"]) for answer in answers] == [True, True]
    assert answers[0]["installation"]["totalBytes"] == answers[1]["installation"]["totalBytes"]
    assert answers[0]["choice"]["peakGb"] == answers[1]["choice"]["peakGb"]
    assert not {"DA", "HI", "TR", "SW"} & set(answers[0]["need"]) and {"DA", "HI", "TR", "SW"} <= set(answers[1]["need"])
    assert answers[0]["languageAddOn"]["ticked"] is False


def test_the_press_turns_it_on_before_its_downloads_and_later_only_keeps_the_tick(alpha):
    machine(alpha, "en-US", "da-DK")
    client, started = page()
    own = {"x-fire-action": "1"}
    base = client.get("/api/first-run/chooser", params={"mode": "standard"}).json()
    assert base["languageAddOn"]["ticked"] is True and editions.languages_left_out()
    assert client.post("/api/first-run/language", json={"need": ["EN", "DA"], "languageAddOn": True}).json()["ok"]
    assert not language_addon.is_on() and first_run.remembered()["need"] == ["EN", "DA"]
    assert client.post("/api/first-run/start", json={"boxes": ["whisper"], "languageAddOn": True}, headers=own).status_code == 200
    assert started == [(["whisper"], True)] and language_addon.is_on()


def test_voice_settings_adds_and_takes_it_off(alpha):
    machine(alpha, "en-US")
    client, _ = page()
    assert voice_boxes.rows(None)["languageAddOn"]["on"] is False
    assert client.post("/api/language-add-on", json={"on": True}).json()["languageAddOn"]["on"] is True
    assert client.get("/api/language-add-on").json()["languageAddOn"]["languages"] == ["Danish", "Hindi", "Turkish", "Swahili"]
    assert client.post("/api/language-add-on", json={"on": "yes"}).status_code == 400
    client.post("/api/language-add-on", json={"on": False})
    assert editions.languages_left_out() == frozenset(ADD_ON)


def test_dev_has_no_add_on(alpha):
    alpha.setattr(editions, "current", lambda: "dev")
    assert language_addon.view() is None and not editions.languages_left_out() and not language_addon.ticked(["da"])
