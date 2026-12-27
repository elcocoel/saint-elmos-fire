"""v1's ears: Nemotron Unified ASR 0.6B 8-bit by
default, always told the chat's language, with Whisper large-v3-turbo for Swedish, Danish, Norwegian and Malay. Both are
stacks on the default's own Fire recipe (the same capture, Silero VAD, Smart Turn and pVAD turn-taking), so the chat's
language swaps the ears live on the same socket. Nemotron 3.5 leaves the default and is heard in Norwegian as ``nb``.
An existing pick (the user's Parakeet (newest) + Chatterbox) is never changed."""

from __future__ import annotations

import asyncio
import importlib.util
import io
import json
import sys
import types
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

import fire_engine.chatterbox as cb
from conftest import DEV_EDITION, THROWAWAY, FakeOrcaChat, FakeResources, FakeStack, FakeStackSession
from fire_engine import editions
from fire_engine import chat_speech as cs
from fire_engine import first_run as fr
from fire_engine import voice_boxes as vb
from fire_engine.app import create_app
from fire_engine.chat_speech import ChatSpeech
from fire_engine.chat_voices import ChatVoices
from fire_engine.chatterbox import ChatterboxVoices
from fire_engine.lane import ChatLane
from fire_engine.resources import Resources
from fire_engine.stacks import DEFAULT, STACKS, fire_recipe_for, resolve_stack, served_pipeline_catalog, voice_engine_of
from fire_engine.stacks.chatterbox import ChatterboxSession, ChatterboxStack
from fire_engine.stacks.pvad import PvadSession
from fire_engine.stacks.newest_asr import UNIFIED, WHISPER, NewestAsrSession, NewestAsrStack

SERVER = Path(__file__).resolve().parents[1]
PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
V1 = ("unified_pvad", "chatterbox_unified_pvad", "whisper_pvad", "chatterbox_whisper_pvad")


# ── the stacks ──────────────────────────────────────────────────────────────


def test_the_v1_ears_are_served_and_listed_on_the_defaults_fire_recipe():
    listed = [row["id"] for row in served_pipeline_catalog()]
    assert listed[:4] == list(V1)
    for pipeline in V1:
        stack = resolve_stack(pipeline)
        assert stack is STACKS[pipeline] and isinstance(stack, NewestAsrStack)
        # the same pVAD turn-taking as every other box: Fire's recipe, faithful pVAD
        assert stack.fire_recipe == fire_recipe_for(pipeline) == "nemotron_pvad_candidate"
    assert [voice_engine_of(p) for p in V1] == ["kokoro", "chatterbox", "kokoro", "chatterbox"]
    assert STACKS["chatterbox_unified_pvad"].asr is UNIFIED and STACKS["chatterbox_whisper_pvad"].asr is WHISPER
    labels = [STACKS[p].label for p in V1]
    assert labels == ["Nemotron Unified + pVAD", "Nemotron Unified + Chatterbox", "Whisper + pVAD", "Whisper + Chatterbox"]
    rows = {row["id"]: row for row in served_pipeline_catalog()}
    assert {"id": "nemotron_unified", "service": "transcription"} in rows["unified_pvad"]["components"]
    assert {"id": "whisper", "service": "transcription"} in rows["whisper_pvad"]["components"]


def test_unified_with_kitten_is_the_default_and_every_existing_box_stays_listed():
    """The default box is Nemotron Unified with Kitten, the light voice the first launch downloads; Unified
    with Kokoro stays a box to pick, like every box before it."""
    assert DEFAULT == "kitten_unified_pvad" and resolve_stack(None) is STACKS["kitten_unified_pvad"]
    assert STACKS[DEFAULT].ears is STACKS["unified_pvad"] and voice_engine_of(DEFAULT) == "kitten"
    listed = {row["id"] for row in served_pipeline_catalog()}
    assert {"kitten_unified_pvad", "unified_pvad"} <= listed
    # A stored pick the catalog doesn't list is dropped by the page (voice-preferences.tsx): every box stays.
    for kept in ("parakeet_unified_pvad", "chatterbox_parakeet_pvad"):
        assert kept in listed and kept in STACKS
    # Nemotron 3.5 and the 30B are gone: not served, not listed; a chat or setting still on one hears with Unified.
    for removed in ("nemotron_pvad_candidate", "nemotron_transcribe_pvad", "chatterbox_nemotron_pvad",
                    "chatterbox_nemotron_transcribe_pvad", "gpt_realtime_mini"):
        assert removed not in listed and removed not in STACKS
    assert cs.pipeline_for("nemotron_pvad_candidate", "en", "kokoro") == "unified_pvad"
    assert cs.pipeline_for("chatterbox_nemotron_pvad", "en", "chatterbox") == "chatterbox_unified_pvad"


