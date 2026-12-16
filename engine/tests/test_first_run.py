"""The first run's engine half (fire_engine/first_run.py): the Mac sensed (chip, memory, its
own languages), the languages it can run, and the voice set for each, from the engine's own box facts: one source of
truth that the page only reads. The ears per language are data (chat_speech.HEARS), so the recogniser matrix changes
them in one place."""

from __future__ import annotations

import json
import subprocess
import sys

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from conftest import DEV_EDITION
from fire_engine import chat_speech, desktop_platform
from fire_engine import first_run as fr
from fire_engine import voice_boxes as vb


@pytest.fixture
def installed(monkeypatch):
    """Which boxes are installed, per test (none by default: a fresh Mac)."""
    present = {"unified": False, "whisper": False, "nemotron": False, "parakeet": False, "kokoro": False,
               "chatterbox": False, "voxcpm2": False, "kitten": False, "fish": False}
    boxes = tuple(vb.Box(**{**box.__dict__, "installed": (lambda key=box.id: present[key])}) for box in vb.BOX_LIST)
    monkeypatch.setattr(vb, "BOX_LIST", boxes)
    monkeypatch.setattr(vb, "BY_ID", {box.id: box for box in boxes})
    return present


def mac(memory: float, *languages: str, chip: str = "Apple M4") -> dict:
    return {"chip": chip, "memoryGb": memory, "languages": list(languages or ("en-US",))}


def by_group(plan: dict) -> dict:
    return {row["group"]: row for row in plan["languages"]}


def gb(*box_ids: str) -> str:
    """A set's size as the first run shows it, from its boxes' own sizes (each box's catalog and recipe)."""
    return vb._gb(sum(vb.BY_ID[box_id].size_gb for box_id in box_ids))


# ── the set for a language on a Mac ─────────────────────────────────────────


def test_a_big_mac_hears_english_with_unified_and_speaks_with_chatterbox(installed):
    plan = fr.plan(mac(128, "en-US", "pt-PT"), pipeline=None)
    english = by_group(plan)["EN"]["set"]
    assert (english["ears"], english["voice"]) == ("unified", "chatterbox")
    assert english["name"] == "Nemotron Unified + Chatterbox" and english["size"] == gb("unified", "chatterbox")
    assert english["pipeline"] == "chatterbox_unified_pvad" == chat_speech.BOXES[("unified", "chatterbox")]
    assert [b["id"] for b in english["boxes"]] == ["unified", "chatterbox"]
    assert english["download"] == gb("unified", "chatterbox") and english["installed"] is False and english["current"] is False


def test_swedish_is_heard_by_whisper_and_portuguese_and_spanish_by_unified(installed):
    rows = by_group(fr.plan(mac(16, "sv-SE"), pipeline=None))  # 16 GB: Chatterbox (6 GB) still fits in half
    assert (rows["SV"]["set"]["ears"], rows["SV"]["set"]["voice"], rows["SV"]["set"]["size"]) == ("whisper", "chatterbox", gb("whisper", "chatterbox"))
    assert rows["SV"]["set"]["name"] == "Whisper + Chatterbox" and rows["SV"]["set"]["pipeline"] == "chatterbox_whisper_pvad"
    for group in ("BR", "ES"):
        assert (rows[group]["set"]["ears"], rows[group]["set"]["voice"]) == ("unified", "chatterbox"), group
        assert rows[group]["set"]["size"] == gb("unified", "chatterbox")
    assert rows["SV"]["english"] == "Swedish" and rows["SV"]["name"] == "Svenska" and rows["BR"]["code"] == "pt"


@pytest.mark.usefixtures("every_language")
def test_a_small_mac_gets_the_light_voices_languages(installed):
    """Chatterbox doesn't fit 8 GB: the light voice, Kitten (the default, over Kokoro), speaks for it, in its
    own languages, Swedish and Danish included (Whisper hears them)."""
    plan = fr.plan(mac(8, "en-US"), pipeline=None)
    assert [row["group"] for row in plan["languages"]] == ["EN", "BR", "ES", "SV", "DA", "FR", "DE", "IT", "NL", "FI"]
    english = by_group(plan)["EN"]["set"]
    assert (english["ears"], english["voice"], english["size"]) == ("unified", "kitten", gb("unified", "kitten"))
    assert english["pipeline"] == "kitten_unified_pvad"
    assert by_group(plan)["ES"]["set"]["name"] == "Nemotron Unified + KittenTTS 2 mini"
    assert by_group(plan)["SV"]["set"]["name"] == "Whisper + KittenTTS 2 mini"


