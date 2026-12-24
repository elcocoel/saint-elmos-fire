"""A model that refuses a turn, for every stand-in: the words that ask for it, the sentence a person can read, and the
envelope a provider sends it in (what the real apps were given: /credit balance/, seen with each of them)."""
import json

ASKED = "MODEL_REFUSES"
SAYS = "Your credit balance is too low."
ENVELOPE = json.dumps({"type": "error", "error": {"type": "invalid_request_error", "code": 400, "message": SAYS}})
