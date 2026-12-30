"""Every voice engine in the app: VoxCPM2, KittenTTS 2 mini and Fish Audio
Drama 3 as voice boxes beside Kokoro and Chatterbox, any ears with any voice, each engine's voices, the one worker, and
one heavy voice loaded at a time. Nothing here loads a model: the worker runs against a fake loader or a fake script."""

from __future__ import annotations

import io
import json
import sys
import textwrap
import types
import wave
from pathlib import Path

import numpy as np
import pytest

from conftest import FakeResources, dev_edition, run
from fire_engine import voice_engines as ve
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.layout import Layout
from fire_engine.chat_voices import ChatVoices, UnknownVoice

ENGINE = Path(__file__).resolve().parents[1]
TOOLS = ENGINE / "tools"


def _wav(path: Path, seconds: float = 0.2) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16_000)
        w.writeframes(b"\0\0" * int(16_000 * seconds))
    return path


@pytest.fixture
def vox(monkeypatch):
    """VoxCPM2 with three voices."""
    rows = [("EN-M-001", "Voice one", "en", "male"), ("PT-F-001", "Voice two", "pt", "female"), ("BR-F-001", "Voice three", "pt", "female")]
    voices = [{"id": f"voxcpm:VX-{code}", "name": name, "lang": lang, "gender": gender, "description": "", "ref": f"/none/{code}.wav"}
              for code, name, lang, gender in rows]
    monkeypatch.setattr(type(ve.ENGINES["voxcpm2"]), "voices", lambda self: voices)


@pytest.fixture
def chatterbox_folder(tmp_path, monkeypatch):
    folder = tmp_path / "chatterbox-voices"
    for name in ("en-ada", "en-ben"):
        _wav(folder / f"{name}.wav")
    monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(folder))
    return folder


#: KittenTTS 2 mini's presets at the box's revision, by language (its config.json): Fire's own Kitten voices are blends
#: of these (fire_engine/boxes/kitten_voices.json), offered only where every preset they blend is installed.
KITTEN_PRESETS = {
    "en": ["eleanor", "martha", "serena", "iris", "grace", "edith", "diana", "otis", "vincent", "max", "danny"],
    **{lang: natives + ["eleanor", "martha", "serena", "iris", "grace", "edith", "diana", "otis", "vincent"]
       for lang, natives in {"de": ["lena", "greta", "jonas", "felix"], "es": ["lucia", "carmen", "javier", "diego"],
                             "it": ["giulia", "chiara", "marco", "luca"], "pt": ["beatriz", "camila", "rafael", "thiago"],
                             "ru": ["anastasia", "natasha", "dmitri", "ivan"]}.items()},
    "hi": ["priya", "ananya", "arjun", "vikram"], "da": ["freja", "mads", "rasmus"], "fi": ["aino", "helmi", "eero", "juho", "ville"],
    "fr": ["camille", "chloe", "manon", "louis", "antoine", "julien", "mathis", "etienne"],
    "ja": ["yuki", "sakura", "haruka", "aoi", "haruto"], "ko": ["seoyeon", "minjun", "jihoon"],
    "nl": ["sanne", "fenna", "daan", "bram", "joris"], "sv": ["astrid", "elsa", "oskar"],
    "sw": ["zawadi", "neema", "baraka", "juma"], "tr": ["elif", "zeynep"],
}
KITTEN_CONFIG = {"voices": {lang: [{"key": k, "name": k.title(), "description": "Female 1"} for k in keys]
                            for lang, keys in KITTEN_PRESETS.items()}}
FIRE_KITTEN = json.loads(ve.KITTEN_VOICES.read_text())["languages"]
EN_FIRST = f"kitten:en.{FIRE_KITTEN['en'][0]['key']}"
DE_FIRST = f"kitten:de.{FIRE_KITTEN['de'][0]['key']}"


@pytest.fixture
def hub(tmp_path, monkeypatch):
    """A scratch Hugging Face cache, with Kitten's config at its recipe's revision."""
    cache = tmp_path / "hub"
    monkeypatch.setenv("HF_HUB_CACHE", str(cache))
    config = ve.snapshot("kitten") / "config.json"
    config.parent.mkdir(parents=True)
    config.write_text(json.dumps(KITTEN_CONFIG))
    return cache


@pytest.fixture
def fish_folder(tmp_path, monkeypatch):
    folder = tmp_path / "fish-voices"
    monkeypatch.setenv("FIRE_FISH_VOICES", str(folder))
    return folder


# ── the boxes ──────────────────────────────────────────────────────────────


