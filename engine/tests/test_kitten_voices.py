"""Fire's own Kitten voices: authored blends of KittenTTS 2 mini's presets, 4 to 8 a language
(``fire_engine/boxes/kitten_voices.json``), and the torch-free box they speak from.

The engine offers only these voices and
sends each one's blend, speed and gain, the worker mixes the style packs row by row, pulls them toward the language's
mean, speaks at the voice's speed and levels it, warms every language before it says it is ready, and takes the numpy
G2P when torch isn't in its venv. Nothing here loads the model, except the one BART check that skips without it."""

from __future__ import annotations

import io
import json
import os
import re
import sys
import types
from pathlib import Path

import numpy as np
import pytest

from fire_engine import voice_engines as ve
from fire_engine.boxes import recipes as rc

ENGINE = Path(__file__).resolve().parents[1]
TOOLS = ENGINE / "tools"
DATA = json.loads(ve.KITTEN_VOICES.read_text())

#: KittenTTS 2 mini's presets at the box's revision (its config.json), by language.
PRESETS = {
    "en": ["eleanor", "martha", "serena", "iris", "grace", "edith", "diana", "otis", "vincent", "max", "danny"],
    **{lang: natives + ["eleanor", "martha", "serena", "iris", "grace", "edith", "diana", "otis", "vincent"]
       for lang, natives in {"de": ["lena", "greta", "jonas", "felix"], "es": ["lucia", "carmen", "javier", "diego"],
                             "it": ["giulia", "chiara", "marco", "luca"], "pt": ["beatriz", "camila", "rafael", "thiago"],
                             "ru": ["anastasia", "natasha", "dmitri", "ivan"]}.items()},
    "hi": ["priya", "ananya", "arjun", "vikram"], "da": ["freja", "mads", "rasmus"],
    "fi": ["aino", "helmi", "eero", "juho", "ville"],
    "fr": ["camille", "chloe", "manon", "louis", "antoine", "julien", "mathis", "etienne"],
    "ja": ["yuki", "sakura", "haruka", "aoi", "haruto"], "ko": ["seoyeon", "minjun", "jihoon"],
    "nl": ["sanne", "fenna", "daan", "bram", "joris"], "sv": ["astrid", "elsa", "oskar"],
    "sw": ["zawadi", "neema", "baraka", "juma"], "tr": ["elif", "zeynep"],
}


@pytest.fixture
def full_hub(tmp_path, monkeypatch):
    """A scratch Hugging Face cache holding Kitten's config with every preset, at the recipe's revision."""
    monkeypatch.setenv("HF_HUB_CACHE", str(tmp_path / "hub"))
    config = ve.snapshot("kitten") / "config.json"
    config.parent.mkdir(parents=True)
    config.write_text(json.dumps({"type": "KITTEN2_TINY", "voices": {
        lang: [{"key": k, "name": k.title(), "description": "Female 1"} for k in keys] for lang, keys in PRESETS.items()}}))
    ve.kitten_voices.cache_clear()
    yield config
    ve.kitten_voices.cache_clear()


# ── the engine ─────────────────────────────────────────────────────────────


def test_kitten_offers_fires_own_voices_and_never_its_raw_presets(full_hub):
    kitten = ve.ENGINES["kitten"]
    offered = kitten.voices()
    expected = [f"kitten:{lang}.{v['key']}" for lang, voices in DATA["languages"].items() for v in voices]
    assert [v["id"] for v in offered] == expected
    assert not any(v["id"].split(".")[-1] in PRESETS[v["lang"]] for v in offered)
    assert kitten.first_voice() == f"kitten:en.{DATA['languages']['en'][0]['key']}"
    assert {v["gender"] for v in offered} == {"female", "male"}


def test_a_request_carries_the_voices_blend_speed_and_gain_and_the_warm_names_every_language(full_hub):
    kitten = ve.ENGINES["kitten"]
    first = DATA["languages"]["en"][0]
    voice_id = f"kitten:en.{first['key']}"
    request = kitten.request(voice_id, "de")
    assert request == {"voice": first["key"], "voice_lang": "en", "lang": "de",
                       "blend": {"bases": first["bases"], "weights": first["weights"], "pull": first["pull"]},
                       "speed": first["speed"], "gain_db": first["gain_db"]}
    assert kitten.request(voice_id, "pl")["lang"] == "en"  # a language Kitten can't speak: the voice's own
    warm = kitten.warm_request()
    assert warm["voice"] == first["key"] and warm["warm_languages"] == sorted(ve.KITTEN_SPEAKS)
    with pytest.raises(ValueError):
        kitten.request("kitten:en.eleanor", "en")  # the raw presets are gone


