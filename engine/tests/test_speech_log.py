"""The speech log: identity, phrases worked out from Orca's text, and the small store."""

from __future__ import annotations

import json
import os
import time

from conftest import THROWAWAY
from fire_engine.speech_artifacts import SpeechArtifact, live_speech_id
from fire_engine.speech_log import (
    ITEM_SEPARATOR,
    PHRASE_SLOTS,
    SPEECH_MIME,
    Cut,
    SpeechLog,
    artifacts_after,
    canonical_phrases,
    cut_after,
    history_turns,
    parse_speech_id,
    phrase_hash,
    speech_id,
    speech_sequence,
    turn_phrases,
    turn_sequence_floor,
)
from fire_engine.turn_speaker import ITEM_SEPARATOR as SPEAKER_SEPARATOR
from voice.speaker import SPEECH_MIME as RENDER_MIME
from voice.speaker import SpeechPhraseStream

TURN = "legacy:claude:2b695227:turn-lifecycle%3Aea509a23-fcec-4c5c-930b-84e63b7ac0ea"


def live_split(deltas: list[str], voice: str = "af_heart") -> tuple[str, list[str], list[Cut]]:
    """What the turn speaker did live with Fire's splitter: feed deltas, release phrases, log where each ended.
    Its cuts stand for older logged turns (the splitter then depended on the deltas)."""
    stream = SpeechPhraseStream()
    fed, phrases, cuts, cursor = "", [], [], 0
    for delta in deltas + [None]:
        released = stream.finish() if delta is None else stream.feed(delta)
        if delta is not None:
            fed += delta
        for phrase in released:
            end = cut_after(fed, cursor, phrase)
            assert end is not None
            cuts.append(Cut(TURN, len(phrases), end, phrase_hash(phrase), voice))
            phrases.append(phrase)
            cursor = end
    return fed, phrases, cuts


# ── identity ────────────────────────────────────────────────────────────────


def test_speech_id_round_trips_even_with_hashes_in_the_turn_id():
    assert parse_speech_id(speech_id(TURN, 7)) == (TURN, 7)
    assert parse_speech_id(speech_id("a#b#c", 0)) == ("a#b#c", 0)
    for bad in ("", "nohash", "#3", f"{TURN}#", f"{TURN}#x", f"{TURN}#-1", f"{TURN}#{PHRASE_SLOTS}"):
        assert parse_speech_id(bad) is None, bad


def test_sequence_follows_orca_order_then_phrase_index():
    assert speech_sequence(12800, 0) < speech_sequence(12800, 1) < speech_sequence(12801, 0)
    assert turn_sequence_floor(speech_sequence(12800, 42)) == 12800
    assert turn_sequence_floor(-5) == 0
    # Safe for the page's numbers far beyond any chat's length.
    assert speech_sequence(10**9, PHRASE_SLOTS - 1) < 2**53


def test_fire_shapes_are_lifted_as_they_are():
    artifact = SpeechArtifact("s", "t", 1, "audio/ogg", 0)
    assert artifact._fields == ("speech_id", "turn_id", "sequence", "mime", "byte_length")
    assert live_speech_id(b"abc").startswith("live:sha256:")
    assert SPEECH_MIME == RENDER_MIME
    assert ITEM_SEPARATOR == SPEAKER_SEPARATOR


# ── phrases ─────────────────────────────────────────────────────────────────


def test_canonical_split_is_the_stream_fed_whole():
    text = "Rain falls. It soaks the ground! Does it stop? Mr. Smith said no"
    assert canonical_phrases(text) == ["Rain falls. It soaks the ground!", "Does it stop? Mr. Smith said no"]
    assert [p[:4] for p in turn_phrases(text)] == [(i, p, None, False) for i, p in enumerate(canonical_phrases(text))]


def test_cuts_logged_by_an_older_splitter_are_kept():
    # Fire's splitter (the older one) cut by the deltas: a sentence longer than its
    # 360 characters was word-split live but not fed whole. Turns spoken then keep their logged cuts.
    long_sentence = " ".join(["word"] * 100) + ". Short one. "
    deltas = [long_sentence[i:i + 7] for i in range(0, len(long_sentence), 7)]
    fed, spoken, cuts = live_split(deltas)
    assert fed == long_sentence
    assert spoken != canonical_phrases(long_sentence)
    # With the logged cuts the live phrases come back exactly, voice included.
    back = turn_phrases(long_sentence, cuts)
    assert [p.text for p in back] == spoken
    assert all(p.spoken and p.voice == "af_heart" for p in back)


