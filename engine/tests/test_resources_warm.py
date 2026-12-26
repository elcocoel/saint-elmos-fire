"""The engine's warm-up (fire_engine/resources.py): a start on a Mac loads turn detection, off the event loop, and nothing
else; the ears and the voice load when a voice socket opens. The first press never waits for turn detection's library on
the loop: what the user said meanwhile was lost."""

from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace

import numpy as np
import pytest

from fire_engine import resources as resources_module
from fire_engine.boxes import receipts
from fire_engine.resources import Resources
from fire_engine.voice_id_controller import LOCAL_PRINCIPAL, VoiceIdController
from test_app import THROWAWAY, WS, _select, _ws_url, served  # noqa: F401  (the served app on a fake chat)
from voice import voice_id


@pytest.fixture
def loads(monkeypatch):
    """Turn detection's models stood in for: each load, and whether it held the event loop."""
    from voice import pipeline, vad

    seen: list[tuple[str, bool]] = []

    def stand_in(real, name):
        class Loaded(real):
            smoothed_prob = 0.0
            _session = None

            def __init__(self, *_args, **_settings):
                try:
                    asyncio.get_running_loop()
                    seen.append((name, True))
                except RuntimeError:
                    seen.append((name, False))

            def reset(self):
                pass

        for module in (vad, pipeline):
            monkeypatch.setattr(module, real.__name__, Loaded)

    stand_in(vad.SileroVAD, "vad")
    stand_in(vad.EndOfUtteranceDetector, "turn")
    return seen


def test_a_mac_loads_turn_detection_at_start_off_the_loop(loads, monkeypatch):
    monkeypatch.setattr(resources_module, "mlx_runtimes", lambda: True)
    monkeypatch.setattr(receipts, "box_status", lambda box_id, layout=None: receipts.Status("ready"))
    asyncio.run(Resources().warm())
    assert loads == [("vad", False), ("turn", False)]


def test_a_start_with_no_voice_installed_loads_nothing(loads, monkeypatch):
    monkeypatch.setattr(resources_module, "mlx_runtimes", lambda: True)
    monkeypatch.setattr(receipts, "box_status", lambda box_id, layout=None: receipts.Status("missing", "not here"))
    asyncio.run(Resources().warm())
    assert loads == []


def test_the_first_press_loads_turn_detection_off_the_loop(loads, served):  # noqa: F811
    """A press before the start-up warm is done, or right after the voice was installed."""
    client, *_ = served
    _select(client)
    with client.websocket_connect(_ws_url(THROWAWAY), headers=WS) as ws:
        assert ws.receive_json()["event"] == "state"
    assert loads[:2] == [("vad", False), ("turn", False)]


def test_start_up_warms_no_voice_on_a_mac_and_logs_no_traceback(loads, monkeypatch, caplog):
    """A voice loads when its socket opens: start-up preloads no Kokoro, installed or not."""
    from voice import speaker

    monkeypatch.setattr(resources_module, "mlx_runtimes", lambda: True)
    called = []
    monkeypatch.setattr(speaker, "preload", lambda *a: called.append(1))
    monkeypatch.setattr(receipts, "box_status", lambda box_id, layout=None: receipts.Status("ready"))
    resources = Resources()
    with caplog.at_level(logging.INFO, logger="fire_engine.resources"):
        asyncio.run(resources.warm())
    assert called == [] and resources.warm_status["kokoro"] == "idle"
    assert not any(r.exc_info for r in caplog.records) and not any(r.levelno >= logging.WARNING for r in caplog.records)


def test_the_models_that_hear_every_chunk_use_one_thread(tmp_path, monkeypatch):
    """With ONNX's own choice, a thread for each processor, the helpers spin between two chunks: more than two processors
    of a 4-processor Windows machine for as long as Fire listened."""
    from voice_behaviour_support import write_pvad, write_silero
    from voice import vad

    write_silero(tmp_path / "silero_vad.onnx")
    monkeypatch.setenv("FIRE_MODELS", str(tmp_path))
    monkeypatch.setattr(vad, "_ONNX_SESSION_CACHE", {})
    asyncio.run(resources_module.load_turn_detection())
    assert vad.SileroVAD().session.get_session_options().intra_op_num_threads == 1

    (tmp_path / "pvad").mkdir()
    write_pvad(tmp_path / "pvad")
    controller = VoiceIdController(send_json=None, state_root=tmp_path)
    voice_id.save_embedding(tmp_path, LOCAL_PRINCIPAL, np.ones((1, 192), dtype=np.float32))
    detector = SimpleNamespace(voice_id_strategy="voice_id", set_speaker_gate=lambda gate: setattr(detector, "gate", gate))
    assert controller.install_gate(detector) is True
    assert detector.gate._session.get_session_options().intra_op_num_threads == 1
