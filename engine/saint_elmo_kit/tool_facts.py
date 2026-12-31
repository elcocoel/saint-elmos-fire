"""What a tool call did, in the one form every bridge sends and Fire's chat draws.

Two facts of a call go beside AHP's own fields:

- the files it changes: ``_meta["saint-elmo/changes"]`` on the call (``chat/toolCallReady`` for an approval that shows
  the change before the person answers, ``chat/toolCallComplete`` for what was changed), a list of
  ``{path, kind: add|update|delete, patch, truncated?}`` with ``patch`` a unified diff;
- what it printed: ``result.content`` text, bounded here. A cut one says so with ``_meta["saint-elmo/outputCut"]``, and
  how its test run went with ``_meta["saint-elmo/outcome"]``: a summary stands at the end, which the cut takes.

An app that hands over a ready patch uses ``patch_change``; one that hands over old and new text, ``text_change``.

Words the user adds to a running turn are a part of it as well, beside its calls and its reply: ``steered_part``.
"""

from __future__ import annotations

import difflib
from urllib.parse import urlsplit

from saint_elmo_kit.outcome import OUTCOME, outcome

CHANGES = "saint-elmo/changes"
#: On a choice of an approval (its ``_meta``): what the app itself says it is, in ACP's words (allow_once, allow_always,
#: reject_once, reject_always). A spoken yes or no is the one that says "once"; without it Fire knows a few ids.
ACP_KIND = "saint-elmo/acpKind"
OUTPUT_CUT = "saint-elmo/outputCut"
#: One file's patch, one call's files, and one call's patches together, in characters: a chat's state holds them.
PATCH_MAX = 64_000
FILES_MAX = 50
CALL_MAX = 200_000
#: What a call printed, as the chat keeps it. The rest stays with the app.
OUTPUT_MAX = 8_000
#: Past this many changed lines the lines in between are shown as replaced, not compared one by one.
COMPARE_MAX = 3_000
KINDS = ("add", "update", "delete")


def _cut(patch: str, limit: int) -> tuple[str, bool]:
    """The patch up to ``limit``, ended at a whole line."""
    if len(patch) <= limit:
        return patch, False
    return patch[: patch.rfind("\n", 0, limit) + 1], True


def _entry(path: str, kind: str, patch: str) -> dict:
    head, cut = _cut(patch, PATCH_MAX)
    return {"path": path, "kind": kind if kind in KINDS else "update", "patch": head, **({"truncated": True} if cut else {})}


def _unified(before: str, after: str) -> str:
    old, new = before.splitlines(), after.splitlines()
    start = 0
    while start < len(old) and start < len(new) and old[start] == new[start]:
        start += 1
    end = 0
    while end < len(old) - start and end < len(new) - start and old[-1 - end] == new[-1 - end]:
        end += 1
    if len(old) - start - end + len(new) - start - end <= COMPARE_MAX:
        return "\n".join(list(difflib.unified_diff(old, new, lineterm="", n=3))[2:]) + "\n" if old != new else ""
    lead = max(0, start - 3)
    tail = min(3, end)
    gone, come = old[start:len(old) - end], new[start:len(new) - end]
    lines = [*(" " + line for line in old[lead:start]), *("-" + line for line in gone), *("+" + line for line in come),
             *(" " + line for line in old[len(old) - end:len(old) - end + tail])]
    count = start - lead + tail
    return "\n".join([f"@@ -{lead + 1},{len(gone) + count} +{lead + 1},{len(come) + count} @@", *lines]) + "\n"


def text_change(path: str, before: str | None, after: str | None) -> dict | None:
    """A change known by its old and new text (None: no such file); None when nothing changed."""
    if not path or before == after:
        return None
    kind = "add" if before is None else "delete" if after is None else "update"
    return _entry(path, kind, _unified(before or "", after or ""))


def patch_change(path: str, kind: str, patch: str) -> dict | None:
    """A change the app hands over as a patch. Codex sends an added or deleted file's bare text there instead."""
    if not path:
        return None
    if kind in ("add", "delete") and not patch.lstrip().startswith(("@@", "--- ", "diff ")):
        return text_change(path, None, patch) if kind == "add" else text_change(path, patch, None)
    return _entry(path, kind, patch if patch.endswith("\n") or not patch else patch + "\n")


def changes_meta(changes: list[dict | None]) -> dict:
    """The call's ``_meta`` entry for its changes, bounded; {} when there are none."""
    kept, room = [], CALL_MAX
    for change in changes:
        if change is None or len(kept) == FILES_MAX:
            continue
        patch, cut = _cut(change["patch"], room)
        room -= len(patch)
        kept.append({**change, "patch": patch, "truncated": True} if cut else change)
    return {CHANGES: kept} if kept else {}


