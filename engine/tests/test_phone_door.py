"""Fire's phone door (fire_engine/phone_door.py): pairing by ticket, a pinned TLS leaf, device tokens in front of Fire.

A real engine in a thread: Fire's loopback door on one free port, the phone door's TLS listener on 127.0.0.1 on
another (the LAN address in real use; a test never listens on the LAN). The client side is tools/phone_pair_check.py,
the pinned client: it trusts no CA, only the fingerprint the QR carries.
"""

from __future__ import annotations

import http.client
import json
import logging
import socket
import ssl
import stat
import sys
import threading
import time
from pathlib import Path

import pytest
import uvicorn

import fire_engine.app as app_module
from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack
from conftest import own_port as _free_port
from fire_engine import phone_door, qr
from fire_engine.chat_voices import ChatVoices
from fire_engine.doors import Door, Engine
from fire_engine.phone_cert import DoorCert, cert_spki, fingerprint
from fire_engine.phone_door import PhoneDoor, PhoneDoorError, PhoneSettings, check_host

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import phone_pair_check as client  # noqa: E402


def _listening(port: int) -> bool:
    with socket.socket() as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(("127.0.0.1", port)) == 0


class Clock:
    def __init__(self) -> None:
        self.now = time.time()

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def stacks(monkeypatch):
    stack = {"nemotron_pvad_candidate": FakeStack("nemotron_pvad_candidate")}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stack.get((sid or "nemotron_pvad_candidate").lower()))


class Running:
    def __init__(self, tmp_path: Path, state: Path | None = None) -> None:
        page = tmp_path / "page"
        page.mkdir(exist_ok=True)
        (page / "index.html").write_text("<!doctype html><title>fire</title>")
        self.state = state or tmp_path / "state"
        self.fire_port, self.phone_port = _free_port(), _free_port()
        self.base = f"http://127.0.0.1:{self.fire_port}"
        self.engine = Engine([Door("fire", "fire", self.fire_port, page)], resources=FakeResources(),
                             chat_voices=ChatVoices(self.state), orca=FakeOrcaChat(), allowed={THROWAWAY}, warm=False,
                             phone=PhoneSettings(hosts=["127.0.0.1"], port=self.phone_port))
        self.phone: PhoneDoor = self.engine.phone
        self.server = uvicorn.Server(uvicorn.Config(self.engine, host="127.0.0.1", port=self.fire_port,
                                                    log_level="warning", timeout_graceful_shutdown=2))
        self.thread = threading.Thread(target=self.server.run, daemon=True)

    def __enter__(self) -> "Running":
        self.thread.start()
        deadline = time.monotonic() + 60
        while not self.server.started and time.monotonic() < deadline:
            time.sleep(0.05)
        assert self.server.started
        return self

    def __exit__(self, *exc) -> None:
        self.server.should_exit = True
        self.thread.join(timeout=15)
        assert not self.thread.is_alive()

    def loopback(self, method: str, path: str, body: dict | None = None, *, origin: str | None = "self"):
        conn = http.client.HTTPConnection("127.0.0.1", self.fire_port, timeout=60)
        headers = {"Content-Type": "application/json"}
        if origin:
            headers["Origin"] = self.base if origin == "self" else origin
        conn.request(method, path, body=json.dumps(body or {}) if method == "POST" else None, headers=headers)
        response = conn.getresponse()
        raw = response.read()
        data = json.loads(raw) if response.getheader("content-type", "").startswith("application/json") else raw
        conn.close()
        return response.status, data

    def code(self) -> dict:
        status, body = self.loopback("POST", "/api/phone/pair")
        assert status == 200, body
        return client.parse(body["url"])


@pytest.fixture
def running(tmp_path, stacks):
    with Running(tmp_path) as r:
        yield r


def _bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _paired(r: Running, name: str = "Test phone", device_id: str = "phone-1") -> tuple[dict, str]:
    code = r.code()
    status, body = client.pair(code, name=name, device_id=device_id)
    assert status == 200 and body["ok"] is True, body
    return code, body["token"]


# ── pairing ─────────────────────────────────────────────────────────────────


def test_off_until_pair_a_phone_then_the_qr_names_the_served_key(running):
    assert not _listening(running.phone_port)  # off by default: nothing listens before the press
    status, body = running.loopback("POST", "/api/phone/pair")
    assert status == 200 and body["on"] is True and _listening(running.phone_port)
    code = client.parse(body["url"])
    assert body["url"].startswith("firephone://pair?v=1&")
    assert (code["h"], code["p"], code["v"]) == ("127.0.0.1", running.phone_port, "1")
    assert len(code["t"]) == 43 and len(code["fp"]) == 43 and code["n"]
    # The fingerprint in the QR is the served leaf's public key, read off the wire.
    with socket.create_connection(("127.0.0.1", running.phone_port)) as raw:
        with client._context().wrap_socket(raw) as tls:
            assert client.pin_of(tls) == code["fp"]
    assert body["svg"].startswith("<svg") and Path(body["png"]).read_bytes().startswith(b"\x89PNG")
    assert stat.S_IMODE(Path(body["png"]).stat().st_mode) == 0o600


def test_without_a_relay_the_door_says_so_and_logs_it(running, caplog):
    """No relay set: the Pair a phone window says "Works only on this Wi-Fi" from the door's `relay`, and the engine
    says it loudly in its log when the door goes on."""
    with caplog.at_level(logging.WARNING, logger=phone_door.logger.name):
        status, body = running.loopback("POST", "/api/phone/pair")
    assert status == 200 and body["relay"] is False
    assert any("no relay set" in r.getMessage() and "only on this Wi-Fi" in r.getMessage() for r in caplog.records)
    assert running.loopback("GET", "/api/phone")[1]["relay"] is False