def test_cuts_cover_code_fences_and_a_truncated_tail():
    text = "Here is how:\n```\nx = 1. y = 2. \n```\nDone. Then ```unclosed code"
    fed, spoken, cuts = live_split([text[:9], text[9:30], text[30:]])
    assert [p.text for p in turn_phrases(text, cuts)] == spoken
    assert "unclosed" not in " ".join(spoken)


def test_a_partly_spoken_turn_continues_with_the_canonical_split():
    text = "One. Two. Three. Four."
    _, spoken, cuts = live_split(["One. Two. "])  # the chat was switched away here
    assert spoken == ["One.", "Two."]
    phrases = turn_phrases(text, cuts)
    assert [(p.index, p.text, p.spoken) for p in phrases] == [
        (0, "One.", True), (1, "Two.", True), (2, "Three. Four.", False)]


def test_a_rewritten_turn_is_split_afresh_never_mis_sliced():
    _, _, cuts = live_split(["Hello there. How are you? "])
    phrases = turn_phrases("Hi there. How are you? ", cuts)
    assert [p.text for p in phrases] == ["Hi there. How are you?"]
    assert not any(p.spoken for p in phrases)
    # A cut past the end of the text is the same: afresh.
    assert not any(p.spoken for p in turn_phrases("Hello", cuts))


def test_only_an_unbroken_run_of_cuts_is_used():
    text = "A one. B two. C three."
    _, _, cuts = live_split([text])
    phrases = turn_phrases(text, [cuts[0], cuts[2]])  # phrase 1's line was lost
    assert [(p.text, p.spoken) for p in phrases] == [("A one.", True), ("B two. C three.", False)]


# ── turns from Orca's history ───────────────────────────────────────────────


def _turn(item_id: str, seq: int, *, done: bool = True) -> dict:
    body = {"kind": "turn", "state": "completed" if done else "running"}
    if done:
        body["outcome"] = "success"
    return {"itemId": item_id, "sequence": seq, "body": body, "turnScope": {"kind": "thread"}}


def _msg(item_id: str, seq: int, role: str, text: str, turn: str | None) -> dict:
    scope = {"kind": "turn", "turnItemId": turn} if turn else {"kind": "thread"}
    return {"itemId": item_id, "sequence": seq,
            "body": {"kind": "message", "role": role, "blocks": [{"type": "text", "text": text}]},
            "turnScope": scope}


def test_history_turns_join_assistant_messages_as_the_turn_speaker_does():
    items = [
        _msg("u1", 10, "user", "Hi", None), _turn("t1", 11),
        _msg("r1", 12, "reasoning", "thinking", "t1"),
        _msg("a1", 13, "assistant", "Let me check:", "t1"),
        {"itemId": "tool", "sequence": 14, "body": {"kind": "tool-call"}, "turnScope": {"kind": "turn", "turnItemId": "t1"}},
        _msg("a2", 16, "assistant", "Found it.", "t1"),
        _msg("a3", 15, "assistant", "", "t1"),  # empty: never spoken, not joined
        _turn("t2", 20, done=False), _msg("a4", 21, "assistant", "Working", "t2"),
        _msg("orphan", 30, "assistant", "No turn item", "t-missing"),
    ]
    turns = history_turns(reversed(items))
    assert [(t.turn_id, t.sequence, t.text, t.ended) for t in turns] == [
        ("t1", 11, "Let me check:" + ITEM_SEPARATOR + "Found it.", True),
        ("t2", 20, "Working", False),
    ]


def test_the_list_covers_ended_turns_whole_and_running_turns_as_spoken():
    _, _, cuts_t2 = live_split(["Alpha. Beta. "])
    cuts_t2 = [c._replace(turn_id="t2") for c in cuts_t2]
    turns = history_turns([
        _turn("t1", 11), _msg("a1", 12, "assistant", "The first full sentence. The second full sentence.", "t1"),
        _turn("t2", 20, done=False), _msg("a2", 21, "assistant", "Alpha. Beta. Gam", "t2"),
    ])
    listed = artifacts_after(turns, {"t2": cuts_t2})
    assert [(a.speech_id, a.turn_id, a.sequence) for a in listed] == [
        ("t1#0", "t1", speech_sequence(11, 0)), ("t1#1", "t1", speech_sequence(11, 1)),
        ("t2#0", "t2", speech_sequence(20, 0)), ("t2#1", "t2", speech_sequence(20, 1)),
    ]
    assert all(a.mime == SPEECH_MIME and a.byte_length == 0 for a in listed)
    # The cursor: strictly after, even inside a turn.
    after = artifacts_after(turns, {"t2": cuts_t2}, speech_sequence(11, 0))
    assert [a.speech_id for a in after] == ["t1#1", "t2#0", "t2#1"]
    assert artifacts_after(turns, {}, speech_sequence(20, 1)) == []


