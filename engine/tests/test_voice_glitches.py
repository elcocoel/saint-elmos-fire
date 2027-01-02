"""Spoken text and raw history cuts on local voice boxes."""
import pytest

from fire_engine.speech_log import canonical_phrases, cut_after, speakable


@pytest.mark.parametrize("source", ["1.", "-", "•", "…", "42", "3.)", "***"])
def test_symbols_and_bare_numbers_offer_no_replay(source):
    assert not speakable(source)


def test_numbered_items_keep_their_markers_in_the_raw_history_cut():
    text = "1. Open the calendar.\n2. Send the report."
    assert canonical_phrases(text) == ["1. Open the calendar.", "2. Send the report."]


def _whole_and_by_character(text):
    from fire_engine.speech_text import SpeechPhraseStream
    whole = SpeechPhraseStream()
    once = whole.feed(text) + whole.finish()
    stream = SpeechPhraseStream()
    live = [p for ch in text for p in stream.feed(ch)] + stream.finish()
    assert live == once, "the same text is cut the same way whatever the deltas"
    return once


def test_a_short_sentence_joins_the_next_one_in_its_paragraph_only():
    assert _whole_and_by_character("Yes. The file is ready for you. Done.") == ["Yes. The file is ready for you.", "Done."]
    assert _whole_and_by_character("Yes.\n\nThe file is ready for you.") == ["Yes.", "The file is ready for you."]
    assert _whole_and_by_character("Starting them.\n- First, checking the flags.") == [
        "Starting them.", "- First, checking the flags."]


def test_a_short_sentence_waits_for_its_neighbour_not_for_timing():
    from fire_engine.speech_text import SpeechPhraseStream
    stream = SpeechPhraseStream()
    assert stream.feed("Yes. ") == []
    assert stream.feed("The file is ready for you. ") == []  # is "Done." next, or a capital letter?
    assert stream.feed("And") == ["Yes. The file is ready for you."]
    assert stream.finish() == ["And"]


def test_structure_cuts_headings_list_items_and_colon_lines():
    text = "## What changed\nWhere things stand:\n- The handover is committed (a1b2c3d).\n1. Open the report file.\n2. Send it."
    assert _whole_and_by_character(text) == [
        "## What changed", "Where things stand:", "- The handover is committed (a1b2c3d).",
        "1. Open the report file.", "2. Send it."]
    # A line indented under a list item continues it.
    assert _whole_and_by_character("- The first item runs on\n  over two lines.\n- Next.") == [
        "- The first item runs on\n  over two lines.", "- Next."]


def test_a_code_block_is_its_own_unspoken_block():
    assert _whole_and_by_character("Here is how:\n```\nx = 1. Y = 2.\n```\nThat is the whole change.") == [
        "Here is how:", "That is the whole change."]


def test_sentence_ends_that_are_not():
    text = 'It should show "downloaded, restart now?" when it next checks. Ask Mr. Smith, e.g. Monday, about v2.1 today.'
    assert _whole_and_by_character(text) == [
        'It should show "downloaded, restart now?" when it next checks.',
        "Ask Mr. Smith, e.g. Monday, about v2.1 today."]


def test_more_abbreviations_end_no_sentence():
    # "approx." ended a sentence, so the pause fell before "3 GB".
    text = "See Fig. 2 and approx. 3 GB, cf. the docs. Next one here."
    assert _whole_and_by_character(text) == ["See Fig. 2 and approx. 3 GB, cf. the docs.", "Next one here."]


@pytest.mark.parametrize("text", [
    "Wir treffen uns am 23. November um zehn Uhr.", "Der Termin ist am 1. Mai.",
    "Vi mødes den 23. november klokken ti.", "Tapaamme 23. marraskuuta kello kymmenen."])
def test_a_date_is_said_in_one_piece(text):
    assert _whole_and_by_character(text) == [text]


def test_a_number_still_ends_a_sentence_before_another_word():
    for after in ("Morgen messen wir es noch einmal.", "Maier misst es noch einmal."):
        text = "Das Ergebnis der Messung ist 23. " + after
        assert _whole_and_by_character(text) == ["Das Ergebnis der Messung ist 23.", after]