def test_the_route_names_unified_with_kitten_as_the_default():
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, _ = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        assert client.get("/api/speech-pipelines").json()["default"] == "kitten_unified_pvad"


def test_the_workers_load_the_models_the_recipes_name():
    for asr, box in ((UNIFIED, "unified"), (WHISPER, "whisper")):
        recipe = json.loads((SERVER / "fire_engine" / "boxes" / "recipes" / f"{box}.json").read_text())
        assert asr.model == recipe["check"]["model"] == recipe["files"][0]["repo"]
        assert asr.box == box and asr.worker.is_file() and asr.worker.parent == SERVER / "tools"
        assert f'MODEL = "{asr.model}"' in asr.worker.read_text()
    assert UNIFIED.told_language and WHISPER.told_language


def test_the_unified_worker_entries_serve_their_model(monkeypatch):
    served = []
    fake = types.ModuleType("mlx_asr_worker")
    fake.serve = lambda model, **kw: served.append((model, kw)) or 0
    monkeypatch.setitem(sys.modules, "mlx_asr_worker", fake)
    monkeypatch.syspath_prepend(str(SERVER / "tools"))  # as a worker started by its path finds its neighbours
    for asr in (UNIFIED, WHISPER):
        spec = importlib.util.spec_from_file_location("__main__", asr.worker)
        with pytest.raises(SystemExit) as done:
            spec.loader.exec_module(importlib.util.module_from_spec(spec))
        assert done.value.code == 0
    assert [model for model, _ in served] == [UNIFIED.model, WHISPER.model]
    # Whisper keeps only what its own no-speech score calls speech; Unified stays silent on noise by itself (the matrix).
    assert served[1][1]["text_of"].__name__ == "heard" and "text_of" not in served[0][1]
    assert WHISPER.model == "mlx-community/whisper-large-v3-turbo-asr-8bit" and WHISPER.guard is UNIFIED


# ── Whisper's no-speech guard ───────────────────────────────────────────────


class _Ears:
    def __init__(self):
        self.available = True
        self.python_path = Path("/nowhere/python")
        self.asked: list = []

    def transcribe(self, audio, sample_rate=16_000, *, language=None):
        self.asked.append(language)
        return "hej"

    def close(self):
        pass


def _whisper_entry():
    sys.path.insert(0, str(SERVER / "tools"))
    try:
        return _tool("asr_worker_whisper")
    finally:
        sys.path.remove(str(SERVER / "tools"))


def test_whispers_own_no_speech_score_drops_a_segment_where_it_works():
    heard = _whisper_entry().heard
    seg = lambda text, nsp: {"text": f" {text}", "no_speech_prob": nsp, "avg_logprob": -0.2}  # noqa: E731
    result = lambda *segments: types.SimpleNamespace(text="".join(x["text"] for x in segments), segments=list(segments))  # noqa: E731
    assert heard(result(seg("Count to three please", 0.02), seg("Thank you.", 0.85))) == "Count to three please"
    assert heard(result(seg("Thank you.", 0.76))) == "" and heard(result()) == ""
    # turbo's score is about 0 on everything, so on turbo it keeps what Whisper wrote (the stack's guard decides)
    assert heard(result(seg("Thank you.", 7.6e-11))) == "Thank you."
    assert heard(types.SimpleNamespace(text=" Hello. ", segments=None)) == "Hello."


class _Guard(_Ears):
    def __init__(self, hears):
        super().__init__()
        self.hears = hears

    def transcribe(self, audio, sample_rate=16_000, *, language=None):
        self.asked.append(language)
        if self.hears == "boom":
            raise RuntimeError("the guard's worker died")
        return self.hears


