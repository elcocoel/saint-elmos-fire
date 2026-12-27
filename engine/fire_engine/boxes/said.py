"""A download that failed, for a person: one plain sentence for what happened, a second for what to do when there is
something to do, and the machine's own text for whoever has to diagnose it.

``said(err)`` is the sentence, asked wherever a failed download or set-up step reaches a screen (the queue in runner.py).
It follows the exception to its cause, and a helper program's own last words for what only it knows (``sort``). The
sentence never shows an inside word: no file, exception or status number; a model keeps its real name.

``details(err)`` is the machine text, sent beside the sentence and shown behind its Copy: every exception from the outside
in, the helper program's last lines, then Fire's version and the system. The home folder is ``~`` in it, and no name, key
or signed address is.

A failure with a sentence of its own (``Said``) is passed on as it is. A cause not known here is said to be unknown, so a
failure is never silent, never raw and never explained by a guess. Stdlib and the platform layer only: the boxes run
before any venv exists."""

from __future__ import annotations

import errno
import http.client
import os
import re
import socket
import ssl
from pathlib import Path

# {name} is the model's or part's real name, {host} the server asked. "press Retry" is the button beside the sentence;
# where that button has another name, the page puts it there (packages/first-run/src/FailedLine.tsx).
NO_ROOM = "This computer ran out of room for {name}. Free up some space, then press Retry."
CANT_WRITE = "Fire isn’t allowed to save files in its folder on this computer. Check the folder’s permissions, then press Retry."
UNREACHED = "Fire can’t reach the internet. Check your connection, then press Retry."
SILENT = "The download stopped because nothing arrived for a while. Check your connection, then press Retry."
DROPPED = "The connection dropped before the download was done. Check your connection, then press Retry."
CLOCK = "This computer’s date is wrong, so the download can’t be verified. Set the date, then press Retry."
WATCHED = "Fire can’t make a safe connection to {host}, so it stopped the download. Try another network, then press Retry."
WEB_PAGE = "This network wants you to sign in first. Open a browser, sign in, then press Retry."
REFUSED = "{host} refused the download, or this network blocks it. Try another network, then press Retry."
GONE = "{name} isn’t at {host} any more. A newer Fire may know where it is: update Fire, then press Retry."
BUSY = "{host} can’t send the download right now. Wait a few minutes, then press Retry."
WRONG_FILE = "The file arrived damaged. Press Retry to fetch it again."
CHECK = "{name} is downloaded, but it didn’t work when Fire tried it. Press Retry. If it fails again, copy the details and ask your AI."
IN_THE_WAY = "Files that Fire didn’t make are where {name} goes, so Fire left them alone. Copy the details to see where, move them, then press Retry."
SETUP = "Something went wrong while setting up {name}, and Fire doesn’t recognise it. Copy the details and ask your AI."
REQUEST = "That didn’t work, and Fire doesn’t recognise why. Copy the details and ask your AI."
DOWNLOAD = "Something went wrong that Fire doesn’t recognise. Copy the details and ask your AI."

#: Every sentence, for the checks on them (tests/test_plain_failures.py).
SENTENCES = (NO_ROOM, CANT_WRITE, UNREACHED, SILENT, DROPPED, CLOCK, WATCHED, WEB_PAGE, REFUSED, GONE, BUSY, WRONG_FILE,
             CHECK, IN_THE_WAY, SETUP, REQUEST, DOWNLOAD)