def test_kitten_joins_the_recipes_pinned_with_its_venv_and_a_self_check():
    """Alpha's half of the next test: Kitten, the one of the three in every edition."""
    recipe = rc.load("kitten")
    assert "kitten" in rc.ORDER and recipe.venv == "kitten"
    assert recipe.kind == "voice" and recipe.check == {"kind": "speak", "phrase": "Ready.", "engine": "kitten"}
    assert all(f.get("sha256") and f.get("size") for f in recipe.files)
    assert all(len(f.get("rev", "x" * 40)) == 40 for f in recipe.files if f["source"] == "hf")
    assert 0.1e9 < sum(f["size"] for f in recipe.files if f.get("role") != "seed") < 0.2e9
    assert not any("voices_ja" in f["path"] or "voices_ko" in f["path"] for f in recipe.files)


@dev_edition("VoxCPM2 and Fish are the dev edition's boxes; Kitten's part runs in the test above")
def test_three_voice_boxes_join_the_recipes_each_pinned_with_its_venv_and_a_self_check():
    for box_id in ("voxcpm2", "kitten", "fish"):
        assert box_id in rc.ORDER
        recipe = rc.load(box_id)
        assert recipe.kind == "voice" and recipe.check == {"kind": "speak", "phrase": "Ready.", "engine": box_id}
        assert all(f.get("sha256") and f.get("size") for f in recipe.files)
        assert all(len(f.get("rev", "x" * 40)) == 40 for f in recipe.files if f["source"] == "hf")
    assert rc.load("voxcpm2").venv == "asr-latest" and rc.load("fish").venv == "asr-latest"
    assert rc.load("kitten").venv == "kitten"
    # Downloads, as the rows show them: VoxCPM2 2.3 GB, Kitten about 150 MB, Fish 23.8 GB (without the seeds).
    required = {b: sum(f["size"] for f in rc.load(b).files if f.get("role") != "seed") for b in ("voxcpm2", "kitten", "fish")}
    assert round(required["voxcpm2"] / 1e9, 1) == 2.3 and round(required["fish"] / 1e9, 1) == 23.8
    assert 0.1e9 < required["kitten"] < 0.2e9
    # Fish carries its licence; Kitten's Japanese and Korean voices aren't downloaded (their G2P fetches a dictionary).
    assert rc.load("fish").licences[0]["licence"] == "Fish Audio Community License"
    assert not any("voices_ja" in f["path"] or "voices_ko" in f["path"] for f in rc.load("kitten").files)


def test_kittens_venv_is_its_own_with_a_hashed_lock_that_ships_its_language_packages(monkeypatch, tmp_path):
    lock = rc.lock_path("kitten").read_text()
    for pin in ("kittenml==0.9.8", "onnxruntime==1.32.0", "en-core-web-sm @ https://", "misaki=="):
        assert pin in lock
    assert "--hash=sha256:" in lock
    layout = Layout.for_engine({})
    assert layout.venvs["kitten"] == layout.engine.parent / ".venv-kitten"
    moved = Layout.for_engine({"FIRE_KITTEN_PYTHON": str(tmp_path / "k" / "bin" / "python")})
    assert moved.venvs["kitten"] == tmp_path / "k"


# ── voice ids ──────────────────────────────────────────────────────────────


def test_a_voice_id_names_its_engine_by_its_prefix():
    assert ve.engine_of("af_heart") == "kokoro" and ve.engine_of(None) == "kokoro"
    assert ve.engine_of("chatterbox:en-ada") == "chatterbox"
    assert ve.engine_of("voxcpm:VX-EN-M-001") == "voxcpm2"
    assert ve.engine_of("kitten:en.eleanor") == "kitten"
    assert ve.engine_of("fish:me") == "fish"
    assert ve.clones("voxcpm2") and ve.clones("fish") and ve.clones("chatterbox")
    assert not ve.clones("kitten") and not ve.clones("kokoro")
    assert ve.HEAVY == {"chatterbox", "voxcpm2", "fish"}


# ── Kitten: Fire's own voices ──────────────────────────────────────────────


