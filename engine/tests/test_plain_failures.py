"""What a person reads when a download or a set-up step fails (fire_engine/boxes/said.py): a sentence for what happened
and what to do, whatever went wrong, never bare program text; and beside it, always, the machine's own text for Copy,
with nothing of the person's in it."""
from __future__ import annotations

import errno
import http.client
import importlib
import inspect
import pkgutil
import re
import socket
import ssl
from pathlib import Path

import pytest

import fire_engine.boxes as boxes
from fire_engine import editions
from fire_engine.boxes import download, one_copy, said, steps
from fire_engine.boxes.said import (BUSY, CANT_WRITE, CHECK, CLOCK, DOWNLOAD, DROPPED, GONE, IN_THE_WAY, NO_ROOM, REFUSED, SETUP, SILENT,
                                    UNREACHED, WATCHED, WEB_PAGE, WRONG_FILE)

HOST = "huggingface.co"
#: Marks of a program's text: an exception, a path, a protocol, an inside part. A model's real name is none of them.
INSIDE = re.compile(
    r"\b(?:uv|venv|pip|python|wheel|recipe|receipt|hash|sha256|box|payload|bootstrap|worker|pipeline|socket|errno|http|ssl|"
    r"dns|tls|certificate|bytes|exception|error|none|null)\b|[{}<>\[\]_/\\]|\b\d{3}\b(?! MB)", re.IGNORECASE)
NAME = "KittenTTS 2 mini"
#: What a sentence tells the person to do: every one ends in one of these.
TO_DO = ("press Retry", "Press Retry", "Copy the details", "copy the details")


def raw(cause: BaseException) -> BaseException:
    """``cause`` as the queue meets it: at a server, retried, then given up on."""
    cause.host = HOST
    err = download.describe_interrupted(cause, 0, 10, 4)
    err.__cause__ = cause
    return err


def cert(code: int) -> ssl.SSLCertVerificationError:
    err = ssl.SSLCertVerificationError(1, "[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed (_ssl.c:1010)")
    err.verify_code = code
    return err


def step(words: str) -> steps.StepError:
    err = steps.StepError(f"uv pip failed (2): {words}")
    err.output = words
    return err


FAILURES = [
    (OSError(errno.ENOSPC, "No space left on device", "/a/model.part"), NO_ROOM),
    (PermissionError(errno.EACCES, "Permission denied", "/a/model.part"), CANT_WRITE),
    (OSError(errno.EROFS, "Read-only file system"), CANT_WRITE),
    (socket.gaierror(8, "nodename nor servname provided, or not known"), UNREACHED),
    (ConnectionRefusedError(errno.ECONNREFUSED, "Connection refused"), UNREACHED),
    (OSError(errno.ENETUNREACH, "Network is unreachable"), UNREACHED),
    (TimeoutError("timed out"), SILENT),
    (ConnectionResetError(errno.ECONNRESET, "Connection reset by peer"), DROPPED),
    (http.client.RemoteDisconnected("Remote end closed connection without response"), DROPPED),
    (http.client.IncompleteRead(b""), DROPPED),
    (download.EndedEarly("Model download response ended at 5 of 9 bytes", retryable=True), DROPPED),
    (ssl.SSLEOFError(8, "EOF occurred in violation of protocol"), DROPPED),
    (cert(10), CLOCK), (cert(9), CLOCK), (cert(20), WATCHED), (cert(18), WATCHED), (cert(62), WATCHED),
    (download.DownloadError("HTTP 403", http_status=403), REFUSED),
    (download.DownloadError("HTTP 407", http_status=407), REFUSED),
    (download.DownloadError("HTTP 404", http_status=404), GONE),
    (download.DownloadError("HTTP 429", http_status=429), BUSY),
    (download.DownloadError("HTTP 503", http_status=503), BUSY),
    (download.TooLong("Model download exceeded its expected size (12 of 10 bytes)"), WRONG_FILE),
    (download.PageInstead("a web page came instead of the file"), WEB_PAGE),
    (download.IntegrityError("Downloaded model file failed integrity verification", url=f"https://{HOST}/x"), WRONG_FILE),
    (download.DownloadError("Invalid download URL"), DOWNLOAD),
    (RuntimeError(""), DOWNLOAD),
    # the set-up helper's own words
    (step(f"error: Failed to fetch: `https://{HOST}/simple/`\n  Caused by: dns error: failed to lookup address"), UNREACHED),
    (step(f"error: Request failed https://{HOST}/x\n  Caused by: invalid peer certificate: UnknownIssuer"), WATCHED),
    (step(f"https://{HOST}/x\n  Caused by: invalid peer certificate: Expired"), CLOCK),
    (step(f"HTTP status client error (403 Forbidden) for url (https://{HOST}/x)"), REFUSED),
    (step(f"HTTP status server error (503 Service Unavailable) for url (https://{HOST}/x)"), BUSY),
    (step("failed to write to file `/x`: No space left on device (os error 28)"), NO_ROOM),
    (step("failed to create directory `/x`: Permission denied (os error 13)"), CANT_WRITE),
    (step("error: the lock names a package nobody knows"), DOWNLOAD),
]


