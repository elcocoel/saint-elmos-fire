# Ported from Orca (https://github.com/stablyai/orca @ ccd4592), MIT License, Copyright (c) 2026 Lovecast Inc.
#   src/main/speech/speech-model-http-download.ts, speech-model-download-transport.ts,
#   speech-model-download-response.ts and src/main/network/transient-download-error.ts,
#   from Node streams to Python's http.client (stdlib only: this runs before any venv exists).
"""One file, downloaded the way Orca's ModelManager downloads a speech model.

* HTTPS only, redirects followed by hand (at most 5, each HTTPS), every retry from the pinned URL (signed CDN redirects
  expire), an idle timeout of 120 s without network activity; 30 s once the file is coming in (Fire's own: a line that
  went away in the middle is noticed, and the next request carries on from the same byte).
* Resume with ``Range: bytes=<offset>-``. A 206 counts only if its Content-Range starts at the offset (else the part is
  discarded: appending unverified ranges could silently corrupt the model); a 200 overwrites the part; a 416 deletes it.
* Retries: 1, 2, 4 s; at most 4 attempts in a row without progress, 4,096 requests in all; a Retry-After longer than
  120 s is said plainly instead of waited out. Orca's retryable set: 408, 416, 425, 429, 5xx and connection drops.
* The sha256 is the authority: a file is checked by streaming it before it is moved anywhere.
"""

from __future__ import annotations

import errno
import hashlib
import http.client
import math
import re
import socket
import ssl
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Protocol
from urllib.parse import urljoin, urlsplit

from fire_engine.boxes.said import Dropped, WebPage, WrongFile
from fire_engine.desktop_platform import download_tls_context

DOWNLOAD_IDLE_TIMEOUT_S = 120
# A file that was coming in and says nothing for this long has lost its line.
DOWNLOAD_STALL_TIMEOUT_S = 30
# Range-resume tolerates proxies that cut long CDN transfers.
DOWNLOAD_RETRY_DELAYS_S = (1, 2, 4)
# Count consecutive stalls; progressing retries remain subject to the absolute request ceiling.
MAX_NO_PROGRESS_ATTEMPTS = len(DOWNLOAD_RETRY_DELAYS_S) + 1
# Bound tiny segments absolutely; 4096 covers ~1GB at ~256KB per range.
MAX_TOTAL_DOWNLOAD_REQUESTS = 4096
# Surface longer Retry-After windows for manual retry instead of stalling indefinitely.
MAX_RETRY_AFTER_S = 120
MAX_REDIRECTS = 5
CHUNK = 1 << 20
#: What a download nobody waits for has on its way at most, in bytes: a tenth of a second of a 5 Mbit line.
GENTLE_WINDOW = 64 * 1024

RETRYABLE_HTTP_STATUSES = frozenset({408, 416, 425, 429, 500, 502, 503, 504})
RETRYABLE_ERRNOS = frozenset({errno.ECONNRESET, errno.ECONNREFUSED, errno.ECONNABORTED, errno.ETIMEDOUT, errno.EPIPE,
                              errno.ENETDOWN, errno.ENETUNREACH, errno.EHOSTUNREACH})
REDIRECTS = frozenset({301, 302, 303, 307, 308})


class Response(Protocol):
    status: int
    headers: Mapping[str, str]  # lower-case names

    def read(self, n: int) -> bytes: ...

    def close(self) -> None: ...


#: Opens one GET and returns its response without following redirects (Orca's ``OpenSpeechDownloadRequest``).
Opener = Callable[[str, dict], Response]


class DownloadError(Exception):
    def __init__(self, message: str, *, http_status: int | None = None, retry_after_s: float | None = None,
                 retryable: bool = False) -> None:
        super().__init__(message)
        self.http_status = http_status
        self.retry_after_s = retry_after_s
        self.retryable = retryable


class Aborted(Exception):
    pass


class IntegrityError(WrongFile):
    def __init__(self, message: str, *, url: str = "") -> None:
        super().__init__(message)
        self.host = urlsplit(url).hostname


class TooLong(DownloadError, WrongFile):
    """More came than the file has bytes: another file, or a server that never ends."""


class EndedEarly(DownloadError, Dropped):
    """The server or the network closed the answer before the file's end, and asking for the rest brought nothing."""