def test_with_a_relay_the_door_says_so(tmp_path):
    door = PhoneDoor(tmp_path, settings=PhoneSettings(relay_url="wss://relay.scratch.invalid/v1"), name="Scratch Mac")
    assert door.status()["relay"] is True
    assert PhoneDoor(tmp_path / "none", settings=PhoneSettings(), name="Scratch Mac").status()["relay"] is False


def test_pairing_gives_a_token_once_per_ticket(running):
    code = running.code()
    status, body = client.pair(code, device_id="phone-1")
    assert status == 200 and body["ok"] and body["device_id"] == "phone-1" and body["fp"] == code["fp"]
    assert len(body["token"]) == 43
    assert client.pair(code, device_id="phone-2") == (403, {"ok": False, "code": "ticket_used"})
    status, listed = running.loopback("GET", "/api/phone/devices")
    assert [d["id"] for d in listed["devices"]] == ["phone-1"] and listed["devices"][0]["name"] == "Test phone"


def test_the_mac_lists_the_build_each_device_runs(running):
    """The web view names the app's build (FireBuild/<n>); an app from before it did says only FirePhone/1; the app's own
    requests (no FirePhone) leave the device's build as it is."""
    code = running.code()
    status, body = client.pair(code, device_id="pad-1")
    bearer = {"Authorization": f"Bearer {body['token']}"}
    builds = lambda: [d.get("build") for d in running.loopback("GET", "/api/phone/devices")[1]["devices"]]  # noqa: E731
    assert builds() == [None]
    ipad = "Mozilla/5.0 (iPad; CPU OS 26_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)"
    for agent, want in [(f"{ipad} FirePhone/1", "early"), (f"{ipad} FirePhone/1 FireBuild/6", "6"),
                        ("Fire/6 CFNetwork/3826 Darwin/26.4", "6"), (f"{ipad} FirePhone/1 FireBuild/7", "7")]:
        client.request(code, "GET", "/phone/session", headers={**bearer, "User-Agent": agent})
        assert builds() == [want], agent
    saved = json.loads(running.phone.devices_path.read_text())["devices"]
    assert [d["build"] for d in saved] == ["7"]


def test_an_expired_or_unknown_ticket_is_refused(running):
    clock = Clock()
    running.phone.clock = clock
    code = running.code()
    clock.now += phone_door.TICKET_S + 1
    assert client.pair(code) == (403, {"ok": False, "code": "ticket_expired"})
    assert client.pair({**code, "t": "x" * 43}) == (403, {"ok": False, "code": "ticket_expired"})
    status, _, data = client.request(code, "POST", "/phone/pair", body={"ticket": 1})
    assert status == 400


def test_a_wrong_pin_is_refused_by_the_client(running):
    code = running.code()
    with pytest.raises(client.PinMismatch):
        client.pair({**code, "fp": "A" * 43})


# ── the token in front of everything ────────────────────────────────────────


def test_without_a_token_every_route_answers_401(running):
    code = running.code()
    for path in ("/", "/index.html", "/api/health", "/api/events", "/api/chats", "/phone/session", "/api/phone"):
        status, _, body = client.request(code, "GET", path)
        assert (status, json.loads(body)) == (401, {"ok": False, "code": "unauthorized"}), path
        status, _, body = client.request(code, "GET", path, headers=_bearer("not-a-token"))
        assert (status, json.loads(body)) == (401, {"ok": False, "code": "revoked"}), path
    assert client.request(code, "POST", "/api/chats/select", body={"sessionId": THROWAWAY})[0] == 401
    from websockets.exceptions import InvalidStatus

    with pytest.raises(InvalidStatus) as refused:
        client.open_ws(code, {})
    assert refused.value.response.status_code == 401
    assert json.loads(refused.value.response.body) == {"ok": False, "code": "unauthorized"}


def test_with_a_token_the_door_serves_fire(running):
    code, token = _paired(running)
    status, _, page = client.request(code, "GET", "/", headers=_bearer(token))
    assert status == 200 and b"<title>fire</title>" in page
    assert client.request(code, "GET", "/api/health", headers=_bearer(token))[0] == 200
    assert client.first_sse(code, _bearer(token)).startswith("data:")
    origin = {"Origin": f"https://127.0.0.1:{running.phone_port}"}
    with client.open_ws(code, {**_bearer(token), **origin}) as ws:
        assert ws.response.status_code == 101  # the handshake passed the guard (Fire then speaks as on loopback)
    # The loopback door's own routes stay on the loopback door.
    assert client.request(code, "GET", "/api/phone/devices", headers=_bearer(token))[0] == 404


def test_the_phone_pages_stream_socket_keeps_the_phone_guard(running):
    """The page's streams on one socket (fire_engine/streams.py): each one passes this guard again, so a stream of the
    loopback door's own routes is refused as its GET is, and removing the phone drops the socket."""
    code, token = _paired(running)
    origin = {"Origin": f"https://127.0.0.1:{running.phone_port}"}
    with client.open_ws(code, {"Cookie": f"fire_phone={token}", **origin}, path="/api/streams") as ws:
        ws.send(json.dumps({"op": "open", "id": "events", "url": "/api/events"}))
        assert json.loads(ws.recv(timeout=60)) == {"id": "events", "type": "open"}
        assert json.loads(json.loads(ws.recv(timeout=60))["data"])["event"] == "chat_selected"
        ws.send(json.dumps({"op": "open", "id": "devices", "url": "/api/phone/devices"}))
        while (frame := json.loads(ws.recv(timeout=60)))["id"] != "devices":
            pass
        assert frame == {"id": "devices", "type": "fail", "status": 404}
        assert running.loopback("POST", "/api/phone/devices/phone-1/revoke")[0] == 200
        from websockets.exceptions import ConnectionClosed

        with pytest.raises(ConnectionClosed):
            while True:
                ws.recv(timeout=60)


