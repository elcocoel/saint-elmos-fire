"""A spoken message stays with the chat it began in, in every door.

Clicking onto another door of the same engine (one served from the data folder) mid-message makes that door's page
claim the engine's mic lease (``POST /api/lease``) the moment its window takes focus. Passing the lease at once would
stop Fire's mic frames and make its page discard the half-spoken message.
So a claim that arrives while another door is in the middle of a message waits: that door keeps the mic until the
message ends and is sent to the chat it began in; only then does the lease pass.

This is the one guard for every door the engine serves: every kind in the registry, a door from the data folder and
the phone, each speaking while each other one claims. A new door is a new row here.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import fire_engine.app as app_module
from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack
from fire_engine.doors import REGISTRY, Door, Engine
from fire_engine.voice_pipeline import MiniVoicePipeline
from voice.pipeline import SpeechState

# Ports only name the doors here: TestClient routes by the Host header and binds nothing.
FIRST_PORT = 58860
THE_WORDS = "So we could build it that way, if I'm not wrong. So if we could make sure that"


def every_door(page: Path) -> list[Door]:
    """Every door one engine can serve: each registered kind, a door another app in the checkout keeps, a door
    from the data folder, the phone."""
    doors = [Door(kind.name, kind.name, FIRST_PORT + i, page) for i, kind in enumerate(REGISTRY.values())]
    doors.append(Door("myapp", "myapp", FIRST_PORT + len(doors), page))  # a door kept in the checkout (apps/*/door)
    doors.append(Door("folder", "folder", FIRST_PORT + len(doors), page))  # a door the data folder serves
    doors.append(Door("phone", "fire", FIRST_PORT + len(doors), page))  # the phone: one more door of Fire's kind
    return doors


@pytest.fixture
def engine_of_every_door(tmp_path, monkeypatch):
    stack = {"nemotron_pvad_candidate": FakeStack("nemotron_pvad_candidate")}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stack.get((sid or "nemotron_pvad_candidate").lower()))
    page = tmp_path / "page"
    page.mkdir()
    (page / "index.html").write_text("<!doctype html><title>door</title>")
    orca = FakeOrcaChat()
    engine = Engine(every_door(page), resources=FakeResources(), orca=orca, allowed={THROWAWAY}, warm=False,
                    phone=None, folder=None)
    heard: list[tuple[str, str]] = []  # (chat, event) for every frame a pipeline took
    original = MiniVoicePipeline.handle_message

    async def record(self, payload):
        heard.append((self.conversation_id, str(payload.get("event"))))
        return await original(self, payload)

    monkeypatch.setattr(MiniVoicePipeline, "handle_message", record)
    with TestClient(engine, base_url=f"http://127.0.0.1:{FIRST_PORT}") as client:
        yield client, engine, orca, heard


def _base(door: Door) -> str:
    return f"http://127.0.0.1:{door.port}"


def _claim(client, door: Door, tab: str) -> dict:
    response = client.post(f"{_base(door)}/api/lease", json={"tab": tab}, headers={"Origin": _base(door)})
    assert response.status_code == 200, response.text
    return response.json()


def _ws(door: Door) -> tuple[str, dict]:
    base = _base(door)
    url = (f"{base.replace('http://', 'ws://')}/api/ws?instance={THROWAWAY}&conversation_id={THROWAWAY}"
           "&speech_pipeline=nemotron_pvad_candidate")
    return url, {"Origin": base, "Host": base.removeprefix("http://")}


def _drain(queue) -> list[dict]:
    frames = []
    while not queue.empty():
        frames.append(queue.get_nowait())
    return frames


def _until_dispatch_state(ws) -> list[dict]:
    """Every frame up to the answer to a dispatch frame (the page's own keep-alive here)."""
    frames = []
    while not frames or frames[-1].get("event") != "dispatch_state":
        frames.append(ws.receive_json())
    return frames


def _mid_sentence(pipeline: MiniVoicePipeline) -> None:
    """The detector is hearing the user, a sentence and a half into the message."""
    pipeline._voice_input_key = "voice-input:kept"
    pipeline._is_accumulating = True
    pipeline._accumulated_text = THE_WORDS
    pipeline.detector.state = SpeechState.STOPPING  # a pause inside the turn: the turn has not ended


async def _turn_ends(pipeline: MiniVoicePipeline) -> None:
    """The user stops talking: the detector ends the turn (SmartTurn) and the message goes."""
    pipeline.detector.state = SpeechState.QUIET
    await pipeline._finalize_and_send()


def test_every_door_a_message_being_spoken_survives_another_door_taking_focus(engine_of_every_door):
    client, engine, orca, heard = engine_of_every_door
    doors = [mounted.door for mounted in engine.by_name.values()]
    assert {d.name for d in doors} >= {*REGISTRY, "folder", "phone"}
    for speaker in doors:
        for other in (d for d in doors if d is not speaker):
            orca.sent.clear()
            heard.clear()
            case = f"speaking in {speaker.name}, {other.name} takes focus"
            assert client.post(f"{_base(speaker)}/api/chats/select", json={"sessionId": THROWAWAY},
                               headers={"Origin": _base(speaker)}).status_code == 200, case
            speaker_page = engine.lease.open_stream(speaker.name, "speaker")
            other_page = engine.lease.open_stream(other.name, "other")
            try:
                _claim(client, speaker, "speaker")  # the user is in this door's window
                url, headers = _ws(speaker)
                with client.websocket_connect(url, headers=headers) as ws:
                    assert ws.receive_json()["event"] == "state", case
                    pipeline = engine.app(speaker.name).state.voice.pipeline
                    ws.portal.call(_mid_sentence, pipeline)
                    _drain(speaker_page), _drain(other_page)

                    # Mid-sentence, the user clicks onto the other door: its page claims the mic.
                    answer = _claim(client, other, "other")
                    assert answer["yours"] is False, f"{case}: the claim waits for the message"
                    assert all(f["yours"] for f in _drain(speaker_page)), f"{case}: the speaking page keeps the mic"
                    assert not any(f["yours"] for f in _drain(other_page)), case
                    assert not engine.lease.allows(other.name), f"{case}: no frames for the other door yet"

                    # The user goes on talking: the speaking door still hears every frame.
                    ws.send_json({"event": "media", "audio": "", "sequence": 1})
                    ws.send_json({"event": "dispatch", "mode": "auto"})
                    _until_dispatch_state(ws)
                    assert (THROWAWAY, "media") in heard, f"{case}: the rest of the message was dropped"
                    assert orca.sent == [], f"{case}: nothing sent early"

                    # The turn ends: the message goes, whole, once, to the chat it began in. Then the lease passes.
                    ws.portal.call(_turn_ends, pipeline)
                    ws.send_json({"event": "media", "audio": "", "sequence": 2})
                    ws.send_json({"event": "dispatch", "mode": "auto"})
                    frames = _until_dispatch_state(ws)
                    assert [f["outcome"] for f in frames if f.get("event") == "utterance"] == ["sent"], case
                    assert orca.sent == [(THROWAWAY, THE_WORDS)], f"{case}: {orca.sent}"
                    assert engine.lease.holder is not None and engine.lease.holder.door == other.name, case
                    assert not engine.lease.allows(speaker.name), case
                    assert [f["yours"] for f in _drain(other_page)][-1:] == [True], case
                    assert [f["yours"] for f in _drain(speaker_page)][-1:] == [False], case
            finally:
                engine.lease.close_stream(speaker_page)
                engine.lease.close_stream(other_page)


def test_a_claim_with_no_message_being_spoken_moves_the_mic_at_once(engine_of_every_door):
    client, engine, _orca, heard = engine_of_every_door
    fire, folder = engine.by_name["fire"].door, engine.by_name["folder"].door
    assert client.post(f"{_base(fire)}/api/chats/select", json={"sessionId": THROWAWAY},
                       headers={"Origin": _base(fire)}).status_code == 200
    _claim(client, fire, "f")
    url, headers = _ws(fire)
    with client.websocket_connect(url, headers=headers) as ws:
        assert ws.receive_json()["event"] == "state"
        assert _claim(client, folder, "p")["yours"] is True  # quiet: the latest claim wins, as before
        ws.send_json({"event": "media", "audio": "", "sequence": 1})
        ws.send_json({"event": "dispatch", "mode": "auto"})
        assert ws.receive_json() == {"event": "dispatch_state", "mode": "auto"}
    assert (THROWAWAY, "media") not in heard


def test_a_message_that_ends_with_its_socket_still_lets_the_lease_pass(engine_of_every_door):
    """The speaking page closes mid-message (its words wait, Not sent, in their chat): the waiting claim takes the mic."""
    client, engine, _orca, _heard = engine_of_every_door
    fire, myapp = engine.by_name["fire"].door, engine.by_name["myapp"].door
    assert client.post(f"{_base(fire)}/api/chats/select", json={"sessionId": THROWAWAY},
                       headers={"Origin": _base(fire)}).status_code == 200
    _claim(client, fire, "f")
    url, headers = _ws(fire)
    with client.websocket_connect(url, headers=headers) as ws:
        assert ws.receive_json()["event"] == "state"
        ws.portal.call(_mid_sentence, engine.app("fire").state.voice.pipeline)
        assert _claim(client, myapp, "b")["yours"] is False
    assert engine.lease.holder is not None and engine.lease.holder.door == "myapp"
    assert engine.lease.allows("myapp") and not engine.lease.allows("fire")
