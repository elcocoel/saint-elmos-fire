"""What Fire says of an app it can't reach: its name, what is wrong and what to do next, in words anyone can use. What
went wrong exactly (an exit code, a log's last line, a path) goes to the log (supervisor.py, ``_show``).

Two endings for the same trouble. ``ICON``: the app's icon on the rail starts it again at once (``Homes.go_first``), for
every app. ``BUTTON``: a connection that comes with Fire has its own button beside the line (connection_setup.py)."""

from __future__ import annotations

import re

from fire_engine.boxes import said as download
from saint_elmo_kit.plain_error import app_reason
from saint_elmo_kit.start_reason import start_reason

#: What setup keeps of a program that ended and said nothing.
SILENT_END = "it ended without a word"

ICON = {
    "missing": "Install {name}, then press its icon",
    "sign-in": "Sign in to {name}, then press its icon",
    "access": "Your {name} account has no access",
    "quota": "{name}’s usage limit is reached",
    "update": "Update {name}, then press its icon",
    "start": "{name} didn’t start. Press its icon",
    "silent": "{name} didn’t answer. Press its icon",
    "error": "{name} gave an error. Press its icon",
    "old": "{name}’s connection is too old. Ask its agent",
    "unfinished": "{name}’s connection isn’t finished. Ask its agent",
    "unsafe": "{name}’s connection isn’t private. Ask its agent",
    "again": "{name} stopped. Starting again…",
    "agent": "{name}’s agent is starting it",
}
BUTTON = {
    "missing": "{name} isn’t installed",
    "sign-in": "{name} is signed out",
    "access": "Your {name} account has no access",
    "quota": "{name}’s usage limit is reached",
    "update": "{name} needs an update",
    "start": "{name} didn’t start. Check it opens",
    "silent": "{name} didn’t answer. Check it opens",
    "error": "{name} gave an error. Check it works",
    "unsafe": "{name} can’t start. Fire’s folder isn’t private",
    "odd": "Fire can’t read {name}’s reply. Check it opens",
}
#: A program with no window of its own that didn't start or didn't answer: nothing to open and look at, so the way out is to
#: get it again when it said nothing, or what it said itself (``own_reason``). Words no person can read stay behind Copy:
#: getting it again wouldn't change what they say.
TOOL = "{name} didn’t start. Get it again"
TOOL_UNREAD = "{name} didn’t start"
TOOL_WHY = "{name} didn’t start: {own}"
OWN_MAX = 80
#: Windows asked before it added a part the app needs, and didn't get a yes.
REFUSED = "{name} needs {what}. Choose Yes when Windows asks"
#: An app's installer that stopped: what happened and what to do. Why is asked as for any download (boxes/said.py), and
#: these are for what only an installer meets. Its own words stay behind Copy.
STOPPED = "{name}’s installer stopped"
STOPPED_SLOW = "{name}’s installer took too long"
STOPPED_WRITE = "{name}’s installer can’t save its files"
STOPPED_TOOL = "{name} needs {tool}. Install it first"
#: The same for Node.js, whether it is too old or not here at all, for every app (connection_setup.py, _needs).
UPDATE_NODE = "Update Node.js"
STOPPED_RULES = "This computer blocks {name}’s installer"
STOPPED_SHORT = {
    STOPPED: "Installer stopped",
    STOPPED_SLOW: "Took too long",
    STOPPED_WRITE: "Can’t save its files",
    STOPPED_TOOL: "Needs {tool}",
    STOPPED_RULES: "Blocked on this computer",
}
#: The same for setup's tile, which has the app's name above it and its button beside it: what happened, and what to check,
#: on two lines at most, so no tile grows (packages/first-run/src/first-run.css). Copy there takes the whole sentence.
SHORT = {
    "missing": "Not installed",
    "sign-in": "Signed out",
    "access": "No access",
    "quota": "Usage limit reached",
    "update": "Needs an update",
    "start": "Didn’t start. Check it opens",
    "silent": "Didn’t answer. Check it opens",
    "error": "Gave an error. Check it works",
    "old": "Too old. Ask its agent",
    "unfinished": "Not finished. Ask its agent",
    "unsafe": "Fire’s folder isn’t private",
    "again": "Stopped. Starting again…",
    "agent": "Its agent is starting it",
    "odd": "Can’t read its reply. Check it opens",
}
AGAIN = ". Trying again…"
#: What a refused read or write says of an app that isn't connected; and while Fire connects it by itself.
AWAY = "{name} isn’t connected. Press its icon"
COMING = "Connecting {name}."
#: The troubles Fire tries again after by itself, with nothing for the person to do first.
TRIES = ("start", "silent", "error")


