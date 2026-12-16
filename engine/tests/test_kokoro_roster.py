"""Fire's Kokoro roster: five English voices are never offered and never assigned.

``fire_engine.kokoro_roster`` holds the shipped list; ``voice.speaker`` (a
verbatim lift of Fire) is untouched. A chat or default already set to one of the five speaks the default voice from
its next phrase, with no error, and its setting's file is left as it is.
"""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from conftest import DEV_EDITION, THROWAWAY, FakeOrcaChat, FakeResources, run
from fire_engine import chatterbox, kokoro_roster
from fire_engine.app import create_app
from fire_engine.chat_speech import ChatSpeech, SpeechVoices
from fire_engine.chat_voices import DEFAULT_FILE, STATE_FILE, ChatVoices, UnknownVoice, voice_catalog
from fire_engine.lane import ChatLane
from voice.speaker import DEFAULT_VOICE_ID, VOICE_POOL
from test_pipeline import Harness, _speak_turn, _turn_events

OUT = ("af_aoede", "af_kore", "am_adam", "am_puck", "bm_george")
PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}


def test_the_roster_is_the_pool_less_the_five():
    assert kokoro_roster.EXCLUDED == frozenset(OUT)
    assert all(v in VOICE_POOL for v in OUT)  # the lift still knows them; we don't offer them
    assert list(kokoro_roster.SHIPPED) == [v for v in VOICE_POOL if v not in OUT]
    assert len(kokoro_roster.SHIPPED) == 36 and DEFAULT_VOICE_ID in kokoro_roster.SHIPPED
    assert [v["id"] for v in voice_catalog()] == list(kokoro_roster.SHIPPED)
    assert kokoro_roster.resolve("am_adam") == DEFAULT_VOICE_ID and kokoro_roster.resolve("bf_emma") == "bf_emma"
    # An unknown id keeps Fire's own rule (resolve_voice_id: the pool's first voice).
    assert kokoro_roster.resolve(None) is None and kokoro_roster.resolve("zz_gone") == "zz_gone"


@pytest.mark.parametrize("voice", OUT)
def test_the_five_cannot_be_picked(tmp_path, voice):
    store = ChatVoices(tmp_path)
    with pytest.raises(UnknownVoice):
        store.set("chat-1", voice)
    with pytest.raises(UnknownVoice):
        store.set_default(voice)
    assert voice not in store.pool()
    speech = ChatSpeech({"kokoro": store, "chatterbox": chatterbox.ChatterboxVoices(tmp_path)}, tmp_path,
                        available=lambda engine: engine == "kokoro", hears=lambda ears: True)
    assert voice not in {v["id"] for v in speech.voices()}
    for scope in ("chat", "all"):
        with pytest.raises(UnknownVoice):
            speech.choose(THROWAWAY, scope, voice=voice)
    assert not (tmp_path / STATE_FILE).exists() and not (tmp_path / DEFAULT_FILE).exists()


def test_a_chat_or_default_set_to_one_of_the_five_speaks_the_default_and_keeps_its_file(tmp_path):
    chats = json.dumps({"chat-1": "am_adam", "chat-2": "bm_george"})
    (tmp_path / STATE_FILE).write_text(chats)
    (tmp_path / DEFAULT_FILE).write_text(json.dumps({"default": "af_kore"}))
    store = ChatVoices(tmp_path)
    assert store.default_voice() == DEFAULT_VOICE_ID
    assert store.get("chat-1") is None and store.effective("chat-1") == DEFAULT_VOICE_ID
    assert store.view("chat-2") == {"sessionId": "chat-2", "voice": None, "effective": DEFAULT_VOICE_ID,
                                    "default": DEFAULT_VOICE_ID}
    assert store.resolve("am_puck") == DEFAULT_VOICE_ID and store.resolve(None) == DEFAULT_VOICE_ID
    # "All chats" set to a kept voice: a chat on one of the five speaks that one.
    (tmp_path / DEFAULT_FILE).write_text(json.dumps({"default": "bf_emma"}))
    assert store.effective("chat-1") == "bf_emma" and store.resolve("am_adam") == "bf_emma"
    # Reading never rewrote the chats' file.
    assert (tmp_path / STATE_FILE).read_text() == chats


def test_the_picker_and_the_pipeline_never_reach_the_five(tmp_path):
    (tmp_path / STATE_FILE).write_text(json.dumps({THROWAWAY: "am_adam"}))
    store = ChatVoices(tmp_path)
    speech = ChatSpeech({"kokoro": store, "chatterbox": chatterbox.ChatterboxVoices(tmp_path)}, tmp_path,
                        available=lambda engine: engine == "kokoro", hears=lambda ears: True)
    now = speech.effective(THROWAWAY, "nemotron_pvad_candidate")
    assert now.voice == DEFAULT_VOICE_ID and not now.own
    voices = SpeechVoices(speech, "nemotron_pvad_candidate", "kokoro")
    assert voices.get(THROWAWAY) is None  # the stack's own default, as for a chat that chose none
    assert voices.resolve("am_adam") == DEFAULT_VOICE_ID
    assert chatterbox.resolve("am_adam") == chatterbox.default_voice()
    assert chatterbox.resolve("bf_emma") == "bf_emma"


def test_a_chat_on_one_of_the_five_speaks_the_default_with_no_error(tmp_path):
    (tmp_path / STATE_FILE).write_text(json.dumps({THROWAWAY: "am_puck"}))
    store = ChatVoices(tmp_path)

    async def scenario():
        async with Harness() as h:
            h.pipeline.chat_voices = store
            await _speak_turn(h, _turn_events([("a1", "One full sentence here. Another full sentence.")]))
            return h

    h = run(scenario())
    assert h.session.voices == [None, None]  # the default voice, chosen by the stack, as for a chat that chose none


def test_the_routes_never_offer_the_five(tmp_path):
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    guard, _ = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False, chat_voices=ChatVoices(tmp_path))
    with TestClient(guard, base_url=BASE) as c:
        listed = c.get("/api/voices").json()
        assert len(listed["voices"]) == (36 if DEV_EDITION else 0)  # Kokoro's list: alpha has no Kokoro
        assert not {v["id"] for v in listed["voices"]} & set(OUT)
        for voice in OUT:
            assert c.post(f"/api/chats/{THROWAWAY}/voice", json={"voice": voice}, headers=ORIGIN).status_code == 400
            assert c.get(f"/api/voices/{voice}/preview").status_code == 404