@pytest.mark.parametrize("err, line", FAILURES, ids=lambda v: v.__class__.__name__ if isinstance(v, Exception) else "")
def test_every_failure_has_its_sentence_and_its_machine_text(err, line):
    assert said.sort(err) == line
    for one in (err, *([] if isinstance(err, steps.StepError) else [raw(err)])):  # whatever wraps it
        assert said.sort(one) == line
        sentence, text = said.said(one, name=NAME), said.details(one)
        assert_said(sentence)
        assert str(err) in text or not str(err) or "/simple/" in str(err), "the machine's text is kept whole"
        assert type(err).__name__ in text and text.splitlines()[-1] == said.about()
        assert sentence not in text


def assert_said(sentence: str) -> None:
    """A sentence for a person: what happened, then what to do, and no program text."""
    assert not INSIDE.search(sentence), INSIDE.search(sentence)
    assert sentence.endswith(".") and len(sentence.split()) > 5 and any(step in sentence for step in TO_DO), sentence
    assert "!" not in sentence and "'" not in sentence


@pytest.mark.parametrize("line", said.SENTENCES)
def test_every_sentence_says_what_happened_and_what_to_do(line):
    assert_said(line.format(name=NAME, host=HOST))


def test_an_unknown_cause_is_said_to_be_unknown():
    for line in (DOWNLOAD, SETUP, said.REQUEST):
        assert "doesn’t recognise" in line and "opy the details and ask your AI" in line
    assert said.said(RuntimeError("list index out of range")) == DOWNLOAD


def test_the_figures_and_names_fire_knows_are_in_the_sentence():
    assert said.no_room("Chatterbox", "5.2 GB", "400 MB") == ("Not enough room: Chatterbox needs 5.2 GB and this computer has "
                                                             "400 MB free. Free up some space, then press Retry.")
    assert "Core components need 104 MB" in said.no_room("Core components", "104 MB", "3 MB")
    gone = download.DownloadError("HTTP 404", http_status=404)
    assert said.said(gone, name=NAME).startswith("KittenTTS 2 mini isn’t at the server any more.")
    gone.host = HOST
    assert said.said(gone, name=NAME).startswith(f"KittenTTS 2 mini isn’t at {HOST} any more.")
    # a helper program's words name the server it asked
    assert said.said(step("HTTP status client error (403 Forbidden) for url (https://pypi.org/x)")).startswith("pypi.org refused")
    refused = said.said(download.DownloadError("HTTP 403", http_status=403))
    assert refused.startswith("The server refused the download")


def _errors():
    """Every exception the downloads and their set-up define: a new one is met here without being listed."""
    for found in pkgutil.iter_modules(boxes.__path__):
        if found.name in ("__main__", "asr_check_worker"):
            continue
        module = importlib.import_module(f"fire_engine.boxes.{found.name}")
        for _, kind in inspect.getmembers(module, inspect.isclass):
            if issubclass(kind, Exception) and kind.__module__ == module.__name__:
                yield kind


def test_no_failure_of_fires_own_reaches_a_person_raw():
    kinds = set(_errors())
    assert len(kinds) > 8
    for kind in kinds - {said.Said, download.Aborted}:
        if issubclass(kind, said.Said):
            continue  # its words are the person's: read below
        err = kind("/x/kokoro.partial didn't match its recipe's hash (Errno 5)")
        assert said.sort(err, SETUP) in said.SENTENCES, kind
        assert_said(said.said(err, SETUP, name=NAME))
        assert "kokoro.partial didn't match" in said.details(err)