# ── the store ───────────────────────────────────────────────────────────────


def test_the_log_keeps_cuts_and_voices_never_text(tmp_path):
    log = SpeechLog(tmp_path)
    _, spoken, cuts = live_split(["The secret word is pineapple. ", "Second phrase."])
    for cut in cuts:
        assert log.record(THROWAWAY, cut)
    assert not log.record(THROWAWAY, cuts[0]._replace(voice="am_eric"))  # the first record wins
    raw = (tmp_path / "speech" / f"{THROWAWAY}.jsonl").read_text()
    assert "pineapple" not in raw and "Second" not in raw
    assert [json.loads(line)["v"] for line in raw.splitlines()] == ["af_heart", "af_heart"]
    again = SpeechLog(tmp_path)  # survives a restart
    assert again.turn_cuts(THROWAWAY, TURN) == cuts
    assert again.cuts(THROWAWAY) == {TURN: cuts}
    assert again.turn_cuts("claude_other", TURN) == []


def test_unreadable_lines_are_skipped(tmp_path):
    folder = tmp_path / "speech"
    folder.mkdir()
    good = json.dumps({"t": TURN, "i": 0, "e": 4, "h": phrase_hash("One."), "v": None})
    (folder / f"{THROWAWAY}.jsonl").write_text("not json\n" + good + "\n" + '{"t": 3}\n')
    assert SpeechLog(tmp_path).turn_cuts(THROWAWAY, TURN) == [Cut(TURN, 0, 4, phrase_hash("One."), None)]


def test_odd_session_ids_get_a_safe_file_name(tmp_path):
    log = SpeechLog(tmp_path)
    log.record("../../etc/passwd", Cut(TURN, 0, 4, "h", None))
    names = [p.name for p in (tmp_path / "speech").iterdir()]
    assert len(names) == 1 and names[0].startswith("sha256-") and names[0].endswith(".jsonl")
    assert SpeechLog(tmp_path).turn_cuts("../../etc/passwd", TURN) == [Cut(TURN, 0, 4, "h", None)]


def test_a_full_file_drops_its_oldest_turns(tmp_path):
    log = SpeechLog(tmp_path, file_max=2_000, file_keep=1_200)
    for turn in range(30):
        for index in range(2):
            log.record(THROWAWAY, Cut(f"turn-{turn:02d}", index, 10 * (index + 1), "abcdef123456", "af_heart"))
    path = tmp_path / "speech" / f"{THROWAWAY}.jsonl"
    assert path.stat().st_size <= 2_000
    kept = SpeechLog(tmp_path).cuts(THROWAWAY)
    assert "turn-29" in kept and "turn-00" not in kept
    assert all(len(cuts) == 2 for cuts in kept.values())  # whole turns only
    assert sorted(kept) == sorted(log.cuts(THROWAWAY))   # memory and disk agree


def test_the_folder_drops_the_chat_spoken_least_recently(tmp_path):
    line = len(json.dumps({"t": "turn", "i": 0, "e": 1, "h": "abcdef123456", "v": "af_heart"}, separators=(",", ":"))) + 1
    limit = 18 * line + line // 2  # three chats of six phrases fit; a fourth chat's first phrase does not
    log = SpeechLog(tmp_path, file_max=10_000, file_keep=8_000, folder_max=limit)
    for n, chat in enumerate(("chat_a", "chat_b", "chat_c")):
        for index in range(6):
            log.record(chat, Cut("turn", index, index + 1, "abcdef123456", "af_heart"))
        stamp = time.time() - 100 + n * 10
        os.utime(tmp_path / "speech" / f"{chat}.jsonl", (stamp, stamp))
    log.record("chat_d", Cut("turn", 0, 1, "abcdef123456", "af_heart"))
    left = sorted(p.stem for p in (tmp_path / "speech").glob("*.jsonl"))
    assert "chat_a" not in left and "chat_d" in left
    assert sum(p.stat().st_size for p in (tmp_path / "speech").glob("*.jsonl")) <= limit
    assert log.cuts("chat_a") == {}