def test_the_box_lock_is_torch_free_and_hashed():
    lock = rc.lock_path("kitten").read_text()
    pins = dict(re.findall(r"^([A-Za-z0-9_.-]+)==(\S+)", lock, re.M))
    for gone in ("torch", "torchaudio", "transformers", "diffusers", "librosa", "s3tokenizer", "resemble-perth", "scipy"):
        assert gone not in pins, gone
    for kept in ("kittenml", "onnxruntime", "misaki", "spacy", "phonemizer", "espeakng-loader", "numpy", "num2words"):
        assert kept in pins, kept
    assert "en-core-web-sm @ https://" in lock
    entries = re.split(r"\n(?=\S)", lock.split("\n", 2)[2].strip())
    assert all("--hash=sha256:" in e for e in entries if not e.startswith("#"))


# ── the worker ─────────────────────────────────────────────────────────────


def _worker():
    sys.path.insert(0, str(TOOLS))
    import tts_worker

    return tts_worker


class PackModel:
    """Kitten's model as the worker uses it: packs per language file, the front end, one chunk at a time."""

    sample_rate = 24_000
    languages = ["en", "de"]

    def __init__(self):
        rows = np.arange(6, dtype=np.float32).reshape(3, 2)
        self.config = {"voices": {"en": [{"key": "a"}, {"key": "b"}, {"key": "c"}], "de": [{"key": "d"}]},
                       "languages": {"en": {"voices": "voices_en.npz"}, "de": {"voices": "voices_de.npz"}}}
        self._packs = {"voices_en.npz": {"a": rows, "b": rows + 10, "c": rows + 100}, "voices_de.npz": {"d": rows}}
        self.calls = []

    def _pack(self, lang, key):
        return self._packs[self.config["languages"][lang]["voices"]][key]

    def frontend(self, text, lang):
        self.calls.append(("frontend", text, lang))
        return (["p1", "p2"], None)

    def _chunk(self, lang, key, phonemes, speed, keep_start):
        style = self._pack(lang, key)
        self.calls.append(("chunk", lang, phonemes, speed, keep_start, style.copy()))
        return np.full(100, 0.1, dtype=np.float32)


def test_the_worker_mixes_the_packs_row_by_row_pulls_them_toward_the_mean_and_levels_the_voice():
    tts_worker = _worker()
    model = PackModel()
    voice = tts_worker.KittenVoice(model)
    blend = {"bases": ["a", "b"], "weights": [0.75, 0.25], "pull": 0.5}
    samples, rate = voice.render({"text": "Hello.", "voice": "x", "voice_lang": "en", "lang": "en",
                                  "blend": blend, "speed": 1.2, "gain_db": 6.0})
    rows = np.arange(6, dtype=np.float32).reshape(3, 2)
    mix = 0.75 * rows + 0.25 * (rows + 10)
    mean = (rows + (rows + 10) + (rows + 100)) / 3
    chunks = [c for c in model.calls if c[0] == "chunk"]
    assert [c[1:5] for c in chunks] == [("en", "p1", 1.2, True), ("en", "p2", 1.2, False)]
    assert np.allclose(chunks[0][5], 0.5 * mix + 0.5 * mean)
    assert rate == 24_000 and samples.size == 200 + int(0.15 * 24_000)
    assert np.isclose(samples.max(), 0.1 * 10 ** (6 / 20), rtol=1e-4)
    # Another language Kitten speaks: its phonemes, the voice's own packs; the blend is mixed once.
    model.calls.clear()
    voice.render({"text": "Hallo.", "voice": "x", "voice_lang": "en", "lang": "de", "blend": blend, "speed": 1.0, "gain_db": 0})
    assert model.calls[0] == ("frontend", "Hallo.", "de") and model.calls[1][1] == "en"
    assert len([k for k in model._packs["voices_en.npz"] if k.startswith("fire:")]) == 1
    # Never past -0.1 dBFS: a gain that would clip is held at the limit.
    loud, _ = voice.render({"text": "Hi.", "voice": "x", "voice_lang": "en", "lang": "en", "blend": blend, "gain_db": 30})
    assert np.isclose(np.abs(loud).max(), 0.99)


