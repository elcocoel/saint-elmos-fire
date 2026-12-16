"""The engine's warm-up (fire_engine/resources.py): a start preloads nothing on a Mac and logs no traceback; what a voice
uses loads when its socket opens."""

from __future__ import annotations

import asyncio
import logging

from fire_engine.boxes import receipts
from fire_engine.resources import Resources


def test_start_up_warms_nothing_on_a_mac_and_logs_no_traceback(monkeypatch, caplog):
    """What a voice uses loads when its socket opens: start-up preloads no Kokoro, installed or not."""
    from voice import speaker

    called = []
    monkeypatch.setattr(speaker, "preload", lambda *a: called.append(1))
    monkeypatch.setattr(receipts, "box_status", lambda box_id, layout=None: receipts.Status("ready"))
    resources = Resources()
    with caplog.at_level(logging.INFO, logger="fire_engine.resources"):
        asyncio.run(resources.warm())
    assert called == [] and resources.warm_status["kokoro"] == "idle"
    assert not any(r.exc_info for r in caplog.records) and not any(r.levelno >= logging.WARNING for r in caplog.records)