def output(text: str) -> tuple[list[dict], dict]:
    """What a call printed as its ``result.content``, and the call's ``_meta`` entry when it had to be cut."""
    if not text:
        return [], {}
    if len(text) <= OUTPUT_MAX:
        return [{"type": "text", "text": text}], {}
    went = outcome(text)
    return [{"type": "text", "text": text[:OUTPUT_MAX]}], {OUTPUT_CUT: True, **({OUTCOME: went} if went else {})}


#: Beside a call that waits for the user's yes: why the app asks, in its own words. The card shows it over the call.
ASKED_BECAUSE = "saint-elmo/reason"
#: Beside it as well: all the call was given, whole, as the app holds it (its arguments by name). The card shows it so that
#: the user sees everything they allow; a call that shows its change as a diff, or whose ``toolInput`` is all of it, has none.
GIVEN = "saint-elmo/given"

#: On a call that waits for the user's yes to a plan: its ``toolInput`` is the plan, whole, as Markdown. The card draws it
#: as it draws an answer; any other call's words stay in the card's code box.
PLAN = "saint-elmo/plan"

#: On the one choice of a call that waits for the user's yes which the user's own words can go with (``reasonMessage`` of the
#: answer), where the app's program takes words with a no: "optional", or "wanted" when the choice says little without them.
#: The card has a line for them, and they stay in the chat.
WORDS = "saint-elmo/words"


#: On a call that only asks the user something: its questions' words, from its own arguments. The page shows it as the
#: question that was asked, and shows no second row for the card's answer.
ASKS = "saint-elmo/asks"


def asks_meta(arguments) -> dict:
    """The call's ``_meta`` entry when its arguments are questions to the user: a list of them, one with its choices, or a
    form (MCP's ``requestedSchema``)."""
    if not isinstance(arguments, dict):
        return {}
    listed, form = arguments.get("questions"), arguments.get("requestedSchema")
    if isinstance(listed, list) and listed:
        found = [one.get("question") for one in listed if isinstance(one, dict)]
    elif isinstance(arguments.get("options"), list):
        listed, found = [arguments], [arguments.get("question")]
    elif isinstance(form, dict) and isinstance(form.get("properties"), dict) and form["properties"]:
        listed = list(form["properties"].items())
        found = [field.get("description") or field.get("title") or key for key, field in listed if isinstance(field, dict)]
    else:
        return {}
    words = [one.strip() for one in found if isinstance(one, str) and one.strip()]
    return {ASKS: words} if len(words) == len(listed) else {}


def steered_part(ident: str, text: str, attachments: list | None = None) -> dict:
    """The user's words that went into a running turn, where the app took them in: a message of theirs inside it, with
    the files they attached to it."""
    return {"kind": "markdown", "id": ident, "content": text,
            "_meta": {"saint-elmo/role": "user", **({"saint-elmo/attachments": attachments} if attachments else {})}}


def steered_id(message: str) -> str:
    """The part a steered message becomes. A bridge names it in its answer to the steer (``saint-elmo/userItemId``:
    ``<turn>:<part>``), so the sender's own row is the turn's row."""
    return f"{message}-steer"


__all__ = ["ASKED_BECAUSE", "ASKS", "CHANGES", "GIVEN", "OUTPUT_CUT", "OUTPUT_MAX", "PLAN", "asks_meta", "changes_meta", "output", "patch_change", "steered_id", "steered_part", "text_change"]

#: On a finished search of the web: the pages it found, as the app sends them, a list of ``{title, url}``. The row opens to them.
FOUND = "saint-elmo/found"
#: As many as Orca's row shows, and how long one may be.
FOUND_MAX, FOUND_URL_MAX, FOUND_TITLE_MAX = 5, 2048, 200


def found_meta(results) -> dict:
    """The call's ``_meta`` entry for the pages a search found: those with an address the user can open; {} for none."""
    kept = {}
    for one in results if isinstance(results, list) else []:
        url = one.get("url") if isinstance(one, dict) else None
        if not isinstance(url, str) or len(url := url.strip()) > FOUND_URL_MAX or url in kept:
            continue
        try:
            at = urlsplit(url)
            good = at.scheme.lower() in ("http", "https") and at.hostname and at.username is None and at.password is None
        except ValueError:
            continue
        if good:
            title = one.get("title")
            kept[url] = {"title": (title.strip() if isinstance(title, str) else "")[:FOUND_TITLE_MAX] or url, "url": url}
        if len(kept) == FOUND_MAX:
            break
    return {FOUND: list(kept.values())} if kept else {}

#: On a failed call its app's own rules turned away, with nobody asked: what it printed is why, in the app's words, and the row
#: shows them at once.
REFUSED = "saint-elmo/refused"
