"""The Chatterbox voice box: Parakeet (newest) + pVAD with only the voice swapped to
Chatterbox; its voices are Fire's own; per-chat voices per engine; replay by the logged
voice's engine; and the default pipeline, Kokoro's voices and chat_voices.json exactly as before."""

from __future__ import annotations

import io
import json
import sys
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

import fire_engine.chatterbox as cb
from conftest import DEV_EDITION, THROWAWAY, FakeOrcaChat, FakeResources, run
from fire_engine.app import create_app
from fire_engine.chat_voices import STATE_FILE, ChatVoices, UnknownVoice, voice_catalog
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat
from fire_engine.speech_log import Cut, SpeechLog, phrase_hash
from fire_engine.stacks import STACKS, DEFAULT, fire_recipe_for, resolve_stack, served_pipeline_catalog, voice_engine_of
from fire_engine.stacks.chatterbox import PIPELINE_ID, ChatterboxSession, ChatterboxStack
from fire_engine.stacks.newest_asr import PARAKEET_UNIFIED
from test_speech_replay import ScriptedOrca

pytestmark = pytest.mark.usefixtures("only_kokoro")

SERVER = Path(__file__).resolve().parents[1]
PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
NAMES = ("en-ada", "en-ben", "en-nora")
LABELS = ["Ada (Female, Direct)", "Ben (Male, Friendly)", "Nora (Female, Fast)"]


@pytest.fixture
def voices_dir(tmp_path, monkeypatch):
    folder = tmp_path / "chatterbox-voices"
    folder.mkdir()
    for name in NAMES:
        (folder / f"{name}.wav").write_bytes(b"RIFF")
    (folder / "notes.txt").write_text("not a voice")
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(folder))
    return folder


