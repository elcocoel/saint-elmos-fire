"""An app's error for a failed turn reaches the transcript in its own words (every connected app, one place)."""
from fire_engine.homes.chat import page_of


def test_a_failed_turn_shows_the_apps_own_words_as_an_error_line():
    state = {"turns": [{"id": "t1", "startedAt": 1700000000000, "duration": 5, "state": "error",
                        "message": {"text": "hi"},
                        "responseParts": [{"kind": "markdown", "id": "m", "content": "partial"},
                                          {"kind": "error", "id": "t1-error",
                                           "error": {"errorType": "vendor", "message": "Model not available on your plan."}}]}]}
    items = page_of(state, limit=0)["items"]
    error = next(i for i in items if i["body"]["kind"] == "status")
    assert error["body"] == {"kind": "status", "type": "text", "text": "Model not available on your plan.", "tone": "error"}
    assert error["turnScope"] == {"kind": "turn", "turnItemId": "t1"}


def test_an_error_with_no_words_adds_nothing():
    state = {"turns": [{"id": "t1", "startedAt": 1, "state": "error", "message": {"text": "hi"},
                        "responseParts": [{"kind": "error", "error": {"message": "  "}}]}]}
    assert [i["body"]["kind"] for i in page_of(state, limit=0)["items"]] == ["turn", "message"]