def test_kitten_offers_fires_own_voices_each_in_its_own_language(hub):
    ve.kitten_voices.cache_clear()
    kitten = ve.ENGINES["kitten"]
    voices = {v["id"]: v for v in kitten.voices()}
    # Fire's own voices, in the data's order; Japanese and Korean are left out here; Kitten's raw presets never show.
    assert list(voices) == [f"kitten:{lang}.{v['key']}" for lang, vs in FIRE_KITTEN.items() for v in vs]
    assert not any(voice_id.split(".")[-1] in KITTEN_PRESETS[voice_id.split(":")[1].split(".")[0]] for voice_id in voices)
    # No "/" in an id: it rides in a route's path (/api/voices/<id>/preview; the gate's sample was a 404 with one).
    assert not any("/" in voice_id for voice_id in voices)
    first = FIRE_KITTEN["de"][0]
    assert voices[DE_FIRST]["name"] == first["name"] and voices[DE_FIRST]["gender"] == first["sex"]
    assert voices[DE_FIRST]["description"] == ""
    assert kitten.languages == ve.KITTEN_SPEAKS and "ja" not in kitten.languages and len(kitten.languages) == 14
    # A voice speaks its own language, or another Kitten speaks with its accent; never one Kitten can't.
    en = FIRE_KITTEN["en"][0]
    blend = {"bases": en["bases"], "weights": en["weights"], "pull": en["pull"]}
    assert kitten.request(EN_FIRST, "de") == {"voice": en["key"], "voice_lang": "en", "lang": "de", "blend": blend,
                                              "speed": en["speed"], "gain_db": en["gain_db"]}
    assert kitten.request(EN_FIRST, "pl")["lang"] == "en"
    assert kitten.first_voice() == EN_FIRST


# ── the stores ─────────────────────────────────────────────────────────────


def test_each_new_engine_keeps_its_own_per_chat_choice_and_default_in_state(tmp_path, vox):
    stores = ve.stores(tmp_path)
    assert list(stores) == ["kokoro", "chatterbox", "voxcpm2", "kitten", "fish"]
    vox = stores["voxcpm2"]
    assert vox.default_voice() == "voxcpm:VX-EN-M-001"  # the first English voice until "All chats" says
    vox.set_default("voxcpm:VX-BR-F-001")
    assert json.loads((tmp_path / "chat_voices_voxcpm2_default.json").read_text()) == {"default": "voxcpm:VX-BR-F-001"}
    assert [row["id"] for row in vox.catalog() if row["default"]] == ["voxcpm:VX-BR-F-001"]
    vox.set("chat-1", "voxcpm:VX-PT-F-001")
    assert json.loads((tmp_path / "chat_voices_voxcpm2.json").read_text()) == {"chat-1": "voxcpm:VX-PT-F-001"}
    with pytest.raises(UnknownVoice):
        vox.set("chat-1", "voxcpm:VX-SV-F-002")
    with pytest.raises(UnknownVoice):
        vox.set("chat-1", "af_heart")
    # A phrase's voice: its own as it is, a Kokoro voice as it is (first spoken in Kokoro), anything else the default.
    assert vox.resolve("voxcpm:VX-PT-F-001") == "voxcpm:VX-PT-F-001" and vox.resolve("af_heart") == "af_heart"
    assert vox.resolve(None) == vox.resolve("chatterbox:en-ada") == "voxcpm:VX-BR-F-001"
    # Nothing goes into engine/models.
    assert not (ENGINE / "models" / "chat_voices_voxcpm2.json").exists()


def test_the_stores_handed_in_are_kept(tmp_path):
    kokoro = ChatVoices(tmp_path)
    stores = ve.stores(tmp_path, kokoro=kokoro)
    assert stores["kokoro"] is kokoro and stores["fish"].state_root == tmp_path


# ── one heavy voice at a time ──────────────────────────────────────────────


class _Proc:
    def __init__(self, alive=True):
        self.alive = alive

    def poll(self):
        return None if self.alive else 0


class _Tts:
    def __init__(self, alive=True):
        self._process = _Proc(alive)
        self.closed = False

    def close(self):
        self.closed = True
        self._process = None


def test_starting_a_heavy_voice_closes_the_other_heavy_ones_and_leaves_the_small_ones():
    resources = FakeResources()
    resources.siblings = {"chatterbox_tts": _Tts(), "fish_tts": _Tts(alive=False), "kitten_tts": _Tts(), "voxcpm2_tts": _Tts()}
    closed = ve.make_room(resources, "voxcpm2")
    assert closed == ["chatterbox"]
    assert resources.siblings["chatterbox_tts"].closed and not resources.siblings["voxcpm2_tts"].closed
    assert not resources.siblings["kitten_tts"].closed and not resources.siblings["fish_tts"].closed
    assert resources.warm_status["chatterbox_tts"] == "idle"
    assert ve.make_room(FakeResources(), "fish") == []  # no siblings at all


# ── the worker ─────────────────────────────────────────────────────────────


class _FakeModel:
    sample_rate = 48_000

    def __init__(self):
        self.calls = []

    def generate(self, text, **kwargs):
        self.calls.append((text, kwargs))
        yield types.SimpleNamespace(audio=np.ones(480, dtype=np.float32) * 0.1)