#: The welcome's languages with no voice: Portugal's Portuguese, and, where dev's VoxCPM2 and Fish aren't, Polish and
#: Norwegian.
NO_VOICE = {"PT"} if DEV_EDITION else {"PT", "PL", "NO"}


@pytest.mark.usefixtures("every_language")
def test_the_languages_offered_follow_the_welcome_list_in_its_order(installed):
    plan = fr.plan(mac(128), pipeline=None)
    assert [row["group"] for row in plan["languages"]] == [g for g, _, _ in fr.WELCOME if g not in NO_VOICE]
    assert len(plan["languages"]) == 13 - len(NO_VOICE)


def test_the_ears_per_language_are_data(installed, monkeypatch):
    """The recogniser matrix lands as data, within what the engine says each box hears: ears that stop hearing Swedish
    give way to the next the data names for it."""
    assert by_group(fr.plan(mac(128, "sv-SE"), pipeline=None))["SV"]["set"]["ears"] == "whisper"
    monkeypatch.setitem(chat_speech.HEARS, "whisper", frozenset({"da", "no", "ms"}))
    assert by_group(fr.plan(mac(128, "sv-SE"), pipeline=None))["SV"]["set"]["ears"] == "unified"


# ── what's already here ─────────────────────────────────────────────────────


def test_an_installed_current_box_is_kept_as_it_is(installed):
    """An install with everything here: its box is shown as it is, installed, and nothing is downloaded or changed."""
    for key in installed:
        installed[key] = True
    rows = by_group(fr.plan(mac(128), pipeline="chatterbox_unified_pvad"))
    english = rows["EN"]["set"]
    assert (english["ears"], english["voice"], english["current"]) == ("unified", "chatterbox", True)
    assert english["installed"] is True and english["downloadGb"] == 0 and english["download"] is None
    # A language the box can't hear gets its own set, installed here too.
    plan = fr.plan(mac(128), pipeline="chatterbox_parakeet_pvad")
    assert by_group(plan)["SV"]["set"]["ears"] == "whisper" and by_group(plan)["SV"]["set"]["current"] is False
    assert by_group(plan)["EN"]["set"]["current"] is True


def test_a_current_box_not_installed_is_not_kept(installed):
    rows = by_group(fr.plan(mac(128), pipeline="unified_pvad"))  # the engine's default, nothing installed
    assert (rows["EN"]["set"]["ears"], rows["EN"]["set"]["voice"]) == ("unified", "chatterbox")
    assert by_group(fr.plan(mac(128), pipeline="nemotron_pvad_candidate"))["EN"]["set"]["ears"] == "unified"


def test_only_what_is_missing_is_downloaded(installed):
    installed["whisper"] = True
    swedish = by_group(fr.plan(mac(128, "sv-SE"), pipeline=None))["SV"]["set"]
    assert [(b["id"], b["installed"]) for b in swedish["boxes"]] == [("whisper", True), ("chatterbox", False)]
    assert swedish["download"] == gb("chatterbox") and swedish["installed"] is False


# ── the language picked for the user ────────────────────────────────────────


@pytest.mark.parametrize(("languages", "memory", "group"), [
    (("en-US", "pt-PT"), 128, "EN"),
    (("sv-SE", "en-US"), 16, "SV"),
    (("pt-BR",), 128, "BR"),
    (("pt-PT",), 128, "EN"),  # no voice of ours is Portugal's: the first it can run
    (("ja-JP", "fr-FR"), 128, "FR"),  # Japanese isn't in the welcome: the next of the Mac's own
    (("sv-SE", "en-US"), 8, "SV"),  # Chatterbox doesn't fit 8 GB; Kitten speaks Swedish
    (("ja-JP",), 128, "EN"),  # none of the Mac's own: the first it can run
])
def test_the_language_is_the_macs_own_first_that_it_can_run(installed, languages, memory, group):
    assert fr.plan(mac(memory, *languages), pipeline=None)["language"] == group