def _whisper_session(whisper_says, guard):
    class Whisper(_Ears):
        def transcribe(self, audio, sample_rate=16_000, *, language=None):
            self.asked.append(language)
            return whisper_says

    return NewestAsrSession(send_json=None, resources=Resources(), transcriber=Whisper(),
                            label=WHISPER.label, told=True, guard=guard)


def test_whispers_words_on_what_unified_hears_as_no_speech_are_dropped():
    async def heard(whisper_says, guard, language=None):
        session = _whisper_session(whisper_says, guard)
        return await session.transcribe(np.zeros(1600, dtype=np.float32), 16_000, language=language)

    silent, hears = _Guard(""), _Guard("tack till")
    assert asyncio.run(heard("Textning.nu", silent, "sv")) == ""          # invented: Unified heard nothing
    assert asyncio.run(heard("Thank you.", silent)) == "" and silent.asked == ["sv", "en"]  # English is named too
    assert asyncio.run(heard("Tack, det var bra.", hears, "sv")) == "Tack, det var bra."  # speech: Whisper's words
    assert asyncio.run(heard("", silent, "sv")) == "" and silent.asked == ["sv", "en"]  # nothing heard: no check
    # A language Unified was never measured on: Whisper's words stand, unchecked.
    assert asyncio.run(heard("こんにちは", silent, "ja")) == "こんにちは" and silent.asked == ["sv", "en"]
    # No Unified on this Mac, or its worker failing: Whisper's words stand.
    assert asyncio.run(heard("Hej då.", None, "sv")) == "Hej då."
    assert asyncio.run(heard("Hej då.", _Guard("boom"), "sv")) == "Hej då."
    assert cs.UNIFIED_HEARS | {"da", "no", "ms"} >= __import__("fire_engine.stacks.newest_asr", fromlist=["x"]).GUARD_LANGUAGES


def test_the_whisper_boxes_bring_unifieds_worker_when_it_is_here(monkeypatch):
    async def scenario():
        resources = Resources()
        made = []
        monkeypatch.setattr(NewestAsrStack, "make_transcriber", lambda self: made.append(self.id) or _Ears())
        monkeypatch.setattr(NewestAsrStack, "availability", lambda self, voice=True: (self.id == "unified_pvad", None))
        session = await STACKS["whisper_pvad"].open_session(send_json=None, resources=resources)
        assert session._guard is resources.siblings["unified_pvad"]  # one Unified worker, the Unified box's own
        unified = await STACKS["unified_pvad"].open_session(send_json=None, resources=resources)
        assert unified._guard is None and made.count("unified_pvad") == 1
        monkeypatch.setattr(NewestAsrStack, "availability", lambda self, voice=True: (False, "not here"))
        assert STACKS["whisper_pvad"].guard_for(Resources()) is None
        await asyncio.sleep(0.05)

    asyncio.run(scenario())


def test_the_asr_worker_serves_the_text_its_entry_keeps():
    worker = _tool("mlx_asr_worker")
    model = types.SimpleNamespace(generate=lambda path, **kw: types.SimpleNamespace(text=" noise ", segments=[]))
    stdout = io.StringIO()
    worker.serve("m", loader=lambda ref, **kw: model, text_of=lambda result: "",
                 stdin=io.StringIO(json.dumps({"id": "a", "audio_path": "x.wav", "language": "sv"}) + "\n"), stdout=stdout)
    assert [json.loads(line) for line in stdout.getvalue().splitlines()][1] == {"id": "a", "text": ""}