#: The same for a card (Voice settings' Light and Better), which has its button beside it: what happened, and what to check,
#: on two lines at most, so no card grows. Copy there takes the whole sentence.
SHORT = {
    NO_ROOM: "Not enough room. Free up some space.",
    CANT_WRITE: "Can’t save files. Check Fire’s folder.",
    UNREACHED: "No internet. Check your connection.",
    SILENT: "Download stalled. Check your connection.",
    DROPPED: "The connection dropped. Check it.",
    CLOCK: "This computer’s date is wrong. Set it.",
    WATCHED: "No safe connection. Try another network.",
    WEB_PAGE: "Sign in to this network in a browser.",
    REFUSED: "Download refused. Try another network.",
    GONE: "The file is gone. Update Fire.",
    BUSY: "The server is busy. Wait a few minutes.",
    WRONG_FILE: "The file arrived damaged.",
    CHECK: "Downloaded, but it didn’t work.",
    IN_THE_WAY: "Other files are in its way. Move them.",
    SETUP: "Setting it up failed. Ask your AI why.",
    REQUEST: "That didn’t work. Ask your AI why.",
    DOWNLOAD: "Something went wrong. Ask your AI why.",
}

#: What stands for a figure Fire doesn't have.
SOMETHING, SOMEWHERE = "this download", "the server"


def no_room(name: str, need: str, free: str) -> str:
    """NO_ROOM with its figures, where Fire knows them."""
    needs = "need" if name.endswith("s") else "needs"  # "Core components"
    return f"Not enough room: {name} {needs} {need} and this computer has {free} free. Free up some space, then press Retry."


def short(sentence: str) -> str | None:
    """``SHORT`` for a sentence with its names filled in, NO_ROOM's with its figures too; None for any other words."""
    if figures := re.fullmatch(r"Not enough room: .+ needs? (.+) and this computer has (.+) free\. .+", sentence):
        return "Needs {}, only {} free.".format(*figures.groups())
    for whole, brief in SHORT.items():
        if re.fullmatch(re.sub(r"\\\{\w+\\\}", ".+", re.escape(whole)), sentence, re.IGNORECASE):
            return brief
    return None


class Said(Exception):
    """A failure whose words are already the person's; ``output`` is its machine text."""


class WrongFile(Exception):
    """What arrived isn't the file the recipe pins."""


class Dropped(Exception):
    """The answer ended before the file did, and nothing more came."""


class WebPage(Exception):
    """A network's own page came in the file's place (a sign-in page)."""


class InTheWay(Exception):
    """Files Fire didn't make are at the download's place: never replaced."""


class CheckFailed(Exception):
    """Everything arrived and was set up, and the self-check still failed."""


_FULL = {errno.ENOSPC, getattr(errno, "EDQUOT", errno.ENOSPC)}
_NO_WRITE = {errno.EACCES, errno.EPERM, errno.EROFS}
_AWAY = {errno.ECONNREFUSED, errno.ENETDOWN, errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EHOSTDOWN, errno.EADDRNOTAVAIL}
#: OpenSSL's numbers for a certificate that isn't valid yet, or not any more: today's date is the likely reason.
_DATES = {9, 10}

#: A helper program's own words (uv's), and what they mean. In order: the first that fits.
_WORDS = tuple((re.compile(mark, re.IGNORECASE), line) for mark, line in (
    (r"no space left|disk is full|not enough space|os error (?:28|112)\b|quota exceeded", NO_ROOM),
    (r"invalid peer certificate: (?:expired|notvalidyet|certificate (?:has )?(?:expired|not valid))", CLOCK),
    (r"invalid peer certificate|certificate verify failed|unknownissuer", WATCHED),
    (r"\b(?:401|403|407|451) (?:unauthorized|forbidden|proxy|unavailable)|status client error \((?:401|403|407|451)", REFUSED),
    (r"status client error \((?:404|410)", GONE),
    (r"status client error \((?:408|429)|status server error", BUSY),
    (r"hash mismatch|invalid (?:zip|gzip|deflate)|failed to extract", WRONG_FILE),
    (r"\btimed? ?out\b", SILENT),
    (r"dns error|failed to lookup|tcp connect error|connection refused|network is unreachable|no route to host", UNREACHED),
    (r"connection (?:reset|closed|aborted)|unexpected eof|incompletemessage|error sending request", DROPPED),
    (r"permission denied|access is denied|read-only file system|os error (?:5|13|30)\b", CANT_WRITE),
))