def test_the_worker_speaks_every_language_once_before_it_is_ready():
    tts_worker = _worker()
    model = PackModel()
    voice = tts_worker.KittenVoice(model)
    warm = {"voice": "x", "voice_lang": "en", "lang": "en", "blend": {"bases": ["a"], "weights": [1.0], "pull": 0.0},
            "speed": 1.0, "gain_db": 0.0, "warm_languages": ["de", "en", "pl"]}
    out = io.StringIO()
    tts_worker.serve(family="kitten", model="m", loader=lambda family, model_: voice, warm=warm, stdin=io.StringIO(""),
                     stdout=out)
    spoken = [c[2] for c in model.calls if c[0] == "frontend"]
    assert spoken == ["en", "de", "en"]  # the warm phrase, then each language Kitten has (not Polish)
    assert json.loads(out.getvalue().splitlines()[0])["event"] == "ready"


def test_without_torch_the_worker_takes_the_numpy_g2p(monkeypatch):
    tts_worker = _worker()
    import importlib.util

    installed = []
    real = importlib.util.find_spec
    monkeypatch.setattr(importlib.util, "find_spec", lambda name, *a: None if name == "torch" else real(name, *a))
    monkeypatch.setitem(sys.modules, "kitten_np_g2p", types.SimpleNamespace(install=lambda: installed.append(1)))
    monkeypatch.setitem(sys.modules, "kittenml", types.SimpleNamespace(KittenTTS=lambda model: PackModel()))
    voice = tts_worker.load("kitten", "/models/kitten")
    assert installed == [1] and isinstance(voice, tts_worker.KittenVoice)


def test_the_numpy_bart_says_what_kittenmls_torch_bart_says():
    """On the real model, where it is installed: the same phonemes as kittenml's own torch Fallback gave."""
    snapshot = ve.snapshot("kitten") / "g2p" / "g2p_bart_en_us"
    if not (snapshot / "model.safetensors").exists():
        pytest.skip("KittenTTS 2 mini isn't installed here")
    sys.path.insert(0, str(TOOLS))
    import kitten_np_g2p

    bart = kitten_np_g2p.NumpyBart(str(snapshot))
    cfg = bart.cfg
    g2i = {c: i for i, c in enumerate(cfg["grapheme_chars"]) if i > 3}
    i2p = {i: c for i, c in enumerate(cfg["phoneme_chars"]) if i > 3}

    def say(word):
        gen = bart.generate([1] + [g2i[c] for c in word] + [2], cfg["max_position_embeddings"])
        return "".join(i2p.get(t, "") for t in gen).replace("ɾ", "T").replace("ʔ", "t")

    expected = {"Kokoro": "kəkˈɔɹO", "Zyphra": "zˈIfɹə", "Orca": "ˈɔɹkə", "Codex": "kˈOdˌɛks",
                "loadProfile": "lˈOdpɹəfˌIl"}
    assert {w: say(w) for w in expected} == expected


def test_alpha_offers_every_voice_made_for_kitten_never_a_few_per_language(full_hub, tmp_path, monkeypatch):
    # Alpha offers every voice made, not about four per language; four languages' come with the language add-on.
    from fire_engine import editions, language_addon
    from fire_engine.chat_speech import ChatSpeech

    monkeypatch.setattr(editions, "current", lambda: "alpha")
    speech = ChatSpeech({"kitten": ve.EngineVoices(ve.ENGINES["kitten"], tmp_path)}, tmp_path,
                        available=lambda engine: True, hears=lambda ears: True)
    with language_addon.as_if(False):
        new = [v["id"] for v in speech.voices("kitten_unified_pvad")]
    with language_addon.as_if(True):
        listed = [v["id"] for v in speech.voices("kitten_unified_pvad")]
    assert sorted(new) == sorted(voice for voice in listed if voice.split(":")[1].split(".")[0] not in editions.add_on_languages())
    authored = [f"kitten:{lang}.{v['key']}" for lang, voices in DATA["languages"].items() for v in voices]
    assert sorted(listed) == sorted(authored) and len(listed) == 95
    english = [v for v in speech.voices("kitten_unified_pvad") if v["lang"] == "en"]
    assert len(english) == 8
