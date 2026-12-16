"""Voice per chat: the store, the catalog, the three routes, and the speech path.

Only the voice argument of ``speak`` changes; a chat with no choice speaks the default voice
exactly as before, and a change applies from the next phrase.
"""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from conftest import DEV_EDITION, THROWAWAY, FakeOrcaChat, FakeResources, run
from fire_engine.app import create_app
from fire_engine.chat_voices import STATE_FILE, ChatVoices, UnknownVoice, gender_of, voice_catalog
from fire_engine.lane import ChatLane
from fire_engine.kokoro_roster import SHIPPED
from voice.speaker import DEFAULT_VOICE_ID
from test_chat_speech import kitten_here  # noqa: F401  (a fixture)
from test_pipeline import Harness, _speak_turn, _turn_events

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
OTHER = "opencode_00000000_0000_0000_0000_000000000000"


# ── catalog ──────────────────────────────────────────────────────────────────

def test_catalog_lists_every_shipped_voice_with_language_and_gender():
    catalog = voice_catalog()
    assert [v["id"] for v in catalog] == list(SHIPPED)  # the pool less the five left out (test_kokoro_roster)
    assert len(catalog) == 36
    by_id = {v["id"]: v for v in catalog}
    heart = by_id["af_heart"]
    assert heart == {"id": "af_heart", "name": "Heart", "description": "warm", "language": "English",
                     "locale": "en-US", "langCode": "a", "gender": "female", "default": True}
    assert by_id["am_michael"]["gender"] == "male" and by_id["bf_emma"]["locale"] == "en-GB"
    assert by_id["ef_dora"]["language"] == "Spanish" and by_id["ff_siwis"]["language"] == "French"
    assert sum(1 for v in catalog if v["default"]) == 1
    assert {v["gender"] for v in catalog} == {"female", "male"}
    assert gender_of("em_alex") == "male" and gender_of("pf_dora") == "female"


# ── the store ────────────────────────────────────────────────────────────────

def test_store_set_get_reset_and_persist(tmp_path):
    store = ChatVoices(tmp_path)
    assert store.get("chat-1") is None and store.effective("chat-1") == DEFAULT_VOICE_ID
    assert store.set("chat-1", "af_bella") == "af_bella"
    assert store.view("chat-1") == {"sessionId": "chat-1", "voice": "af_bella", "effective": "af_bella",
                                    "default": DEFAULT_VOICE_ID}
    # A second instance (a restart) reads the same choice, from state/'s JSON file.
    assert json.loads((tmp_path / STATE_FILE).read_text()) == {"chat-1": "af_bella"}
    assert ChatVoices(tmp_path).get("chat-1") == "af_bella"
    assert store.set("chat-1", None) is None
    assert ChatVoices(tmp_path).get("chat-1") is None
    assert json.loads((tmp_path / STATE_FILE).read_text()) == {}


def test_store_rejects_unknown_voices_and_survives_bad_state(tmp_path):
    store = ChatVoices(tmp_path)
    with pytest.raises(UnknownVoice):
        store.set("chat-1", "af_nope")
    assert store.get("chat-1") is None
    # A voice that is no longer renderable falls back to the default rather than failing speech.
    (tmp_path / STATE_FILE).write_text(json.dumps({"chat-1": "jf_alpha", "chat-2": 7}))
    stale = ChatVoices(tmp_path)
    assert stale.get("chat-1") is None and stale.effective("chat-1") == DEFAULT_VOICE_ID
    (tmp_path / STATE_FILE).write_text("{not json")
    assert ChatVoices(tmp_path).get("chat-1") is None


# ── routes ───────────────────────────────────────────────────────────────────

@pytest.fixture
def client(tmp_path):
    lane = ChatLane(FakeOrcaChat(), allowed={THROWAWAY})
    store = ChatVoices(tmp_path)
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False, chat_voices=store)
    with TestClient(guard, base_url=BASE) as c:
        yield c, store, tmp_path


def test_routes_list_read_set_and_reset(client):
    c, store, root = client
    listed = c.get("/api/voices").json()
    if DEV_EDITION:
        assert listed["default"] == "af_heart" and len(listed["voices"]) == 36
        assert {"id", "name", "language", "locale", "gender", "default"} <= set(listed["voices"][0])
    else:
        assert listed == {"default": None, "voices": []}  # Kokoro's list: alpha has no Kokoro

    first = c.get(f"/api/chats/{THROWAWAY}/voice").json()
    assert first == {"sessionId": THROWAWAY, "voice": None, "effective": "af_heart", "default": "af_heart"}

    set_ = c.post(f"/api/chats/{THROWAWAY}/voice", json={"voice": "bf_emma"}, headers=ORIGIN)
    assert set_.status_code == 200
    assert set_.json() == {"ok": True, "sessionId": THROWAWAY, "voice": "bf_emma", "effective": "bf_emma",
                           "default": "af_heart"}
    assert store.get(THROWAWAY) == "bf_emma"
    assert json.loads((root / STATE_FILE).read_text()) == {THROWAWAY: "bf_emma"}
    assert c.get(f"/api/chats/{THROWAWAY}/voice").json()["voice"] == "bf_emma"

    reset = c.post(f"/api/chats/{THROWAWAY}/voice", json={"voice": None}, headers=ORIGIN).json()
    assert reset["voice"] is None and reset["effective"] == "af_heart"


