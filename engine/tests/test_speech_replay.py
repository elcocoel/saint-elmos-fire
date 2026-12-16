"""Replay routes: Fire's speech list and audio, worked out from Orca's history and the speech log."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat
from fire_engine.speech_log import SPEECH_MIME, Cut, SpeechLog, phrase_hash, speech_sequence

pytestmark = pytest.mark.usefixtures("only_kokoro")
BASE = "http://127.0.0.1:8848"
OTHER = "claude_00000000_0000_0000_0000_000000000000"


def turn(item_id, seq, *, done=True):
    body = {"kind": "turn", "state": "completed" if done else "running"}
    return {"itemId": item_id, "sequence": seq, "revision": 1, "body": body, "turnScope": {"kind": "thread"}}


def assistant(item_id, seq, text, turn_id):
    return {"itemId": item_id, "sequence": seq, "revision": 1,
            "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": text}]},
            "turnScope": {"kind": "turn", "turnItemId": turn_id}}


OLDER = [turn("t1", 10), assistant("a1", 12, "One. Two.", "t1"),
         turn("t2", 20), assistant("a2", 22, "```\nonly code\n```", "t2")]
TAIL = [turn("t3", 30, done=False), assistant("a3", 32, "Alpha. Beta", "t3")]


class ScriptedOrca:
    """A chat whose history comes in two pages: the tail and one older page."""

    def __init__(self, *, epoch="e1", tail=None, older=None):
        self.calls = []
        self.epoch = epoch
        self.tail = list(TAIL if tail is None else tail)
        self.older = list(OLDER if older is None else older)
        self.removed: list[str] = []
        self.fail = False

    async def call(self, method, params, timeout_s=8.0):
        self.calls.append((method, params))
        if self.fail:
            return {"ok": False, "error": {"message": "Orca is restarting"}}
        ok = lambda result: {"ok": True, "result": result}  # noqa: E731
        if method == "agentSession.history" and params["direction"] == "tail":
            oldest = min(i["sequence"] for i in self.tail) if self.tail else None
            return ok({"page": {"epoch": self.epoch, "fence": 2, "items": self.tail, "hasOlder": bool(self.older),
                                "window": {"oldest": {"epoch": self.epoch, "sequence": oldest}},
                                "removedItemIds": self.removed}})
        if method == "agentSession.history" and params["direction"] == "before":
            assert params["cursor"] == {"epoch": self.epoch, "sequence": min(i["sequence"] for i in self.tail)}
            return ok({"page": {"epoch": self.epoch, "items": self.older, "hasOlder": False,
                                "window": {"oldest": {"epoch": self.epoch, "sequence": min(i["sequence"] for i in self.older)}}}})
        return {"ok": False, "error": {"message": f"unscripted {method}"}}

    def reads(self, direction):
        return [p for m, p in self.calls if m == "agentSession.history" and p["direction"] == direction]


@pytest.fixture
def rendered(monkeypatch):
    calls = []

    def fake_render(text, voice="af_heart", voice_id=None, **_):
        calls.append((text, voice_id))
        return b"OggS-fake-" + text.encode()

    from fire_engine import speech_text

    monkeypatch.setattr(speech_text, "render_kokoro_bytes", fake_render)
    return calls


def client_for(rpc, tmp_path, *, log=None, voices=None):
    lane = ChatLane(OrcaChat(rpc=rpc), allowed={THROWAWAY})
    guard, app = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False,
                            chat_voices=voices or ChatVoices(tmp_path), speech_log=log or SpeechLog(tmp_path))
    return TestClient(guard, base_url=BASE), app


def test_the_list_is_fires_shape_and_reaches_the_whole_history(tmp_path):
    rpc = ScriptedOrca()
    log = SpeechLog(tmp_path)
    log.record(THROWAWAY, Cut("t3", 0, 6, phrase_hash("Alpha."), "am_eric"))
    client, _ = client_for(rpc, tmp_path, log=log)
    with client:
        body = client.get(f"/api/sessions/{THROWAWAY}/speech?endpoint=whatever").json()
        again = client.get(f"/api/sessions/{THROWAWAY}/speech", params={"after_sequence": speech_sequence(10, 1)}).json()
    assert body["sessionId"] == THROWAWAY and body["afterSequence"] == 0
    # t1 whole; t2 is only code (nothing to say, so nothing listed); t3 still runs: only its logged phrase.
    assert [(e["speechId"], e["turnId"], e["sequence"]) for e in body["speech"]] == [
        ("t1#0", "t1", speech_sequence(10, 0)),
        ("t3#0", "t3", speech_sequence(30, 0)),
    ]
    assert all(e["mime"] == SPEECH_MIME and e["bytes"] == 0 for e in body["speech"])
    assert [e["speechId"] for e in again["speech"]] == ["t3#0"]
    # The older page is read once; later calls read the tail only.
    assert len(rpc.reads("before")) == 1 and len(rpc.reads("tail")) >= 2


def test_bad_cursors_and_other_chats_are_refused(tmp_path):
    client, _ = client_for(ScriptedOrca(), tmp_path)
    with client:
        assert client.get(f"/api/sessions/{THROWAWAY}/speech?after_sequence=-1").status_code == 400
        assert client.get(f"/api/sessions/{THROWAWAY}/speech?after_sequence=x").status_code == 422
        assert client.get(f"/api/sessions/{OTHER}/speech").status_code == 403
        assert client.get(f"/api/sessions/{OTHER}/speech/t1%230").status_code == 403


def test_orca_not_answering_is_a_failure_never_an_empty_list(tmp_path):
    rpc = ScriptedOrca()
    rpc.fail = True
    client, _ = client_for(rpc, tmp_path)
    with client:
        listed = client.get(f"/api/sessions/{THROWAWAY}/speech")
        fetched = client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230")
    assert listed.status_code == 503 and "speech" not in listed.json()
    assert fetched.status_code == 503


def test_a_phrase_is_rendered_again_in_the_chats_current_voice(tmp_path, rendered):
    log = SpeechLog(tmp_path)
    log.record(THROWAWAY, Cut("t1", 0, 4, phrase_hash("One."), "bf_emma"))
    voices = ChatVoices(tmp_path)
    voices.set(THROWAWAY, "am_eric")
    client, _ = client_for(ScriptedOrca(), tmp_path, log=log, voices=voices)
    with client:
        spoken = client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230?endpoint=x")
        unspoken = client.get(f"/api/sessions/{THROWAWAY}/speech/t1%231")
    assert spoken.status_code == 200 and spoken.content == b"OggS-fake-One."
    assert spoken.headers["content-type"] == SPEECH_MIME and spoken.headers["cache-control"] == "no-store"
    assert unspoken.content == b"OggS-fake-Two."
    # The chat's voice now, spoken or not (bf_emma, the logged first voice, decides nothing).
    assert rendered == [("One.", "am_eric"), ("Two.", "am_eric")]


def test_a_voice_no_longer_installed_falls_back_to_the_chats(tmp_path, rendered):
    log = SpeechLog(tmp_path)
    log.record(THROWAWAY, Cut("t1", 0, 4, phrase_hash("One."), "zz_gone"))
    client, _ = client_for(ScriptedOrca(), tmp_path, log=log)
    with client:
        assert client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230").status_code == 200
    assert rendered == [("One.", "af_heart")]


def test_only_listed_phrases_can_be_fetched(tmp_path, rendered):
    client, _ = client_for(ScriptedOrca(), tmp_path)
    with client:
        for speech_id in ("t1%232", "t2%230", "t3%230", "t9%230", "garbage", "t1%23x"):
            assert client.get(f"/api/sessions/{THROWAWAY}/speech/{speech_id}").status_code == 404, speech_id
    assert rendered == []


def test_turn_ids_with_slashes_and_percent_signs_round_trip(tmp_path, rendered):
    odd = "legacy:opencode:x:turn-lifecycle%3Ap%2Fses/1"
    rpc = ScriptedOrca(older=[], tail=[turn(odd, 5), assistant("a", 6, "Hello there.", odd)])
    client, _ = client_for(rpc, tmp_path)
    from urllib.parse import quote

    with client:
        listed = client.get(f"/api/sessions/{THROWAWAY}/speech").json()["speech"]
        assert [e["speechId"] for e in listed] == [f"{odd}#0"]
        fetched = client.get(f"/api/sessions/{THROWAWAY}/speech/{quote(listed[0]['speechId'], safe='')}")
    assert fetched.status_code == 200 and rendered == [("Hello there.", "af_heart")]


def test_a_new_epoch_or_a_removed_item_is_followed(tmp_path):
    rpc = ScriptedOrca()
    client, _ = client_for(rpc, tmp_path)
    with client:
        client.get(f"/api/sessions/{THROWAWAY}/speech")
        rpc.removed = ["a1"]
        after_removal = client.get(f"/api/sessions/{THROWAWAY}/speech").json()["speech"]
        rpc.epoch, rpc.removed = "e2", []
        after_epoch = client.get(f"/api/sessions/{THROWAWAY}/speech").json()["speech"]
    assert [e["speechId"] for e in after_removal] == []        # t1 lost its only message; t3 has none logged
    assert [e["speechId"] for e in after_epoch] == ["t1#0"]  # read whole again under the new epoch
    assert len(rpc.reads("before")) == 2


def test_a_page_playback_failure_is_one_warning_line_in_the_engine_log(tmp_path, caplog):
    """a replay stopped early and nothing anywhere said why. The page now reports every phrase it could not
    play; the engine writes it down (and stores nothing)."""
    client, _ = client_for(ScriptedOrca(), tmp_path)
    report = {"speechId": "t1#1", "key": "door::chat#seq:1000001", "reason": "undecodable audio",
              "detail": "EncodingError:\n  Decoding failed " + "x" * 400, "attempt": 1, "retrying": True}
    with client, caplog.at_level("WARNING", logger="fire_engine.speech_replay"):
        origin = {"Origin": BASE}  # the page's own POST, as the request guard wants it
        assert client.post(f"/api/sessions/{THROWAWAY}/speech-failure", json=report, headers=origin).status_code == 204
        assert client.post(f"/api/sessions/{OTHER}/speech-failure", json=report, headers=origin).status_code == 403
        assert client.post(f"/api/sessions/{THROWAWAY}/speech-failure", content=b"[1]",
                           headers={**origin, "content-type": "application/json"}).status_code == 400
    lines = [r.getMessage() for r in caplog.records if "failed on the page" in r.getMessage()]
    assert len(lines) == 1
    line = lines[0]
    assert "speech=t1#1" in line and "reason=undecodable audio" in line and "attempt=1 retrying=true" in line
    assert "EncodingError: Decoding failed" in line and "\n" not in line and len(line) < 700  # one line, bounded


def test_a_render_that_gives_nothing_is_said_in_the_log(tmp_path, monkeypatch, caplog):
    from fire_engine import speech_text

    monkeypatch.setattr(speech_text, "render_kokoro_bytes", lambda *a, **k: None)
    client, _ = client_for(ScriptedOrca(), tmp_path)
    with client, caplog.at_level("WARNING", logger="fire_engine.speech_replay"):
        assert client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230").status_code == 503
    assert any("render gave no audio speech=t1#0" in r.getMessage() for r in caplog.records)