class FakeTTS:
    """Stands in for the worker: records what it was asked, answers fake Opus."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.warmed = 0
        self.fail = False

    def render_bytes(self, text, voice_id, lang="en"):
        self.calls.append((text, voice_id))
        return None if self.fail else b"OggS-cb-" + voice_id.encode() + b"-" + text.encode()

    def warm_in_background(self, on_status=None):
        self.warmed += 1
        if on_status is not None:
            on_status("ready")


@pytest.fixture
def fake_tts(monkeypatch):
    tts = FakeTTS()
    monkeypatch.setattr(cb, "tts_for", lambda resources: tts)
    return tts


@pytest.fixture
def kokoro(monkeypatch):
    calls = []

    def fake_render(text, voice="af_heart", voice_id=None, **_):
        calls.append((text, voice_id))
        return b"OggS-kokoro-" + text.encode()

    from fire_engine import speech_text

    monkeypatch.setattr(speech_text, "render_kokoro_bytes", fake_render)
    return calls


# ── the catalog: listed after Parakeet (newest) ─────────────────────────────


def test_listed_right_after_parakeet_newest():
    rows = {row["id"]: row for row in served_pipeline_catalog()}
    assert list(rows) == ["unified_pvad", "chatterbox_unified_pvad", "whisper_pvad", "chatterbox_whisper_pvad",  # v1's ears (tests/test_v1_ears.py)
                          "parakeet_unified_pvad", PIPELINE_ID,
                          # every new voice engine on every set of ears (tests/test_voice_engines.py)
                          *[f"{e}_{ears}_pvad" for e in ("voxcpm2", "kitten", "fish")
                        for ears in ("unified", "whisper", "parakeet")]]
    assert DEFAULT == "kitten_unified_pvad" and resolve_stack(None) is STACKS["kitten_unified_pvad"]
    row = rows[PIPELINE_ID]
    assert row["label"] == "Parakeet (newest) + Chatterbox"
    # Everything but the name is Parakeet (newest)'s row: same recipe, same components.
    assert row["components"] == rows["parakeet_unified_pvad"]["components"]
    stack = resolve_stack(PIPELINE_ID)
    assert isinstance(stack, ChatterboxStack) and stack.fire_recipe == "nemotron_pvad_candidate"
    assert stack.asr is PARAKEET_UNIFIED and fire_recipe_for(PIPELINE_ID) == "nemotron_pvad_candidate"
    assert voice_engine_of(PIPELINE_ID) == "chatterbox"
    for other in (None, "", "nemotron_pvad_candidate", "parakeet_unified_pvad", "nope"):
        assert voice_engine_of(other) == "kokoro"


def test_unavailable_with_one_named_step_until_everything_is_there(monkeypatch, tmp_path, voices_dir):
    import fire_engine.stacks.newest_asr as newest

    stack = ChatterboxStack()
    python = tmp_path / "python"
    monkeypatch.setattr(newest, "asr_latest_python", lambda: tmp_path / "missing")
    ok, reason = stack.availability()
    assert not ok and ".venv-asr-latest" in reason  # Parakeet's own check comes first

    python.write_text("")
    monkeypatch.setattr(newest, "asr_latest_python", lambda: python)
    monkeypatch.setattr(newest.NewestAsr, "model_present", lambda self: True)
    # The voice boxes (receipts.stack_ready) are a separate gate that reads this machine's model folders; a clean checkout has none.
    monkeypatch.setattr("fire_engine.boxes.receipts.stack_ready", lambda *a, **k: (True, None))
    monkeypatch.setattr("fire_engine.boxes.receipts.boxes_ready", lambda *a, **k: (True, None))
    monkeypatch.setattr(newest, "hf_cached", lambda repo, filename="config.json": repo != cb.S3_TOKENIZER)
    ok, reason = stack.availability()
    assert not ok and reason == "Chatterbox isn't on this machine yet."

    monkeypatch.setattr(newest, "hf_cached", lambda repo, filename="config.json": True)
    assert stack.availability() == (True, None)
    for wav in voices_dir.glob("*.wav"):
        wav.unlink()
    ok, reason = stack.availability()
    assert not ok and reason == "Chatterbox's voices aren't on this machine yet."


# ── voices ──────────────────────────────────────────────────────────────────


def test_the_voices_are_fires_own_on_disk(voices_dir):
    catalog = cb.voice_catalog()
    assert [v["id"] for v in catalog] == [f"chatterbox:{n}" for n in NAMES]
    assert catalog[0] == {"id": "chatterbox:en-ada", "name": "Ada (Female, Direct)", "description": "", "language": "English",
                          "locale": "en", "langCode": "en", "gender": "female", "default": True}
    assert cb.ref_path("chatterbox:en-ben") == voices_dir / "en-ben.wav"
    for bad in ("chatterbox:Nobody", "chatterbox:", "chatterbox:../en-ada", "chatterbox:.hidden", "en-ada", "af_heart", None,
                "chatterbox:notes"):
        assert cb.ref_path(bad) is None, bad


def test_there_are_77_voices_in_11_languages_each_a_kitten_voice():
    kitten = json.loads(cb.OUR_VOICES.read_text())["languages"]
    count = {}
    for name, meta in cb.our_voices().items():
        lang, key = name.split("-", 1)
        twin = next(v for v in kitten[lang] if v["key"] == key)
        assert meta == {"label": twin["name"], "gender": twin["sex"], "language": lang}
        count[lang] = count.get(lang, 0) + 1
    assert count == {"en": 8, "es": 8, "pt": 7, "de": 8, "fr": 8, "it": 8, "nl": 8, "sv": 6, "ru": 8, "tr": 4, "hi": 4}
    assert set(count) == cb.SPEAKS


def test_the_default_is_one_setting_and_the_users_choice_wins(tmp_path, voices_dir, monkeypatch):
    assert cb.DEFAULT_VOICE in cb.our_voices()
    assert cb.shipped_default() == f"chatterbox:{cb.DEFAULT_VOICE}" == "chatterbox:en-ada"
    store = cb.ChatterboxVoices(tmp_path)
    assert store.view("chat-1") == {"sessionId": "chat-1", "voice": None, "effective": "chatterbox:en-ada",
                                    "default": "chatterbox:en-ada"}
    store.set_default("chatterbox:en-nora")
    assert store.effective("chat-1") == cb.resolve(None) == cb.default_voice() == "chatterbox:en-nora"
    monkeypatch.setattr(cb, "DEFAULT_VOICE", "en-ben")
    assert cb.shipped_default() == "chatterbox:en-ben" and cb.default_voice() == "chatterbox:en-nora"
    # Without its clip, the first voice on disk; without any, none.
    (voices_dir / "en-ben.wav").unlink()
    assert cb.shipped_default() == "chatterbox:en-ada"
    for wav in voices_dir.glob("en-*.wav"):
        wav.unlink()
    assert cb.shipped_default() == ""


def test_any_other_recording_is_the_users_own_voice(tmp_path, voices_dir):
    for name in ("CB-DA-M-004", "CB-BR-F-001", "CB-PT-M-001", "Grandad (kitchen)", "._CB-DA-M-004"):
        (voices_dir / f"{name}.wav").write_bytes(b"RIFF")
    own = {row["id"]: (row["name"], row["langCode"], row["gender"], row["description"])
           for row in cb.voice_catalog() if cb.is_own(row["id"])}
    assert own == {  # no roster: what the file's name says
        "chatterbox:CB-BR-F-001": ("CB-BR-F-001", "pt", "female", "Brazilian Portuguese"),
        "chatterbox:CB-DA-M-004": ("CB-DA-M-004", "da", "male", ""),
        "chatterbox:CB-PT-M-001": ("CB-PT-M-001", "pt", "male", "European Portuguese"),
        "chatterbox:Grandad (kitchen)": ("Grandad", "en", "", "")}
    assert cb.speaks() == cb.SPEAKS | {"da"} and cb.shipped_default() == "chatterbox:en-ada"
    # The roster beside them says more, and names the voice of the chats that chose none.
    (voices_dir / cb.ROSTER_FILE).write_text(json.dumps({"default": "CB-DA-M-004", "voices": {
        "CB-DA-M-004": {"label": "Farfar", "gender": "male"}, "Grandad (kitchen)": {"label": "Opa", "gender": "male", "language": "nl"}}}))
    rows = {row["id"]: row for row in cb.voice_catalog()}
    assert (rows["chatterbox:CB-DA-M-004"]["name"], rows["chatterbox:CB-DA-M-004"]["default"]) == ("Farfar", True)
    assert (rows["chatterbox:Grandad (kitchen)"]["name"], rows["chatterbox:Grandad (kitchen)"]["langCode"]) == ("Opa", "nl")
    store = cb.ChatterboxVoices(tmp_path)
    store.set("chat-1", "chatterbox:Grandad (kitchen)")
    assert cb.ChatterboxVoices(tmp_path).get("chat-1") == cb.resolve("chatterbox:Grandad (kitchen)") == "chatterbox:Grandad (kitchen)"


def test_a_voice_whose_recording_is_gone_is_replaced_in_its_language_and_sex():
    ours = cb.our_voices()
    for group, lang in {"EN": "en", "BR": "pt", "PT": "pt", "ES": "es", "FR": "fr", "DE": "de", "IT": "it", "NL": "nl", "SV": "sv"}.items():
        for letter, sex in (("F", "female"), ("M", "male")):
            new = cb.replacement(f"chatterbox:CB-{group}-{letter}-001")
            assert ours[new.removeprefix("chatterbox:")] | {"label": ""} == {"label": "", "gender": sex, "language": lang}
    assert cb.replacement("chatterbox:CB-DA-F-001").startswith("kitten:da.")
    assert cb.replacement("chatterbox:CB-FI-M-001").startswith("kitten:fi.")
    for none in ("chatterbox:CB-PL-F-001", "chatterbox:CB-NO-M-001", "chatterbox:en-ada", "chatterbox:Someone", "af_heart"):
        assert cb.replacement(none) is None, none


def test_resolve_keeps_chatterbox_and_kokoro_voices_and_defaults_the_rest(voices_dir):
    assert cb.resolve("chatterbox:en-ben") == "chatterbox:en-ben"
    assert cb.resolve("bf_emma") == "bf_emma"  # a phrase first spoken in Kokoro stays Kokoro
    for other in (None, "", "chatterbox:Nobody", "zz_gone"):
        assert cb.resolve(other) == "chatterbox:en-ada"


def test_the_two_stores_are_separate_files_and_kokoros_is_untouched(tmp_path, voices_dir):
    kokoro, chatter = ChatVoices(tmp_path), cb.ChatterboxVoices(tmp_path)
    kokoro.set("chat-1", "bf_emma")
    assert chatter.get("chat-1") is None and chatter.effective("chat-1") == "chatterbox:en-ada"
    chatter.set("chat-1", "chatterbox:en-ben")
    assert json.loads((tmp_path / STATE_FILE).read_text()) == {"chat-1": "bf_emma"}
    assert json.loads((tmp_path / cb.STATE_FILE).read_text()) == {"chat-1": "chatterbox:en-ben"}
    assert ChatVoices(tmp_path).view("chat-1") == {"sessionId": "chat-1", "voice": "bf_emma", "effective": "bf_emma",
                                                   "default": "af_heart"}
    assert cb.ChatterboxVoices(tmp_path).view("chat-1") == {
        "sessionId": "chat-1", "voice": "chatterbox:en-ben", "effective": "chatterbox:en-ben", "default": "chatterbox:en-ada"}
    with pytest.raises(UnknownVoice):
        chatter.set("chat-1", "bf_emma")
    with pytest.raises(UnknownVoice):
        kokoro.set("chat-1", "chatterbox:en-ben")
    # Kokoro's store keeps Kokoro's rule.
    from voice.speaker import resolve_voice_id

    assert kokoro.resolve(None) == "af_heart" and kokoro.resolve("zz_gone") == resolve_voice_id("zz_gone")
    assert kokoro.catalog() == voice_catalog()


# ── routes ──────────────────────────────────────────────────────────────────


@pytest.fixture
def client(tmp_path, voices_dir, fake_tts, kokoro, monkeypatch):
    monkeypatch.setattr(cb, "availability", lambda: (True, None))
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False,
                            chat_voices=ChatVoices(tmp_path))
    with TestClient(guard, base_url=BASE) as c:
        yield c, app, tmp_path


def test_without_the_box_every_voice_route_answers_as_before(client):
    c, _, root = client
    plain = c.get("/api/voices").json()
    if DEV_EDITION:
        assert plain == {"default": "af_heart", "voices": voice_catalog()} and len(plain["voices"]) == 36
    else:
        assert plain == {"default": None, "voices": []}  # Kokoro's list: alpha has no Kokoro
    for pipeline in ("nemotron_pvad_candidate", "parakeet_unified_pvad", "unknown"):
        assert c.get(f"/api/voices?pipeline={pipeline}").json() == plain
        assert c.get(f"/api/chats/{THROWAWAY}/voice?pipeline={pipeline}").json()["effective"] == "af_heart"
    # A Chatterbox voice is not a Kokoro choice.
    assert c.post(f"/api/chats/{THROWAWAY}/voice", json={"voice": "chatterbox:en-ben"}, headers=ORIGIN).status_code == 400
    assert not (root / cb.STATE_FILE).exists()


def test_the_box_lists_its_own_voices_and_keeps_its_own_choice(client):
    c, app, root = client
    q = f"?pipeline={PIPELINE_ID}"
    listed = c.get(f"/api/voices{q}").json()
    assert listed["default"] == "chatterbox:en-ada" and [v["name"] for v in listed["voices"]] == LABELS
    assert c.get(f"/api/chats/{THROWAWAY}/voice{q}").json() == {
        "sessionId": THROWAWAY, "voice": None, "effective": "chatterbox:en-ada", "default": "chatterbox:en-ada"}

    c.post(f"/api/chats/{THROWAWAY}/voice", json={"voice": "bf_emma"}, headers=ORIGIN)
    chose = c.post(f"/api/chats/{THROWAWAY}/voice{q}", json={"voice": "chatterbox:en-ben"}, headers=ORIGIN)
    assert chose.status_code == 200 and chose.json()["effective"] == "chatterbox:en-ben"
    assert c.post(f"/api/chats/{THROWAWAY}/voice{q}", json={"voice": "bf_emma"}, headers=ORIGIN).status_code == 400
    # Each engine keeps its own choice.
    assert c.get(f"/api/chats/{THROWAWAY}/voice").json()["voice"] == "bf_emma"
    assert c.get(f"/api/chats/{THROWAWAY}/voice{q}").json()["voice"] == "chatterbox:en-ben"
    assert app.state.chatterbox_voices.get(THROWAWAY) == "chatterbox:en-ben"
    assert json.loads((root / cb.STATE_FILE).read_text()) == {THROWAWAY: "chatterbox:en-ben"}
    reset = c.post(f"/api/chats/{THROWAWAY}/voice{q}", json={"voice": None}, headers=ORIGIN).json()
    assert reset["voice"] is None and reset["effective"] == "chatterbox:en-ada"
    assert c.get(f"/api/chats/{THROWAWAY}/voice").json()["voice"] == "bf_emma"


def test_a_chatterbox_sample_is_rendered_by_chatterbox_once(client, fake_tts, kokoro):
    c, _, _ = client
    first = c.get("/api/voices/chatterbox:en-ben/preview")
    again = c.get("/api/voices/chatterbox%3Aen-ben/preview")
    assert first.status_code == 200 and first.headers["content-type"] == "audio/ogg"
    assert first.content == again.content == b"OggS-cb-chatterbox:en-ben-" + cb.PREVIEW_TEXT.encode()
    assert fake_tts.calls == [(cb.PREVIEW_TEXT, "chatterbox:en-ben")] and kokoro == []
    assert c.get("/api/voices/chatterbox:Nobody/preview").status_code == 404
    # A Kokoro sample is still Kokoro's.
    assert c.get("/api/voices/bf_emma/preview").content.startswith(b"OggS-kokoro-")
    assert fake_tts.calls == [(cb.PREVIEW_TEXT, "chatterbox:en-ben")]


def test_a_sample_is_rendered_again_once_its_voice_is_re_made_under_the_same_name(client, fake_tts, voices_dir):
    import os

    c, _, _ = client
    c.get("/api/voices/chatterbox:en-ben/preview")
    c.get("/api/voices/chatterbox:en-ben/preview")
    wav = voices_dir / "en-ben.wav"
    wav.write_bytes(b"RIFF, a second take")
    later = wav.stat().st_mtime_ns + 10**9
    os.utime(wav, ns=(later, later))
    assert c.get("/api/voices/chatterbox:en-ben/preview").status_code == 200
    assert fake_tts.calls == [(cb.PREVIEW_TEXT, "chatterbox:en-ben")] * 2


def test_a_sample_says_why_when_chatterbox_is_not_installed(client, monkeypatch):
    c, _, _ = client
    monkeypatch.setattr(cb, "availability", lambda: (False, "Chatterbox isn't on this machine yet."))
    answer = c.get("/api/voices/chatterbox:en-ben/preview")
    assert answer.status_code == 503 and "isn't on this machine yet" in answer.json()["error"]


# ── the session: speaks through Chatterbox, Kokoro for a Kokoro voice ──────


class Sent:
    def __init__(self) -> None:
        self.json: list[dict] = []
        self.media: list[tuple[bytes, str, int]] = []

    async def send_json(self, payload):
        self.json.append(payload)
        return True

    async def send_media(self, audio, mime, generation):
        self.media.append((audio, mime, generation))
        return True


def _session(sent: Sent, tts: FakeTTS) -> ChatterboxSession:
    return ChatterboxSession(send_json=sent.send_json, resources=FakeResources(), transcriber=None,
                             label="Parakeet (newest) + Chatterbox", tts=tts)


def test_the_session_speaks_each_phrase_in_the_chats_chatterbox_voice(voices_dir, kokoro):
    sent, tts = Sent(), FakeTTS()
    session = _session(sent, tts)

    async def scenario():
        a = await session.speak("**Hello** there.", generation=1, send_media=sent.send_media, cancelled=lambda: False)
        b = await session.speak("Second.", generation=1, send_media=sent.send_media, cancelled=lambda: False,
                                voice_id="chatterbox:en-ben")
        c = await session.speak("```\ncode\n```", generation=1, send_media=sent.send_media, cancelled=lambda: False)
        return a, b, c

    assert run(scenario()) == (True, True, False)
    assert tts.calls == [("Hello there.", "chatterbox:en-ada"), ("Second.", "chatterbox:en-ben")]
    assert [m[1] for m in sent.media] == ["audio/ogg; codecs=opus"] * 2 and kokoro == []
    assert [f["event"] for f in sent.json] == ["metrics", "metrics"]
    assert session.phrase_streaming is True


def test_a_phrase_ends_in_silence_not_mid_sound(monkeypatch):
    # mlx-audio's S3Gen fades a phrase in (trim_fade), never out: 4 of 22 phrases measured stopped
    # mid-sound, 15-30 dB under their own peak, and a step to silence is a click at the phrase's end.
    import voice.speaker

    encoded = []
    monkeypatch.setattr(voice.speaker, "encode_speech", lambda samples, rate: encoded.append((samples.copy(), rate)) or b"OggS")
    tts = cb.ChatterboxTTS(python_path=Path("/nonexistent"), worker_path=Path("/nonexistent"))
    monkeypatch.setattr(tts, "render", lambda text, voice_id, lang="en": (np.full(24_000, 0.5, dtype=np.float32), 24_000))
    assert tts.render_bytes("Hello there.", "chatterbox:en-ben") == b"OggS"
    samples, rate = encoded[0]
    fade = round(rate * cb.FADE_OUT_S)
    assert samples.size == 24_000 and rate == 24_000 and 0 < fade < 1_000
    assert samples[-1] == 0 and samples[-fade - 1] == pytest.approx(0.5) and samples[0] == pytest.approx(0.5)
    assert np.all(np.diff(samples[-fade:]) <= 0)  # down smoothly, never back up


def test_a_kokoro_voice_on_the_box_is_spoken_by_kokoro(voices_dir, kokoro):
    sent, tts = Sent(), FakeTTS()
    assert run(_session(sent, tts).speak("Old phrase.", generation=2, send_media=sent.send_media,
                                         cancelled=lambda: False, voice_id="bf_emma"))
    assert tts.calls == [] and kokoro == [("Old phrase.", "bf_emma")]


def test_a_stopped_phrase_is_withheld_and_a_failed_render_is_a_tts_fault(voices_dir):
    sent, tts = Sent(), FakeTTS()
    session = _session(sent, tts)
    assert run(session.speak("Stopped.", generation=3, send_media=sent.send_media, cancelled=lambda: True)) is False
    assert sent.media == [] and tts.calls == [("Stopped.", "chatterbox:en-ada")]
    tts.fail = True
    assert run(session.speak("Broken.", generation=3, send_media=sent.send_media, cancelled=lambda: False)) is False
    assert sent.json[-1] == {"event": "pipeline_fault", "stage": "tts", "recoverable": True,
                             "detail": "Couldn’t speak this reply"}


def test_opening_a_session_shares_parakeets_worker_and_warms_chatterbox(voices_dir, fake_tts):
    made = []

    class Resources(FakeResources):
        def __init__(self):
            super().__init__()
            self.siblings = {}
            self.warmed = []

        def sibling(self, key, make):
            if key not in self.siblings:
                made.append(key)
                self.siblings[key] = object()
            return self.siblings[key]

        def warm_sibling(self, key):
            self.warmed.append(key)

    resources = Resources()

    async def scenario():
        one = await ChatterboxStack().open_session(send_json=Sent().send_json, resources=resources)
        two = await ChatterboxStack().open_session(send_json=Sent().send_json, resources=resources)
        return one, two

    one, two = run(scenario())
    assert made == [PARAKEET_UNIFIED.id] and resources.warmed == [PARAKEET_UNIFIED.id] * 2
    assert one._transcriber is two._transcriber is resources.siblings[PARAKEET_UNIFIED.id]
    assert fake_tts.warmed == 2 and resources.warm_status[cb.SIBLING_KEY] == "ready"


# ── the speech log keeps the voice the box speaks in ────────────────────────


def test_the_log_records_the_chatterbox_voice_and_kokoro_still_records_kokoros(tmp_path, voices_dir):
    from test_speech_identity import _page, _speak_turn, TURN
    from test_pipeline import Harness

    runs = []

    def spoken_with(store):
        runs.append(store)
        log = SpeechLog(tmp_path / f"log-{len(runs)}")

        async def scenario():
            async with Harness(page=_page()) as h:
                h.pipeline.speech_log = log
                h.pipeline.chat_voices = store
                await _speak_turn(h, [("a1", ["The rock is mostly granite. ", "It formed very slowly."])])
                return h.session.voices
        voices = run(scenario())
        return voices, [c.voice for c in log.turn_cuts(THROWAWAY, TURN)]

    box = cb.ChatterboxVoices(tmp_path)
    assert spoken_with(box) == ([None, None], ["chatterbox:en-ada", "chatterbox:en-ada"])
    box.set(THROWAWAY, "chatterbox:en-ben")
    assert spoken_with(box) == (["chatterbox:en-ben"] * 2, ["chatterbox:en-ben"] * 2)
    assert spoken_with(ChatVoices(tmp_path)) == ([None, None], ["af_heart", "af_heart"])


# ── replay renders by the logged voice's engine ─────────────────────────────


def _replay_client(tmp_path, log, *, chatterbox_voices=None):
    lane = ChatLane(OrcaChat(rpc=ScriptedOrca()), allowed={THROWAWAY})
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False,
                            chat_voices=ChatVoices(tmp_path), speech_log=log, chatterbox_voices=chatterbox_voices)
    return TestClient(guard, base_url=BASE), app


def test_replay_speaks_in_the_chats_current_voice_not_the_first_one(tmp_path, voices_dir, fake_tts, kokoro, monkeypatch):
    # Replay always speaks in the chat's current voice and pipeline. A phrase first spoken in a
    # Chatterbox voice replays in the chat's Kokoro voice while the door's voice session is on Kokoro, and in the
    # chat's box voice once it is on the box. Since the voice picker, "on the box" is the box the page asked
    # for (the base; the chat's language and voice derive the rest: tests/test_chat_speech.py).
    monkeypatch.setattr(cb, "availability", lambda: (True, None))
    log = SpeechLog(tmp_path)
    log.record(THROWAWAY, Cut("t1", 0, 4, phrase_hash("One."), "chatterbox:en-ben"))
    store = cb.ChatterboxVoices(tmp_path)
    store.set(THROWAWAY, "chatterbox:en-nora")
    client, app = _replay_client(tmp_path, log, chatterbox_voices=store)
    with client:
        app.state.voice.base = "parakeet_unified_pvad"  # the door on Kokoro (the default box is Kitten, and a Mac that has it would replay in it)
        on_kokoro = client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230")
        app.state.voice.base = PIPELINE_ID  # what a voice socket asking for the box sets
        on_the_box = client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230")
    assert on_kokoro.status_code == 200 and on_kokoro.content == b"OggS-kokoro-One." and kokoro == [("One.", "af_heart")]
    assert on_the_box.content == b"OggS-cb-chatterbox:en-nora-One."
    assert fake_tts.calls == [("One.", "chatterbox:en-nora")]  # the first voice decides nothing


def test_replay_of_a_never_spoken_phrase_follows_the_doors_latest_engine(tmp_path, voices_dir, fake_tts, kokoro, monkeypatch):
    monkeypatch.setattr(cb, "availability", lambda: (True, None))
    store = cb.ChatterboxVoices(tmp_path)
    store.set(THROWAWAY, "chatterbox:en-nora")
    client, app = _replay_client(tmp_path, SpeechLog(tmp_path), chatterbox_voices=store)
    with client:
        app.state.voice.base = PIPELINE_ID  # what a voice socket asking for the box sets
        box = client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230")
        app.state.voice.base = "parakeet_unified_pvad"
        back = client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230")
    assert box.content == b"OggS-cb-chatterbox:en-nora-One. Two." and back.content == b"OggS-kokoro-One. Two."


def test_replay_falls_back_to_kokoro_when_chatterbox_is_gone(tmp_path, voices_dir, fake_tts, kokoro, monkeypatch):
    monkeypatch.setattr(cb, "availability", lambda: (False, "not installed"))
    log = SpeechLog(tmp_path)
    log.record(THROWAWAY, Cut("t1", 0, 4, phrase_hash("One."), "chatterbox:en-ben"))
    client, app = _replay_client(tmp_path, log)
    with client:
        app.state.voice.base = "parakeet_unified_pvad"  # the door on Kokoro, as above
        app.state.voice.engine = "chatterbox"
        assert client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230").content == b"OggS-kokoro-One."
    assert fake_tts.calls == [] and kokoro == [("One.", "af_heart")]


# ── the worker's protocol (a stand-in model; the real one is measured apart) ──


def _load_worker(monkeypatch):
    import importlib.util

    monkeypatch.syspath_prepend(str(SERVER / "tools"))  # beside its own modules, as when it runs
    spec = importlib.util.spec_from_file_location("chatterbox_worker", SERVER / "tools" / "chatterbox_worker.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_worker_answers_json_lines_writes_pcm_and_keeps_each_voices_conditioning(tmp_path, monkeypatch):
    worker = _load_worker(monkeypatch)
    prepared, generated = [], []

    class Result:
        def __init__(self, n):
            self.audio = np.linspace(-0.5, 0.5, n, dtype=np.float32)
            self.sample_rate = 24_000

    class Model:
        def prepare_conditionals(self, ref, sr, exaggeration):
            prepared.append((ref, exaggeration))
            return f"conds:{ref}"

        def generate(self, text, *, conds, max_new_tokens, lang_code, **kw):
            if text == "boom":
                raise RuntimeError("the model fell over")
            generated.append((text, conds, max_new_tokens, lang_code, kw["exaggeration"], kw["cfg_weight"]))
            yield Result(240 * len(text))

    out = tmp_path / "a.npy"
    requests = [
        {"id": "1", "text": "Hello.", "ref": "/v/en-ada.wav", "lang": "en", "max_seconds": 1.2, "out": str(out)},
        {"id": "2", "text": "Again.", "ref": "/v/en-ada.wav", "out": str(tmp_path / "b.npy")},
        {"id": "3", "text": "boom", "ref": "/v/en-ben.wav", "out": str(tmp_path / "c.npy")},
    ]
    stdout = io.StringIO()
    worker.serve(loader=lambda name: Model(), warm_ref="/v/en-ada.wav",
                 stdin=io.StringIO("".join(json.dumps(r) + "\n" for r in requests)), stdout=stdout)
    lines = [json.loads(line) for line in stdout.getvalue().splitlines()]
    assert lines[0]["event"] == "ready" and lines[0]["model"] == worker.MODEL
    assert lines[1]["id"] == "1" and lines[1]["samples"] == 1440 and lines[1]["sample_rate"] == 24_000
    assert np.load(out).shape == (1440,)
    assert lines[2]["id"] == "2" and lines[3] == {"id": "3", "error": "the model fell over"}
    # One conditioning per reference, warm render first; Chatterbox's reference settings.
    assert prepared == [("/v/en-ada.wav", 0.5), ("/v/en-ben.wav", 0.5)]
    assert generated[0] == (worker.WARM_TEXT, "conds:/v/en-ada.wav", worker.max_tokens_for(worker.WARM_TEXT), "en", 0.5, 0.5)
    assert generated[1][2] == 30  # 25 speech tokens/s for the request
    assert generated[2][3] == "en"


def test_the_worker_conditions_again_on_a_voice_re_made_under_the_same_name(tmp_path, monkeypatch):
    import os

    worker = _load_worker(monkeypatch)
    prepared = []

    class Model:
        def prepare_conditionals(self, ref, sr, exaggeration):
            prepared.append(Path(ref).read_bytes())
            return f"conds:{len(prepared)}"

    voice = worker.Voice(Model())
    ref = tmp_path / "My voice.wav"
    ref.write_bytes(b"take one")
    assert voice.conds(str(ref)) == voice.conds(str(ref)) == "conds:1"
    ref.write_bytes(b"take two, a longer cut")
    later = ref.stat().st_mtime_ns + 10**9
    os.utime(ref, ns=(later, later))
    assert voice.conds(str(ref)) == "conds:2"
    assert prepared == [b"take one", b"take two, a longer cut"]
    assert len(voice._conds) == 1  # the old take's conditioning is dropped, not kept beside the new one


def test_speech_tokens_are_bounded_by_the_text(monkeypatch):
    worker = _load_worker(monkeypatch)
    assert worker.max_tokens_for("") == 150
    assert worker.max_tokens_for("x" * 100) == 550
    assert worker.max_tokens_for("x" * 360) == 1000 and worker.max_tokens_for("x" * 5000) == 1000


@pytest.mark.parametrize("fault", ["late", "another number"])
def test_a_phrase_without_its_answer_costs_only_itself(tmp_path, fault):
    """The worker that failed is ended and the next phrase starts a new one: one late answer used to be read as the next
    phrase's, whose own was read as the one after's, and Better was silent until Fire closed."""
    worker = tmp_path / "worker.py"
    worker.write_text(f"""
import json, pathlib, sys, time
import numpy as np
first = pathlib.Path(__file__).with_name("started")
again = first.exists()
first.touch()
print(json.dumps({{"event": "ready"}}), flush=True)
for line in sys.stdin:
    asked = json.loads(line)
    if not again and {fault!r} == "late":
        time.sleep(60)
    np.save(asked["out"], np.zeros(240, np.float32))
    print(json.dumps({{"id": asked["id"] if again else "another", "sample_rate": 24000}}), flush=True)
""")
    tts = cb.ChatterboxTTS(python_path=Path(sys.executable), worker_path=worker, startup_timeout_s=30, response_timeout_s=3)
    try:
        with pytest.raises((TimeoutError, RuntimeError)):
            tts.render("Heard you.", "ada", ref=worker)
        assert tts._process is None
        for _ in range(2):
            assert tts.render("Heard you.", "ada", ref=worker)[0].shape == (240,)
    finally:
        tts.close()