def test_the_session_cookie_authenticates_the_web_view(running):
    code, token = _paired(running)
    status, headers, body = client.request(code, "GET", "/phone/session", headers=_bearer(token))
    cookie = headers["set-cookie"]
    assert status == 200 and json.loads(body)["device_id"] == "phone-1"
    assert cookie.startswith(f"fire_phone={token};")
    for flag in ("Secure", "HttpOnly", "SameSite=Strict", "Path=/"):
        assert flag in cookie
    jar = {"Cookie": f"fire_phone={token}"}
    assert client.request(code, "GET", "/", headers=jar)[0] == 200
    assert client.first_sse(code, jar).startswith("data:")
    origin = {"Origin": f"https://127.0.0.1:{running.phone_port}"}
    with client.open_ws(code, {**jar, **origin}):
        pass
    # The cookie is set from the bearer header only.
    assert client.request(code, "GET", "/phone/session", headers=jar)[0] == 401


def test_existing_pairing_discovers_relay_only_in_an_authenticated_session(tmp_path, stacks):
    path = "/phone/session"
    with Running(tmp_path) as first:
        code, token = _paired(first)
        status, headers, body = client.request(code, "GET", path, headers=_bearer(token))
        assert status == 200 and headers["cache-control"] == "no-store"
        routes = {"ok": True, "device_id": "phone-1", "name": first.phone.name, "fp": code["fp"], "port": code["p"],
                  "lan": []}  # the test's listener is loopback, never a LAN route
        assert json.loads(body) == routes
        saved_devices = first.phone.devices_path.read_bytes()

    relay = "wss://relay.scratch.invalid/v1"
    second = Running(tmp_path)
    second.phone.settings.relay_url = relay
    second.phone.settings.relay_port = _free_port()
    second.phone.port = code["p"]
    with second:
        assert second.phone.fp == code["fp"]
        for refused, expected in (({}, (401, "unauthorized")), (_bearer("bad-token"), (401, "revoked")),
                                  ({"Cookie": f"fire_phone={token}"}, (401, "unauthorized")),
                                  ({**_bearer(token), "Origin": "https://foreign.invalid"}, (421, "misdirected")),
                                  ({**_bearer(token), "Host": "foreign.invalid"}, (421, "misdirected"))):
            status, headers, body = client.request(code, "GET", path, headers=refused)
            assert (status, json.loads(body)["code"]) == expected and headers["cache-control"] == "no-store"
            assert "set-cookie" not in headers and "relay" not in json.loads(body)
        with pytest.raises(client.PinMismatch):
            client.request({**code, "fp": "wrong-key"}, "GET", path, headers=_bearer(token))

        status, headers, body = client.request(code, "GET", path, headers=_bearer(token))
        assert status == 200 and headers["cache-control"] == "no-store"
        assert headers["set-cookie"] == f"fire_phone={token}; Path=/; Secure; HttpOnly; SameSite=Strict"
        assert json.loads(body) == {**routes, "relay": relay}
        assert second.phone.devices_path.read_bytes() == saved_devices


def test_a_foreign_origin_or_host_is_refused_even_with_a_token(running):
    code, token = _paired(running)
    evil = {"Origin": "https://evil.example", **_bearer(token)}
    assert client.request(code, "POST", "/api/chats/select", body={"sessionId": THROWAWAY}, headers=evil)[0] == 421
    from websockets.exceptions import InvalidStatus

    with pytest.raises(InvalidStatus) as refused:
        client.open_ws(code, evil)
    assert refused.value.response.status_code == 421
    assert json.loads(refused.value.response.body) == {"ok": False, "code": "misdirected"}
    status, _, body = client.request(code, "GET", "/api/health", headers={**_bearer(token), "Host": "fire.example:1"})
    assert (status, json.loads(body)) == (421, {"ok": False, "code": "misdirected"})


# ── devices: remove, persistence ────────────────────────────────────────────


def test_remove_kills_the_token_and_drops_live_connections(running):
    code, token = _paired(running)
    response, conn = client.request(code, "GET", "/api/events", headers=_bearer(token), read=False)
    assert response.status == 200 and response.readline().startswith(b"data:")
    origin = {"Origin": f"https://127.0.0.1:{running.phone_port}"}
    ws = client.open_ws(code, {**_bearer(token), **origin})
    status, body = running.loopback("POST", "/api/phone/devices/phone-1/revoke")
    assert status == 200 and body["devices"] == []
    conn.sock.settimeout(5)
    rest = b""
    try:
        while chunk := response.read1(4096):  # the stream ends: the connection is dropped
            rest += chunk
    except (http.client.IncompleteRead, ConnectionError, ssl.SSLError):
        pass
    conn.close()
    from websockets.exceptions import ConnectionClosed

    with pytest.raises(ConnectionClosed):
        while True:
            ws.recv(timeout=60)
    assert client.request(code, "GET", "/", headers=_bearer(token))[0] == 401
    assert running.loopback("POST", "/api/phone/devices/phone-1/revoke")[0] == 404


