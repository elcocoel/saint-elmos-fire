"""Fire's phone door: Fire on the iPhone over the same Wi-Fi, paired by a QR, with no third-party software.

The pairing contract (Mac door and phone app build to it):

- The Mac shows a QR (Fire's window; the PNG path is in the engine log) encoding
  ``firephone://pair?v=1&h=<lan-ip>&p=<port>&fp=<fingerprint>&t=<ticket>&n=<Mac name>``. ``fp`` is the SHA-256 of the
  door's TLS leaf SubjectPublicKeyInfo, base64url without padding; ``t`` is 32 random bytes, base64url without
  padding, single use, valid five minutes.
- The phone opens ``https://<h>:<p>/phone/pair``, accepting the server only if its leaf public key hashes to ``fp``
  (pinning; no CA), and POSTs ``{"ticket": t, "device": {"name": ..., "id": <a uuid kept on the phone>}}``.
- Answer, once per ticket: ``{"ok": true, "token", "device_id", "fp"}``; a used or expired (or unknown) ticket:
  403 ``{"ok": false, "code": "ticket_used" | "ticket_expired"}``.
- Later requests carry ``Authorization: Bearer <token>``; ``GET /phone/session`` with it sets the cookie
  ``fire_phone=<token>`` (Secure, HttpOnly, SameSite=Strict) for the page inside the app's web view and answers the
  Mac's routes: ``{"ok": true, "device_id", "name", "fp", "port", "lan": [current LAN listener addresses]}``, plus
  ``relay`` when the door offers a relay.
- While its person has notifications on, the phone says its Apple address with each ``/phone/session``
  (``X-Fire-Notify``). It is kept with the device; a session without it, Remove and Forget all end it
  (fire_engine/phone_notify.py).
- The ``h:p`` a phone paired at is its page's origin label and stays its Host for good. Every listener accepts a label
  that is a numeric private, link-local or loopback address with the door's port, for requests with a valid token
  (and an Origin, when sent, of ``https://<that Host>``). Pairing needs an address the door listens on now.
- With a valid token the door serves Fire's page and API (``/``, ``/api/...``, SSE, ``/api/ws``) as the loopback door
  does. The pairing handshake is the only route open without a token. Refusals never look alike: a Host or Origin the
  door won't serve is 421 ``misdirected``; no token is 401 ``unauthorized``; a token that matches no device (removed,
  or paired again) is 401 ``revoked``.
- Devices are listed and removed on the Mac (loopback door only: ``GET /api/phone/devices``,
  ``POST /api/phone/devices/<id>/revoke``). Removing a device kills its token and drops its open connections.
- A removed phone hears it when it next calls: 401 ``revoked``. It lets go of its pairing and answers with
  ``POST /phone/forget`` (bearer), the same call that takes it off the Mac's list when it is forgotten on the phone.
  After the last phone is removed the door stays on, also over a restart, until each removed phone has heard it, 30 days
  at most: it only refuses then, as no token is good and no ticket is out.
  Tokens are kept as SHA-256 hashes in ``<state>/phone/devices.json`` (0600) and survive restarts.
- The door listens on specific LAN addresses and, when configured for relay, on a separate loopback TLS origin.
  It follows LAN changes while on: from "Pair a phone" in Fire's window (the press is the consent) until that
  window closes with no device paired. With a paired device, or one removed that hasn't heard it, it stays on and starts
  again with the engine.
- While a Wi-Fi or Ethernet listener is up, the door is advertised as ``_firephone._tcp`` on that interface
  (fire_engine/phone_bonjour.py): an address only, so a phone finds this machine after its address moved and checks the
  pinned key before sending anything.

The phone door is a door like any other (fire_engine/doors.py): its own ``create_app`` with Fire's page, its own lane, the
engine's shared mic lease and voices, built the first time the door goes on. ``PhoneGuard`` replaces the loopback
Host/Origin guard in front of it; the loopback guard is untouched.

Settings: ``FIRE_PHONE=1`` (or ``--phone``) turns the door on at start; ``FIRE_PHONE=0`` keeps it off and
hides "Pair a phone". ``FIRE_PHONE_HOST`` (``--phone-host``, comma-separated) names the address(es); else the
address the default route leaves from when that is a Wi-Fi or Ethernet address, or, when a VPN holds the default
route, this machine's own Wi-Fi or Ethernet address (never a VPN's). ``FIRE_PHONE_PORT`` (``--phone-port``) the
port.
"""

from __future__ import annotations

import asyncio
import contextlib
import errno
import hashlib
import ipaddress
import json
import logging
import os
import re
import secrets
import socket
import ssl
import subprocess
import time
from collections.abc import Callable
from contextlib import AsyncExitStack
from dataclasses import dataclass, field
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from typing import Any
from urllib.parse import urlencode, urlsplit

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine import desktop_platform
from fire_engine import qr
from fire_engine.paired_device import PairedDevice, is_iphone, paired_device
from fire_engine.phone_bonjour import Advertiser
from fire_engine.phone_cert import DoorCert, write_private
from fire_engine.phone_notify import ADDRESS, server as notify_server
from fire_engine.streams import GUARD

logger = logging.getLogger(__name__)

DEFAULT_PORT = 8851
RELAY_ORIGIN = "127.0.0.1"
LAN_REFRESH_S = 2.0
OFFLINE_INTERFACE_SCAN_S = 15.0
TICKET_S = 300.0
# How long the door stays on for a removed phone that hasn't heard it yet.
REMOVED_S = 30 * 86400.0
# A device with no line open for this long is no longer connected.
GONE_S = 3.0
# Fire for iPhone and iPad's web view names itself and its build (apps/ios FireScreen.swift).
_PHONE_AGENT = re.compile(r"\bFirePhone/\d")
_BUILD_AGENT = re.compile(r"\bFireBuild/(\d{1,9})\b")
COOKIE = "fire_phone"
PAIR_PATH = "/phone/pair"
SESSION_PATH = "/phone/session"
FORGET_PATH = "/phone/forget"
# The phone's Apple address, with every session while its person has notifications on (fire_engine/phone_notify.py).
NOTIFY_HEADER = "x-fire-notify"
MAX_BODY = 4096