def chain(err: BaseException) -> list[BaseException]:
    """``err`` and what caused it, outermost first."""
    out: list[BaseException] = []
    while err is not None and err not in out:
        out.append(err)
        err = err.__cause__ or (None if err.__suppress_context__ else err.__context__)
    return out


def _of(err: BaseException) -> str | None:
    """The sentence for this one exception, by what it is."""
    if isinstance(err, WebPage):
        return WEB_PAGE
    if isinstance(err, WrongFile):
        return WRONG_FILE
    if isinstance(err, CheckFailed):
        return CHECK
    if isinstance(err, InTheWay):
        return IN_THE_WAY
    if isinstance(err, ssl.SSLCertVerificationError):
        return CLOCK if err.verify_code in _DATES else WATCHED
    if isinstance(err, (Dropped, ssl.SSLEOFError, http.client.HTTPException, ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
        return DROPPED
    if isinstance(err, socket.gaierror):
        return UNREACHED
    if isinstance(err, (TimeoutError, socket.timeout)):
        return SILENT
    if isinstance(err, ssl.SSLError):
        return WATCHED
    if isinstance(err, OSError):
        return (NO_ROOM if err.errno in _FULL else CANT_WRITE if err.errno in _NO_WRITE
                else UNREACHED if err.errno in _AWAY else SILENT if err.errno == errno.ETIMEDOUT else None)
    status = getattr(err, "http_status", None)
    if status is not None:
        return (REFUSED if status in (401, 403, 407, 451) else GONE if status in (404, 410)
                else BUSY if status in (408, 425, 429) or status >= 500 else None)
    return None


def why(err: BaseException, general: str) -> str:
    """Why something failed, for a line of the window: a full disk, else the app's or Fire's own sentence when it has one
    a person can read, else ``general``."""
    from saint_elmo_kit.plain_error import app_reason

    line = for_a_request(err)
    if line != REQUEST:
        return line
    return general if isinstance(err, OSError) and err.errno is not None else app_reason(str(err), general)


def for_a_request(err: BaseException, own: Path | None = None) -> str:
    """The line for a request of the window that failed in a way nobody foresaw: a full disk, or Fire's own folder
    (``own``) closed to it; else that it didn't work. Never a download's sentences: no server was asked."""
    for one in chain(err):
        if isinstance(one, OSError) and one.errno in _FULL:
            return NO_ROOM
        if isinstance(one, OSError) and one.errno in _NO_WRITE and own is not None and one.filename:
            if Path(os.fsdecode(one.filename)).is_relative_to(own):
                return CANT_WRITE
    return REQUEST


def sort(err: BaseException, otherwise: str = DOWNLOAD) -> str:
    """Which of the sentences a failure gets; ``otherwise`` when nothing known explains it."""
    causes = chain(err)
    line = next((found for one in causes if (found := _of(one))), None)
    if line is None:
        words = _output(causes)
        line = next((found for mark, found in _WORDS if mark.search(words)), None)
    return line or otherwise


#: What the connection does, not the file or this machine: the same thing may work the next time.
_CONNECTION = {UNREACHED, SILENT, DROPPED, CLOCK, WATCHED, WEB_PAGE, REFUSED, BUSY}


def offline(err: BaseException) -> bool:
    """Whether only the connection stopped it."""
    return sort(err, "") in _CONNECTION


def at_launch(err: BaseException) -> str | None:
    """The sentence for a first launch whose setup stopped, for the shells' splash and the button beside it there. None
    when nothing known explains it, or when it is the release's own doing: the shells count those against the release.
    engine/bootstrap, apps/desktop/said.cjs and apps/mac/Sources/EngineHost.swift say the same words, as they run before
    this can (tests/test_setup_stopped.py compares them)."""
    if sort(err, "") in ("", GONE, WRONG_FILE):
        return None
    return said(err, name="Fire").replace("press Retry", "press Try again")


def _output(causes: list[BaseException]) -> str:
    return next((found for one in causes if (found := getattr(one, "output", None))), "")


def _host(causes: list[BaseException]) -> str:
    asked = next((host for one in causes if (host := getattr(one, "host", None))), None)
    if asked is None and (named := re.search(r"https?://(?:[^\s/@]*@)?([\w.-]+)", _output(causes))):
        asked = named.group(1)
    return asked or SOMEWHERE


def said(err: BaseException, otherwise: str = DOWNLOAD, *, name: str = SOMETHING) -> str:
    """The sentence for the person."""
    causes = chain(err)
    own = next((str(one) for one in causes if isinstance(one, Said) and str(one)), None)
    if own:
        return own
    line = sort(err, otherwise).format(name=name, host=_host(causes))
    return line[0].upper() + line[1:] if line.startswith((SOMEWHERE, SOMETHING)) else line


# ── the machine's text ──────────────────────────────────────────────────────────────

DETAILS_MAX = 6000
#: The home folder of whoever it is, on each system: never a name in what a person pastes elsewhere.
_HOMES = re.compile(r"(?i)(?:\b[a-z]:(?:\\+|/)users(?:\\+|/)|/users/|/home/)(?!shared\b)[^\\/\s'\":;,)]+")
_KEYS = (
    (re.compile(r"(https?://)[^\s/@]+@"), r"\1"),  # a proxy's name and password
    (re.compile(r"(https?://[^\s?#'\"`<>)]+)[?#][^\s'\"`<>)]*"), r"\1"),  # a signed address's signature
    (re.compile(r"(?i)\b(bearer|basic)\s+[\w.~+/=-]{8,}"), r"\1 (removed)"),
    (re.compile(r"(?i)\b([\w-]*(?:token|secret|password|passwd|api[_-]?key|authorization))(\s*[=:]\s*)(?!bearer|basic)[^\s'\",;]+"),
     r"\1\2(removed)"),
    (re.compile(r"\b(?:hf_|sk-|gh[pousr]_|github_pat_|xox[a-z]-)[\w-]{8,}"), "(key removed)"),
)


def clean(text: str, home: Path | None = None) -> str:
    """``text`` with nothing of the person's in it: the home folder as ``~``, keys and signatures taken out."""
    home = home or Path.home()
    for folder in {str(home), os.path.realpath(home)}:
        if len(folder) < 4:
            continue  # "/": a machine without one
        parts = [re.escape(part) for part in re.split(r"[\\/]+", folder)]
        text = re.sub(r"(?:\\+|/)".join(parts) + r"(?![\w.-])", "~", text, flags=re.IGNORECASE)
    text = _HOMES.sub("~", text)
    for mark, instead in _KEYS:
        text = mark.sub(instead, text)
    return text


def about() -> str:
    """This Fire and the system it runs on, the last line of every failure's details."""
    from fire_engine import desktop_platform

    system = desktop_platform.system_report()
    version = os.environ.get("FIRE_PAYLOAD_VERSION", "").strip() or "from a checkout"
    return f"Fire {version}, {system['platform']} {system['osRelease']}, {system['architecture']}"


def details(err: BaseException) -> str:
    """The machine text of a failure: every exception from the outside in, then a helper program's last lines."""
    causes = chain(err)
    lines: list[str] = []
    for one in causes:
        words = str(getattr(one, "output", "") or "") if isinstance(one, Said) else str(one)
        lines.append(f"{type(one).__name__}: {words}" if words else type(one).__name__)
    host = _host(causes)
    if host != SOMEWHERE:
        lines.append(f"server: {host}")
    if (output := _output([one for one in causes if not isinstance(one, Said)])):
        lines.append(output)
    text = clean("\n".join(lines))
    if len(text) > DETAILS_MAX:  # a program says what went wrong last
        text = text[:DETAILS_MAX // 3] + "\n…\n" + text[-(DETAILS_MAX * 2 // 3):]
    return f"{text}\n{about()}"