def test_a_language_the_user_already_chose_wins_over_the_macs(installed):
    assert fr.plan(mac(128, "en-US"), pipeline=None, chosen_language="sv")["language"] == "SV"
    assert fr.plan(mac(128, "en-US", "pt-BR"), pipeline=None, chosen_language="pt")["language"] == "BR"
    assert fr.plan(mac(8, "en-US"), pipeline=None, chosen_language="sv")["language"] == "SV"  # Kitten speaks it here
    assert fr.plan(mac(8, "en-US"), pipeline=None, chosen_language="pl")["language"] == "EN"  # no voice for it fits


# ── when it shows ───────────────────────────────────────────────────────────


def test_a_fresh_install_has_nothing_connected_and_no_box(installed):
    assert fr.is_fresh([]) is True
    assert fr.is_fresh([{"id": "codex", "state": "available"}, {"id": "orca", "state": "not connected"}]) is True
    assert fr.is_fresh([{"id": "codex", "state": "connected"}]) is False
    installed["chatterbox"] = True
    assert fr.is_fresh([]) is False


def test_orca_running_leaves_a_fresh_install_fresh(installed):
    """The built-in Orca row reads connected wherever Orca is on the machine (orca_home.ROW): it never makes an install
    set up (setup didn't open by itself with Orca running)."""
    from fire_engine.orca_home import ROW

    assert ROW["builtIn"] is True and ROW["state"] == "connected"
    assert fr.is_fresh([dict(ROW)]) is True
    assert fr.is_fresh([dict(ROW), {"id": "claude", "state": "connected"}]) is False


def test_the_first_launchs_own_boxes_leave_it_fresh_until_setup_was_seen(installed, monkeypatch, tmp_path):
    """The first launch downloads the core box, the ears and the light voice before setup opens (tiers.py): those don't
    count. Another box does, and so does setup's saved choice (it then opens only on asking)."""
    from fire_engine.boxes import tiers
    from fire_engine.boxes.layout import Layout
    from voice import capabilities

    monkeypatch.setattr(capabilities, "DEFAULT_STATE_ROOT", tmp_path / "state")
    monkeypatch.setenv("FIRE_MODELS", str(tmp_path / "models"))
    tiers.write(Layout.for_engine(), {"state": "downloading", "boxes": ["core", "unified", "kitten"], "dropped": []})
    installed["unified"] = installed["kitten"] = True
    assert fr.is_fresh([]) is True
    installed["chatterbox"] = True
    assert fr.is_fresh([]) is False
    installed["chatterbox"] = False
    fr.remember(["EN"], [], "medium")  # setup shows its plan: saved
    assert fr.is_fresh([], saved_before=False) is True  # the session it opened in stays fresh (a reload reopens it)
    assert fr.is_fresh([], saved_before=True) is False and fr.is_fresh([]) is False  # the next launch: set up


def test_the_route_keeps_a_first_run_fresh_for_its_session(installed, monkeypatch, tmp_path):
    from fire_engine.homes.routes import OrcaOnly
    from fire_engine.orca_home import OrcaHome
    from voice import capabilities

    monkeypatch.setattr(capabilities, "DEFAULT_STATE_ROOT", tmp_path / "state")
    monkeypatch.setattr(fr, "sense_mac", lambda: mac(16))
    absent = OrcaHome(tmp_path / "orca", runtime_json=tmp_path / "none.json", apps=())
    app = FastAPI()
    OrcaOnly(absent).mount(app)
    client = TestClient(app)
    assert client.get("/api/first-run").json()["fresh"] is True
    fr.remember(["EN"], [], "medium")
    assert client.get("/api/first-run").json()["fresh"] is True  # this engine's session: still fresh
    app = FastAPI()
    OrcaOnly(absent).mount(app)  # the next launch
    assert TestClient(app).get("/api/first-run").json()["fresh"] is False


# ── the Mac sensed ──────────────────────────────────────────────────────────


def test_the_macs_languages_come_from_its_settings():
    assert fr.parse_languages('(\n    "en-US",\n    "pt-PT"\n)\n') == ["en-US", "pt-PT"]
    assert fr.parse_languages("(\n    en,\n    \"zh-Hans-CN\"\n)") == ["en", "zh-Hans-CN"]
    assert fr.parse_languages("") == []