class PhoneDoorError(Exception):
    def __init__(self, code: str, text: str) -> None:
        super().__init__(text)
        self.code = code
        self.text = text


@dataclass
class PhoneSettings:
    enabled: bool = True  # FIRE_PHONE=0: no phone door at all
    at_boot: bool = False  # FIRE_PHONE=1 / --phone: on at start
    hosts: list[str] = field(default_factory=list)  # empty: the default route's address
    port: int = DEFAULT_PORT

    relay_url: str | None = None
    relay_port: int = 8852

    @classmethod
    def from_env(cls, env: dict | None = None) -> "PhoneSettings":
        env = os.environ if env is None else env
        switch = (env.get("FIRE_PHONE") or "").strip().lower()
        hosts = [h.strip() for h in (env.get("FIRE_PHONE_HOST") or "").split(",") if h.strip()]
        port_text = (env.get("FIRE_PHONE_PORT") or "").strip()
        port = int(port_text) if port_text.isdigit() and 0 < int(port_text) < 65536 else DEFAULT_PORT
        relay_url = env.get("FIRE_PHONE_RELAY") or None
        if relay_url is None and env.get("FIRE_STATE"):
            setting = Path(env["FIRE_STATE"]) / "phone" / "relay-url"
            try:
                relay_url = setting.read_text(encoding="utf-8").strip() or None
                if relay_url:
                    _check_relay(relay_url)
            except FileNotFoundError:
                pass
            except (OSError, ValueError):  # a saved address that can't be used is no address: Fire starts all the same
                relay_url = None
                logger.warning("phone: the address saved in %s can't be used (one line, wss://<name>/v1, plain text): "
                               "phones work only on this Wi-Fi", setting)
        elif relay_url:
            _check_relay(relay_url)
        return cls(enabled=switch not in ("0", "off", "false", "no"), at_boot=switch in ("1", "on", "true", "yes"),
                   hosts=hosts, port=port, relay_url=relay_url)


def _check_relay(url: str) -> None:
    parts = urlsplit(url)
    if (parts.scheme != "wss" or not parts.hostname or parts.username is not None
            or parts.password is not None or parts.path != "/v1" or parts.query or parts.fragment):
        raise ValueError("FIRE_PHONE_RELAY must be a wss://host/v1 URL")


def check_host(host: str) -> str:
    """A LAN address the door may bind: one IP, never unspecified, multicast or public."""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        raise PhoneDoorError("bad_host", f"{host!r} is not an IP address") from None
    if ip.is_unspecified or ip.is_multicast:
        raise PhoneDoorError("bad_host", f"{host} would listen on every network")
    if getattr(ip, "ipv4_mapped", None) is not None or not (ip.is_private or ip.is_link_local or ip.is_loopback):
        raise PhoneDoorError("bad_host", f"{host} is not a local network address")
    return str(ip)


# Interfaces that are never this machine's own Wi-Fi or Ethernet: tunnels (VPNs), Apple's peer-to-peer and companion
# links, and virtual machine networks (a VM bridge has a private address the phone can't reach).
_NOT_LAN = {
    "Darwin": ("lo", "utun", "ipsec", "ppp", "gif", "stf", "awdl", "llw", "anpi", "nan", "ap", "bridge", "vmenet",
               "feth"),
    "Linux": ("lo", "tun", "tap", "wg", "tailscale", "zt", "ppp", "docker", "veth", "virbr"),
}


def _lanish(address: str | None) -> bool:
    try:
        ip = ipaddress.ip_address(address or "")
    except ValueError:
        return False
    return (ip.is_private or ip.is_link_local) and not ip.is_loopback and not ip.is_unspecified


def lan_interface(name: str, system: str | None = None) -> bool:
    """Whether an interface may carry the door: Wi-Fi and Ethernet style only, never a VPN or virtual network."""
    skip = _NOT_LAN.get(system, ()) if system else desktop_platform.for_system(
        mac=_NOT_LAN["Darwin"], windows=(), linux=_NOT_LAN["Linux"])
    return not name.startswith(skip)


def _parse_ifconfig(listing: str) -> list[tuple[str, str]]:
    """``(interface, address)`` for each address on an up interface in ``ifconfig -a`` output."""
    name, up, found = "", False, []
    for line in listing.splitlines():
        if line and not line[0].isspace():
            name = line.partition(":")[0]
            up = "UP" in line.partition("<")[2].partition(">")[0].split(",")
        elif up and len(parts := line.split()) >= 2 and parts[0] in ("inet", "inet6"):
            found.append((name, parts[1]))
    return found


def _interfaces() -> list[tuple[str, str]] | None:
    """``(interface, address)`` on up interfaces, or None if this machine can't enumerate them."""
    try:
        import psutil
    except ImportError:
        try:
            listing = subprocess.run(["/sbin/ifconfig", "-a"], capture_output=True, text=True,
                                     timeout=2, check=True).stdout
        except (OSError, subprocess.SubprocessError):
            return None
        return _parse_ifconfig(listing)

    try:
        stats = psutil.net_if_stats()
        return [(name, entry.address) for name, entries in psutil.net_if_addrs().items()
                if name in stats and stats[name].isup for entry in entries
                if entry.family in (socket.AF_INET, socket.AF_INET6)]
    except OSError:
        return None


def _interface_addresses(lan_only: bool = False) -> list[str] | None:
    """Addresses on up interfaces (only Wi-Fi and Ethernet style ones with ``lan_only``), or None."""
    found = _interfaces()
    if found is None:
        return None
    return [address for name, address in found if not lan_only or lan_interface(name)]


def _same(a: str, b: str) -> bool:
    try:
        return ipaddress.ip_address(a) == ipaddress.ip_address(b)
    except ValueError:
        return False