class PageInstead(DownloadError, WebPage):
    """A web page where the file should be: a network's sign-in page."""


class Abort:
    """Cancellation for one download: set at once from any thread, and closes the transfer in flight (a stalled HTTPS
    read may never deliver another chunk)."""

    def __init__(self) -> None:
        self._event = threading.Event()
        self._lock = threading.Lock()
        self._closers: list[Callable[[], None]] = []
        self._finished = False

    @property
    def aborted(self) -> bool:
        return self._event.is_set()

    def finish(self) -> None:
        """The work is done, and what comes next is said for good (a box's receipt): from here a cancel is too late.
        Raises Aborted when one came first, so never both."""
        with self._lock:
            if self._event.is_set():
                raise Aborted("Aborted")
            self._finished = True

    def trigger(self) -> bool:
        """Stops it. False when it was too late: the work had finished."""
        with self._lock:
            if self._finished:
                return False
            self._event.set()
            closers, self._closers = self._closers, []
        for close in closers:
            try:
                close()
            except Exception:  # noqa: BLE001 - best effort
                pass
        return True

    def on_abort(self, close: Callable[[], None]) -> Callable[[], None]:
        with self._lock:
            self._closers.append(close)

        def detach() -> None:
            with self._lock:
                if close in self._closers:
                    self._closers.remove(close)
        return detach

    def wait(self, seconds: float) -> bool:
        """Sleep, but wake at once on abort (``delayUnlessAborted``). True when aborted."""
        return self._event.wait(seconds)


# ── the default opener: http.client, one GET, no redirects ──────────────────────────


@dataclass
class _HttpResponse:
    conn: http.client.HTTPSConnection
    raw: http.client.HTTPResponse
    status: int
    headers: dict

    def read(self, n: int) -> bytes:
        return self.raw.read(n)

    def close(self) -> None:
        try:
            self.conn.close()
        finally:
            sock = getattr(self.conn, "sock", None)
            if sock is not None:
                try:
                    sock.close()
                except OSError:
                    pass


def _small_window(address: tuple, timeout: float, _source=None) -> socket.socket:
    """A connection that never has more than GENTLE_WINDOW on its way: what the line has to spare, and no queue on it that
    the person's own traffic would stand in. Only set before it connects does every system keep to it."""
    failed: OSError | None = None
    for family, kind, protocol, _name, place in socket.getaddrinfo(*address, 0, socket.SOCK_STREAM):
        sock = socket.socket(family, kind, protocol)
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, GENTLE_WINDOW)
            sock.settimeout(timeout)
            sock.connect(place)
            return sock
        except OSError as err:
            failed = err
            sock.close()
    raise failed or OSError("no address")


def open_gently(url: str, headers: dict) -> _HttpResponse:
    """``open_https`` for what nobody waits for."""
    return open_https(url, headers, timeout=20, gently=True)


def open_https(url: str, headers: dict, *, timeout: float = DOWNLOAD_IDLE_TIMEOUT_S, gently: bool = False) -> _HttpResponse:
    parts = urlsplit(url)
    conn = http.client.HTTPSConnection(parts.hostname, parts.port or 443, timeout=timeout,
                                       context=download_tls_context())
    if gently:
        conn._create_connection = _small_window  # http.client's own place for how it connects
    path = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
    conn.request("GET", path, headers={"User-Agent": "fire-voice-boxes", "Accept-Encoding": "identity", **headers})
    sock = conn.sock  # the connection lets go of it once a "Connection: close" answer is read
    raw = conn.getresponse()
    if sock is not None:
        sock.settimeout(min(timeout, DOWNLOAD_STALL_TIMEOUT_S))
    return _HttpResponse(conn, raw, raw.status, {k.lower(): v for k, v in raw.getheaders()})


# ── helpers (speech-model-download-response.ts) ─────────────────────────────────────


def parse_content_range(value: str | None) -> tuple[int, int, int | None] | None:
    match = re.match(r"^bytes\s+(\d+)-(\d+)/(\d+|\*)$", (value or "").strip(), re.IGNORECASE)
    if not match:
        return None
    start, end = int(match.group(1)), int(match.group(2))
    total = None if match.group(3) == "*" else int(match.group(3))
    if end < start or (total is not None and total <= end):
        return None
    return start, end, total


