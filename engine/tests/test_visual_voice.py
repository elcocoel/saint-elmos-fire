"""Visuals remain in the transcript. Only their surrounding words reach a voice."""
import pytest

from fire_engine.speech_text import JoinedPhraseStream, prepare
from fire_engine.visual_directives import without_visual_lines
from test_quiet_marker_voice import _live, _select
from test_speech_identity import _assistant, _turn_item

pytestmark = pytest.mark.usefixtures("only_kokoro")

VISUAL = '::orca-visual{file="cards-nav-6b12.html" title="Cards. Navigation today."}'
HOOK = '::orca-webhook{hook="wh_1234567890abcdef"}'


@pytest.mark.parametrize("streaming", [True, False])
def test_visual_and_webhook_are_silent_live_even_in_deltas(tmp_path, streaming):
    line = VISUAL[:-1] + ' extra="' + "Long. " * 40 + '"}'
    text = "Before.\n  " + line + "\r\n" + HOOK + "\nAfter."
    spoken, _, _ = _live(tmp_path, [("a1", list(text))], streaming=streaming)
    assert spoken == (["Before.", "After."] if streaming else ["Before.\nAfter."])


def test_visual_and_webhook_are_silent_on_select_and_replay(tmp_path):
    text = "\n".join([VISUAL, HOOK, VISUAL.replace("orca-visual", "orca-webhook")])
    assert _select(tmp_path, [_turn_item(done=True), _assistant("a1", 41, text)])[1] == []
    assert prepare(text) == ""
    stream = JoinedPhraseStream(500)
    pieces = stream.feed("Before.\n" + text + "\nAfter.") + stream.finish()
    assert [prepare(p) for p in pieces] == [prepare("Before.\nAfter.")]


def test_visual_speech_rule_leaves_prose_and_examples_alone():
    for text in ("See " + VISUAL, "~~~\n" + VISUAL + "\n~~~", VISUAL + " is the example.",
                 '::orca-visual{title="No file"}', '::orca-webhook{hook="no"}', "    " + VISUAL):
        assert without_visual_lines(text) == text
    assert without_visual_lines("Before.\n\n" + VISUAL + "\n\nAfter.") == "Before.\n\nAfter."
