"""A download that failed, for a person: a few words for what happened, or for what to do when there is something to do, and
the machine's own text for whoever has to diagnose it.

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
import urllib.error
from pathlib import Path

# The button beside the words says the rest (Retry, Try again, Copy). A card's two lines hold every one of them.
NO_ROOM = "Disk full. Free up space"
CANT_WRITE = "Can’t save. Check Fire’s folder"
UNREACHED = "No internet"
SILENT = "Download stalled"
DROPPED = "Connection lost"
CLOCK = "Set this computer’s date"
WATCHED = "Not secure. Try another network"
WEB_PAGE = "Sign in to this network"
REFUSED = "Refused. Try another network"
GONE = "Update Fire first"
BUSY = "Server busy. Try again later"
WRONG_FILE = "The download was damaged"
CHECK = "Downloaded, but won’t run"
IN_THE_WAY = "Move the files in its way"
SETUP = "Setup stopped. Ask your AI why"
REQUEST = "That didn’t work"
DOWNLOAD = "Download stopped. Ask your AI why"

#: Every sentence, for the checks on them (tests/test_plain_failures.py).
SENTENCES = (NO_ROOM, CANT_WRITE, UNREACHED, SILENT, DROPPED, CLOCK, WATCHED, WEB_PAGE, REFUSED, GONE, BUSY, WRONG_FILE,
             CHECK, IN_THE_WAY, SETUP, REQUEST, DOWNLOAD)

#: What stands for a server Fire doesn't know.
SOMEWHERE = "the server"


def no_room(name: str, need: str, free: str) -> str:
    """NO_ROOM with its figures, where Fire knows them; ``name`` stands beside it."""
    return f"Needs {need}, only {free} free"


def short(sentence: str) -> str | None:
    """The words for a card, when they are these; None for any other."""
    return sentence if sentence in SENTENCES or re.fullmatch(r"Needs .+, only .+ free", sentence) else None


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

#: A helper program's own words (uv's; and what the apps' installers run: curl, wget, npm, git, PowerShell), and what they
#: mean. In order: the first that fits.
_WORDS = tuple((re.compile(mark, re.IGNORECASE), line) for mark, line in (
    (r"no space left|disk is full|not enough space|os error (?:28|112)\b|quota exceeded|\bENOSPC\b", NO_ROOM),
    (r"invalid peer certificate: (?:expired|notvalidyet|certificate (?:has )?(?:expired|not valid))|certificate (?:has expired|is not yet valid)|\bCERT_(?:HAS_EXPIRED|NOT_YET_VALID)\b", CLOCK),
    (r"invalid peer certificate|certificate verify failed|unknownissuer|ssl certificate problem|certificate verification failed|"
     r"self.signed.cert|unable to get local issuer|could not establish trust relationship", WATCHED),
    (r"\b(?:401|403|407|451) (?:unauthorized|forbidden|proxy|unavailable)|status client error \((?:401|403|407|451)|"
     r"error:? \(?(?:401|403|407|451)\b|\bE40[13]\b", REFUSED),
    (r"status client error \((?:404|410)|error:? \(?(?:404|410)\b|\bE404\b", GONE),
    (r"status client error \((?:408|429)|status server error|error:? \(?(?:408|429|5\d\d)\b(?! MB)", BUSY),
    (r"hash mismatch|invalid (?:zip|gzip|deflate)|failed to extract", WRONG_FILE),
    (r"\btimed? ?out\b|\bE(?:SOCKET)?TIMEDOUT\b", SILENT),
    (r"dns error|failed to lookup|tcp connect error|connection refused|network is unreachable|no route to host|"
     r"(?:could not|couldn.t|unable to) resolve|could not be resolved|no such host|name resolution|name or service not known|"
     r"nodename nor servname|failed to connect to|unable to connect to|\bE(?:NOTFOUND|AI_AGAIN|CONNREFUSED|NETUNREACH)\b", UNREACHED),
    (r"connection (?:reset|closed|aborted)|unexpected eof|incompletemessage|error sending request|"
     r"transfer closed with|recv failure|ssl_error_syscall|connection was closed|early eof|hung up unexpectedly|\bECONNRESET\b", DROPPED),
    (r"permission denied|access is denied|read-only file system|os error (?:5|13|30)\b", CANT_WRITE),
))


def chain(err: BaseException) -> list[BaseException]:
    """``err`` and what caused it, outermost first."""
    out: list[BaseException] = []
    while err is not None and err not in out:
        out.append(err)
        reason = getattr(err, "reason", None) if isinstance(err, urllib.error.URLError) else None
        err = err.__cause__ or (reason if isinstance(reason, BaseException) else None if err.__suppress_context__ else err.__context__)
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
    if isinstance(err, urllib.error.URLError) and isinstance(err.reason, PermissionError):
        return REFUSED  # a firewall on this computer, not a file
    if isinstance(err, OSError) and not isinstance(err, urllib.error.HTTPError):
        return (NO_ROOM if err.errno in _FULL else CANT_WRITE if err.errno in _NO_WRITE
                else UNREACHED if err.errno in _AWAY else SILENT if err.errno == errno.ETIMEDOUT else None)
    status = getattr(err, "http_status", getattr(err, "code", None) if isinstance(err, urllib.error.HTTPError) else None)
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
    return said(err)


def _output(causes: list[BaseException]) -> str:
    return next((found for one in causes if (found := getattr(one, "output", None))), "")


def _host(causes: list[BaseException]) -> str:
    asked = next((host for one in causes if (host := getattr(one, "host", None))), None)
    if asked is None and (named := re.search(r"https?://(?:[^\s/@]*@)?([\w.-]+)", _output(causes))):
        asked = named.group(1)
    return asked or SOMEWHERE


def said(err: BaseException, otherwise: str = DOWNLOAD, *, name: str = "") -> str:
    """The words for the person; ``name`` stands beside them."""
    causes = chain(err)
    own = next((str(one) for one in causes if isinstance(one, Said) and str(one)), None)
    if own:
        return own
    return sort(err, otherwise)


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