def parse_retry_after_s(value: str | None) -> float | None:
    header = (value or "").strip()
    if not header:
        return None
    if header.isdigit():
        return float(int(header))
    try:
        return max(0.0, parsedate_to_datetime(header).timestamp() - time.time())
    except (TypeError, ValueError):
        return None


def describe_interrupted(cause: BaseException | str, received: int, total: int, attempts: int) -> DownloadError:
    reason = str(cause)
    got = f"{min(99, math.floor(received / total * 100))}% ({received} of {total} bytes)" if total > 0 else f"{received} bytes"
    return DownloadError(f"Model download interrupted at {got} after {attempts} attempts: {reason}")


def is_retryable(error: BaseException) -> bool:
    if isinstance(error, DownloadError):
        if error.retryable:
            return True
        if error.http_status is not None:
            return error.http_status in RETRYABLE_HTTP_STATUSES
        return "without network activity" in str(error)
    if isinstance(error, (TimeoutError, socket.timeout, socket.gaierror, http.client.IncompleteRead,
                          http.client.RemoteDisconnected, ssl.SSLEOFError, ConnectionError)):
        return True
    return isinstance(error, OSError) and error.errno in RETRYABLE_ERRNOS


def _size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


def _unlink(path: Path) -> None:
    try:
        path.unlink()
    except OSError:
        pass


# ── one request (speech-model-http-download.ts) ─────────────────────────────────────


def download_file(url: str, dest: Path, expected_size: int, **how) -> None:
    """One request, with its redirects. A failure carries the server it was at (``host``), for said.py."""
    try:
        _download_file(url, dest, expected_size, **how)
    except Aborted:
        raise
    except Exception as err:  # noqa: BLE001 - passed on as it is
        if getattr(err, "host", None) is None:
            err.host = urlsplit(url).hostname
        raise


def _download_file(url: str, dest: Path, expected_size: int, *, opener: Opener, abort: Abort,
                  on_progress: Callable[[int], None] | None = None, resume_offset: int = 0,
                  redirect_count: int = 0) -> None:
    if abort.aborted:
        raise Aborted("Aborted")
    parsed = urlsplit(url)
    if not parsed.scheme or not parsed.netloc:
        raise DownloadError("Invalid download URL")
    if parsed.scheme != "https":
        raise DownloadError("Model downloads must use HTTPS")
    headers = {"Range": f"bytes={resume_offset}-"} if resume_offset > 0 else {}
    try:
        response = opener(url, headers)
    except (TimeoutError, socket.timeout) as err:
        raise DownloadError(f"Model download timed out after {DOWNLOAD_IDLE_TIMEOUT_S} seconds without network activity",
                            retryable=True) from err
    detach = abort.on_abort(response.close)
    try:
        status = response.status
        if status in REDIRECTS and response.headers.get("location"):
            if redirect_count >= MAX_REDIRECTS:
                raise DownloadError("Too many redirects")
            target = urljoin(url, response.headers["location"])
            if urlsplit(target).scheme != "https":
                raise DownloadError("Model download redirect must use HTTPS")
            response.close()
            return download_file(target, dest, expected_size, opener=opener, abort=abort, on_progress=on_progress,
                                 resume_offset=resume_offset, redirect_count=redirect_count + 1)
        length = response.headers.get("content-length")
        parsed_length = int(length) if length and length.isdigit() and int(length) > 0 else 0
        content_range = parse_content_range(response.headers.get("content-range"))
        resumed = (resume_offset > 0 and status == 206 and content_range is not None
                   and content_range[0] == resume_offset
                   and (parsed_length <= 0 or parsed_length == content_range[1] - content_range[0] + 1))
        if resume_offset > 0 and status == 206 and not resumed:
            # Discard unverified ranges; appending them could silently corrupt the model.
            _unlink(dest)
            raise DownloadError(f"Invalid Content-Range for resume at byte {resume_offset}", retryable=True)
        if status != 200 and not resumed:
            if status == 416:
                # 416 rejects the resume offset; discard the partial and restart.
                _unlink(dest)
            raise DownloadError(f"HTTP {status}", http_status=status,
                                retry_after_s=parse_retry_after_s(response.headers.get("retry-after")))
        kind = str(response.headers.get("content-type") or "").lower()
        if status == 200 and kind.startswith("text/html") and parsed_length != expected_size:
            raise PageInstead("a web page came instead of the file")
        # 200 ignored Range and restarted at zero; overwrite the partial.
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("ab" if resumed else "wb") as out:
            written = resume_offset if resumed else 0
            while True:
                if abort.aborted:
                    raise Aborted("Aborted")
                try:
                    chunk = response.read(CHUNK)
                except (TimeoutError, socket.timeout) as err:
                    raise DownloadError(f"Model download timed out after {DOWNLOAD_STALL_TIMEOUT_S} seconds without "
                                        "network activity", retryable=True) from err
                except (OSError, ValueError, http.client.HTTPException):
                    if abort.aborted:
                        raise Aborted("Aborted") from None
                    raise
                if not chunk:
                    break
                written += len(chunk)
                if 0 < expected_size < written:  # never write on without an end: a wrong server could fill the disk
                    raise TooLong(f"Model download exceeded its expected size ({written} of {expected_size} bytes)")
                out.write(chunk)
                if on_progress is not None:
                    on_progress(written)
        if abort.aborted:
            raise Aborted("Aborted")
    except TooLong:
        _unlink(dest)  # none of it is the file
        raise
    finally:
        detach()
        response.close()


