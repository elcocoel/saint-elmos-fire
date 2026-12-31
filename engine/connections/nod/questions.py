"""Nod's questions with choices, as the form every app's questions take, and the user's answer back in Nod's words."""
from __future__ import annotations

import re

from connections.nod.native import NodError


def _words(option):
    label, more = option["label"].strip(), str(option.get("description") or "").strip()
    return f"{label}: {more}" if more and more.lower() != label.lower() else label


def split_question(text):
    """What a message says before its question, and the question (Nod's own ``splitQuestion``, ``src/shared/answer-text.ts``)."""
    whole = text.strip()
    question = re.split(r"\n[ \t]*\n", whole)[-1].strip()
    lead = whole[:len(whole) - len(question)].rstrip()
    apart = (lead and "\n" not in question and re.search(r"[?？؟][*_\"'”’)\]]*$", question)
             and not re.match(r"(```|~~~|[-*+] |\d+[.)] |[|>#])", question)
             and len(re.findall(r"^[ \t]*(?:```|~~~)", lead, re.M)) % 2 == 0)
    return (lead, question) if apart else ("", whole)


def question_part(message):
    """The card of a message that asks with choices. One closed without a choice is still named, so its card goes."""
    asked, answer = message.get("answerChoices"), message.get("choiceAnswer")
    waits = message.get("answerChoicesPending") is True
    if not isinstance(asked, dict) or not asked.get("options"):
        return None
    ident = message["id"]
    part = {"kind": "inputRequest", "request": {"id": ident, "questions": [{
        "id": ident, "kind": "multi-select" if asked.get("multiple") else "single-select",
        "message": split_question(message["text"])[1] or "Question", "allowFreeformInput": True,
        "options": [{"id": one["id"], "label": one["label"],
                     **({"description": one["description"]} if one.get("description") else {})} for one in asked["options"]]}]}}
    return part if waits else {**part, "response": "accept" if answer else "cancel"}


def answer_body(message, answers):
    """The message Nod takes as the answer: the chosen options in its own words, the user's, or both."""
    given = (answers or {}).get(message["id"]) or {}
    value = given.get("value") if given.get("state") == "submitted" else None
    if not isinstance(value, dict):
        raise NodError("Choose an answer.")
    kind, said = value.get("kind"), value.get("value")
    ids = [said] if kind == "selected" else said if kind == "selected-many" else []
    typed = [said] if kind == "text" else value.get("freeformValues") or []
    words = "\n".join(str(one).strip() for one in typed if str(one).strip())
    chosen = [one for one in message["answerChoices"]["options"] if one["id"] in (ids or [])]
    if len(chosen) != len(ids or []) or not (chosen or words):
        raise NodError("Choose an answer.")
    if words and chosen and not message["answerChoices"].get("multiple"):
        chosen = []
    lines = [_words(one) for one in chosen] + ([words] if words else [])
    choice = {**({"choiceIds": [one["id"] for one in chosen]} if chosen else {}), **({"custom": True} if words else {})}
    return {"text": "\n".join(lines), "replyToMessageId": message["id"], "questionAnswer": choice}


__all__ = ["answer_body", "question_part", "split_question"]