def choose_lan(default: str | None, interfaces: list[tuple[str, str]] | None,
               system: str | None = None) -> str | None:
    """The door's LAN address: the default route's when it leaves from Wi-Fi or Ethernet; when a VPN holds the
    default route, a private address of this machine's own Wi-Fi or Ethernet; with no default route, none."""
    if default is None:
        return None
    if interfaces is None:  # no enumeration: the default route's address, as long as it is a LAN one
        return default if _lanish(default) else None
    own = [(name, address) for name, address in interfaces if lan_interface(name, system)]
    if _lanish(default) and any(_same(address, default) for _, address in own):
        return str(ipaddress.ip_address(default))
    candidates = []
    for _, address in own:
        if not _lanish(address):
            continue
        ip = ipaddress.ip_address(address)
        if ip.version == 6 and ip.is_link_local:
            continue  # needs a scope id: no use in a phone's URL
        candidates.append((0 if ip.version == 4 and not ip.is_link_local else 1 if ip.version == 6 else 2, str(ip)))
    return min(candidates, key=lambda c: c[0])[1] if candidates else None


def advertised_interfaces(hosts: list[str], interfaces: list[tuple[str, str]] | None = None,
                          index: Callable[[str], int] = desktop_platform.interface_index,
                          system: str | None = None) -> list[tuple[str, int]]:
    """``(address, interface index)`` for each listener address on this machine's own Wi-Fi or Ethernet: where the
    door is advertised. Loopback, tunnels and VM networks never are; without an interface list, nothing is."""
    hosts = [host for host in hosts if _lanish(host)]
    if not hosts:
        return []
    found = _interfaces() if interfaces is None else interfaces
    out = []
    for name, address in found or ():
        if lan_interface(name, system) and any(_same(address, host) for host in hosts):
            with contextlib.suppress(OSError):
                out.append((str(ipaddress.ip_address(address)), index(name)))
    return sorted(set(out))


def _default_address() -> str | None:
    """The address this machine's default route leaves from, whatever it is (a UDP connect sends nothing)."""
    for family, probe in ((socket.AF_INET, "192.0.2.1"), (socket.AF_INET6, "2001:db8::1")):
        try:
            with socket.socket(family, socket.SOCK_DGRAM) as sock:
                sock.connect((probe, 9))
                host = sock.getsockname()[0]
            ip = ipaddress.ip_address(host)
            if not ip.is_unspecified:
                return str(ip)
        except (OSError, ValueError):
            continue
    return None


# The last choice: (default route's address, when the interfaces were read, the address chosen).
_chosen: tuple[str, float, str | None] | None = None


def lan_address() -> str | None:
    """The LAN address the door listens on when none is set (see ``choose_lan``).

    Checked every LAN_REFRESH_S without forking: the default route's address is a socket call, and the interface
    list is read again only when that address changes, or every OFFLINE_INTERFACE_SCAN_S while a VPN holds it."""
    default = _default_address()
    # Windows keeps the default route's address (no interface filter there yet: a VPN that takes the default route
    # still takes the door's address). The Mac and Linux choose among their interfaces.
    return desktop_platform.for_system(mac=_chosen_lan, windows=_default_lan, linux=_chosen_lan)(default)


def _default_lan(default: str | None) -> str | None:
    return default if _lanish(default) else None


def _chosen_lan(default: str | None) -> str | None:
    global _chosen
    if default is None:
        return None
    now = time.monotonic()
    if _chosen is not None and _chosen[0] == default and (
            _chosen[2] == default or now - _chosen[1] < OFFLINE_INTERFACE_SCAN_S):
        return _chosen[2]
    chosen = choose_lan(default, _interfaces())
    _chosen = default, now, chosen
    return chosen


def machine_name() -> str:
    return desktop_platform.computer_name() or socket.gethostname().split(".")[0] or "Fire"