def test_the_mac_says_which_device_is_connected(running, monkeypatch):
    monkeypatch.setattr(phone_door, "GONE_S", 0.5)
    published = []
    changed = running.phone.changed
    monkeypatch.setattr(running.phone, "changed", lambda: (published.append(1), changed()))
    code, token = _paired(running)
    _paired(running, "Other", "phone-2")
    published.clear()

    def connected() -> dict:
        return {d["id"]: d["connected"] for d in running.loopback("GET", "/api/phone")[1]["devices"]}

    def becomes(want: bool) -> None:
        deadline = time.monotonic() + 10
        while connected()["phone-1"] is not want and time.monotonic() < deadline:
            time.sleep(0.05)
        assert connected() == {"phone-1": want, "phone-2": False}

    def line():
        return client.open_ws(code, {**_bearer(token), "Origin": f"https://127.0.0.1:{running.phone_port}"},
                              "/ws/view-changes")

    becomes(False)
    client.request(code, "GET", "/phone/session", headers=_bearer(token))  # the app looking for a route isn't Fire open on it
    becomes(False)
    first = line()
    becomes(True)
    first.close()  # the page changes its route: a new line within a moment, and nobody is told of it
    second = line()
    time.sleep(1)
    becomes(True)
    assert len(published) == 1
    second.close()
    becomes(False)
    assert len(published) == 2


def test_the_window_closing_turns_the_door_off_unless_a_phone_is_paired(running):
    running.code()
    assert running.loopback("POST", "/api/phone/close")[1]["on"] is False
    assert not _listening(running.phone_port)
    _paired(running)
    status, body = running.loopback("POST", "/api/phone/close")
    assert body["on"] is True and _listening(running.phone_port)


def _off(port: int) -> bool:
    deadline = time.monotonic() + 15
    while _listening(port) and time.monotonic() < deadline:
        time.sleep(0.1)
    return not _listening(port)


@pytest.mark.parametrize("restart", [False, True])
def test_a_removed_last_phone_hears_it_and_then_the_door_goes_off(tmp_path, stacks, restart):
    with Running(tmp_path) as r:
        code, token = _paired(r)
        r.loopback("POST", "/api/phone/devices/phone-1/revoke")
        assert r.loopback("POST", "/api/phone/close")[1]["on"] is True
        if not restart:
            _hears_it(r, code, token)
    if restart:
        with Running(tmp_path) as again:
            _hears_it(again, {**code, "p": again.phone_port}, token)
    with Running(tmp_path) as later:
        assert not later.phone.on


def _hears_it(r: Running, code: dict, token: str) -> None:
    for _ in range(2):  # hearing it is not enough: an app from before this asks again at each start
        status, _, body = client.request(code, "GET", "/phone/session", headers=_bearer(token))
        assert status == 401 and json.loads(body)["code"] == "revoked"
    assert client.request(code, "POST", "/phone/forget", headers=_bearer("made-up"))[0] == 401
    assert r.phone.on
    assert client.request(code, "POST", "/phone/forget", headers=_bearer(token))[0] == 200
    assert _off(r.phone_port) and not r.phone.on


def test_a_phone_that_forgets_this_mac_leaves_nothing_here(running):
    code, token = _paired(running)
    other_code, other = _paired(running, "Other", "phone-2")
    running.phone._tickets.clear()  # the pairing window's code has run out
    cookie = {"Cookie": f"fire_phone={token}"}
    assert client.request(code, "POST", "/phone/forget", headers=cookie)[0] == 401  # the app's own call, never a page's
    assert client.request(code, "POST", "/phone/forget", headers=_bearer(token))[0] == 200
    assert [d["id"] for d in running.loopback("GET", "/api/phone")[1]["devices"]] == ["phone-2"]
    assert client.request(other_code, "GET", "/phone/session", headers=_bearer(other))[0] == 200
    assert client.request(other_code, "POST", "/phone/forget", headers=_bearer(other))[0] == 200
    assert running.loopback("GET", "/api/phone")[1]["devices"] == []
    assert _off(running.phone_port)


def test_a_late_goodbye_leaves_a_phone_paired_again_alone(running):
    _, old = _paired(running)
    code, token = _paired(running)
    assert client.request(code, "POST", "/phone/forget", headers=_bearer(old))[0] == 401
    assert client.request(code, "GET", "/phone/session", headers=_bearer(token))[0] == 200


def test_a_removed_phone_is_waited_for_thirty_days(tmp_path):
    clock = Clock()
    folder = tmp_path / "phone"
    folder.mkdir()

    def needed() -> bool:
        return PhoneDoor(folder, clock=clock)._needed()

    assert not needed()  # nobody ever paired
    (folder / "devices.json").write_text('{"devices": []}')  # removed before this file said which
    assert needed()
    door = PhoneDoor(folder, clock=clock)
    door.devices["phone-1"] = {"id": "phone-1", "name": "Phone", "token_sha256": "a" * 64, "paired_at": 1}
    door.revoke("phone-1")
    clock.now += 29 * 86400
    assert needed()
    clock.now += 2 * 86400
    assert not needed()


def test_the_loopback_routes_keep_the_loopback_guard(running):
    assert running.loopback("POST", "/api/phone/pair", origin="https://evil.example")[0] == 403
    assert running.loopback("POST", "/api/phone/pair", origin=None)[0] == 403
    assert not _listening(running.phone_port)