def test_the_worker_speaks_its_protocol(tmp_path, monkeypatch):
    sys.path.insert(0, str(TOOLS))
    import tts_worker

    model = _FakeModel()
    model.codec = types.SimpleNamespace(frame_length=2400)
    seen = []

    def loader(family, path):
        seen.append((family, path))
        return tts_worker.MlxVoice(family, model)

    out = tmp_path / "a.npy"
    stdin = io.StringIO(json.dumps({"id": "r1", "text": "Hello.", "ref": "/x/ref.wav", "ref_text": "words", "max_seconds": 1.5, "out": str(out)})
                        + "\n" + json.dumps({"id": "r2"}) + "\n")
    stdout = io.StringIO()
    monkeypatch.setitem(sys.modules, "mlx", types.SimpleNamespace(core=types.SimpleNamespace(random=types.SimpleNamespace(seed=lambda n: None))))
    monkeypatch.setitem(sys.modules, "mlx.core", sys.modules["mlx"].core)
    tts_worker.serve(family="fish", model="/m", loader=loader, warm={"ref": "/x/ref.wav", "ref_text": "w"},
                     stdin=stdin, stdout=stdout)
    lines = [json.loads(line) for line in stdout.getvalue().splitlines()]
    assert lines[0]["event"] == "ready" and lines[0]["family"] == "fish" and seen == [("fish", "/m")]
    assert lines[1] == {"id": "r1", "samples": 480, "sample_rate": 48_000, "render_s": lines[1]["render_s"]}
    assert np.load(out).shape == (480,)
    assert "error" in lines[2] and lines[2]["id"] == "r2"
    # The warm-up and the request, with Fish's reference and its words.
    assert model.calls[1] == ("Hello.", {"ref_audio": "/x/ref.wav", "ref_text": "words", "max_tokens": 30})


def test_the_worker_lets_a_kitten_voice_speak_another_kitten_language_with_its_accent():
    sys.path.insert(0, str(TOOLS))
    import tts_worker

    class Kitten:
        sample_rate = 24_000
        languages = ["en", "de"]

        def __init__(self):
            self.calls = []

        def resolve_voice(self, voice, language):
            return language, voice

        def frontend(self, text, lang):
            self.calls.append(("frontend", lang))
            return (["p1", "p2"], None)

        def _chunk(self, lang, key, phonemes, speed, keep_start):
            self.calls.append(("chunk", lang, key, phonemes, keep_start))
            return np.ones(100, dtype=np.float32)

        def generate(self, text, voice=None, language=None):
            self.calls.append(("generate", voice, language))
            return np.ones(50, dtype=np.float32)

    model = Kitten()
    voice = tts_worker.KittenVoice(model)
    samples, rate = voice.render({"text": "Guten Morgen.", "voice": "eleanor", "voice_lang": "en", "lang": "de"})
    # German phonemes in Eleanor's English style: two chunks and the gap between them.
    assert model.calls == [("frontend", "de"), ("chunk", "en", "eleanor", "p1", True), ("chunk", "en", "eleanor", "p2", False)]
    assert rate == 24_000 and samples.size == 200 + int(0.15 * 24_000)
    model.calls.clear()
    samples, _ = voice.render({"text": "Hello.", "voice": "eleanor", "voice_lang": "en", "lang": "en"})
    assert model.calls == [("generate", "eleanor", "en")] and samples.size == 50


FAKE_WORKER = textwrap.dedent('''
    import json, os, sys
    import numpy as np
    print(json.dumps({"event": "ready", "model": os.environ["FIRE_TTS_MODEL"],
                      "family": os.environ["FIRE_TTS_FAMILY"], "warm": os.environ.get("FIRE_TTS_WARM")}), flush=True)
    for line in sys.stdin:
        r = json.loads(line)
        if r.get("voice") == "boom":
            print(json.dumps({"id": r["id"], "error": "boom"}), flush=True)
            continue
        np.save(r["out"], np.full(2400, 0.2, dtype=np.float32))
        print(json.dumps({"id": r["id"], "samples": 2400, "sample_rate": 24000, "render_s": 0.01, "echo": r}), flush=True)
''')


def test_the_engines_client_starts_its_worker_once_and_renders_a_phrase(tmp_path, hub):
    worker = tmp_path / "fake_worker.py"
    worker.write_text(FAKE_WORKER)
    started = []
    kitten = ve.ENGINES["kitten"]
    tts = ve.WorkerTTS(kitten, python_path=Path(sys.executable), model=tmp_path / "snap", worker_path=worker,
                       on_start=lambda: started.append(1))
    try:
        samples, rate = tts.render("Hello.", EN_FIRST, "en")
        assert rate == 24_000 and samples.shape == (2400,) and started == [1]
        audio = tts.render_bytes("Hello again.", EN_FIRST, "de")
        assert audio[:4] == b"OggS" and started == [1]  # the same warm process
        with pytest.raises(ValueError):
            tts.render("Hi.", "kitten:fr.nobody", "fr")
    finally:
        tts.close()
    assert tts.status == "idle"