def _noise_clips(folder: Path) -> list[Path]:
    """The recogniser matrix's seven kinds of no speech, made here (16 kHz): silence, hiss at -40 and -25 dB, rumble,
    mains hum, clicks and a breath."""
    import wave

    rate, rng = 16_000, np.random.default_rng(7)

    def secs(n):
        return np.arange(int(rate * n)) / rate

    def lowpass(x, k):
        return np.convolve(x, np.ones(k) / k, mode="same")

    clicks = np.zeros(int(rate * 2.0))
    clicks[rng.integers(0, clicks.size, 12)] = 0.6
    breath_env = np.sin(np.pi * secs(0.8) / 0.8) ** 2
    kinds = {
        "silence-2s": np.zeros(int(rate * 2.0)),
        "hiss-3s-40dB": rng.normal(0, 10 ** (-40 / 20), int(rate * 3.0)),
        "hiss-3s-25dB": rng.normal(0, 10 ** (-25 / 20), int(rate * 3.0)),
        "rumble-4s": 0.3 * lowpass(rng.normal(0, 1, int(rate * 4.0)), 400),
        "hum-1.5s": 0.05 * np.sin(2 * np.pi * 50 * secs(1.5)) + 0.02 * np.sin(2 * np.pi * 150 * secs(1.5)),
        "clicks-2s": clicks,
        "breath-0.8s": 0.08 * breath_env * (lowpass(rng.normal(0, 1, int(rate * 0.8)), 3) - lowpass(rng.normal(0, 1, int(rate * 0.8)), 40)),
    }
    paths = []
    for name, audio in kinds.items():
        path = folder / f"{name}.wav"
        with wave.open(str(path), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(rate)
            out.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())
        paths.append(path)
    return paths


def test_the_guard_on_noise_clips_with_the_real_models(tmp_path):
    """The real Whisper and Unified workers through the Whisper session: seven noise clips, in English and in Swedish
    (where Whisper writes subtitle credits), come back as nothing, and speech word for word."""
    import wave

    from fire_engine.stacks.newest_asr import asr_latest_python

    if not asr_latest_python().is_file() or not WHISPER.model_present() or not UNIFIED.model_present():
        pytest.skip("needs .venv-asr-latest, Whisper turbo 8-bit and Nemotron Unified in the local cache")

    def clip(path):
        with wave.open(str(path), "rb") as w:
            return np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768.0

    whisper, unified = NewestAsrStack(WHISPER).make_transcriber(), NewestAsrStack(UNIFIED).make_transcriber()
    session = NewestAsrSession(send_json=None, resources=Resources(), transcriber=whisper,
                               label=WHISPER.label, told=True, guard=unified)
    noise = _noise_clips(tmp_path)

    async def scenario():
        heard = {(path.stem, language): await session.transcribe(clip(path), 16_000, language=language)
                 for path in noise for language in (None, "sv")}
        raw = {path.stem: whisper.transcribe(clip(path), 16_000, language="sv") for path in noise}
        speech = await session.transcribe(clip(SERVER / "fire_engine" / "boxes" / "samples" / "check.wav"), 16_000)
        return heard, raw, speech

    try:
        heard, raw, speech = asyncio.run(scenario())
    finally:
        whisper.close()
        unified.close()
    print("Whisper alone on the noise, in Swedish:", raw)
    assert heard == {key: "" for key in heard}, heard
    assert "ready" in speech.lower() and "listen" in speech.lower(), speech


# ── always told the language ────────────────────────────────────────────────


def test_the_v1_ears_are_always_told_the_chats_language_english_included():
    async def scenario():
        for asr in (UNIFIED, WHISPER):
            ears = _Ears()
            session = NewestAsrSession(send_json=None, resources=Resources(), transcriber=ears,
                                       label=asr.label, told=asr.told_language)
            await session.transcribe(np.zeros(1600, dtype=np.float32), 16_000)  # English: the pipeline names none
            await session.transcribe(np.zeros(1600, dtype=np.float32), 16_000, language="sv")
            assert ears.asked == ["en", "sv"], asr.id
        # Parakeet (newest) is heard as before: English names nothing.
        ears = _Ears()
        session = NewestAsrSession(send_json=None, resources=Resources(), transcriber=ears, label="P")
        await session.transcribe(np.zeros(1600, dtype=np.float32), 16_000)
        assert ears.asked == [None]

    asyncio.run(scenario())


