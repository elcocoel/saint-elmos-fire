"""A pinned phone client for Fire's phone door (fire_engine/phone_door.py): what the iPhone app does, in Python.

    python tools/phone_pair_check.py 'firephone://pair?v=1&h=...&p=...&fp=...&t=...&n=...'

It trusts no CA: every TLS connection is accepted only if the leaf's SubjectPublicKeyInfo hashes to the QR's ``fp``.
It pairs, opens /phone/session (the web view's cookie), loads the page, reads the first SSE frame of /api/events and
opens /api/ws, then prints one JSON line of what it saw. Exit 0 when every step passed.
"""

from __future__ import annotations

import base64
import hashlib
import http.client
import json
import select
import socket
import ssl
import sys
import threading
import uuid
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fire_engine.phone_cert import cert_spki  # noqa: E402


class PinMismatch(Exception):
    pass


def parse(url: str) -> dict:
    parts = urlsplit(url)
    if parts.scheme != "firephone" or parts.netloc != "pair":
        raise ValueError("not a Fire pairing code")
    q = {k: v[0] for k, v in parse_qs(parts.query).items()}
    return {"v": q["v"], "h": q["h"], "p": int(q["p"]), "fp": q["fp"], "t": q["t"], "n": q.get("n", "")}


def _context() -> ssl.SSLContext:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE  # no CA: the pin below is the only trust
    return ctx


def pin_of(sock: ssl.SSLSocket) -> str:
    der = sock.getpeercert(binary_form=True)
    return base64.urlsafe_b64encode(hashlib.sha256(cert_spki(der)).digest()).rstrip(b"=").decode()


class Pinned(http.client.HTTPSConnection):
    def __init__(self, host: str, port: int, fp: str, timeout: float = 60) -> None:
        super().__init__(host, port, timeout=timeout, context=_context())
        self.fp = fp

    def connect(self) -> None:
        super().connect()
        if pin_of(self.sock) != self.fp:
            self.sock.close()
            raise PinMismatch("the server's key is not the paired Mac's")


def request(code: dict, method: str, path: str, *, body: dict | None = None, headers: dict | None = None,
            read: bool = True):
    conn = Pinned(code["h"], code["p"], code["fp"])
    payload = json.dumps(body).encode() if body is not None else None
    hdrs = {"Content-Type": "application/json"} if payload is not None else {}
    conn.request(method, path, body=payload, headers={**hdrs, **(headers or {})})
    response = conn.getresponse()
    if not read:
        return response, conn
    data = response.read()
    conn.close()
    return response.status, dict(response.getheaders()), data


def pair(code: dict, *, name: str = "Test phone", device_id: str | None = None) -> tuple[int, dict]:
    status, _, data = request(code, "POST", "/phone/pair",
                              body={"ticket": code["t"], "device": {"name": name, "id": device_id or str(uuid.uuid4())}})
    return status, json.loads(data)


def first_sse(code: dict, headers: dict) -> str:
    response, conn = request(code, "GET", "/api/events", headers=headers, read=False)
    try:
        if response.status != 200:
            return f"HTTP {response.status}"
        return response.readline().decode().strip()
    finally:
        conn.close()


class _OneAtATime:
    """A TLS socket for websockets' two threads, one that reads and one that writes. Python 3.12 lets both into OpenSSL at
    once, which one connection can't take: now and then, on a busy computer, the request never arrives whole."""

    def __init__(self, tls: ssl.SSLSocket) -> None:
        self._tls, self._lock, self._timeout = tls, threading.Lock(), None
        tls.setblocking(False)

    def __getattr__(self, name):
        return getattr(self._tls, name)

    def settimeout(self, seconds: float | None) -> None:
        self._timeout = seconds

    def _once_ready(self, act):
        while True:
            with self._lock:
                try:
                    return act()
                except ssl.SSLWantReadError:
                    reads, writes = [self._tls], []
                except ssl.SSLWantWriteError:
                    reads, writes = [], [self._tls]
            try:
                ready = select.select(reads, writes, [], self._timeout)
            except ValueError as exc:  # closed meanwhile
                raise OSError("the connection is closed") from exc
            if not any(ready):
                raise TimeoutError("timed out")

    def recv(self, size: int) -> bytes:
        return self._once_ready(lambda: self._tls.recv(size))

    def sendall(self, data: bytes) -> None:
        rest = memoryview(data)
        while rest:
            rest = rest[self._once_ready(lambda: self._tls.send(rest)):]


def open_ws(code: dict, headers: dict, path: str = "/api/ws?instance=phone&conversation_id=phone", *,
            label: str | None = None):
    """A pinned WebSocket to the door; ``label``: the Host it asks for, when that isn't the address it dials."""
    from websockets.sync.client import connect

    sock = socket.create_connection((code["h"], code["p"]), timeout=60)
    tls = _context().wrap_socket(sock, server_hostname=None)
    if pin_of(tls) != code["fp"]:
        tls.close()
        raise PinMismatch("the server's key is not the paired Mac's")
    host = f"[{code['h']}]" if ":" in code["h"] else code["h"]
    # ws:// over the pinned TLS socket: websockets uses the socket as given (no second TLS layer, no CA check).
    return connect(f"ws://{label or f'{host}:{code["p"]}'}{path}", sock=_OneAtATime(tls), additional_headers=headers,
                   open_timeout=60)


def main(argv: list[str]) -> int:
    import logging

    logging.getLogger("websockets").setLevel(logging.CRITICAL)  # the refused handshake's EOF is expected, not news
    code = parse(argv[1])
    seen: dict = {}
    status, body = pair(code)
    seen["pair"] = status
    if status != 200:
        print(json.dumps({**seen, "body": body}))
        return 1
    token = body["token"]
    seen["fp_matches"] = body["fp"] == code["fp"]
    seen["again"] = pair(code)[1].get("code")
    status, headers, _ = request(code, "GET", "/phone/session", headers={"Authorization": f"Bearer {token}"})
    cookie = headers.get("set-cookie", "")
    seen["session"] = status
    seen["cookie_flags"] = all(f in cookie for f in ("Secure", "HttpOnly", "SameSite=Strict"))
    cookie_header = {"Cookie": cookie.split(";")[0]}
    status, _, page = request(code, "GET", "/", headers=cookie_header)
    seen["page"] = status
    seen["page_is_fire"] = b"<html" in page.lower() or b"<!doctype" in page.lower()
    seen["unpaired_page"] = request(code, "GET", "/")[0]
    seen["sse"] = first_sse(code, cookie_header)[:120]
    origin = {"Origin": f"https://{code['h']}:{code['p']}"}
    with open_ws(code, {**cookie_header, **origin}) as ws:
        seen["ws"] = "open"
        try:
            seen["ws_first"] = str(ws.recv(timeout=3))[:120]
        except TimeoutError:
            seen["ws_first"] = None
    try:
        with open_ws(code, origin):
            seen["unpaired_ws"] = "open"
    except Exception as exc:  # the handshake is refused
        seen["unpaired_ws"] = type(exc).__name__ + ": " + str(exc)[:80]
    print(json.dumps(seen))
    ok = (seen["fp_matches"] and seen["again"] == "ticket_used" and seen["session"] == 200 and seen["cookie_flags"]
          and seen["page"] == 200 and seen["unpaired_page"] == 401 and seen["sse"].startswith("data:")
          and seen["unpaired_ws"] != "open")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