def _hash(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def _hostport(host: str, port: int) -> str:
    return f"[{host}]:{port}" if ":" in host else f"{host}:{port}"


class _QuietServer:
    """A uvicorn server that leaves the engine's signal handling alone (the engine's own server owns SIGTERM)."""

    def __new__(cls, config):
        import uvicorn

        class Server(uvicorn.Server):
            @contextlib.contextmanager
            def capture_signals(self):
                yield

        return Server(config)


@dataclass
class _Listener:
    server: Any
    task: asyncio.Task

    async def close(self) -> None:
        self.server.should_exit = True
        try:
            await asyncio.wait_for(asyncio.gather(self.task, return_exceptions=True), 5)
        except TimeoutError:
            logger.warning("phone: listener shutdown timed out")


class PhoneDoor:
    """The door's state: its certificate, paired devices, tickets, live connections and listener."""

    def __init__(self, folder: Path, build_app: Callable[[], Any] | None = None, *,
                 settings: PhoneSettings | None = None, name: str | None = None,
                 clock: Callable[[], float] = time.time, changed: Callable[[], None] = lambda: None,
                 removed: Callable[[str], None] = lambda device_id: None) -> None:
        self.changed = changed
        self.removed = removed
        self.notify: Any = None  # fire_engine/phone_notify.py, told when an address comes or goes
        self.folder = Path(folder)
        self.build_app = build_app
        self.settings = settings or PhoneSettings()
        self._name = name
        self.clock = clock
        self.cert = DoorCert(self.folder)
        self.devices_path = self.folder / "devices.json"
        self.door_path = self.folder / "door.json"
        self.qr_path = self.folder / "pair-qr.png"
        self.relay_setting = self.folder / "relay-url"
        # Removed phones that haven't heard it yet: sha256(token) -> {"id", "removed_at"}. The door stays on for them.
        self._untold: dict[str, dict] = {}
        self._removed_one = False  # a phone was removed while the door was on: it goes off once nobody needs it
        self.devices: dict[str, dict] = self._load_devices()
        self._tickets: dict[str, float] = {}  # sha256(ticket) -> expiry
        self._used: dict[str, float] = {}  # sha256(ticket) -> when it expired anyway (kept to say "used")
        self._live: dict[str, set[asyncio.Event]] = {}
        self._connected: set[str] = set()  # the devices with a line open, or GONE_S since the last one closed
        self.app: Any = None  # the door's FastAPI app, made on first start
        self._app_stack: AsyncExitStack | None = None
        self._lan: dict[str, _Listener] = {}
        self._origin: _Listener | None = None
        self._relay = None
        self._monitor: asyncio.Task | None = None
        self._requested_hosts: list[str] = []
        self._saved_lan: list[str] = []
        self._offline_interfaces: tuple[float, list[str] | None] | None = None
        self.hosts: list[str] = []
        self.port = self.settings.port
        self.fp: str | None = None
        self.error: dict | None = None
        self.guard = PhoneGuard(self)
        self.advertiser = Advertiser()
        self._advertised_hosts: list[str] | None = None
        self._advertised_on: list[tuple[str, int]] = []
        self._lock = asyncio.Lock()

    # ── devices ─────────────────────────────────────────────────────────────

    def _load_devices(self) -> dict[str, dict]:
        try:
            raw = json.loads(self.devices_path.read_text())
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):
            logger.warning("phone: devices.json is unreadable; no phone is paired")
            return {}
        out = {}
        for entry in raw.get("devices", []) if isinstance(raw, dict) else []:
            if isinstance(entry, dict) and isinstance(entry.get("id"), str) and isinstance(entry.get("token_sha256"), str):
                out[entry["id"]] = {"id": entry["id"], "name": str(entry.get("name") or "Phone"),
                                    "token_sha256": entry["token_sha256"], "paired_at": entry.get("paired_at")}
                if ADDRESS.fullmatch(str(entry.get("notify") or "")):
                    out[entry["id"]]["notify"] = entry["notify"]
        removed = raw.get("removed") if isinstance(raw, dict) else None
        for entry in removed if isinstance(removed, list) else []:
            if (isinstance(entry, dict) and isinstance(entry.get("token_sha256"), str)
                    and isinstance(entry.get("removed_at"), (int, float))):
                self._untold[entry["token_sha256"]] = {"id": entry.get("id"), "removed_at": entry["removed_at"]}
        if removed is None and not out:
            # Every phone was removed before this file said which: they haven't heard it either.
            self._untold[""] = {"id": None, "removed_at": self.devices_path.stat().st_mtime}
        return out

    def _save_devices(self) -> None:
        removed = [{"token_sha256": key, **entry} for key, entry in self._untold.items()]
        write_private(self.devices_path,
                      json.dumps({"devices": list(self.devices.values()), "removed": removed}, indent=1) + "\n")
        if self.notify is not None:
            self.notify.changed()
        self.changed()

    def _needed(self) -> bool:
        """Whether a phone may still call: one is paired, or one was removed and hasn't heard it."""
        oldest = self.clock() - REMOVED_S
        self._untold = {key: entry for key, entry in self._untold.items() if entry["removed_at"] > oldest}
        return bool(self.devices or self._untold)

    def device_for(self, token: str | None) -> dict | None:
        if not token:
            return None
        digest = _hash(token)
        for device in self.devices.values():
            if secrets.compare_digest(device["token_sha256"], digest):
                return device
        return None

    def listed(self) -> list[dict]:
        return [{"id": d["id"], "name": d["name"], "paired_at": d.get("paired_at"), "build": d.get("build"),
                 "connected": d["id"] in self._connected} for d in self.devices.values()]

    def saw_agent(self, device: dict, agent: str) -> None:
        """Which build of Fire for iPhone and iPad a paired device runs, from its web view's user agent
        (apps/ios FireScreen.swift: ``FirePhone/1 FireBuild/<n>``): ``"<n>"``, or ``"early"`` for an app from before it
        said (build 5 or earlier). Listed with the device (Pair a phone), kept only when it changes. The app's own
        requests (its probes and session, not the web view) don't name FirePhone and leave it as it is."""
        if not _PHONE_AGENT.search(agent):
            return
        found = _BUILD_AGENT.search(agent)
        build = found.group(1) if found else "early"
        if device.get("build") == build:
            return
        device["build"] = build
        self._save_devices()

    def connected(self) -> set[str]:
        return set(self._connected)

    def set_notify(self, device_id: str, address: str | None, *, only: str | None = None) -> None:
        """The phone's Apple address, or None: notifications are off there. ``only``: when it is still this one."""
        device = self.devices.get(device_id)
        if device is None or device.get("notify") == address or only is not None and device.get("notify") != only:
            return
        device.pop("notify", None)
        if address is not None:
            device["notify"] = address
        self._save_devices()

    def revoke(self, device_id: str, *, told: bool = False) -> bool:
        device = self.devices.pop(device_id, None)
        if device is None:
            return False
        if not told:
            self._untold[device["token_sha256"]] = {"id": device_id, "removed_at": self.clock()}
        self._removed_one = True
        self._save_devices()
        self._drop(device_id)
        self.removed(device_id)
        logger.info("phone: removed %s", device["name"])
        return True

    def forgotten(self, token: str) -> bool:
        """The phone has let go of its pairing, by itself or because it was removed here: nothing of it stays."""
        if device := self.device_for(token):
            return self.revoke(device["id"], told=True)
        if self._untold.pop(_hash(token), None) is None:
            return False
        self._save_devices()
        return True

    def _drop(self, device_id: str) -> None:
        self._connected.discard(device_id)
        for event in self._live.pop(device_id, set()):
            event.set()

    # ── tickets and pairing ─────────────────────────────────────────────────

    @property
    def name(self) -> str:
        if self._name is None:
            self._name = machine_name()
        return self._name

    def ticket(self) -> dict:
        """A new single-use ticket and the QR that carries it (the door must be on)."""
        if not self.on:
            raise PhoneDoorError("door_off", "The phone door is off")
        now = self.clock()
        self._forget(now)
        ticket = secrets.token_urlsafe(32)
        self._tickets[_hash(ticket)] = now + TICKET_S
        fields = {"v": 1, "h": self.hosts[0] if self.hosts else RELAY_ORIGIN, "p": self.port, "fp": self.fp,
                                               "t": ticket, "n": self.name}
        if self.settings.relay_url:
            fields["relay"] = self.settings.relay_url
        url = "firephone://pair?" + urlencode(fields)
        matrix = qr.encode(url)
        try:
            write_private(self.qr_path, "")
            self.qr_path.write_bytes(qr.png(matrix))
            logger.info("phone: pairing QR at %s (valid %d s)", self.qr_path, int(TICKET_S))
        except OSError:
            logger.warning("phone: could not write the pairing QR's PNG")
        return {"url": url, "svg": qr.svg(matrix), "expires_at": now + TICKET_S, "png": str(self.qr_path)}

    def _forget(self, now: float) -> None:
        for key, until in list(self._tickets.items()):
            if until <= now:
                del self._tickets[key]
        for key, until in list(self._used.items()):
            if until + 3600 <= now:
                del self._used[key]

    def pair(self, body: Any) -> tuple[int, dict]:
        if not isinstance(body, dict) or not isinstance(body.get("ticket"), str) or not isinstance(body.get("device"), dict):
            return 400, {"ok": False, "code": "bad_request"}
        device = body["device"]
        device_id = device.get("id")
        if not isinstance(device_id, str) or not 0 < len(device_id.strip()) <= 128:
            return 400, {"ok": False, "code": "bad_request"}
        device_id = device_id.strip()
        name = device.get("name") if isinstance(device.get("name"), str) else ""
        name = " ".join(name.split())[:64] or "Phone"
        now = self.clock()
        key = _hash(body["ticket"])
        if key in self._used:
            return 403, {"ok": False, "code": "ticket_used"}
        until = self._tickets.pop(key, None)
        if until is None or until <= now:
            return 403, {"ok": False, "code": "ticket_expired"}
        self._used[key] = until
        token = secrets.token_urlsafe(32)
        if device_id in self.devices:  # the same phone again: its old token stops working
            self._drop(device_id)
        self.devices[device_id] = {"id": device_id, "name": name, "token_sha256": _hash(token), "paired_at": int(now)}
        self._untold = {key: entry for key, entry in self._untold.items() if entry["id"] != device_id}
        self._save_devices()
        logger.info("phone: paired %s", name)
        return 200, {"ok": True, "token": token, "device_id": device_id, "fp": self.fp}

    # ── live connections ────────────────────────────────────────────────────

    def watch(self, device_id: str) -> asyncio.Event:
        event = asyncio.Event()
        self._live.setdefault(device_id, set()).add(event)
        if device_id not in self._connected:
            self._connected.add(device_id)
            self.changed()
        return event

    def unwatch(self, device_id: str, event: asyncio.Event) -> None:
        live = self._live.get(device_id)
        if live is not None:
            live.discard(event)
            if not live:
                self._live.pop(device_id, None)
                asyncio.get_running_loop().call_later(GONE_S, self._gone, device_id)

    def _gone(self, device_id: str) -> None:
        """Said only once no line came back: the page opens its own again within a moment when it changes its route."""
        if device_id in self._connected and not self._live.get(device_id):
            self._connected.discard(device_id)
            self.changed()

    # ── listener ────────────────────────────────────────────────────────────

    @property
    def on(self) -> bool:
        return bool(self.hosts or self._relay and self._relay.is_serving()
                    and self._origin and not self._origin.task.done())

    def status(self) -> dict:
        return {"available": self.settings.enabled, "on": self.on, "hosts": list(self.hosts),
                "port": self.port, "fp": self.fp or self.cert.fingerprint(), "name": self.name,
                "relay": bool(self.settings.relay_url), "devices": self.listed(), "error": self.error}

    def _desired_lan(self) -> list[str]:
        default = lan_address()
        if default is not None:
            self._offline_interfaces = None
        if not self._requested_hosts and (default or not self._saved_lan):
            return [check_host(default)] if default else []
        wanted = self._requested_hosts or self._saved_lan
        if all(ipaddress.ip_address(host).is_loopback for host in wanted):
            return wanted
        # An address the user set may be on any interface; a saved one only on this machine's Wi-Fi or Ethernet.
        lan_only = not self._requested_hosts
        if default is None:
            now = time.monotonic()
            cached = self._offline_interfaces
            if cached is None or now - cached[0] >= OFFLINE_INTERFACE_SCAN_S:
                cached = now, _interface_addresses(lan_only=lan_only)
                self._offline_interfaces = cached
            _, addresses = cached
        else:
            addresses = _interface_addresses(lan_only=lan_only)
        if addresses is None:
            # A bind still verifies a configured address on machines without interface enumeration.
            return self._requested_hosts
        current = {default}
        for address in addresses:
            with contextlib.suppress(PhoneDoorError):
                current.add(check_host(address))
        return [host for host in wanted
                if host in current or ipaddress.ip_address(host).is_loopback]

    def _saved_hosts(self) -> list[str]:
        try:
            hosts = json.loads(self.door_path.read_text()).get("hosts")
        except (OSError, ValueError, AttributeError):
            return []
        saved = []
        for host in hosts if isinstance(hosts, list) else []:
            if isinstance(host, str):
                with contextlib.suppress(PhoneDoorError):
                    address = check_host(host)
                    if not ipaddress.ip_address(address).is_loopback:
                        saved.append(address)
        return list(dict.fromkeys(saved))

    async def start(self, hosts: list[str] | None = None) -> dict:
        """Turn on the phone door with user consent, or return the status of the active door."""
        if not self.settings.enabled:
            raise PhoneDoorError("disabled", "The phone door is switched off on this computer")
        async with self._lock:
            if not self.on:
                if not self.settings.relay_url:
                    # Said loudly: without a relay a paired phone reaches this computer only on its own Wi-Fi.
                    logger.warning("phone: no relay set (FIRE_PHONE_RELAY, or a wss URL in %s): phones work only on "
                                   "this Wi-Fi", self.relay_setting)
                try:
                    self._requested_hosts = list(dict.fromkeys(check_host(h) for h in (hosts or self.settings.hosts)))
                    await self._refresh()
                except PhoneDoorError as exc:
                    self._set_error(exc)
                    raise
            self._start_monitor()
            return self.status()

    async def _listen(self, host: str, guard: PhoneGuard) -> _Listener:
        import uvicorn

        # Resolve a numeric address only, including the interface index of a scoped IPv6 literal.
        family, kind, protocol, _, address = socket.getaddrinfo(
            host, self.port, type=socket.SOCK_STREAM, flags=socket.AI_NUMERICHOST)[0]
        sock = socket.socket(family, kind, protocol)
        try:
            from fire_engine.desktop_platform import prepare_listener
            prepare_listener(sock)
            if family == socket.AF_INET6:
                sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
            sock.bind(address)
            self.fp = await asyncio.to_thread(self.cert.ensure, [host], name=f"Fire on {self.name}")
            if self.app is None and self.build_app is not None:
                app = self.build_app()
                self._app_stack = AsyncExitStack()
                await self._app_stack.enter_async_context(app.router.lifespan_context(app))
                self.app = app
            config = uvicorn.Config(guard, host=host, port=self.port, ssl_certfile=str(self.cert.cert_path),
                                    ssl_keyfile=str(self.cert.key_path), lifespan="off", proxy_headers=False,
                                    server_header=False, date_header=False, log_level="info",
                                    timeout_graceful_shutdown=2)
            config.load()
            config.ssl.minimum_version = ssl.TLSVersion.TLSv1_3
            server = _QuietServer(config)

            async def serve():
                try:
                    await server.serve(sockets=[sock])
                finally:
                    for listener_socket in getattr(server, "servers", ()):
                        listener_socket.close()
                    sock.close()

            task = asyncio.create_task(serve(), name="fire-phone-listener")
            listener = _Listener(server, task)
            try:
                async with asyncio.timeout(5):
                    while not server.started and not task.done():
                        await asyncio.sleep(0.025)
                if not server.started or task.done():
                    raise PhoneDoorError("no_listen", "The phone door could not listen")
            except TimeoutError as exc:
                await listener.close()
                raise PhoneDoorError("no_listen", "The phone door could not listen") from exc
            except BaseException:
                await listener.close()
                raise
        except BaseException:
            sock.close()
            raise
        logger.info("phone: listening on %s", _hostport(host, self.port))
        return listener

    def _bind_error(self, exc: OSError) -> PhoneDoorError:
        if exc.errno in (errno.EADDRINUSE, getattr(errno, "WSAEADDRINUSE", errno.EADDRINUSE)):
            return PhoneDoorError("port_taken", f"Port {self.port} is taken")
        if exc.errno in (errno.EADDRNOTAVAIL, getattr(errno, "WSAEADDRNOTAVAIL", errno.EADDRNOTAVAIL)):
            return PhoneDoorError("no_lan", "No Wi-Fi address")
        return PhoneDoorError("no_listen", "The phone door could not listen")

    async def _start_relay(self) -> None:
        from fire_engine.phone_relay import start_relay

        if self._origin is None or self._origin.task.done():
            if self._relay is not None:
                self._relay.close()
                await self._relay.wait_closed()
                self._relay = None
            try:
                origin = await self._listen(RELAY_ORIGIN, PhoneGuard(self, relay_origin=True))
            except OSError as exc:
                raise self._bind_error(exc) from exc
            self._origin = origin

            def origin_exited(_):
                if self._origin is origin:
                    if self._relay is not None:
                        self._relay.close()
                    self._forget_listener(RELAY_ORIGIN)
                    self.changed()

            origin.task.add_done_callback(origin_exited)
        if self._relay is None:
            try:
                self._relay = await start_relay(RELAY_ORIGIN, self.port, self.settings.relay_port)
            except OSError as exc:
                raise PhoneDoorError("relay_listen", "The phone relay could not listen") from exc
            self.changed()

    def _forget_listener(self, host: str) -> None:
        if host in self.hosts:
            self.hosts.remove(host)
            self.changed()

    async def _start_lan(self, host: str) -> None:
        listener = await self._listen(host, self.guard)
        self._lan[host] = listener

        def listener_exited(_):
            if self._lan.get(host) is listener:
                self._forget_listener(host)

        listener.task.add_done_callback(listener_exited)

    async def _refresh(self) -> None:
        try:
            await self._refresh_listeners()
        finally:
            await self._advertise()

    async def _advertise(self) -> None:
        """Bonjour follows the door's Wi-Fi and Ethernet listeners (fire_engine/phone_bonjour.py). The interfaces are
        read again when the listener addresses change. An advertisement that fails never stops the door."""
        hosts = list(self.hosts)
        if hosts != self._advertised_hosts:
            self._advertised_hosts = hosts
            self._advertised_on = await asyncio.to_thread(advertised_interfaces, hosts) if hosts else []
            if hosts and not self._advertised_on and any(_lanish(host) for host in hosts):
                logger.info("phone: no Wi-Fi or Ethernet interface holds %s; not advertised", ", ".join(hosts))
        await self.advertiser.follow(self.fp, self.port, self._advertised_on)

    async def _refresh_listeners(self) -> None:
        relay_failure = None
        if self.settings.relay_url:
            try:
                await self._start_relay()
            except PhoneDoorError as exc:
                relay_failure = exc
        wanted = await asyncio.to_thread(self._desired_lan)
        # Keep the dedicated origin alive when the LAN socket changes.
        targets = [host for host in wanted if self._origin is None or host != RELAY_ORIGIN]
        for host, listener in list(self._lan.items()):
            if host not in targets or listener.task.done():
                del self._lan[host]
                self._forget_listener(host)
                await listener.close()
        failure = None
        for host in targets:
            if host not in self._lan:
                try:
                    await self._start_lan(host)
                except OSError as exc:
                    failure = self._bind_error(exc)
                except PhoneDoorError as exc:
                    failure = exc
        origin_ready = self._origin is not None and not self._origin.task.done()
        ready = [host for host in wanted if ((host in self._lan and not self._lan[host].task.done())
                                            or (host == RELAY_ORIGIN and origin_ready))]
        if self.hosts != ready:
            self.hosts = ready
            if ready:
                try:
                    write_private(self.door_path, json.dumps({"hosts": ready}) + "\n")
                except OSError:
                    logger.warning("phone: could not save the listener addresses")
            self.changed()
        if not self.on:
            if self._origin is not None and self._relay is None:
                origin, self._origin = self._origin, None
                await origin.close()
            raise relay_failure or failure or PhoneDoorError("no_lan", "No Wi-Fi address")
        self._set_error(relay_failure or (failure if failure and failure.code != "no_lan" else None))

    def _set_error(self, exc: PhoneDoorError | None) -> None:
        error = {"code": exc.code, "text": exc.text} if exc else None
        if error != self.error:
            self.error = error
            if exc:
                logger.warning("phone: %s", exc.text)
            self.changed()

    def _start_monitor(self) -> None:
        if self._monitor is None:
            self._monitor = asyncio.create_task(self._follow_lan(), name="fire-phone-network")

    async def _follow_lan(self) -> None:
        while True:
            await asyncio.sleep(LAN_REFRESH_S)
            async with self._lock:
                self._forget(self.clock())
                if self._removed_one and not (self._needed() or self._tickets or self.settings.at_boot):
                    self._monitor = None
                    await self._stop()
                    return
                try:
                    await self._refresh()
                except PhoneDoorError as exc:
                    self._set_error(exc)

    async def stop(self) -> dict:
        async with self._lock:
            if self._monitor is not None:
                self._monitor.cancel()
                await asyncio.gather(self._monitor, return_exceptions=True)
                self._monitor = None
            return await self._stop()

    async def _stop(self) -> dict:
        self._removed_one = False
        self._tickets.clear()
        for device_id in list(self._live):
            self._drop(device_id)
        listeners, self._lan = list(self._lan.values()), {}
        if self._origin is not None:
            listeners.append(self._origin)
            self._origin = None
        if self._relay is not None:
            self._relay.close()
        self.hosts = []
        await self._advertise()
        self._set_error(None)
        await asyncio.gather(*(listener.close() for listener in listeners))
        if self._relay is not None:
            await self._relay.wait_closed()
            self._relay = None
        self.changed()
        return self.status()

    async def close_window(self) -> dict:
        """Fire's window closed: off unless a device is paired, or was removed and hasn't heard it (then the door stays
        on for it)."""
        if not self._needed():
            return await self.stop()
        if not self.devices:
            self._tickets.clear()  # on only to refuse
        return self.status()

    async def boot(self) -> None:
        """At engine start: on when asked (FIRE_PHONE=1), when a phone is paired, or for a removed one that hasn't
        heard it."""
        if not self.settings.enabled or not (self.settings.at_boot or self._needed()):
            return
        self._saved_lan = self._saved_hosts()
        self._removed_one = bool(self._untold)
        try:
            await self.start()
        except PhoneDoorError as exc:
            if exc.code != "bad_host":
                self._start_monitor()

    async def aclose(self) -> None:
        await self.stop()
        if self._app_stack is not None:
            stack, self._app_stack = self._app_stack, None
            await stack.aclose()


