"""The two newest-ASR pipelines: the default's Fire recipe with only the transcription
model swapped, listed after the default, each with its own warm sibling worker."""

from __future__ import annotations

import asyncio
import importlib.util
import io
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

import fire_engine.stacks.newest_asr as newest
from conftest import THROWAWAY, FakeOrcaChat
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.resources import Resources
from fire_engine.stacks import STACKS, fire_recipe_for, resolve_stack, served_pipeline_catalog
from fire_engine.stacks.newest_asr import UNIFIED, PARAKEET_UNIFIED, NewestAsrSession, NewestAsrStack
from voice.speech_pipelines import resolve_speech_pipeline, speech_pipeline_catalog

SERVER = Path(__file__).resolve().parents[1]
NEW_IDS = ("parakeet_unified_pvad",)
BASE = "http://127.0.0.1:8848"


def _load_worker():
    spec = importlib.util.spec_from_file_location("mlx_asr_worker", SERVER / "tools" / "mlx_asr_worker.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ── catalog and recipe ──────────────────────────────────────────────────────


def test_listed_right_after_the_default_with_only_the_transcriber_swapped():
    rows = {row["id"]: row for row in served_pipeline_catalog()}
    # The Chatterbox voice box (tests/test_chatterbox.py) follows them.
    assert list(rows) == ["unified_pvad", "chatterbox_unified_pvad", "whisper_pvad", "chatterbox_whisper_pvad", *NEW_IDS,
                          "chatterbox_parakeet_pvad",
                          # every new voice engine on every set of ears (tests/test_voice_engines.py)
                          *[f"{e}_{ears}_pvad" for e in ("voxcpm2", "kitten", "fish")
                            for ears in ("unified", "whisper", "parakeet")]]
    default = {row["id"]: row for row in speech_pipeline_catalog()}["nemotron_pvad_candidate"]
    assert rows["parakeet_unified_pvad"]["label"] == "Parakeet (newest) + pVAD"
    for pipeline_id, transcriber in zip(NEW_IDS, ("parakeet",)):
        components = rows[pipeline_id]["components"]
        assert len(components) == len(default["components"])
        for mine, fires in zip(components, default["components"]):
            if fires["service"] == "transcription":
                assert mine == {"id": transcriber, "service": "transcription"}
            else:
                assert mine == fires


def test_each_runs_the_defaults_fire_recipe():
    for pipeline_id in NEW_IDS:
        stack = resolve_stack(pipeline_id)
        assert isinstance(stack, NewestAsrStack) and stack.id == pipeline_id
        assert stack.fire_recipe == "nemotron_pvad_candidate"
        assert fire_recipe_for(pipeline_id) == "nemotron_pvad_candidate"
        assert resolve_speech_pipeline(stack.fire_recipe).voice_id_strategy == "faithful_pvad"
    # Fire's own ids and unknown ids pass through unchanged
    assert fire_recipe_for("nemotron_pvad_candidate") == "nemotron_pvad_candidate"
    assert fire_recipe_for("gpt_realtime_mini") == "gpt_realtime_mini"
    assert fire_recipe_for("parakeet_kokoro") == "parakeet_kokoro"
    assert fire_recipe_for(None) is None
    assert resolve_stack(None) is STACKS["kitten_unified_pvad"]  # v1's ears with Kitten are the default (test_v1_ears.py)


def test_intake_config_for_a_new_pipeline_is_the_defaults_capture():
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, _app = create_app(port=8848, lane=lane, resources=_NullResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        default = client.get("/api/intake-config?speech_pipeline=nemotron_pvad_candidate").json()
        for pipeline_id in NEW_IDS:
            body = client.get(f"/api/intake-config?speech_pipeline={pipeline_id}").json()
            assert body["speech_pipeline"] == pipeline_id
            assert body["capture"] == default["capture"]
        listed = client.get("/api/speech-pipelines").json()
        assert listed["default"] == "kitten_unified_pvad"


class _NullResources:
    def __init__(self) -> None:
        self.mlx_lock = asyncio.Lock()
        self.warm_status = {}

    async def warm(self) -> None:
        return None

    def close(self) -> None:
        return None


# ── availability ────────────────────────────────────────────────────────────


def test_unavailable_with_a_reason_until_venv_worker_and_model_exist(monkeypatch, tmp_path):
    stack = NewestAsrStack(PARAKEET_UNIFIED)
    monkeypatch.setattr(newest, "asr_latest_python", lambda: tmp_path / "missing" / "python")
    ok, reason = stack.availability()
    assert not ok and "setup_asr_latest.sh" in reason and ".venv-asr-latest" in reason

    python = tmp_path / "python"
    python.write_text("")
    monkeypatch.setattr(newest, "asr_latest_python", lambda: python)
    model = tmp_path / "model"
    stack.asr = newest.NewestAsr(**{**PARAKEET_UNIFIED.__dict__, "model": str(model)})
    ok, reason = stack.availability()
    assert not ok and "not on this disk" in reason

    model.mkdir()
    (model / "config.json").write_text("{}")
    # The voice boxes (receipts.stack_ready) are a separate gate that reads this machine's model folders; a clean checkout has none.
    monkeypatch.setattr("fire_engine.boxes.receipts.stack_ready", lambda *a, **k: (True, None))
    assert stack.availability() == (True, None)


def test_a_hub_model_counts_only_when_it_is_in_the_local_cache(monkeypatch):
    monkeypatch.setattr(newest, "hf_cached", lambda repo, filename="config.json": repo == "present/model")
    assert newest.NewestAsr(**{**UNIFIED.__dict__, "model": "present/model"}).model_present()
    assert not newest.NewestAsr(**{**UNIFIED.__dict__, "model": "absent/model"}).model_present()


def test_a_sharded_checkpoint_counts_only_when_every_shard_has_arrived(monkeypatch, tmp_path):
    import huggingface_hub

    files = {"config.json": "{}", "model.safetensors.index.json": json.dumps(
        {"weight_map": {"a": "model-00001-of-00002.safetensors", "b": "model-00002-of-00002.safetensors"}}),
        "model-00001-of-00002.safetensors": ""}
    for name, text in files.items():
        (tmp_path / name).write_text(text)

    def lookup(repo_id, filename):
        path = tmp_path / filename
        return str(path) if path.is_file() else None

    monkeypatch.setattr(huggingface_hub, "try_to_load_from_cache", lookup)
    assert not newest.hf_cached("nvidia/some-model")  # the second shard is still downloading
    (tmp_path / "model-00002-of-00002.safetensors").write_text("")
    assert newest.hf_cached("nvidia/some-model")


def test_parakeet_stack_and_worker_use_the_configured_models_folder(tmp_path):
    code = (
        "import sys; sys.path.insert(0, 'tools'); "
        "from fire_engine.stacks.newest_asr import PARAKEET_UNIFIED; "
        "from asr_worker_parakeet_unified import MODEL; "
        "print(PARAKEET_UNIFIED.model); print(MODEL)"
    )
    for folder in (SERVER / "models", tmp_path):
        env = {**os.environ}
        if folder == tmp_path:
            env["FIRE_MODELS"] = str(folder)
        else:
            env.pop("FIRE_MODELS", None)
        actual = subprocess.check_output([sys.executable, "-c", code], cwd=SERVER, env=env, text=True).splitlines()
        assert actual == [str(folder / "parakeet-unified-en-0.6b-mlx")] * 2
    assert PARAKEET_UNIFIED.worker.is_file()


# ── the worker protocol ─────────────────────────────────────────────────────


class _Result:
    def __init__(self, text):
        self.text = text


class _Model:
    def __init__(self):
        self.calls = []

    def generate(self, path, **kwargs):
        self.calls.append((path, kwargs))
        if path == "boom.wav":
            raise ValueError("bad audio")
        return _Result(f"  heard {path}  ")


def test_worker_speaks_fires_json_lines_protocol():
    worker = _load_worker()
    model = _Model()
    loaded = {}

    def loader(ref, **kwargs):
        loaded.update(ref=ref, kwargs=kwargs)
        return model

    stdin = io.StringIO(
        json.dumps({"id": "a", "audio_path": "one.wav", "language": None}) + "\n"
        + json.dumps({"id": "b", "audio_path": "two.wav", "language": "en"}) + "\n"
        + json.dumps({"id": "c", "audio_path": "boom.wav"}) + "\n"
    )
    stdout = io.StringIO()
    assert worker.serve("some/model", load_kwargs={"strict": True}, generate_kwargs={"task": "asr"},
                        loader=loader, stdin=stdin, stdout=stdout) == 0
    lines = [json.loads(line) for line in stdout.getvalue().splitlines()]
    assert lines[0] == {"event": "ready", "model": "some/model"}
    assert lines[1] == {"id": "a", "text": "heard one.wav"}
    assert lines[2] == {"id": "b", "text": "heard two.wav"}
    assert lines[3] == {"id": "c", "error": "bad audio"}
    assert loaded == {"ref": "some/model", "kwargs": {"strict": True}}
    assert model.calls[0] == ("one.wav", {"task": "asr"})            # no language: the model's own default
    assert model.calls[1] == ("two.wav", {"task": "asr", "language": "en"})


def test_worker_warms_on_quiet_noise_before_it_says_ready():
    worker = _load_worker()
    model = _Model()
    stdout = io.StringIO()
    seen = []

    class Watching(_Model):
        def generate(self, path, **kwargs):
            seen.append((Path(path).is_file(), stdout.getvalue()))  # the file exists; nothing emitted yet
            return super().generate(path, **kwargs)

    model = Watching()
    worker.serve("m", warmup_seconds=(1, 2), loader=lambda ref, **kw: model,
                 stdin=io.StringIO(""), stdout=stdout)
    assert seen == [(True, ""), (True, "")]
    assert [Path(path).exists() for path, _ in model.calls] == [False, False]  # temporary files removed
    assert json.loads(stdout.getvalue()) == {"event": "ready", "model": "m"}


# ── session and warm siblings ───────────────────────────────────────────────


class _FakeTranscriber:
    def __init__(self, available=True):
        self.available = available
        self.python_path = Path("/nowhere/python")
        self.calls = 0
        self.closed = False

    def transcribe(self, audio, sample_rate=16_000, *, language=None):
        self.calls += 1
        return "hello there"

    def close(self):
        self.closed = True


def test_a_session_hears_through_its_own_sibling_and_speaks_as_the_default():
    async def run():
        resources = Resources()
        transcriber = _FakeTranscriber()
        session = NewestAsrSession(send_json=None, resources=resources, transcriber=transcriber, label="X")
        text = await session.transcribe(np.zeros(1600, dtype=np.float32), 16_000)
        assert text == "hello there" and transcriber.calls == 1
        assert session.phrase_streaming is True  # Kokoro per phrase, as the default
        missing = NewestAsrSession(send_json=None, resources=resources,
                                   transcriber=_FakeTranscriber(available=False), label="X")
        with pytest.raises(RuntimeError, match="setup_asr_latest.sh"):
            await missing.transcribe(np.zeros(10, dtype=np.float32), 16_000)

    asyncio.run(run())


def test_open_session_makes_one_sibling_warms_it_once_and_close_ends_it(monkeypatch):
    async def run():
        resources = Resources()
        stack = NewestAsrStack(PARAKEET_UNIFIED)
        made = []
        monkeypatch.setattr(stack, "make_transcriber", lambda: made.append(_FakeTranscriber()) or made[-1])
        await stack.open_session(send_json=None, resources=resources)
        await stack.open_session(send_json=None, resources=resources)
        await asyncio.sleep(0.05)
        assert len(made) == 1 and made[0].calls == 1
        assert resources.warm_status["parakeet_unified_pvad"] == "ready"
        resources.close()
        assert made[0].closed

    asyncio.run(run())