def because(sentence: str, own: str) -> str:
    """``sentence`` with the app's own reason in it, when it gave one: "Codex didn’t start: <reason>. <what to do>"."""
    first, stop, rest = sentence.partition(". ")
    return f"{first}: {own.rstrip('.')}{stop}{rest}" if own else sentence


def ended_with(code: int | None) -> str:
    """What is known of a program that ended and said nothing. A code past 255 is Windows' own: the system stopped it, as it
    does when a part the program needs isn't on this computer. Getting the program again doesn't bring that part."""
    return f"the system stopped it (0x{code:x})" if code is not None and code > 255 else SILENT_END


def own_reason(words) -> str:
    """What a program said as it ended, when that is a short line a person can read; else ""."""
    own = app_reason(start_reason(str(words)), "").rstrip(".")
    return own if len(own) <= OWN_MAX and own != SILENT_END else ""


def short(sentence: str, name: str) -> str | None:
    """``SHORT`` for one of the sentences above, by how it begins; None for any other words."""
    said_why = sentence.startswith(TOOL_WHY.partition("{own}")[0].format(name=name)) and not sentence.endswith(
        (AGAIN, *(words["start"].partition(". ")[2] for words in (ICON, BUTTON))))
    if said_why or sentence in (TOOL.format(name=name), TOOL_UNREAD.format(name=name)):
        return f"D{sentence.removeprefix(name).strip()[1:]}"  # the tile has the name above it
    if sentence.startswith(f"{name} needs ") and sentence.endswith(REFUSED.partition("}. ")[2]):
        return "Choose Yes when Windows asks"  # what it needs, the tile said before the press
    if sentence == UPDATE_NODE:
        return sentence
    for whole, brief in STOPPED_SHORT.items():
        if found := re.fullmatch(re.escape(whole).replace(r"\{name\}", re.escape(name)).replace(r"\{tool\}", "(.+?)", 1)
                                 .replace(r"\{tool\}", r"\1"), sentence):
            return brief.format(tool=found[1] if found.groups() else "")
    if brief := download.short(sentence):
        return brief
    begins = {words[why].partition(". ")[0].format(name=name): why for words in (ICON, BUTTON) for why in words}
    why = next((begins[first] for first in sorted(begins, key=len, reverse=True) if sentence.startswith(first)), None)
    if why and sentence.endswith(AGAIN):
        return SHORT[why].partition(". ")[0] + AGAIN
    return SHORT[why] if why else None


def stopped(err: BaseException, name: str) -> str:
    """Why an app's installer stopped, and what to do: the sentence for ``err``, never a guess."""
    words = str(getattr(err, "output", "") or "")
    if getattr(err, "slow", False):
        return STOPPED_SLOW.format(name=name)
    if "running scripts is disabled" in words:
        return STOPPED_RULES.format(name=name)
    if getattr(err, "code", None) == 127 and (tool := re.search(r"\b([\w.-]+): (?:command )?not found", words)):
        return UPDATE_NODE if tool[1] == "node" else STOPPED_TOOL.format(name=name, tool=tool[1])
    why = download.sort(err, STOPPED)
    if why == download.CANT_WRITE:
        return STOPPED_WRITE.format(name=name)
    return STOPPED.format(name=name) if why == STOPPED else download.said(err, name=name)


def trying(why: str) -> str:
    """The sentence while Fire tries again by itself after ``why``: what is wrong stays in view. Where the person has
    something to do first, that stays too."""
    sentence = ICON[why]
    return sentence.partition(". ")[0] + AGAIN if why in TRIES else sentence


#: The steps that stand between the person and an answer: one of them is over the moment the app answers.
BLOCKS = ("sign-in", "access", "quota", "update")


def blocker(error) -> str:
    """The step an app's own words ask for; ``retry`` when they name none."""
    text = str(error).lower()
    if any(key in text for key in ("quota", "429", "rate limit", "usage limit")):
        return "quota"
    if any(key in text for key in ("unauthorized", "401", "not logged", "sign in", "not signed in", "signed out", "expired token")):
        return "sign-in"
    if any(key in text for key in ("403", "forbidden", "policy", "permission denied", "not entitled")):
        return "access"
    if any(key in text for key in ("unknown command", "method not found", "unknown option", "unsupported",
                                    "protocol packages are missing", "no dependency environment is committed")):
        return "update"
    return "retry"


def cause(words, otherwise: str) -> str:
    """What is wrong, from the app's own last words; ``otherwise`` when they don't say."""
    if any(key in str(words) for key in ("isn't on this computer", "isn’t on this computer", "isn’t installed")):
        return "missing"
    found = blocker(words)
    return otherwise if found == "retry" else found


def name_of(home_id: str, entry: dict | None) -> str:
    """The app's name; before its entry can be read, its id as a name (as the page does, ``appNameOf``)."""
    return str((entry or {}).get("name") or " ".join(part.capitalize() for part in home_id.split("-") if part))
