"""The playback line's words: one turn's listed phrases with their text.

The line under a sounding reply draws a segment per phrase, sized by its words, and lights the phrase in the reply's
text; the route gives exactly the phrases the speech list offers for that turn (same ids, sequences and messages).
"""

from __future__ import annotations

from conftest import THROWAWAY
from fire_engine.speech_log import Cut, SpeechLog, phrase_hash, speech_sequence
from test_speech_replay import OTHER, ScriptedOrca, assistant, client_for, turn


def test_a_turns_phrases_come_with_their_words_as_the_list_names_them(tmp_path):
    rpc = ScriptedOrca(older=[turn("t1", 10), assistant("a1", 12, "The build is fast again, and it stays that way now. "
                                                             "Renaming is clean too, and a failed one says why.", "t1")])
    client, _ = client_for(rpc, tmp_path)
    with client:
        words = client.get(f"/api/sessions/{THROWAWAY}/speech-text", params={"turn": "t1"}).json()
        listed = client.get(f"/api/sessions/{THROWAWAY}/speech").json()["speech"]
    assert words["turnId"] == "t1" and len(words["phrases"]) == 2
    assert [p["text"] for p in words["phrases"]] == ["The build is fast again, and it stays that way now.",
                                                     "Renaming is clean too, and a failed one says why."]
    named = [(e["speechId"], e["sequence"], e["messageId"]) for e in listed if e["turnId"] == "t1"]
    assert [(p["speechId"], p["sequence"], p["messageId"]) for p in words["phrases"]] == named
    assert words["phrases"][0]["sequence"] == speech_sequence(10, 0)


def test_a_running_turn_gives_only_what_the_list_offers(tmp_path):
    log = SpeechLog(tmp_path)
    log.record(THROWAWAY, Cut("t3", 0, 6, phrase_hash("Alpha."), "am_eric"))
    client, _ = client_for(ScriptedOrca(), tmp_path, log=log)
    with client:
        words = client.get(f"/api/sessions/{THROWAWAY}/speech-text", params={"turn": "t3"}).json()
    assert [(p["speechId"], p["text"]) for p in words["phrases"]] == [("t3#0", "Alpha.")]


def test_unknown_turns_other_chats_and_a_silent_orca_are_refused(tmp_path):
    rpc = ScriptedOrca()
    client, _ = client_for(rpc, tmp_path)
    with client:
        assert client.get(f"/api/sessions/{THROWAWAY}/speech-text", params={"turn": "nope"}).status_code == 404
        assert client.get(f"/api/sessions/{OTHER}/speech-text", params={"turn": "t1"}).status_code == 403
        assert client.get(f"/api/sessions/{THROWAWAY}/speech-text").status_code == 422
        rpc.fail = True
        assert client.get(f"/api/sessions/{THROWAWAY}/speech-text", params={"turn": "t1"}).status_code == 503
