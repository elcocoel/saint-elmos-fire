"""What Fire says of an app it can't reach: its name, what is wrong and what to do next, in words anyone can use. What
went wrong exactly (an exit code, a log's last line, a path) goes to the log (supervisor.py, ``_show``).

Two endings for the same trouble. ``ICON``: the app's icon on the rail starts it again at once (``Homes.go_first``), for
every app. ``BUTTON``: a connection that comes with Fire has its own button beside the line (connection_setup.py)."""

from __future__ import annotations

from saint_elmo_kit.plain_error import app_reason
from saint_elmo_kit.start_reason import start_reason

#: What setup keeps of a program that ended and said nothing.
SILENT_END = "it ended without a word"

ICON = {
    "missing": "Fire can’t find {name} on this computer. Install it, then click its icon on the rail.",
    "sign-in": "{name} is signed out. Sign in to it, then click its icon on the rail.",
    "access": "Your {name} account doesn’t have access. Check the account, then click its icon on the rail.",
    "quota": "{name} has reached its usage limit. When it resets, click its icon on the rail.",
    "update": "{name} needs an update. Update it, then click its icon on the rail.",
    "start": "{name} didn’t start. Click its icon on the rail to try again.",
    "silent": "{name} didn’t answer. Click its icon on the rail to try again.",
    "error": "{name} answered with an error. Click its icon on the rail to try again.",
    "old": "{name}’s connection was made for an older Fire. Ask the agent that made it to make it again.",
    "unfinished": "{name}’s connection isn’t finished. Ask the agent that made it to finish it.",
    "unsafe": "Other accounts on this computer can change {name}’s connection, so Fire didn’t start it. "
              "Ask the agent that made it to fix that.",
    "again": "{name} stopped. Fire is starting it again.",
    "agent": "{name}’s agent is starting it.",
}
BUTTON = {
    "missing": "{name} isn’t on this computer. Install it to bring its chats back.",
    "sign-in": "{name} is signed out. Sign in to bring its chats back.",
    "access": "Your {name} account doesn’t have access. View its access to see why.",
    "quota": "{name} has reached its usage limit. View its access to see when it resets.",
    "update": "{name} needs an update. Update it to bring its chats back.",
    "start": "{name} didn’t start. Check that it opens by itself, then press Try again.",
    "silent": "{name} didn’t answer. Check that it opens by itself, then press Try again.",
    "error": "{name} answered with an error. Check that it works by itself, then press Try again.",
    "unsafe": "Other accounts on this computer can change {name}’s connection, so Fire didn’t start it. "
              "Make Fire’s folder yours alone, then press Try again.",
    "odd": "{name} didn’t answer in a way Fire understands. Check that it opens by itself, then press Try again.",
}
#: A program with no window of its own that didn't start or didn't answer: nothing to open and look at, so the way out is to
#: get it again when it said nothing, or what it said itself (``own_reason``). Words no person can read stay behind Copy:
#: getting it again wouldn't change what they say.
TOOL = "{name} didn’t start. Get it again."
TOOL_UNREAD = "{name} didn’t start."
TOOL_WHY = "{name} didn’t start: {own}."
OWN_MAX = 80
#: The same for setup's tile, which has the app's name above it and its button beside it: what happened, and what to check,
#: on two lines at most, so no tile grows (packages/first-run/src/first-run.css). Copy there takes the whole sentence.
SHORT = {
    "missing": "Isn’t on this computer. Install it.",
    "sign-in": "Is signed out. Sign in to it.",
    "access": "This account has no access.",
    "quota": "Its usage limit is reached.",
    "update": "Needs an update.",
    "start": "Didn’t start. Check it opens by itself.",
    "silent": "Didn’t answer. Check it opens by itself.",
    "error": "Gave an error. Check it works by itself.",
    "old": "Made for an older Fire. Ask its agent.",
    "unfinished": "Isn’t finished. Ask its agent.",
    "unsafe": "Can’t start: Fire’s folder isn’t private.",
    "again": "Stopped. Fire is starting it again.",
    "agent": "Its agent is starting it.",
    "odd": "Fire can’t read its reply. Check it opens.",
}
AGAIN = ". Fire is trying again."
#: What a refused read or write says of an app that isn't connected.
AWAY = "{name} is not connected to Fire right now. Click its icon on the rail to see why."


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
        (AGAIN, "Try again.", "to try again."))
    if said_why or sentence in (TOOL.format(name=name), TOOL_UNREAD.format(name=name)):
        return f"D{sentence.removeprefix(name).strip()[1:]}"  # the tile has the name above it
    begins = {words[why].partition(". ")[0].format(name=name): why for words in (ICON, BUTTON) for why in words}
    why = next((begins[first] for first in sorted(begins, key=len, reverse=True) if sentence.startswith(first)), None)
    if why and sentence.endswith(AGAIN):
        return SHORT[why].partition(". ")[0] + AGAIN
    return SHORT[why] if why else None


def trying(why: str) -> str:
    """The sentence while Fire tries again by itself after ``why``: what is wrong stays in view. Where the person has
    something to do first, that stays too."""
    sentence = ICON[why]
    return sentence.partition(". ")[0] + AGAIN if why in ("start", "silent", "error") else sentence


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
    if any(key in str(words) for key in ("isn't on this computer", "isn’t on this computer")):
        return "missing"
    found = blocker(words)
    return otherwise if found == "retry" else found


def name_of(home_id: str, entry: dict | None) -> str:
    """The app's name; before its entry can be read, its id as a name (as the page does, ``appNameOf``)."""
    return str((entry or {}).get("name") or " ".join(part.capitalize() for part in home_id.split("-") if part))