@pytest.mark.parametrize("fault", ["late", "another number"])
def test_a_phrase_without_its_answer_costs_only_itself(tmp_path, hub, fault):
    """As Better's (test_chatterbox.py): the worker that failed is ended and the next phrase starts a new one."""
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
    tts = ve.WorkerTTS(ve.ENGINES["kitten"], python_path=Path(sys.executable), model=tmp_path / "snap", worker_path=worker)
    tts.startup_timeout_s, tts.response_timeout_s = 30, 3
    try:
        with pytest.raises((TimeoutError, RuntimeError)):
            tts.render("Heard you.", EN_FIRST, "en")
        assert tts._process is None
        for _ in range(2):
            assert tts.render("Heard you.", EN_FIRST, "en")[0].shape == (240,)
    finally:
        tts.close()


# ── any ears with any voice ────────────────────────────────────────────────


def test_every_set_of_ears_speaks_with_every_new_engine():
    from fire_engine import chat_speech as cs
    from fire_engine.stacks import STACKS, served_pipeline_catalog, voice_engine_of

    for engine in ve.NEW:
        for ears, ears_box in cs.EARS_BOX.items():
            box = ve.pair_id(engine, ears)
            assert cs.BOXES[(ears, engine)] == box and cs.EARS_OF[box] == ears
            stack = STACKS[box]
            assert voice_engine_of(box) == engine and stack.listed
            assert stack.fire_recipe == STACKS[ears_box].fire_recipe
    assert STACKS["voxcpm2_unified_pvad"].label == "Nemotron Unified + VoxCPM2"
    assert STACKS["kitten_parakeet_pvad"].label == "Parakeet (newest) + KittenTTS 2 mini"
    assert STACKS["fish_whisper_pvad"].description.endswith("· Fish Audio Drama 3 4-bit voice")
    listed = {row["id"] for row in served_pipeline_catalog()}
    assert {"voxcpm2_unified_pvad", "kitten_whisper_pvad", "fish_parakeet_pvad"} <= listed
    # Kokoro's and Chatterbox's boxes keep their ids.
    assert cs.BOXES[("unified", "kokoro")] == "unified_pvad" and cs.BOXES[("unified", "chatterbox")] == "chatterbox_unified_pvad"


def test_a_paired_box_is_available_when_its_ears_and_its_voice_are(monkeypatch):
    from fire_engine.stacks import STACKS

    stack = STACKS["voxcpm2_unified_pvad"]
    ears = {"ok": True}
    monkeypatch.setattr(type(stack.ears), "availability", lambda self, voice=True: (ears["ok"], None if ears["ok"] else "no ears"))
    monkeypatch.setattr(type(ve.ENGINES["voxcpm2"]), "availability", lambda self: (False, "VoxCPM2 isn't downloaded"))
    assert stack.availability() == (False, "VoxCPM2 isn't downloaded")
    assert stack.availability(voice=False) == (True, None)
    ears["ok"] = False
    assert stack.availability() == (False, "no ears")


class _Inner:
    phrase_streaming = True

    def __init__(self):
        self.spoken = []
        self.closed = False

    async def transcribe(self, audio, sample_rate, language=None):
        return f"heard {language}"

    async def speak(self, text, *, generation, send_media, cancelled, voice_id=None, language=None):
        self.spoken.append((text, voice_id, language))
        return await send_media(b"kokoro", "audio/ogg", generation)

    async def cancel_speech(self):
        return None

    async def close(self):
        self.closed = True