# ── the guard in front of the door's app ─────────────────────────────────────


def _token_from(headers: dict[str, str]) -> str | None:
    scheme, _, credential = headers.get("authorization", "").partition(" ")
    if scheme.lower() == "bearer" and credential.strip():
        return credential.strip()
    cookie = SimpleCookie()
    try:
        cookie.load(headers.get("cookie", ""))
    except CookieError:
        return None
    morsel = cookie.get(COOKIE)
    return morsel.value if morsel is not None and morsel.value else None


async def _json(send, status: int, payload: dict, extra: list[tuple[bytes, bytes]] = ()) -> None:
    body = json.dumps(payload).encode("utf-8")
    await send({"type": "http.response.start", "status": status,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                            (b"cache-control", b"no-store"), *extra]})
    await send({"type": "http.response.body", "body": body})


async def _read_body(receive) -> bytes | None:
    chunks, size = [], 0
    while True:
        message = await receive()
        if message["type"] != "http.request":
            return None
        chunk = message.get("body", b"")
        size += len(chunk)
        if size > MAX_BODY:
            return None
        chunks.append(chunk)
        if not message.get("more_body"):
            return b"".join(chunks)


class PhoneGuard:
    """Pure ASGI, in front of the phone door's app: the pairing handshake, then a device token for everything."""

    def __init__(self, door: PhoneDoor, *, relay_origin: bool = False) -> None:
        self.door = door
        self.relay_origin = relay_origin

    def _allowed(self) -> tuple[set[str], set[str]]:
        hosts = {_hostport(h, self.door.port) for h in self.door.hosts}
        if self.relay_origin:
            hosts.add(_hostport(RELAY_ORIGIN, self.door.port))
        return hosts, {f"https://{h}" for h in hosts}

    def _label(self, authority: str) -> bool:
        """A paired phone's origin label: the numeric local address it paired at, with the door's port. A label only
        names the page's origin; the token still decides, and a label never redeems a pairing ticket."""
        literal, _, port = authority.rpartition(":")
        if port != str(self.door.port):
            return False
        try:
            return authority == _hostport(check_host(literal.removeprefix("[").removesuffix("]")), self.door.port)
        except PhoneDoorError:
            return False

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return
        raw = scope.get("headers") or []
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in raw}

        def once(*names: bytes) -> bool:
            return all(sum(k.lower() == name for k, _ in raw) <= 1 for name in names)

        hosts, origins = self._allowed()
        authority = headers.get("host", "")
        current = authority in hosts
        path = scope.get("path", "")
        if not once(b"host", b"origin") or not (current or self._label(authority)):
            return await self._refuse(scope, receive, send, "host", 421)
        if not current or self.relay_origin:
            origins = {f"https://{authority}"}
        if "origin" in headers and headers["origin"] not in origins:
            return await self._refuse(scope, receive, send, "origin", 421)
        if scope["type"] == "http" and path == PAIR_PATH:
            if not current:
                return await self._refuse(scope, receive, send, "host", 421)
            if scope.get("method") != "POST":
                return await _json(send, 405, {"ok": False, "code": "method"})
            body = await _read_body(receive)
            try:
                parsed = json.loads(body) if body else None
            except ValueError:
                parsed = None
            status, payload = self.door.pair(parsed)
            return await _json(send, status, payload)
        if not once(b"cookie", b"authorization"):
            return await self._refuse(scope, receive, send, "token")
        if scope["type"] == "http" and path == FORGET_PATH:
            token = _token_from({"authorization": headers.get("authorization", "")})  # the app, never its page
            if scope.get("method") != "POST":
                return await _json(send, 405, {"ok": False, "code": "method"})
            if token is None:
                return await self._refuse(scope, receive, send, "token")
            if not self.door.forgotten(token):
                return await self._refuse(scope, receive, send, "revoked", code="revoked")
            return await _json(send, 200, {"ok": True})
        token = _token_from(headers)
        device = self.door.device_for(token)
        if device is None:
            if token is None:
                return await self._refuse(scope, receive, send, "token")
            return await self._refuse(scope, receive, send, "revoked", code="revoked")
        self.door.saw_agent(device, headers.get("user-agent", ""))
        if scope["type"] == "http" and path == SESSION_PATH:
            token = _token_from({"authorization": headers.get("authorization", "")})
            if token is None:  # the cookie is set from the bearer header only
                return await self._refuse(scope, receive, send, "token")
            address = headers.get(NOTIFY_HEADER, "")
            self.door.set_notify(device["id"], address if ADDRESS.fullmatch(address) and notify_server() else None)
            cookie = f"{COOKIE}={token}; Path=/; Secure; HttpOnly; SameSite=Strict".encode("latin-1")
            return await _json(send, 200, self._session(device), [(b"set-cookie", cookie)])
        if path == "/api/phone" or path.startswith("/api/phone/") or self.door.app is None:
            return await self._refuse(scope, receive, send, "path", status=404)
        if scope["type"] == "websocket":  # the stream socket runs each of its streams through this guard again
            scope = {**scope, GUARD: self}
        asking = paired_device.set(PairedDevice(device["id"], is_iphone(device["name"], headers.get("user-agent", ""))))
        try:
            await self._run(device["id"], scope, receive, send)
        finally:
            paired_device.reset(asking)

    def _session(self, device: dict) -> dict:
        """The Mac's routes, for the phone to keep: its LAN addresses now and its relay."""
        door = self.door
        payload = {"ok": True, "device_id": device["id"], "name": door.name, "fp": door.fp or door.cert.fingerprint(),
                   "port": door.port,
                   "lan": [host for host in door.hosts if not ipaddress.ip_address(host).is_loopback]}
        if relay := door.settings.relay_url:
            payload["relay"] = relay
        return payload

    async def _run(self, device_id: str, scope, receive, send) -> None:
        """The door's app, until it ends or the device is removed (then the connection is dropped)."""
        revoked = self.door.watch(device_id)
        app_task = asyncio.ensure_future(self.door.app(scope, receive, send))
        cut = asyncio.ensure_future(revoked.wait())
        try:
            await asyncio.wait({app_task, cut}, return_when=asyncio.FIRST_COMPLETED)
            if app_task.done():
                app_task.result()
                return
            app_task.cancel()
            with contextlib.suppress(BaseException):
                await app_task
            if scope["type"] == "websocket":
                with contextlib.suppress(Exception):
                    await send({"type": "websocket.close", "code": 1008, "reason": "removed"})
            # http: the response stays incomplete; the server closes the connection.
        finally:
            cut.cancel()
            if not app_task.done():
                app_task.cancel()
            self.door.unwatch(device_id, revoked)

    async def _refuse(self, scope, receive, send, why: str, status: int = 401, code: str | None = None) -> None:
        logger.warning("phone: refused %s %s (%s)", scope["type"], scope.get("path"), why)
        code = code or {421: "misdirected", 404: "not_found"}.get(status, "unauthorized")
        if scope["type"] == "websocket":
            await receive()  # websocket.connect
            if "websocket.http.response" in (scope.get("extensions") or {}):
                body = json.dumps({"ok": False, "code": code}).encode("utf-8")
                await send({"type": "websocket.http.response.start", "status": status,
                            "headers": [(b"content-type", b"application/json"),
                                        (b"content-length", str(len(body)).encode()), (b"cache-control", b"no-store"),
                                        (b"connection", b"close")]})
                await send({"type": "websocket.http.response.body", "body": body})
            else:
                await send({"type": "websocket.close", "code": 1008})
            return
        await _json(send, status, {"ok": False, "code": code})