def test_chatterbox_on_the_v1_ears_is_told_the_language_too(monkeypatch):
    async def scenario():
        resources = Resources()
        stack = STACKS["chatterbox_whisper_pvad"]
        ears = _Ears()
        monkeypatch.setattr(stack, "make_transcriber", lambda: ears)
        monkeypatch.setattr(cb, "tts_for", lambda res: types.SimpleNamespace(warm_in_background=lambda on_status=None: None))
        session = await stack.open_session(send_json=None, resources=resources)
        assert isinstance(session, ChatterboxSession)
        await session.transcribe(np.zeros(1600, dtype=np.float32), 16_000)
        await asyncio.sleep(0.05)  # the worker's warm-up, in the background
        # the same worker as Whisper's own Kokoro box; the turn named English (the warm-up's silence names nothing)
        assert sorted(ears.asked, key=str) == [None, "en"] and resources.siblings["whisper_pvad"] is ears

    asyncio.run(scenario())


def test_what_each_set_of_ears_hears_is_the_matrixs():
    assert cs.HEARS["unified"] == cs.UNIFIED_HEARS and {"da", "no", "ms"}.isdisjoint(cs.UNIFIED_HEARS)
    assert {"en", "pt", "es", "fr", "de", "it", "nl", "pl", "fi", "sv"} <= cs.UNIFIED_HEARS
    assert cs.HEARS["whisper"] == frozenset(cs.BY_CODE) and cs.WHISPER_FOR == {"sv", "da", "no", "ms"}


# ── the chat's language picks the ears ──────────────────────────────────────


@pytest.fixture
def voices_dir(tmp_path, monkeypatch):
    folder = tmp_path / "chatterbox-voices"
    folder.mkdir()
    for name in ("en-ada", "sv-maja"):
        (folder / f"{name}.wav").write_bytes(b"RIFF")
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(folder))
    return folder


def _speech(tmp_path, here=("unified", "whisper", "nemotron", "parakeet")):
    stores = {"kokoro": ChatVoices(tmp_path), "chatterbox": ChatterboxVoices(tmp_path)}
    return ChatSpeech(stores, tmp_path, available=lambda engine: True, hears=lambda ears: ears in here)


@pytest.mark.usefixtures("every_language")
def test_a_swedish_chat_uses_whisper_and_an_english_one_unified(tmp_path, voices_dir):
    speech = _speech(tmp_path)
    assert speech.effective(THROWAWAY, "unified_pvad").pipeline == "unified_pvad"
    assert speech.effective(THROWAWAY, "chatterbox_unified_pvad").pipeline == "chatterbox_unified_pvad"
    speech.choose(THROWAWAY, "chat", language="sv", base="chatterbox_unified_pvad")
    swedish = speech.effective(THROWAWAY, "chatterbox_unified_pvad")
    assert (swedish.language, swedish.pipeline, swedish.engine) == ("sv", "chatterbox_whisper_pvad", "chatterbox")
    assert swedish.voice == "chatterbox:sv-maja"  # the voice recorded in Swedish
    for language, ears in (("da", "whisper"), ("no", "whisper"), ("ms", "whisper"), ("ja", "whisper"),
                           ("de", "unified"), ("pt", "unified"), ("fi", "unified"), ("en", "unified")):
        speech.choose(THROWAWAY, "chat", language=language, base="chatterbox_unified_pvad")
        want = cs.BOXES[(ears, "chatterbox")]
        assert speech.effective(THROWAWAY, "chatterbox_unified_pvad").pipeline == want, language
    # with no setting for the user: the language alone, the box chosen stays the same
    assert cs.pipeline_for("unified_pvad", "sv", "kokoro") == "whisper_pvad"
    assert cs.pipeline_for("unified_pvad", "en", "chatterbox") == "chatterbox_unified_pvad"


def test_whisper_picked_in_voice_settings_hears_every_chat(tmp_path, voices_dir):
    speech = _speech(tmp_path)
    assert speech.effective(THROWAWAY, "whisper_pvad").pipeline == "whisper_pvad"
    speech.choose(THROWAWAY, "chat", language="de", base="chatterbox_whisper_pvad")
    assert speech.effective(THROWAWAY, "chatterbox_whisper_pvad").pipeline == "chatterbox_whisper_pvad"


