"""A change of what a chat runs on, made in the app itself. Every stand-in app hears it as a message of this chat: it takes the
new values as its own, says so in the app's own way, keeps them, and answers as it does to ``AFTER``.

    RUNS_ON {"model": "…", "effort": "…", "<another setting>": "…"}

The names are those Fire's page has for the settings.
"""
import json

ASKED = "RUNS_ON"
AFTER = "Hello"


def asked(words: str) -> dict | None:
    return json.loads(words.removeprefix(ASKED)) if words.startswith(ASKED + " ") else None