# ── the loopback door's routes ───────────────────────────────────────────────


class PhoneRoutes:
    """``/api/phone...`` on the loopback Fire door(s): Fire's window drives the phone door from here.

    The user's own page only (the session cookie): a call with an Authorization header (the agent token: window tools,
    another app's agents) is refused, every route. Pairing is the user's consent, and a paired device has the user's full
    power, so an agent can neither pair itself nor list or remove phones (fire_engine/world_routes.py ``_from_agent``)."""

    name = "phone"

    def __init__(self, door: PhoneDoor) -> None:
        self.door = door

    def mount(self, app) -> None:
        door = self.door

        def agent(request: Request) -> JSONResponse | None:
            if "authorization" not in request.headers:
                return None
            logger.warning("phone: refused %s %s from an agent token", request.method, request.url.path)
            return JSONResponse({"ok": False, "code": "agent_refused"}, status_code=403)

        def failed(exc: PhoneDoorError, status: int = 409) -> JSONResponse:
            return JSONResponse({"ok": False, "code": exc.code, "text": exc.text, **door.status()}, status_code=status)

        @app.get("/api/phone")
        async def phone_state(request: Request):
            return agent(request) or door.status()

        @app.post("/api/phone/pair")
        async def phone_pair(request: Request):
            """Fire's "Pair a phone": the press is the consent. The door goes on, and a fresh ticket's QR comes back."""
            if refused := agent(request):
                return refused
            try:
                await door.start()
                ticket = door.ticket()
            except PhoneDoorError as exc:
                return failed(exc)
            return {"ok": True, **door.status(), **ticket}

        @app.post("/api/phone/close")
        async def phone_close(request: Request):
            """Fire's pairing window closed: the door goes off unless a phone is paired."""
            return agent(request) or {"ok": True, **(await door.close_window())}

        @app.get("/api/phone/devices")
        async def phone_devices(request: Request):
            return agent(request) or {"devices": door.listed()}

        @app.post("/api/phone/devices/{device_id}/revoke")
        async def phone_revoke(device_id: str, request: Request):
            if refused := agent(request):
                return refused
            if not door.revoke(device_id):
                return JSONResponse({"ok": False, "code": "unknown_device"}, status_code=404)
            return {"ok": True, "devices": door.listed()}


__all__ = ["COOKIE", "DEFAULT_PORT", "PhoneDoor", "PhoneDoorError", "PhoneGuard", "PhoneRoutes", "PhoneSettings",
           "TICKET_S", "check_host", "lan_address"]