def test_an_agent_token_can_neither_pair_nor_list_nor_remove_phones(tmp_path, stacks, monkeypatch):
    """The installed app: the user's page carries the session cookie, an agent (window tools) the bearer token. Pairing
    is the user's consent: every /api/phone route refuses the agent's token, and the door never goes on for it."""
    monkeypatch.setenv("FIRE_SESSION_SECRET", "the-shell-secret")
    with Running(tmp_path) as r:
        r.engine.by_port[r.fire_port].asgi.agent_token = b"agent-token"

        def call(method: str, path: str, headers: dict):
            conn = http.client.HTTPConnection("127.0.0.1", r.fire_port, timeout=10)
            conn.request(method, path, body="{}" if method == "POST" else None,
                         headers={"Content-Type": "application/json", **headers})
            response = conn.getresponse()
            body = response.read()
            conn.close()
            return response.status, body

        agent = {"Authorization": "Bearer agent-token"}
        page = {"Cookie": "fire_session=the-shell-secret", "Origin": r.base}
        assert call("GET", "/api/health", agent)[0] == 200  # the agent token is a good one
        routes = [("GET", "/api/phone"), ("POST", "/api/phone/pair"), ("POST", "/api/phone/close"),
                  ("GET", "/api/phone/devices"), ("POST", "/api/phone/devices/phone-1/revoke")]
        for method, path in routes:
            status, body = call(method, path, agent)
            assert status == 403 and json.loads(body)["code"] == "agent_refused", path
            assert call(method, path, {**agent, "Origin": r.base})[0] == 403, path
        assert not r.phone.on and not _listening(r.phone_port)
        status, body = call("POST", "/api/phone/pair", page)  # the user's own page pairs
        assert status == 200 and json.loads(body)["url"].startswith("firephone://")
        assert call("GET", "/api/phone/devices", page)[0] == 200


def test_tokens_and_the_key_survive_a_restart(tmp_path, stacks):
    with Running(tmp_path) as first:
        code, token = _paired(first)
        fp = code["fp"]
    folder = tmp_path / "state" / "phone"
    for name in ("devices.json", "key.pem", "cert.pem"):
        assert stat.S_IMODE((folder / name).stat().st_mode) == 0o600, name
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700
    assert token not in (folder / "devices.json").read_text()  # only its hash is kept
    with Running(tmp_path) as second:  # a phone is paired: the door is on at start, same key, same token
        assert second.phone.on and second.phone.fp == fp
        again = {**code, "p": second.phone_port}
        assert client.request(again, "GET", "/", headers=_bearer(token))[0] == 200


def test_nothing_listens_at_start_without_a_paired_phone(running):
    assert not running.phone.on and not _listening(running.phone_port)


# ── units ───────────────────────────────────────────────────────────────────


def test_only_lan_addresses_are_bound():
    for bad in ("0.0.0.0", "::", "8.8.8.8", "224.0.0.1", "fire.local"):
        with pytest.raises(PhoneDoorError):
            check_host(bad)
    for good in ("192.168.1.98", "10.0.0.5", "172.16.3.4", "169.254.10.1", "fe80::1", "127.0.0.1"):
        assert check_host(good)


def test_settings_from_the_environment():
    assert PhoneSettings.from_env({}) == PhoneSettings()
    on = PhoneSettings.from_env({"FIRE_PHONE": "1", "FIRE_PHONE_HOST": "192.168.1.98, 10.0.0.2",
                                 "FIRE_PHONE_PORT": "9001"})
    assert on.at_boot and on.hosts == ["192.168.1.98", "10.0.0.2"] and on.port == 9001
    assert PhoneSettings.from_env({"FIRE_PHONE": "0"}).enabled is False


def test_the_fingerprint_is_stable_and_a_new_address_signs_a_new_leaf(tmp_path):
    cert = DoorCert(tmp_path)
    fp = cert.ensure(["192.168.1.98"])
    leaf = cert.cert_path.read_text()
    assert cert.ensure(["192.168.1.98"]) == fp and cert.cert_path.read_text() == leaf
    assert cert.ensure(["10.0.0.7"]) == fp and cert.cert_path.read_text() != leaf
    import base64

    der = base64.b64decode("".join(cert.cert_path.read_text().splitlines()[1:-1]))
    assert fingerprint(cert_spki(der)) == fp
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert.cert_path, cert.key_path)  # OpenSSL takes the pair


def test_a_phone_door_off_by_setting_has_no_routes(tmp_path, stacks):
    page = tmp_path / "page"
    page.mkdir()
    (page / "index.html").write_text("<!doctype html>")
    engine = Engine([Door("fire", "fire", 8848, page)], resources=FakeResources(), chat_voices=ChatVoices(tmp_path),
                    orca=FakeOrcaChat(), warm=False, phone=PhoneSettings(enabled=False))
    assert engine.phone is None


@pytest.mark.parametrize("saved", [
    b"https://tunnelname.example/v1", b"wss://tunnelname.example/v1/", b"wss://tunnelname.example", b"'wss://tunnelname.example/v1'",
    b"wss://[tunnelname.example/v1", b"\xef\xbb\xbfwss://tunnelname.example/v1", "wss://tunnelname.example/v1".encode("utf-16"), None])