@pytest.mark.usefixtures("every_language")
def test_without_whisper_swedish_falls_back_to_unified_and_its_gaps_are_not_offered(tmp_path, voices_dir):
    speech = _speech(tmp_path, here=("unified",))
    codes = {row["code"] for row in speech.languages("chatterbox_unified_pvad")}
    assert {"en", "sv", "de", "pt"} <= codes and not codes & {"da", "no", "ms", "ja"}
    speech.choose(THROWAWAY, "chat", language="sv", base="chatterbox_unified_pvad")
    assert speech.effective(THROWAWAY, "chatterbox_unified_pvad").pipeline == "chatterbox_unified_pvad"
    # Only Whisper here (a Swedish first run): an English chat is heard by Whisper.
    (tmp_path / "w").mkdir()
    only_whisper = _speech(tmp_path / "w", here=("whisper",))
    assert only_whisper.effective(THROWAWAY, "unified_pvad").pipeline == "whisper_pvad"
    assert len(only_whisper.languages("chatterbox_unified_pvad")) == 23


def test_parakeet_hears_english_and_v1s_ears_every_other_language(tmp_path, voices_dir):
    # The pick: Parakeet (newest) + Chatterbox. English stays Parakeet's; Parakeet hears nothing else, so every other
    # language is heard as on v1's box (Swedish by Whisper, German by Unified), and offered as there.
    speech = _speech(tmp_path)
    assert speech.effective(THROWAWAY, "chatterbox_parakeet_pvad").pipeline == "chatterbox_parakeet_pvad"
    for language, ears in (("sv", "whisper"), ("de", "unified"), ("ja", "whisper"), ("en", "parakeet")):
        speech.choose(THROWAWAY, "chat", language=language, base="chatterbox_parakeet_pvad")
        assert speech.effective(THROWAWAY, "chatterbox_parakeet_pvad").pipeline == cs.BOXES[(ears, "chatterbox")], language
    assert speech.effective(THROWAWAY, "whisper_pvad").pipeline == "whisper_pvad"
    assert {row["code"] for row in speech.languages("chatterbox_parakeet_pvad")} == {
        row["code"] for row in speech.languages("chatterbox_unified_pvad")}
    assert cs.pipeline_for("parakeet_unified_pvad", "sv", "kokoro") == "whisper_pvad"
    assert cs.pipeline_for("parakeet_unified_pvad", "en", "kokoro") == "parakeet_unified_pvad"
    # Picked before its download lands: English is heard by Unified meanwhile, never refused.
    (tmp_path / "p").mkdir()
    waiting = _speech(tmp_path / "p", here=("unified", "whisper"))
    assert waiting.effective(THROWAWAY, "chatterbox_parakeet_pvad").pipeline == "chatterbox_unified_pvad"
    # The first run keeps it too (it is installed, hears English and speaks it).
    present = {box.id: True for box in vb.BOX_LIST}
    english = fr.set_for("en", 128, pipeline="chatterbox_parakeet_pvad", installed=present)
    assert (english["ears"], english["voice"], english["current"]) == ("parakeet", "chatterbox", True)


def test_a_live_socket_swaps_to_whisper_when_its_chat_turns_swedish(tmp_path, voices_dir, monkeypatch):
    import fire_engine.app as app_module
    import fire_engine.stacks as stacks_module

    monkeypatch.setattr(cb, "availability", lambda: (True, None))
    monkeypatch.setattr(cs, "_ears_installed", lambda ears: True)

    def fake(pipeline_id):
        stack = FakeStack("nemotron_pvad_candidate", session=FakeStackSession())
        stack.id = pipeline_id
        return stack

    served = {pid: fake(pid) for pid in ("unified_pvad", "whisper_pvad", "chatterbox_unified_pvad", "chatterbox_whisper_pvad")}
    lookup = lambda sid: served.get((sid or "unified_pvad").lower())  # noqa: E731
    monkeypatch.setattr(app_module, "resolve_stack", lookup)
    monkeypatch.setattr(stacks_module, "resolve_stack", lookup)
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False, chat_voices=ChatVoices(tmp_path))
    with TestClient(guard, base_url=BASE) as c:
        assert c.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN).status_code == 200
        url = f"/api/ws?instance={THROWAWAY}&conversation_id={THROWAWAY}&speech_pipeline=chatterbox_unified_pvad"
        with c.websocket_connect(url, headers={"Origin": BASE, "Host": f"127.0.0.1:{PORT}"}) as ws:
            assert ws.receive_json()["event"] == "state"
            pipeline = app.state.voice.pipeline
            assert pipeline.stack_id == "chatterbox_unified_pvad"
            chose = c.post(f"/api/chats/{THROWAWAY}/speech?pipeline=chatterbox_unified_pvad",
                           json={"scope": "chat", "language": "sv"}, headers=ORIGIN).json()
            assert chose["pipeline"] == "chatterbox_whisper_pvad"
            assert app.state.voice.pipeline is pipeline and pipeline.stack_id == "chatterbox_whisper_pvad"
            c.post(f"/api/chats/{THROWAWAY}/speech?pipeline=chatterbox_unified_pvad",
                   json={"scope": "chat", "language": "en"}, headers=ORIGIN)
            assert pipeline.stack_id == "chatterbox_unified_pvad"