def test_a_paired_session_hears_with_its_ears_and_speaks_with_its_engine(monkeypatch, tmp_path, vox):
    from fire_engine.stacks.voiced import VoicedSession

    rendered, sent, events = [], [], []

    async def render(self, resources, text, voice_id, language=None):
        rendered.append((text, voice_id, language))
        return b"OggS-vox"

    monkeypatch.setattr(type(ve.ENGINES["voxcpm2"]), "render_bytes", render)
    ve.stores(tmp_path)  # registers VoxCPM2's store: its default
    inner = _Inner()

    async def send_json(payload):
        events.append(payload)
        return True

    async def send_media(data, mime, generation):
        sent.append((data, generation))
        return True

    session = VoicedSession(inner, engine="voxcpm2", send_json=send_json, resources=FakeResources())
    assert session.phrase_streaming and run(session.transcribe(None, 16_000, "pt")) == "heard pt"
    assert run(session.speak("Olá.", generation=3, send_media=send_media, cancelled=lambda: False,
                             voice_id="voxcpm:VX-BR-F-001", language="pt"))
    assert rendered == [("Olá.", "voxcpm:VX-BR-F-001", "pt")] and sent == [(b"OggS-vox", 3)]
    assert any(e.get("event") == "metrics" for e in events)
    # No voice named: the engine's default. A Kokoro voice (a phrase first spoken in Kokoro): Kokoro speaks it.
    run(session.speak("Hi.", generation=4, send_media=send_media, cancelled=lambda: False))
    assert rendered[-1][1] == "voxcpm:VX-EN-M-001"
    run(session.speak("Hi.", generation=5, send_media=send_media, cancelled=lambda: False, voice_id="af_heart"))
    assert inner.spoken == [("Hi.", "af_heart", None)] and sent[-1] == (b"kokoro", 5)
    # Stopped before it was sent: withheld.
    assert not run(session.speak("Later.", generation=6, send_media=send_media, cancelled=lambda: True))
    assert len(sent) == 3
    run(session.close())
    assert inner.closed


def test_a_failed_render_is_a_recoverable_tts_fault(monkeypatch, tmp_path, vox):
    from fire_engine.stacks.voiced import VoicedSession

    async def render(self, resources, text, voice_id, language=None):
        return None

    monkeypatch.setattr(type(ve.ENGINES["voxcpm2"]), "render_bytes", render)
    events = []

    async def send_json(payload):
        events.append(payload)
        return True

    async def send_media(data, mime, generation):
        raise AssertionError("nothing to send")

    session = VoicedSession(_Inner(), engine="voxcpm2", send_json=send_json, resources=FakeResources())
    assert not run(session.speak("Hello.", generation=1, send_media=send_media, cancelled=lambda: False,
                                 voice_id="voxcpm:VX-EN-M-001"))
    assert events and events[0]["event"] == "pipeline_fault" and events[0]["stage"] == "tts" and events[0]["recoverable"]


# ── the picker's engine half ───────────────────────────────────────────────


@pytest.mark.usefixtures("every_language")
def test_the_picker_offers_the_new_engines_voices_with_their_languages(tmp_path, vox, hub, fish_folder):
    from fire_engine.chat_speech import ChatSpeech

    speech = ChatSpeech(ve.stores(tmp_path), tmp_path, available=lambda engine: True, hears=lambda ears: True)
    assert speech.engines() == ["kokoro", "chatterbox", "voxcpm2", "kitten", "fish"]
    by_id = {v["id"]: v for v in speech.voices()}
    assert by_id["voxcpm:VX-BR-F-001"]["engine"] == "voxcpm2" and by_id["voxcpm:VX-BR-F-001"]["clones"]
    assert by_id[DE_FIRST]["lang"] == "de" and not by_id[DE_FIRST]["clones"]
    assert not by_id["af_heart"]["clones"]
    # On a VoxCPM2 box: only VoxCPM2's voices, every language a chat can be in.
    assert {v["engine"] for v in speech.voices("voxcpm2_unified_pvad")} == {"voxcpm2"}
    assert len(speech.languages("voxcpm2_unified_pvad")) == 23
    assert [row["code"] for row in speech.languages("kitten_unified_pvad") if row["engines"]] == [
        "en", "es", "fr", "hi", "it", "pt", "da", "nl", "fi", "de", "ru", "sw", "sv", "tr"]
    # A chat's pick on that box speaks it, on the box its language's ears make.
    speech.choose("chat-1", "chat", base="voxcpm2_unified_pvad", language="pt", voice="voxcpm:VX-BR-F-001")
    now = speech.effective("chat-1", "voxcpm2_unified_pvad")
    assert (now.voice, now.engine, now.pipeline, now.own) == ("voxcpm:VX-BR-F-001", "voxcpm2", "voxcpm2_unified_pvad", True)
    sv = speech.effective("chat-2", "voxcpm2_unified_pvad")
    assert sv.engine == "voxcpm2" and sv.voice == "voxcpm:VX-EN-M-001"
    speech.choose("chat-3", "chat", base="voxcpm2_unified_pvad", language="sv")
    assert speech.effective("chat-3", "voxcpm2_unified_pvad").pipeline == "voxcpm2_whisper_pvad"
    # Back to the default: every engine's choice for the chat is cleared.
    speech.choose("chat-1", "chat", base="voxcpm2_unified_pvad", voice=None)
    assert speech.stores["voxcpm2"].get("chat-1") is None