def test_a_saved_address_that_cannot_be_used_is_no_address(tmp_path, caplog, saved):
    """Fire starts all the same, for the home Wi-Fi; one warning names the file and never what is in it."""
    setting = tmp_path / "phone" / "relay-url"
    setting.parent.mkdir()
    if saved is None:
        setting.mkdir()  # there, and unreadable as a file on every system
    else:
        setting.write_bytes(saved)
    assert PhoneSettings.from_env({"FIRE_STATE": str(tmp_path)}) == PhoneSettings()
    [said] = [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
    assert str(setting) in said and "tunnelname" not in said


@pytest.mark.parametrize("saved", ["wss://fire.example/v1\n", "wss://fire.example:8443/v1"])
def test_a_good_saved_address_is_used(tmp_path, caplog, saved):
    (tmp_path / "phone").mkdir()
    (tmp_path / "phone" / "relay-url").write_text(saved)
    assert PhoneSettings.from_env({"FIRE_STATE": str(tmp_path)}).relay_url == saved.strip()
    assert not caplog.records


def test_qr_matrix_sizes():
    assert len(qr.encode("hi")) == 21
    url = "firephone://pair?v=1&h=192.168.100.200&p=8851&fp=" + "A" * 43 + "&t=" + "B" * 43 + "&n=" + "Mac" * 10
    side = len(qr.encode(url))
    assert side in (45, 49, 53) and qr.png(qr.encode(url)).startswith(b"\x89PNG")


def test_check_tool_parses_the_code():
    code = client.parse("firephone://pair?v=1&h=192.168.1.98&p=8851&fp=abc&t=def&n=Studio+Mac")
    assert code == {"v": "1", "h": "192.168.1.98", "p": 8851, "fp": "abc", "t": "def", "n": "Studio Mac"}
    with pytest.raises(ValueError):
        client.parse("https://example.com")


# ── the origin label on every listener; refusals that can't be confused ─────


def _ws_at(code: dict, label: str, headers: dict, path: str = "/api/ws?instance=phone&conversation_id=phone"):
    """A pinned WebSocket to the listener at code['h'], asking for the Host ``label``."""
    return client.open_ws(code, headers, path, label=label)


def test_a_label_is_served_on_the_lan_listener_with_a_token_and_never_pairs(running):
    from websockets.exceptions import InvalidStatus

    code, token = _paired(running)
    port = running.phone_port
    label = f"10.0.0.7:{port}"  # the address the phone paired at, which this Mac no longer holds
    at = {"Host": label, "Origin": f"https://{label}"}
    status, headers, body = client.request(code, "GET", "/phone/session", headers={**_bearer(token), **at})
    assert status == 200 and headers["set-cookie"].startswith(f"fire_phone={token};")
    assert json.loads(body) == {"ok": True, "device_id": "phone-1", "name": running.phone.name, "fp": code["fp"],
                                "port": port, "lan": []}
    jar = {"Cookie": f"fire_phone={token}"}
    status, _, page = client.request(code, "GET", "/", headers={**jar, "Host": label})
    assert status == 200 and b"<title>fire</title>" in page
    with _ws_at(code, label, {**jar, "Origin": f"https://{label}"}) as ws:
        assert ws.response.status_code == 101
    for host in (f"[fe80::1]:{port}", f"192.168.1.98:{port}", f"[fd00::5]:{port}", f"127.0.0.2:{port}"):
        assert client.request(code, "GET", "/phone/session", headers={**_bearer(token), "Host": host})[0] == 200, host

    misdirected = (421, {"ok": False, "code": "misdirected"})
    for host in (f"10.0.0.7:{port + 1}", f"8.8.8.8:{port}", f"fire.local:{port}", f"[::ffff:10.0.0.7]:{port}",
                 "10.0.0.7", f"0.0.0.0:{port}", f"[::]:{port}", f"224.0.0.1:{port}", f"10.0.0.7:{port}.0"):
        status, _, body = client.request(code, "GET", "/phone/session", headers={**_bearer(token), "Host": host})
        assert (status, json.loads(body)) == misdirected, host
    for origin in (f"https://127.0.0.1:{port}", f"http://{label}", "https://evil.example"):
        status, _, body = client.request(code, "GET", "/", headers={**jar, "Host": label, "Origin": origin})
        assert (status, json.loads(body)) == misdirected, origin
        with pytest.raises(InvalidStatus) as refused:
            _ws_at(code, label, {**jar, "Origin": origin})
        assert refused.value.response.status_code == 421
        assert json.loads(refused.value.response.body) == misdirected[1]

    status, _, body = client.request(code, "GET", "/", headers={"Host": label})
    assert (status, json.loads(body)) == (401, {"ok": False, "code": "unauthorized"})
    status, _, body = client.request(code, "GET", "/", headers={**_bearer("never-issued"), "Host": label})
    assert (status, json.loads(body)) == (401, {"ok": False, "code": "revoked"})

    # A label never redeems a ticket: the pairing is refused and the ticket still works at the current address.
    ticket = running.code()
    pairing = {"ticket": ticket["t"], "device": {"id": "phone-2", "name": "Second"}}
    status, _, body = client.request(ticket, "POST", "/phone/pair", body=pairing, headers={"Host": label})
    assert (status, json.loads(body)) == misdirected
    assert [d["id"] for d in running.phone.listed()] == ["phone-1"]
    assert client.pair(ticket, device_id="phone-2")[0] == 200

    running.loopback("POST", "/api/phone/devices/phone-1/revoke")
    status, _, body = client.request(code, "GET", "/phone/session", headers={**_bearer(token), **at})
    assert (status, json.loads(body)) == (401, {"ok": False, "code": "revoked"})
    with pytest.raises(InvalidStatus) as refused:
        _ws_at(code, label, {**jar, "Origin": f"https://{label}"})
    assert refused.value.response.status_code == 401
    assert json.loads(refused.value.response.body) == {"ok": False, "code": "revoked"}


class _Door:
    """Enough of a PhoneDoor for the guard alone."""

    def __init__(self, tmp_path: Path, hosts: list[str], relay: str | None = None) -> None:
        self.door = PhoneDoor(tmp_path, settings=PhoneSettings(port=8851, relay_url=relay), name="Scratch Mac")
        self.door.hosts = hosts
        self.door.fp = "scratch-fp"
        self.token = "scratch-token"
        self.door.devices["phone-1"] = {"id": "phone-1", "name": "Phone", "token_sha256": phone_door._hash(self.token)}

        async def app(scope, receive, send):
            if scope["type"] == "websocket":
                await receive()
                await send({"type": "websocket.accept"})
                return
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"page"})

        self.door.app = app