def test_sensing_reads_the_chip_memory_and_languages(monkeypatch):
    monkeypatch.delenv("FIRE_SYSTEM_LANGUAGES", raising=False)  # the tests' own stand-in
    def fake_run(command, **_kwargs):
        out = {"sysctl": "Apple M5 Max\n", "defaults": '(\n    "en-US",\n    "pt-PT"\n)\n'}[command[0]]
        return subprocess.CompletedProcess(command, 0, stdout=out, stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(desktop_platform, "memory_gb", lambda: 127.9)  # the layer reads the Mac's memory
    assert fr.sense_mac() == {"chip": "Apple M5 Max", "memoryGb": 128, "languages": ["en-US", "pt-PT"]}


def test_sensing_says_what_it_could_not_read(monkeypatch):
    monkeypatch.delenv("FIRE_SYSTEM_LANGUAGES", raising=False)  # the tests' own stand-in
    def broken(command, **_kwargs):
        raise OSError("no such program")

    monkeypatch.setattr(subprocess, "run", broken)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(desktop_platform, "memory_gb", lambda: 0.0)
    monkeypatch.setenv("LANG", "sv_SE.UTF-8")
    assert fr.sense_mac() == {"chip": "Apple silicon", "memoryGb": 0, "languages": ["sv-SE"]}


# ── the route ───────────────────────────────────────────────────────────────


def _client(monkeypatch, homes: list[dict], *, speech=None) -> TestClient:
    monkeypatch.setattr(fr, "sense_mac", lambda: mac(16, "sv-SE", "en-US", chip="Apple M4"))
    app = FastAPI()
    if speech is not None:
        app.state.chat_speech = speech

    async def listing():
        return homes

    fr.mount(app, listing)
    return TestClient(app)


def test_the_route_answers_the_mac_the_sets_and_whether_it_is_fresh(installed, monkeypatch):
    plan = _client(monkeypatch, [{"id": "codex", "state": "available"}]).get("/api/first-run").json()
    assert plan["fresh"] is True
    assert plan["mac"] == {"chip": "Apple M4", "memoryGb": 16, "languages": ["sv-SE", "en-US"]}
    assert plan["language"] == "SV" and plan["speechLanguage"] == "en"
    assert by_group(plan)["SV"]["set"]["pipeline"] == "chatterbox_whisper_pvad"


def test_the_route_tries_another_macs_memory_for_the_preview(installed, monkeypatch):
    plan = _client(monkeypatch, []).get("/api/first-run", params={"memoryGb": 8}).json()
    assert plan["mac"]["memoryGb"] == 8 and "PL" not in by_group(plan) and plan["language"] == "SV"
    assert by_group(plan)["SV"]["set"]["voice"] == "kitten"  # 8 GB: Chatterbox doesn't fit, Kitten speaks Swedish


def test_the_route_keeps_the_users_box_and_language(installed, monkeypatch):
    for key in installed:
        installed[key] = True

    class Speech:
        _state = {"default": {"language": "pt"}}

        def default_language(self):
            return "pt"

    client = _client(monkeypatch, [{"id": "orca", "state": "connected"}], speech=Speech())
    plan = client.get("/api/first-run", params={"pipeline": "chatterbox_unified_pvad"}).json()
    assert plan["fresh"] is False and plan["language"] == "BR" and plan["speechLanguage"] == "pt"
    assert plan["pipeline"] == "chatterbox_unified_pvad" and by_group(plan)["BR"]["set"]["current"] is True


def test_every_door_serves_it_beside_the_homes(installed, monkeypatch, tmp_path):
    """Mounted with /api/homes (fire_engine/homes/routes.py), homes on or off; fresh reads the same listing."""
    from fire_engine.homes.routes import OrcaOnly, Runtime
    from fire_engine.orca_home import OrcaHome

    monkeypatch.setattr(fr, "sense_mac", lambda: mac(128))
    app = FastAPI()
    OrcaOnly(None).mount(app)  # an engine handed an Orca: its built-in row reads connected, and it is still fresh
    assert TestClient(app).get("/api/first-run").json()["fresh"] is True
    absent = OrcaHome(tmp_path / "state", runtime_json=tmp_path / "none.json", apps=())
    app = FastAPI()
    OrcaOnly(absent).mount(app)
    assert TestClient(app).get("/api/first-run").json()["fresh"] is True
    monkeypatch.setenv("FIRE_LIBRARY", "off")
    runtime = Runtime(tmp_path / "me", tmp_path / "state", address="http://127.0.0.1:8900", orca_home=absent)
    app = FastAPI()
    runtime.module().mount(app)
    plan = TestClient(app).get("/api/first-run").json()
    assert plan["fresh"] is True and plan["language"] == "EN"


#: The languages setup had when every chat started speaking German: all 24, a drag across the grid first.
ALL_NEED = ["DE", "IT", "NL", "FI", "PL", "NO", "EL", "HE", "JA", "KO", "MS", "TR", "DA", "SW", "RU", "HI", "SV", "PT", "EN",
            "BR", "ES", "FR", "AR", "ZH"]


def _speech(tmp_path):
    from fire_engine.chat_speech import ChatSpeech
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.chatterbox import ChatterboxVoices

    return ChatSpeech({"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}, tmp_path,
                      available=lambda engine: False, hears=lambda ears: False)


#: Chats already set: "All chats" speaks German, one chat Dutch, one French, one in Chatterbox's voice.
SET_CHATS = {"default": {"engine": "kokoro", "language": "de"},
             "chats": {"a": {"language": "nl"}, "b": {"language": "fr"}, "c": {"engine": "chatterbox", "language": "de"}}}


def _set_speech(root, *, write: bool = True):
    from fire_engine.chat_speech import ChatSpeech
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.chatterbox import ChatterboxVoices

    if write:
        root.mkdir(parents=True, exist_ok=True)
        (root / "chat_speech.json").write_text(json.dumps(SET_CHATS))
        (root / "chat_voices_default.json").write_text(json.dumps({"voice": "bf_emma"}))
        (root / "chat_voices.json").write_text(json.dumps({"a": "af_heart"}))
    return ChatSpeech({"kokoro": ChatVoices(root), "chatterbox": ChatterboxVoices(root)}, root,
                      available=lambda engine: True, hears=lambda ears: True)


def _chat_files(root) -> dict:
    return {path.name: path.read_bytes() for path in sorted(root.iterdir()) if path.name.startswith(("chat_", "roster"))}


@pytest.mark.parametrize("homes", [[], [{"id": "claude-code", "state": "connected"}]], ids=["fresh", "existing"])
def test_setup_never_writes_a_chats_language_or_voice(installed, monkeypatch, tmp_path, homes):
    """Setup decides what is installed on this machine; it never writes any chat's language or voice,
    nor "All chats". Running it (fresh and again, every preset, All, Select all, a drag, Remove) leaves them as they were."""
    from fire_engine.boxes import routes as box_routes

    root = tmp_path / "speech"
    speech = _set_speech(root)
    before = _chat_files(root)
    client = _client(monkeypatch, homes, speech=speech)

    class Boxes:
        def remove(self, box_id):
            return {"id": box_id, "removed": []}

    box_routes.mount(client.app, Boxes())
    for run in range(2):  # setup, then setup again
        assert client.get("/api/first-run").json()["speechLanguage"] == "de"
        for need in (ALL_NEED, ["EN"], ["NL", "FR"], []):  # a drag, Select all, a tick, Clear all
            for mode in ("optimize", "all", "standard", "light", "mine"):
                answer = client.get("/api/first-run/chooser", params={"need": ",".join(need), "nice": "", "mode": mode,
                                                                        "picked": "unified,kokoro", "inventory": "false"}).json()
                assert answer["choice"]["language"] == "de", (need, mode)
                saved = client.post("/api/first-run/language", json={"need": answer["need"], "nice": [], "level": "medium",
                                                                      "budgetGb": 8, "models": ["unified", "kokoro"]})
                assert saved.json() == {"ok": True}
        assert fr.remembered()["need"] == []
        assert client.post("/api/voice-boxes/chatterbox/remove", json={"confirm": True}).status_code == 200
    assert client.post("/api/first-run/language", json={"language": "sv"}).status_code == 400
    assert client.post("/api/first-run/speech", json={"language": "sv"}).status_code in (404, 405)
    assert _chat_files(root) == before
    again = _set_speech(root, write=False)
    assert (again.default_language(), again.language_for("a"), again.language_for("b")) == ("de", "nl", "fr")


@pytest.mark.parametrize("homes", [[], [{"id": "claude-code", "state": "connected"}]], ids=["fresh", "existing"])
@pytest.mark.usefixtures("every_language")
def test_the_languages_to_download_never_decide_the_chats_language(installed, monkeypatch, tmp_path, homes):
    """With nothing set in "All chats", a bulk pick (All, Select all, a drag) that put German first
    made every chat speak German. The chats speak the system's first language Fire knows, else English."""
    speech = _speech(tmp_path)
    client = _client(monkeypatch, homes, speech=speech)
    for mode in ("all", "standard", "light"):
        answer = client.get("/api/first-run/chooser", params={"need": ",".join(ALL_NEED), "nice": "", "mode": mode,
                                                                "inventory": "false"}).json()
        assert answer["choice"]["language"] == "sv" and answer["choice"]["languageChosen"] is False, mode  # the system's
        assert client.post("/api/first-run/language", json={"need": answer["need"], "nice": [], "level": "medium"}).json() == {"ok": True}
    assert not (tmp_path / "chat_speech.json").exists(), "nothing written"
    assert fr.remembered()["need"] == ALL_NEED


def test_the_chats_language_is_the_users_choice_else_the_systems_else_english(installed, monkeypatch):
    def speaks(*tags, chosen=None):
        return fr.chooser(mac(128, *tags), need=ALL_NEED, nice=[], mode="all", chosen_language=chosen,
                          inventory=False)["choice"]["language"]

    assert speaks("en-US", "pt-PT") == "en"  # a Mac set to English with Portuguese second: English, not German
    assert speaks("pt-PT", "en-US") == "pt" and speaks("nb-NO") == "no" and speaks("de_DE") == "de"
    assert speaks("xx-XX") == "en" and speaks("xx-XX", "fr-FR") == "fr"
    assert speaks("en-US", chosen="it") == "it", "an explicit choice wins over the system's"
    assert fr.system_language(["ko-KR"]) == "ko" and fr.system_language([]) == "en"
    monkeypatch.setenv("FIRE_SYSTEM_LANGUAGES", "pt-PT,en-US")
    fr.system_language_tags.cache_clear()
    try:
        assert fr.system_language() == "pt"
    finally:
        fr.system_language_tags.cache_clear()


@pytest.mark.usefixtures("every_language")
def test_v1s_ears_from_the_matrix_are_picked_now_the_engine_has_their_boxes(installed):
    """first_run_sets.json names the matrix's v1 ears (Unified, Whisper for sv, da, no, ms) ahead of the boxes from
    before; since the engine has their boxes they are picked, no code."""
    assert fr.EARS_ORDER[:2] == ("whisper", "unified") and fr.VOICE_ORDER == ("chatterbox", "kitten")
    rows = by_group(fr.plan(mac(16, "en-US"), pipeline=None))
    assert rows["EN"]["set"]["ears"] == "unified" and rows["EN"]["set"]["size"] == gb("unified", "chatterbox")
    assert rows["EN"]["set"]["name"] == "Nemotron Unified + Chatterbox"
    assert rows["SV"]["set"]["ears"] == "whisper" and rows["DA"]["set"]["ears"] == "whisper"
    assert rows["BR"]["set"]["ears"] == "unified"
    # On 4 GB of budget (an 8 GB Mac), Whisper (2.8 GB) still fits; a Mac where it doesn't falls back for Swedish.
    tiny = by_group(fr.plan(mac(5, "sv-SE"), pipeline=None))
    assert tiny["SV"]["set"]["name"] == "Whisper + KittenTTS 2 mini"  # Kitten speaks Swedish (Kokoro didn't)
    assert by_group(fr.plan(mac(5), pipeline=None))["EN"]["set"]["ears"] == "unified"


def test_the_set_data_is_well_formed():
    raw = json.loads(fr.SETS_FILE.read_text())
    assert {e["box"] for e in raw["ears"]} >= {"parakeet"} and "nemotron" not in {e["box"] for e in raw["ears"]} and {e["box"] for e in raw["voices"]} == {"chatterbox", "kitten"}
    for entry in raw["ears"] + raw["voices"]:
        assert set(entry) <= {"box", "hears", "speaks", "note"}, entry
