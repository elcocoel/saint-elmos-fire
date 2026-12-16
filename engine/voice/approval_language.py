# Lifted from: Saint Elmo Systems
# Mode: verbatim
# Modifications: none
"""One approval vocabulary for spoken consent and dispatch alignment.

Short standalone words remain valid for compatibility, but voice guidance
prefers longer phrases because transcription is least reliable on tiny
utterances such as ``go``.
"""

from __future__ import annotations

import re


APPROVAL_UTTERANCES = frozenset(
    {
        "yes",
        "yes please",
        "yes approve",
        "yeah",
        "yep",
        "yup",
        "okay",
        "ok",
        "approve",
        "approved",
        "approve it",
        "allow",
        "allow it",
        "permit",
        "permit it",
        "confirm",
        "affirmative",
        "proceed",
        "please proceed",
        "go",
        "go ahead",
        "do it",
        "just do it",
        "you have my permission",
        "you have my permission to execute as stated",
        "you are authorized",
    }
)

DENIAL_UTTERANCES = frozenset(
    {
        "no",
        "nope",
        "deny",
        "deny it",
        "denied",
        "don't",
        "do not",
        "stop",
        "cancel",
        "reject",
        "reject it",
        "negative",
        "abort",
    }
)

PREFERRED_APPROVAL_UTTERANCES = (
    "just do it",
    "you have my permission",
    "you have my permission to execute as stated",
    "you are authorized",
)

TRANSCRIPTION_CONTEXT = (
    "The voice transcriber is unreliable with very short words and short "
    "standalone sentences, especially “go”; accept them for compatibility, "
    "but prefer the longer approval phrases."
)


def consent_voice_choice(text: str) -> str | None:
    """Return one-shot approval/denial only for an exact, unambiguous utterance."""

    raw = (text or "").strip()
    if "?" in raw:
        return None
    candidate = re.sub(r"[^a-z0-9']+", " ", raw.lower()).strip()
    if candidate in APPROVAL_UTTERANCES:
        return "once"
    if candidate in DENIAL_UTTERANCES:
        return "deny"
    return None


__all__ = [
    "APPROVAL_UTTERANCES",
    "DENIAL_UTTERANCES",
    "PREFERRED_APPROVAL_UTTERANCES",
    "TRANSCRIPTION_CONTEXT",
    "consent_voice_choice",
]
