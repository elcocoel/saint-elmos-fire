"""A request that fails in a way nobody foresaw answers in words the window can show (app.py's last handler): a full
disk says so, anything else that it didn't work; the exception itself stays in the log."""
from __future__ import annotations

import errno

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeOrcaChat, FakeResources
from fire_engine.app import create_app
from fire_engine.boxes import said
from fire_engine.lane import ChatLane


@pytest.fixture
def ask(monkeypatch, tmp_path):
    monkeypatch.setenv("FIRE_DIR", str(tmp_path))

    def run(err: Exception):
        guard, app = create_app(port=8848, lane=ChatLane(FakeOrcaChat(), allowed={THROWAWAY}), resources=FakeResources(), warm=False)

        @app.get("/api/test/fails")
        async def fails():
            raise err
        app.router.routes.insert(0, app.router.routes.pop())
        answer = TestClient(guard, base_url="http://127.0.0.1:8848", raise_server_exceptions=False).get("/api/test/fails")
        assert answer.status_code == 500 and answer.json()["ok"] is False
        return answer.json()["error"]
    return run


def test_a_failed_request_says_why_in_words(ask, tmp_path):
    assert ask(OSError(errno.ENOSPC, "No space left on device", str(tmp_path / "state" / "x"))) == said.NO_ROOM
    assert ask(PermissionError(errno.EACCES, "Permission denied", str(tmp_path / "state" / "x"))) == said.CANT_WRITE
    assert ask(PermissionError(errno.EACCES, "Permission denied", "/somewhere/else")) == said.REQUEST
    assert ask(KeyError("speech_pipeline")) == said.REQUEST