def test_the_speech_log_names_the_voice_the_new_engine_speaks(tmp_path, vox):
    from fire_engine.chat_speech import ChatSpeech, SpeechVoices

    speech = ChatSpeech(ve.stores(tmp_path), tmp_path, available=lambda engine: True, hears=lambda ears: True)
    voices = SpeechVoices(speech, "voxcpm2_unified_pvad", "voxcpm2")
    assert voices.resolve("voxcpm:VX-PT-F-001") == "voxcpm:VX-PT-F-001"
    assert voices.resolve(None) == "voxcpm:VX-EN-M-001"


# ── Voice settings ─────────────────────────────────────────────────────────


def test_voice_settings_lists_kitten(monkeypatch):
    """Alpha's half of the next test: Kitten's row and its pair."""
    from fire_engine import voice_boxes as vb

    boxes = tuple(vb.Box(**{**box.__dict__, "installed": (lambda: True)}) for box in vb.BOX_LIST)
    monkeypatch.setattr(vb, "BOX_LIST", boxes)
    row = {row["id"]: row for row in vb.rows("unified_pvad", memory_gb=128)["boxes"]}["kitten"]
    assert row["kind"] == "voice" and row["tags"][:2] == ["Voice", "offline"] and row["size"] == "147 MB"
    assert row["licence"] is None
    listed = vb.rows("kitten_whisper_pvad", memory_gb=128)
    assert (listed["ears"], listed["voice"]) == ("whisper", "kitten")


@dev_edition("VoxCPM2, Fish and Kokoro are the dev edition's boxes; Kitten's row runs in the test above")
def test_voice_settings_lists_the_three_new_voices_with_fishs_licence_on_its_row(monkeypatch):
    from fire_engine import voice_boxes as vb

    boxes = tuple(vb.Box(**{**box.__dict__, "installed": (lambda: True)}) for box in vb.BOX_LIST)
    monkeypatch.setattr(vb, "BOX_LIST", boxes)
    rows = {row["id"]: row for row in vb.rows("unified_pvad", memory_gb=128)["boxes"]}
    for box_id in ("voxcpm2", "kitten", "fish"):
        assert rows[box_id]["kind"] == "voice" and rows[box_id]["tags"][:2] == ["Voice", "offline"]
    assert rows["voxcpm2"]["size"] == "2.3 GB" and rows["fish"]["size"] == "23.8 GB" and rows["kitten"]["size"] == "147 MB"
    assert rows["voxcpm2"]["select"] == "voxcpm2_unified_pvad" and rows["fish"]["select"] == "fish_unified_pvad"
    assert rows["fish"]["licence"] == "Fish Audio Community License: free under USD 500,000 a year in revenue."
    assert rows["voxcpm2"]["licence"] is None and rows["kokoro"]["licence"] is None
    # Fish needs 28 GB: a 32 GB Mac can't give it half its memory; a 64 GB one can. Advice, never a lock.
    small = {row["id"]: row for row in vb.rows("unified_pvad", memory_gb=32)["boxes"]}
    assert not small["fish"]["locked"] and "28 GB" in vb.memory_reason(vb.BY_ID["fish"], 32) and not small["voxcpm2"]["locked"]
    assert vb.memory_reason(vb.BY_ID["fish"], 64) is None
    # The chosen voice is marked on a paired box.
    listed = vb.rows("kitten_whisper_pvad", memory_gb=128)
    assert (listed["ears"], listed["voice"]) == ("whisper", "kitten")


@pytest.mark.usefixtures("every_language")
def test_a_sample_of_a_new_engines_voice_plays_through_the_route(tmp_path, hub, monkeypatch):
    """The voice picker's sample route (/api/voices/<id>/preview) for a voice of a new engine, in its own language."""
    from fastapi.testclient import TestClient

    import fire_engine.boxes.receipts as receipts
    from conftest import THROWAWAY, FakeOrcaChat
    from fire_engine.app import create_app
    from fire_engine.lane import ChatLane

    monkeypatch.setattr(receipts, "boxes_ready", lambda ids, layout=None: (True, None))
    rendered = []

    async def render(resources, text, voice_id, language=None):
        rendered.append((voice_id, text, language))
        return b"OggS-sample"

    monkeypatch.setattr(ve, "render_bytes", render)
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False, chat_voices=ChatVoices(tmp_path))
    origin = {"Origin": "http://127.0.0.1:8848"}
    with TestClient(guard, base_url="http://127.0.0.1:8848") as client:
        answer = client.get(f"/api/voices/{DE_FIRST.replace(':', '%3A')}/preview", headers=origin)
        assert answer.status_code == 200 and answer.content == b"OggS-sample"
        assert rendered[0][0] == DE_FIRST and rendered[0][1].startswith("Hallo")  # its own language's line
        assert client.get("/api/voices/kitten%3Afr.nobody/preview", headers=origin).status_code == 404
        listed = client.get("/api/voices?pipeline=kitten_unified_pvad", headers=origin).json()
        assert listed["default"] == EN_FIRST and len(listed["voices"]) == sum(map(len, FIRE_KITTEN.values()))