def _call(guard, kind: str, path: str, headers: dict, *, method: str = "GET", http_response: bool = True,
          raw: list | None = None) -> list[dict]:
    import asyncio

    scope = {"type": kind, "path": path, "method": method,
             "headers": raw or [(k.lower().encode(), v.encode()) for k, v in headers.items()]}
    if kind == "websocket" and http_response:
        scope["extensions"] = {"websocket.http.response": {}}
    inbox = [{"type": "websocket.connect"} if kind == "websocket" else {"type": "http.request", "body": b""}]
    sent = []

    async def receive():
        return inbox.pop(0) if inbox else {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    asyncio.run(guard(scope, receive, send))
    return sent


def _status(sent: list[dict]) -> tuple[int, dict | bytes]:
    start = next(m for m in sent if m["type"].endswith("response.start"))
    body = b"".join(m.get("body", b"") for m in sent if m["type"].endswith("response.body"))
    try:
        return start["status"], json.loads(body)
    except ValueError:
        return start["status"], body


def test_the_session_answers_the_macs_routes(tmp_path):
    fake = _Door(tmp_path, ["192.168.1.99", "fe80::1%en0", "127.0.0.1"])
    guard = phone_door.PhoneGuard(fake.door)
    sent = _call(guard, "http", "/phone/session", {"Host": "192.168.1.99:8851", **_bearer(fake.token)})
    assert _status(sent) == (200, {"ok": True, "device_id": "phone-1", "name": "Scratch Mac", "fp": "scratch-fp",
                                   "port": 8851, "lan": ["192.168.1.99", "fe80::1%en0"]})
    relay = _Door(tmp_path / "relay", ["192.168.1.99"], relay="wss://relay.scratch.invalid/v1")
    guard = phone_door.PhoneGuard(relay.door, relay_origin=True)
    sent = _call(guard, "http", "/phone/session", {"Host": "192.168.1.98:8851", **_bearer(relay.token)})
    assert _status(sent)[1]["relay"] == "wss://relay.scratch.invalid/v1"
    assert _status(sent)[1]["lan"] == ["192.168.1.99"]


def test_the_guard_says_which_device_asks(tmp_path):
    from fire_engine.paired_device import PairedDevice, is_iphone, paired_device

    fake = _Door(tmp_path, ["192.168.1.99"])
    seen, app = [], fake.door.app

    async def asked(scope, receive, send):
        seen.append(paired_device.get())
        await app(scope, receive, send)

    fake.door.app = asked
    guard = phone_door.PhoneGuard(fake.door)
    headers = {"Host": "192.168.1.99:8851", **_bearer(fake.token)}
    fake.door.devices["phone-1"]["name"] = "iPhone"
    _call(guard, "http", "/", headers)
    fake.door.devices["phone-1"]["name"] = "iPad"
    _call(guard, "websocket", "/api/ws", headers)
    assert seen == [PairedDevice("phone-1", True), PairedDevice("phone-1", False)] and paired_device.get() is None
    # A name that says neither: the web view's user agent. An iPad's says Macintosh, or iPad in a narrow window.
    web = "Mozilla/5.0 ({}) AppleWebKit/605.1.15 (KHTML, like Gecko) FirePhone/1 FireBuild/9"
    assert is_iphone("Phone", web.format("iPhone; CPU iPhone OS 26_0 like Mac OS X"))
    assert not is_iphone("Phone", web.format("Macintosh; Intel Mac OS X 10_15_7"))
    assert not is_iphone("Phone", web.format("iPad; CPU OS 26_0 like Mac OS X")) and not is_iphone("Phone")


def test_websocket_refusals_carry_the_same_status_or_close_1008(tmp_path, caplog):
    fake = _Door(tmp_path, ["192.168.1.99"])
    guard = phone_door.PhoneGuard(fake.door)
    label = "192.168.1.98:8851"
    cases = [({"Host": "fire.example:8851", **_bearer(fake.token)}, 421, "misdirected", "host"),
             ({"Host": label, "Origin": "https://192.168.1.99:8851", **_bearer(fake.token)}, 421, "misdirected",
              "origin"),
             ({"Host": label}, 401, "unauthorized", "token"),
             ({"Host": label, **_bearer("never-issued")}, 401, "revoked", "revoked")]
    with caplog.at_level("WARNING", logger="fire_engine.phone_door"):
        for headers, status, code, why in cases:
            sent = _call(guard, "websocket", "/api/ws", headers)
            assert _status(sent) == (status, {"ok": False, "code": code}), headers
            assert f"phone: refused websocket /api/ws ({why})" in caplog.text
            sent = _call(guard, "websocket", "/api/ws", headers, http_response=False)
            assert sent == [{"type": "websocket.close", "code": 1008}]
            sent = _call(guard, "http", "/api/health", headers)
            assert _status(sent) == (status, {"ok": False, "code": code}), headers
            assert f"phone: refused http /api/health ({why})" in caplog.text
    sent = _call(guard, "websocket", "/api/ws", {"Host": label, "Origin": f"https://{label}", **_bearer(fake.token)})
    assert sent[0] == {"type": "websocket.accept"}


def test_doubled_headers_are_refused(tmp_path):
    fake = _Door(tmp_path, ["192.168.1.99"])
    guard = phone_door.PhoneGuard(fake.door)
    current, auth = (b"host", b"192.168.1.99:8851"), (b"authorization", f"Bearer {fake.token}".encode())
    assert _status(_call(guard, "http", "/", {}, raw=[current, current, auth]))[0] == 421
    assert _status(_call(guard, "http", "/", {}, raw=[current, (b"origin", b"https://192.168.1.99:8851"),
                                                      (b"origin", b"https://192.168.1.99:8851"), auth]))[0] == 421
    assert _status(_call(guard, "http", "/", {}, raw=[current, auth, auth])) == (
        401, {"ok": False, "code": "unauthorized"})
    assert _status(_call(guard, "http", "/", {}, raw=[current, auth])) == (200, b"page")


def test_pairing_needs_a_current_address_on_every_listener(tmp_path):
    for relay_origin in (False, True):
        fake = _Door(tmp_path / str(relay_origin), ["192.168.1.99"])
        guard = phone_door.PhoneGuard(fake.door, relay_origin=relay_origin)
        fake.door._tickets[phone_door._hash("live-ticket")] = time.time() + 60
        body = {"ticket": "live-ticket", "device": {"id": "phone-2"}}

        def pair(host):
            import asyncio

            scope = {"type": "http", "path": "/phone/pair", "method": "POST",
                     "headers": [(b"host", host.encode()), (b"content-type", b"application/json")]}
            inbox = [{"type": "http.request", "body": json.dumps(body).encode()}]
            sent = []

            async def receive():
                return inbox.pop(0)

            async def send(message):
                sent.append(message)

            asyncio.run(guard(scope, receive, send))
            return _status(sent)

        assert pair("192.168.1.98:8851") == (421, {"ok": False, "code": "misdirected"})
        assert "phone-2" not in fake.door.devices
        assert pair("192.168.1.99:8851")[0] == 200 and "phone-2" in fake.door.devices


def test_pair_and_revoke_publish_in_owner_window(running):
    """The owner's windows hear the phone door change (a pairing, a removal) on the view-changes feed, and read it
    again; other views' changes on the same feed are skipped here."""
    from websockets.sync.client import connect

    def next_phone(view) -> dict:
        deadline = time.monotonic() + 60
        while True:
            frame = json.loads(view.recv(timeout=max(0.1, deadline - time.monotonic())))
            if frame.get("topic") == "phone":
                return frame

    code = running.code()
    with connect(running.base.replace("http:", "ws:") + "/ws/view-changes", origin=running.base) as view:
        assert json.loads(view.recv(timeout=60)) == {"reset": True}
        status, body = client.pair(code, device_id="live-phone")
        assert status == 200 and body["ok"]
        assert next_phone(view) == {"topic": "phone"}
        status, listed = running.loopback("GET", "/api/phone/devices")
        assert status == 200 and [device["id"] for device in listed["devices"]] == ["live-phone"]
        status, removed = running.loopback("POST", "/api/phone/devices/live-phone/revoke")
        assert status == 200 and removed["devices"] == []
        assert next_phone(view) == {"topic": "phone"}


# ── notifications with Fire closed on the phone (fire_engine/phone_notify.py) ───────────────────────────────────────


def test_the_apple_address_comes_with_a_session_and_goes_without_one(running, monkeypatch):
    monkeypatch.setenv("FIRE_NOTIFY_URL", "http://127.0.0.1:9/")
    code, token = _paired(running)
    address, on = "ab" * 32, lambda value: {**_bearer(token), "X-Fire-Notify": value}
    kept = lambda: running.phone.devices["phone-1"].get("notify")  # noqa: E731
    assert client.request(code, "GET", "/phone/session", headers=_bearer(token))[0] == 200 and kept() is None
    assert client.request(code, "GET", "/api/phone-notify", headers=on(address))[0] == 200 and kept() is None
    assert client.request(code, "GET", "/phone/session", headers=on("not an address"))[0] == 200 and kept() is None
    assert client.request(code, "GET", "/phone/session", headers=on(address))[0] == 200 and kept() == address
    assert address in running.phone.devices_path.read_text()
    assert address not in json.dumps(running.loopback("GET", "/api/phone/devices")[1])
    assert client.request(code, "GET", "/phone/session", headers=_bearer(token))[0] == 200 and kept() is None  # off
    assert address not in running.phone.devices_path.read_text()
    client.request(code, "GET", "/phone/session", headers=on(address))
    assert client.request(code, "POST", "/phone/forget", headers=_bearer(token))[0] == 200
    assert address not in running.phone.devices_path.read_text()


def test_a_pressed_notification_finds_its_chat_for_its_own_phone_only(running, monkeypatch):
    monkeypatch.setenv("FIRE_NOTIFY_URL", "http://127.0.0.1:9/")
    code, token = _paired(running)
    client.request(code, "GET", "/phone/session", headers={**_bearer(token), "X-Fire-Notify": "ab" * 32})
    number = "01" * 16
    running.engine.phone_notify.numbers[number] = {"device": "phone-1", "home": "orca", "chat": "c", "at": time.time()}
    ask = lambda who, what: client.request(code, "GET", f"/api/phone-notify/{what}", headers=_bearer(who))  # noqa: E731
    status, _, body = ask(token, number)
    assert status == 200 and json.loads(body) == {"home": "orca", "chat": "c"}
    assert ask(token, "0" * 32)[0] == 404 and ask(token, "x")[0] == 404
    for where, status, gone in (("away", 200, {"phone-1"}), ("front", 200, set()), ("there", 404, set())):
        said = client.request(code, "POST", f"/api/phone-notify/{where}", headers=_bearer(token))
        assert said[0] == status and running.engine.phone_notify.put_away == gone
    _, other = _paired(running, "Other phone", "phone-2")
    assert ask(other, number)[0] == 404


def test_without_a_server_no_phone_is_offered_notifications(running, monkeypatch):
    monkeypatch.setenv("FIRE_NOTIFY_URL", "")
    code, token = _paired(running)
    assert client.request(code, "GET", "/api/phone-notify", headers=_bearer(token))[2] == b'{"offered":false}'
    client.request(code, "GET", "/phone/session", headers={**_bearer(token), "X-Fire-Notify": "ab" * 32})
    assert "notify" not in running.phone.devices["phone-1"]
