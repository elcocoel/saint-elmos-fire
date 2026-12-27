"""An app's error as the one line the user reads: the app's own sentence, never the code, number or address around it."""
from __future__ import annotations

import json

import pytest

from fire_engine.homes.chat import page_of
from saint_elmo_kit.plain_error import NO_REASON, plain_error

LOW = "Your credit balance is too low."
OFFLINE = "stream disconnected before completion: error sending request"


@pytest.mark.parametrize("said, line", [
    # Codex: what its app-server gives for a refused model, a signed-out user, a line that dropped, too many tries
    ({"message": json.dumps({"type": "error", "error": {"type": "invalid_request_error", "code": 400, "message": LOW}}),
      "codexErrorInfo": "other", "additionalDetails": None}, LOW),
    ({"message": "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, "
                 "url: https://api.example/v1/responses, cf-ray: 9ab-CDG, request id: req_1", "codexErrorInfo": "unauthorized"},
     "Missing bearer or basic authentication in header"),
    ({"message": f"{OFFLINE} for url (https://api.example/v1/responses)",
      "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": None}}}, OFFLINE),
    ({"message": "Your access token could not be refreshed. Please sign in again."},
     "Your access token could not be refreshed. Please sign in again."),
    # the other apps' envelopes: a number in front, Python's own words, an error in an error
    (f'API Error: 400 {{"type":"error","error":{{"type":"invalid_request_error","message":"{LOW}"}}}}', LOW),
    (f"Error code: 400 - {{'type': 'error', 'error': {{'message': '{LOW}'}}}}", LOW),
    (f"400 {LOW}", LOW),
    (LOW, LOW),
    # Grok Build's, with the status and the address in front; Cursor Agent's, with its own kind and code
    ("API error (status 402 Payment Required): insufficient_quota: Upgrade your plan to continue", "Upgrade your plan to continue"),
    ("Unauthorized (401) from https://api.example/v1/chat/completions: Please sign in to continue\n\n  Model:     one\n  Auth:      ApiKey",
     "Please sign in to continue"),
    ("Error: ConnectError: [resource_exhausted] You've hit your usage limit", "You've hit your usage limit"),
    ("Error: [unauthenticated] Backend rejected authentication.", "Backend rejected authentication."),
    # what a JavaScript app says with no network
    ("Error: RetriableError: [unavailable] connect ECONNREFUSED 127.0.0.1:9", "Could not connect to the model service."),
    ("exception TypeError: fetch failed sending request", "Could not connect to the model service."),
    ("TypeError: fetch failed", "Could not connect to the model service."),
    # nothing a person can read
    ("429", NO_REASON), ("model_not_found", NO_REASON), ("", NO_REASON), (None, NO_REASON), ("{'message': '", NO_REASON),
])
def test_the_line_is_the_apps_own_sentence(said, line):
    for words in (said, str(said) if said is not None else None):
        assert plain_error(words) == line


def test_the_page_has_one_error_line_and_it_is_not_the_reply():
    turn = {"id": "t", "state": "error", "startedAt": "2026-01-01T00:00:00Z", "message": {"text": "hi"},
            "responseParts": [{"kind": "error", "id": "e", "error": {"message": str({"message": LOW, "code": 400})}}]}
    (line,) = [item["body"] for item in page_of({"turns": [turn]})["items"] if item["body"].get("tone") == "error"]
    assert line == {"kind": "status", "type": "text", "text": LOW, "tone": "error"}, "a status line, so it is not read aloud"