# ── Voice settings ──────────────────────────────────────────────────────────


@pytest.fixture
def every_box(monkeypatch):
    boxes = tuple(vb.Box(**{**box.__dict__, "installed": (lambda: True)}) for box in vb.BOX_LIST)
    monkeypatch.setattr(vb, "BOX_LIST", boxes)
    monkeypatch.setattr(vb, "BY_ID", {box.id: box for box in boxes})


def test_unified_and_whisper_are_boxes_with_true_copy(every_box):
    listed = vb.rows(None, memory_gb=16)
    rows = {row["id"]: row for row in listed["boxes"]}
    every = ["unified", "whisper", "parakeet", "kitten", "kokoro", "chatterbox", "voxcpm2", "fish"]
    # in the queue's order (tiers.py); alpha lists none of the dev edition's boxes
    assert [row["id"] for row in listed["boxes"]] == [box for box in every if editions.allows_box(box)]
    assert (listed["ears"], listed["voice"]) == ("unified", "kitten")  # a fresh install: Unified + Kitten
    assert rows["unified"]["selected"] and rows["kitten"]["selected"] and "nemotron" not in rows
    assert rows["kitten"]["tags"] == ["Voice", "offline", "recommended"]
    if DEV_EDITION:  # Kokoro is the dev edition's
        assert not rows["kokoro"]["selected"] and rows["kokoro"]["tags"] == ["Voice", "offline"]  # a row to pick
    assert rows["unified"]["tags"] == ["Ears", "offline", "recommended"] and rows["whisper"]["tags"] == ["Ears", "offline"]
    assert (rows["unified"]["label"], rows["unified"]["size"]) == ("Nemotron Unified", "744 MB")
    assert (rows["whisper"]["label"], rows["whisper"]["size"]) == ("Whisper (turbo)", "868 MB")  # 8-bit
    assert "Swedish, Danish, Norwegian and Malay" in rows["unified"]["line"] and "1.3 GB of memory" in rows["unified"]["line"]
    assert "Swedish, Danish, Norwegian, Malay" in rows["whisper"]["line"] and "2.2 GB of memory" in rows["whisper"]["line"]
    assert not any("all 23" in row["line"] for row in listed["boxes"])
    assert rows["whisper"]["select"] == "kitten_whisper_pvad" and rows["chatterbox"]["select"] == "chatterbox_unified_pvad"
    assert vb.rows("chatterbox_whisper_pvad", memory_gb=16)["ears"] == "whisper"
    assert not any(row["locked"] for row in vb.rows(None, memory_gb=8)["boxes"] if row["kind"] == "ears")


# ── the first run ───────────────────────────────────────────────────────────


@pytest.fixture
def nothing_installed(monkeypatch):
    boxes = tuple(vb.Box(**{**box.__dict__, "installed": (lambda: False)}) for box in vb.BOX_LIST)
    monkeypatch.setattr(vb, "BOX_LIST", boxes)
    monkeypatch.setattr(vb, "BY_ID", {box.id: box for box in boxes})


def _set(code, memory, pipeline=None):
    rows = {row["code"]: row for row in fr.plan({"chip": "Apple M4", "memoryGb": memory, "languages": ["en-US"]},
                                                 pipeline=pipeline)["languages"]}
    found = rows[code]["set"]
    return found["ears"], found["voice"], found["pipeline"]