def test_a_failed_row_of_the_queue_always_has_both(monkeypatch, tmp_path):
    """What the page gets for any failure at all: the sentence, and the machine text for its Copy."""
    from boxes_fakes import FakeServer, layout, make_venv, tiny_recipe
    from fire_engine.boxes import runner

    lay = layout(tmp_path)
    make_venv(lay, "core", ours=True)
    recipe = tiny_recipe(FakeServer())
    monkeypatch.setattr(runner.rc, "load", lambda box_id: recipe)
    boom: list[BaseException] = []

    def fail(*args, **kwargs):
        raise boom[0]

    monkeypatch.setattr(runner, "install", fail)
    others = (said.Said, download.Aborted, one_copy.InUse)  # their own words, a cancel, and a wait for a quiet moment
    for err in [err for err, _ in FAILURES] + [kind("x") for kind in _errors() if not issubclass(kind, others)]:
        boom[:] = [err]
        mgr = runner.Downloads(layout=lay, opener=FakeServer(), uv=None)
        mgr.start(recipe.id)
        assert mgr.wait_idle(5)
        (row,) = mgr.list()
        assert row["state"] == "failed"
        assert_said(row["error"])
        assert row["errorShort"] in said.SHORT.values()
        assert type(err).__name__ in row["errorDetails"] and said.about() in row["errorDetails"]


def test_a_full_disk_has_its_figures_before_and_during_the_download(monkeypatch, tmp_path):
    from boxes_fakes import FakeServer, layout, make_venv, tiny_recipe
    from fire_engine.boxes import runner

    lay = layout(tmp_path)
    make_venv(lay, "core", ours=True)
    recipe = tiny_recipe(FakeServer())
    monkeypatch.setattr(runner, "_free_bytes", lambda path: 1000)
    with pytest.raises(said.Said) as stopped:
        runner.install(recipe, lay, opener=FakeServer())
    line = said.said(stopped.value)
    assert line == str(stopped.value) == said.no_room("Tiny", "0 MB", "0 MB")
    assert re.search(r"NoRoom: \d+ bytes needed, 1000 bytes free at ", said.details(stopped.value))
    full = OSError(errno.ENOSPC, "No space left on device", str(tmp_path / "a.part"))
    assert runner.Downloads._why(lay, recipe, full, True)[0] == line
    monkeypatch.setattr(runner, "_free_bytes", lambda path: 10**12)  # room again: no figures that don't add up
    assert runner.Downloads._why(lay, recipe, full, True)[0] == NO_ROOM.format(name="Tiny")
    assert CHECK == said.sort(runner.CheckFailed("Tiny's self-check failed: it spoke 0.00 s"))
    assert IN_THE_WAY == said.sort(runner.NotOurs("/x is already on this computer with other bytes; left as it is"))
    assert editions.current()  # the sentences are the same in both editions


def test_the_details_hold_nothing_of_the_persons(monkeypatch):
    home = str(Path.home())
    for words in (f"[Errno 13] Permission denied: '{home}/Library/x.part'", f"at {home}", "'/" + "Users/someone.else/x'",
                  r"'C:\\Users\\Some One\\AppData\\x'", r"C:\Users\someone\x", "/home/someone/.cache/x"):
        monkeypatch.setattr(said.Path, "home", classmethod(lambda cls: type(cls())(home)))
        text = said.clean(words, Path(r"C:\Users\Some One") if "Some One" in words else None)
        assert "~" in text and not re.search(r"(?i)some|" + re.escape(Path(home).name) + r"\b", text), text
    assert said.clean("/srv/models/x and /Users/Shared/x") == "/srv/models/x and /Users/Shared/x"
    secrets = said.clean("https://me:" + "pw12345@proxy.lan:80/ https://cdn.hf.co/f?X-Amz-Signature=abc123&Expires=9 "
                         "Authorization: Bearer abcdefgh12345 token=abc123456 hf_abcdefghijkl")
    assert not re.search(r"pw12345|abc123|abcdefgh", secrets), secrets
    assert "proxy.lan:80" in secrets and "https://cdn.hf.co/f" in secrets
    monkeypatch.setenv("FIRE_PAYLOAD_VERSION", "0.2.108")
    assert said.details(RuntimeError("x")).splitlines()[-1].startswith("Fire 0.2.108, ")


def test_a_programs_long_output_keeps_its_end():
    text = said.details(step("\n".join(f"line {i}" for i in range(4000)) + "\nthe reason"))
    assert len(text) < said.DETAILS_MAX + 200 and "the reason" in text and "…" in text


def test_every_sentence_has_a_short_one_for_a_card():
    assert set(said.SHORT) == set(said.SENTENCES)
    for whole, brief in said.SHORT.items():
        assert len(brief) <= 42 and not INSIDE.search(brief), f"{brief}: two lines of a card"
        assert said.short(whole.format(name="KittenTTS 2 mini", host=HOST)) == brief
    assert said.short(said.no_room(NAME, "3.1 GB", "1.2 GB")) == "Needs 3.1 GB, only 1.2 GB free."
    assert said.short("KittenTTS has its own words.") is None