def test_voxcpm2_is_given_brackets_as_commas_and_only_voxcpm2():
    vox = ve.ENGINES["voxcpm2"]
    assert vox.model_text("What goes: notes (docs, briefs), old builds.") == "What goes: notes, docs, briefs, old builds."
    assert vox.model_text("(Aside) it works.") == "Aside, it works."
    assert vox.model_text("Fire (the app).") == "Fire, the app."
    assert ve.ENGINES["kitten"].model_text("a (b) c") == "a (b) c"


def test_voxcpm2_renders_with_its_settings_and_the_style_as_an_instruction(monkeypatch):
    sys.path.insert(0, str(Path(ve.__file__).resolve().parents[1] / "tools"))
    import tts_worker

    calls = []

    class Model:
        sample_rate = 48_000

        def generate(self, text, **kwargs):
            calls.append((text, kwargs))
            yield types.SimpleNamespace(audio=np.zeros(4, dtype=np.float32))

    monkeypatch.setitem(sys.modules, "mlx", types.SimpleNamespace(core=types.SimpleNamespace(random=types.SimpleNamespace(seed=lambda s: None))))
    monkeypatch.setitem(sys.modules, "mlx.core", sys.modules["mlx"].core)
    vox = ve.ENGINES["voxcpm2"]
    request = {"text": "Hello there.", "ref": "r.wav", "cfg": vox.CFG, "steps": vox.STEPS, "style": vox.STYLE}
    tts_worker.MlxVoice("voxcpm2", Model()).render(request)
    text, kwargs = calls[0]
    assert text == "Hello there."  # the style is the model's instruction, never part of the words
    assert kwargs["cfg_value"] == 1.7 and kwargs["inference_timesteps"] == 20 and kwargs["instruct"] == "Even and steady"
    assert "prompt_audio" not in kwargs
    tts_worker.MlxVoice("fish", Model()).render({"text": "Hi.", "ref": "r.wav", "ref_text": "x", "cfg": 1.7})
    assert "cfg_value" not in calls[1][1]


def test_voxcpm2_is_given_a_joined_piece_on_one_line():
    vox = ve.ENGINES["voxcpm2"]
    assert vox.model_text("Kitten's voices\nYes, it's done.\nOne, a list item.") == "Kitten's voices, Yes, it's done. One, a list item."
    assert vox.model_text("Three things changed:\nthe pieces are longer\nthe pace is steadier\nand it holds.") == (
        "Three things changed: the pieces are longer, the pace is steadier, and it holds.")


def test_voxcpm2_pieces_are_fires_phrases_joined_to_its_minimum_the_same_live_and_whole():
    from fire_engine.speech_text import JoinedPhraseStream
    from fire_engine.stacks.voiced import VoicedSession

    text = ("## Status\n\nDone. Both fixes are in.\n\nHere's what changed:\n- Brackets are read as commas now.\n"
            "- Lists keep their numbers.\n- Long replies stay clear to the end.\n\nOne thing is left. Want me to start?")

    def pieces(size, minimum=60):
        stream, out = JoinedPhraseStream(minimum), []
        for i in range(0, len(text), size):
            out += stream.feed(text[i:i + size])
        return out + stream.finish()

    whole = pieces(len(text))
    assert all(pieces(n) == whole for n in (1, 2, 5, 13))
    assert all(p in text for p in whole)                       # slices of the text: the speech log finds each one
    assert whole[0].startswith("## Status") and "Done." in whole[0]  # a heading joins what follows it
    assert all(len(p) >= 60 for p in whole[:-1]) and whole[-1].endswith("Want me to start?")
    stream = JoinedPhraseStream(500)
    assert stream.feed("One message. ") == [] and stream.finish() == ["One message."]  # a message end releases it
    session = VoicedSession(object(), engine="voxcpm2", send_json=None, resources=None)
    assert isinstance(session.phrase_stream(), JoinedPhraseStream)
    assert not isinstance(VoicedSession(object(), engine="kitten", send_json=None, resources=None).phrase_stream(),
                          JoinedPhraseStream)