@pytest.mark.usefixtures("every_language")
def test_a_fresh_install_and_the_first_run_take_unified_and_the_voice_that_fits(nothing_installed):
    assert _set("en", 16) == ("unified", "chatterbox", "chatterbox_unified_pvad")
    assert _set("en", 8) == ("unified", "kitten", "kitten_unified_pvad")  # Chatterbox doesn't fit 8 GB: the light voice
    assert _set("de", 16) == ("unified", "chatterbox", "chatterbox_unified_pvad")
    assert _set("sv", 16) == ("whisper", "chatterbox", "chatterbox_whisper_pvad")
    assert _set("da", 16) == ("whisper", "kitten", "kitten_whisper_pvad")  # Better has no Danish voice: Kitten's
    assert _set("es", 8) == ("unified", "kitten", "kitten_unified_pvad")
    assert _set("da", 8) == ("whisper", "kitten", "kitten_whisper_pvad")  # Kitten speaks Danish; Kokoro never did
    # The engine's default box, nothing installed, is not kept as it is: the set is downloaded.
    assert _set("en", 16, pipeline="kitten_unified_pvad")[0] == "unified"


# ── MLX's buffer cache, capped in the voice workers ─────────────────────────


class _MX(types.ModuleType):
    def __init__(self):
        super().__init__("mlx.core")
        self.calls = []

    def set_cache_limit(self, n):
        self.calls.append(("cache", n))
        return 0

    def set_memory_limit(self, n):
        self.calls.append(("memory", n))
        return 0


def _fake_mlx(monkeypatch) -> _MX:
    mx = _MX()
    mlx = types.ModuleType("mlx")
    mlx.core = mx
    monkeypatch.setitem(sys.modules, "mlx", mlx)
    monkeypatch.setitem(sys.modules, "mlx.core", mx)
    return mx


def _tool(name: str):
    spec = importlib.util.spec_from_file_location(name, SERVER / "tools" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_each_voice_worker_caps_mlxs_buffer_cache(monkeypatch):
    half = int(0.5 * 1024**3)
    mx = _fake_mlx(monkeypatch)
    _tool("mlx_asr_worker").cap_cache()
    _tool("chatterbox_worker").cap_cache()
    assert mx.calls == [("cache", half), ("cache", half)]
    monkeypatch.setenv("FIRE_MLX_CACHE_GB", "1")
    _tool("chatterbox_worker").cap_cache()
    assert mx.calls[-1] == ("cache", 1024**3)


def test_the_asr_worker_caps_the_cache_before_it_loads(monkeypatch):
    mx = _fake_mlx(monkeypatch)
    worker = _tool("mlx_asr_worker")
    order = []
    stt = types.ModuleType("mlx_audio.stt")
    stt.load = lambda ref, **kw: order.append(("load", list(mx.calls))) or types.SimpleNamespace(generate=None)
    monkeypatch.setitem(sys.modules, "mlx_audio", types.ModuleType("mlx_audio"))
    monkeypatch.setitem(sys.modules, "mlx_audio.stt", stt)
    worker.serve("m", stdin=io.StringIO(""), stdout=io.StringIO())
    assert order == [("load", [("cache", int(0.5 * 1024**3))])]


def test_the_engine_caps_the_cache_where_kokoro_speaks(monkeypatch):
    import fire_engine.stacks.pvad as nemotron_pvad
    from fire_engine import speech_text

    mx = _fake_mlx(monkeypatch)
    monkeypatch.setattr(nemotron_pvad, "_cache_capped", False)
    order = []
    monkeypatch.setattr(speech_text, "render_kokoro_bytes", lambda text, **kw: order.append(list(mx.calls)) or b"OggS")

    async def scenario():
        sent = []

        async def send_json(frame):
            return True

        async def send_media(data, mime, generation):
            sent.append(data)
            return True

        session = PvadSession(send_json=send_json, resources=Resources())
        for text in ("Hello there.", "Again."):
            await session.speak(text, generation=1, send_media=send_media, cancelled=lambda: False)
        return sent

    assert asyncio.run(scenario()) == [b"OggS", b"OggS"]
    # capped once, before the first phrase rendered
    assert order == [[("cache", int(0.5 * 1024**3))], [("cache", int(0.5 * 1024**3))]]