def test_a_long_sentence_is_cut_at_its_last_clause_mark_before_the_cap():
    from fire_engine.speech_text import MAX_CHARS
    first = "This sentence keeps going " + "and going " * 12 + "until a comma,"
    text = first + " and then it goes on " + "for a while " * 20 + "to its end."
    phrases = _whole_and_by_character(text)
    assert phrases[0] == first and all(len(p) <= MAX_CHARS for p in phrases)
    assert " ".join(phrases) == text


def test_joined_phrases_keep_exact_whitespace_for_replay():
    from fire_engine.speech_text import SpeechPhraseStream
    source = "Yes, it is.\n  Indented, the report is ready."
    stream = SpeechPhraseStream()
    phrases = stream.feed("- " + source) + stream.finish()
    assert phrases == ["- " + source]
    assert cut_after("- " + source, 0, phrases[0]) == len(source) + 2


@pytest.mark.parametrize("source,language,expected", [
    ("1. Open the folder.", "en", "One: Open the folder."),
    ("2. Abra a pasta.", "pt", "Dois: Abra a pasta."),
    ("21. Läs rapporten.", "sv", "Tjugoett: Läs rapporten."),
    ("3. 文件", "zh", "三: 文件"),
    ("- Build\n- Test\n- Ship", "en", "Build, Test, Ship"),
    ("See `/my notes/build notes.md`.", "en", "See build notes md."),
    ("- **Save** the `file`.", "en", "Save the file."),
    ("[Read the guide](https://example.org/help).", "en", "Read the guide."),
    ("See /work/tree/reports/summary.txt.", "en", "See summary txt."),
    ("See https://example.org/help/latest?token=private.", "en", "See latest."),
    ("Open https://example.org/.", "en", "Open example.org."),
    ("1. [42](https://example.org/)", "en", ""),
    ("Version 2.1.4 is ready.", "en", "Version 2.1.4 is ready."),
    ("Done.", "en", "Done."),
    ("1.\n-\n2.", "en", ""),
    # words joined by a slash are not a path ("2.14 tokens/s" was said "2.14 s", "10/10" was said "10").
    ("The real speed is 2.14 tokens/s against 0.12.", "en", "The real speed is 2.14 tokens per second against 0.12."),
    ("Your 10/10 case matters.", "en", "Your 10 out of 10 case matters."),
    ("| clone | 8/10 |", "en", "clone, 8 out of 10"),
    ("Use recon/personalization first.", "en", "Use recon personalization first."),
    ("It runs 24/7 and/or on weekends.", "en", "It runs 24 7 and or on weekends."),
    ("Released 12/9/2026.", "en", "Released 12 9 2026."),
    ("Speed 5 MB/s, 3 km/h.", "en", "Speed 5 MB per second, 3 km per hour."),
    ("Clone wici-ai/inferssd first.", "en", "Clone wici-ai inferssd first."),
    ("Son score est 10/10, 5 tokens/s.", "fr", "Son score est 10/10, 5 tokens/s."),
    ("Edit src/app.tsx and engine/fire_engine/speech_text.py.", "en", "Edit app tsx and speech text py."),
    # A task list's box is drawn, not said.
    ("- [ ] Write the brief.", "en", "Write the brief."),
    ("- [x] Ship the fix.", "en", "Ship the fix."),
    ("1. [X] Done it.", "en", "One: Done it."),
    ("- [ ] Write\n- [x] Ship", "en", "Write, Ship"),
    ("A [x] in a sentence stays.", "en", "A [x] in a sentence stays."),
    # Emoji are drawn, not said; a line of only emoji says nothing.
    ("Ready ✅.", "en", "Ready."),
    ("Done ✅ now 🎉", "en", "Done now"),
    ("🎉👍", "en", ""),
    # A table row's cells: "case, score", not "case , score".
    ("| case | score |", "en", "case, score"),
])
def test_exact_model_input(source, language, expected):
    from fire_engine.speech_text import prepare
    assert prepare(source, language) == expected


def test_render_cap_preserves_normal_pcm_and_limits_overlong_audio():
    import numpy as np
    from fire_engine.speech_text import bound_audio, SECONDS_PER_CHAR
    for box, limit in SECONDS_PER_CHAR.items():
        samples = np.ones(8000, dtype=np.float32)
        assert bound_audio(samples, 8000, "A full sentence with enough room.", box) is samples
        clipped = bound_audio(samples, 8000, "Yes.", box)
        assert len(clipped) == int(8000 * 4 * limit)
        assert clipped[-1] == 0