# ── retries (speech-model-download-transport.ts) ────────────────────────────────────


def download_file_with_retry(url: str, dest: Path, expected_size: int, *, opener: Opener, abort: Abort,
                             on_progress: Callable[[int], None] | None = None) -> None:
    request_count = 0
    no_progress = 0
    total = expected_size
    while True:
        request_count += 1
        offset = _size(dest)
        # The final write can precede transport failure; SHA-256 remains authoritative.
        if offset == total:
            return
        # Bound servers that advance forever without finishing.
        if request_count > MAX_TOTAL_DOWNLOAD_REQUESTS:
            raise describe_interrupted("too many download requests", offset, total, request_count - 1)
        try:
            # Restart from the canonical URL because signed CDN redirects expire.
            download_file(url, dest, expected_size, opener=opener, abort=abort, on_progress=on_progress,
                          resume_offset=offset)
            received = _size(dest)
            if received == total:
                return
            if received > total:
                _unlink(dest)
                raise TooLong(f"Model download exceeded its expected size ({received} of {total} bytes)")
            if received > offset:
                # Range-capping proxies require another segment immediately; progress resets stalls.
                no_progress = 0
                continue
            raise EndedEarly(f"Model download response ended at {received} of {total} bytes", retryable=True)
        except Aborted:
            raise
        except Exception as err:  # noqa: BLE001 - classified below, as Orca does
            if abort.aborted:
                raise Aborted("Aborted") from err
            received = _size(dest)
            if received == total:
                return
            no_progress = 0 if received > offset else no_progress + 1
            if not is_retryable(err):
                raise
            # Bound consecutive stalls independently of the total request ceiling.
            if no_progress >= MAX_NO_PROGRESS_ATTEMPTS:
                raise describe_interrupted(err, received, total, request_count) from err
            retry_after = getattr(err, "retry_after_s", None)
            if retry_after is not None and retry_after > MAX_RETRY_AFTER_S:
                status = getattr(err, "http_status", None)
                raise DownloadError(f"HTTP {status}; server requested retry after {math.ceil(retry_after)} seconds") from err
            # "Retry-After: 0" beside a 503 (seen on the first hour's walk) must not spend every attempt within a second.
            delay = max(retry_after or 0, DOWNLOAD_RETRY_DELAYS_S[min(max(0, no_progress - 1), len(DOWNLOAD_RETRY_DELAYS_S) - 1)])
            if abort.wait(delay):
                raise Aborted("Aborted") from err


def sha256_of(path: Path, abort: Abort | None = None) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(CHUNK):
            if abort is not None and abort.aborted:
                raise Aborted("Aborted")
            digest.update(chunk)
    return digest.hexdigest()


def verify_sha256(path: Path, expected: str, abort: Abort | None = None) -> None:
    # Verify artifacts before feeding native runtimes.
    if sha256_of(path, abort) != expected.lower():
        raise IntegrityError("Downloaded model file failed integrity verification")