def test_routes_refuse_bad_input(client):
    c, store, _ = client
    assert c.post(f"/api/chats/{THROWAWAY}/voice", json={"voice": "nobody"}, headers=ORIGIN).status_code == 400
    assert c.post(f"/api/chats/{THROWAWAY}/voice", json={"voice": 5}, headers=ORIGIN).status_code == 400
    assert c.post(f"/api/chats/{THROWAWAY}/voice", json={}, headers=ORIGIN).status_code == 400
    assert c.post(f"/api/chats/{OTHER}/voice", json={"voice": "af_bella"}, headers=ORIGIN).status_code == 403
    assert c.get(f"/api/chats/{OTHER}/voice").status_code == 403
    assert c.get("/api/voices/nobody/preview").status_code == 404
    assert store.get(THROWAWAY) is None and store.get(OTHER) is None
    # The Host/Origin guard still covers the write.
    assert c.post(f"/api/chats/{THROWAWAY}/voice", json={"voice": "af_bella"},
                  headers={"Origin": "http://evil.example"}).status_code == 403


# ── the speech path ──────────────────────────────────────────────────────────

def test_chat_without_a_choice_speaks_with_no_voice_argument(tmp_path):
    async def scenario():
        async with Harness() as h:
            h.pipeline.chat_voices = ChatVoices(tmp_path)
            await _speak_turn(h, _turn_events([("a1", "Hello there, how are you? Here is the second one.")]))
            return h

    h = run(scenario())
    assert h.session.voices == [None, None]  # the default voice, chosen by the stack as before


def test_chosen_voice_reaches_speak_and_a_change_applies_from_the_next_phrase(tmp_path):
    store = ChatVoices(tmp_path)

    async def scenario():
        async with Harness() as h:
            h.pipeline.chat_voices = store
            store.set(THROWAWAY, "bf_emma")
            # After the first phrase is spoken the user picks another voice: the second phrase uses it.
            h.session.on_speak = lambda text, voice: store.set(THROWAWAY, "am_michael") if voice == "bf_emma" else None
            await _speak_turn(h, _turn_events([("a1", "One full sentence here. Another full sentence.")]))
            await _speak_turn(h, _turn_events([("a2", "Third sentence.")]))
            return h

    h = run(scenario())
    assert h.session.voices == ["bf_emma", "am_michael", "am_michael"]


def test_voice_choice_is_per_chat(tmp_path):
    store = ChatVoices(tmp_path)
    store.set(OTHER, "af_nova")  # another chat's voice must not leak into this one

    async def scenario():
        async with Harness() as h:
            h.pipeline.chat_voices = store
            await _speak_turn(h, _turn_events([("a1", "Only this chat speaks.")]))
            return h

    assert run(scenario()).session.voices == [None]


def test_voices_list_only_the_editions_boxes(client, monkeypatch, kitten_here):
    """Alpha has no Kokoro box (editions.json): with no pipeline, or one that speaks with Kokoro, no voices are listed;
    dev lists Kokoro's 36, and a pipeline whose box alpha has (Kitten) answers as in dev."""
    from fire_engine import editions
    from fire_engine.stacks import DEFAULT  # Nemotron Unified + Kitten, a box both editions have

    c, _store, _root = client
    monkeypatch.setattr(editions, "current", lambda: "dev")
    assert len(c.get("/api/voices").json()["voices"]) == 36
    dev_kitten = c.get(f"/api/voices?pipeline={DEFAULT}").json()
    assert all(v["id"].startswith("kitten:") for v in dev_kitten["voices"])  # Kitten's, not Kokoro's
    monkeypatch.setattr(editions, "current", lambda: "alpha")
    assert c.get("/api/voices").json() == {"default": None, "voices": []}
    # Less the voices in the languages that come with the language add-on (language_addon.py): this is a new Fire.
    add_on = editions.add_on_languages()
    there = [v for v in dev_kitten["voices"] if v["id"].split(":")[1].split(".")[0] not in add_on]
    assert len(there) < len(dev_kitten["voices"]) and c.get(f"/api/voices?pipeline={DEFAULT}").json() == {**dev_kitten, "voices": there}
