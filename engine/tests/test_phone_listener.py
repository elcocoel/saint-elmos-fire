"""Exercise the phone listeners using scratch state and real loopback sockets."""

import asyncio
import hashlib
import io
import json
import logging
import socket
import ssl
import sys
from types import SimpleNamespace
import time
from pathlib import Path

import pytest
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

from fire_engine import phone_bonjour, phone_door
from fire_engine.phone_cert import cert_spki, fingerprint
from fire_engine.phone_door import PhoneDoor, PhoneDoorError, PhoneSettings

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import phone_pair_check as client
from phone_relay_check import request as relay_request
from test_phone_door import Running, stacks


def _listening(port, host="127.0.0.1"):
    try:
        with socket.create_connection((host, port), timeout=0.2):
            return True
    except OSError:
        return False


async def _until(check):
    async with asyncio.timeout(6):
        while not check():
            await asyncio.sleep(0.025)


def _ports():
    with socket.socket() as phone, socket.socket() as relay:
        phone.bind(("127.0.0.1", 0))
        relay.bind(("127.0.0.1", 0))
        return phone.getsockname()[1], relay.getsockname()[1]


class RelayTLS:
    """Keep the same authenticated TLS stream through the carrier between requests."""

    def __init__(self, carrier, pin):
        self.carrier = carrier
        self.incoming, self.outgoing = ssl.MemoryBIO(), ssl.MemoryBIO()
        self.tls = client._context().wrap_bio(self.incoming, self.outgoing)
        self.pin = pin

    async def _advance(self, operation):
        async with asyncio.timeout(5):
            while True:
                try:
                    result = operation()
                except ssl.SSLWantReadError:
                    if self.outgoing.pending:
                        await self.carrier.send(self.outgoing.read())
                    self.incoming.write(await self.carrier.recv())
                else:
                    if self.outgoing.pending:
                        await self.carrier.send(self.outgoing.read())
                    return result

    async def handshake(self):
        await self._advance(self.tls.do_handshake)
        assert self.tls.version() == "TLSv1.3"
        assert fingerprint(cert_spki(self.tls.getpeercert(binary_form=True))) == self.pin

    async def request(self, authority, *, token=None, origin=None, ticket=None):
        method, path = ("POST", "/phone/pair") if ticket else ("GET", "/phone/session")
        body = json.dumps({"ticket": ticket, "device": {"id": "another-phone"}}).encode() if ticket else b""
        headers = [f"{method} {path} HTTP/1.1", f"Host: {authority}", f"Content-Length: {len(body)}"]
        if token:
            headers.append(f"Authorization: Bearer {token}")
        if origin:
            headers.append(f"Origin: {origin}")
        await self._advance(lambda: self.tls.write("\r\n".join([*headers, "", ""]).encode() + body))
        head, content = b"", b""
        while b"\r\n\r\n" not in head:
            head += await self._advance(self.tls.read)
        head, content = head.split(b"\r\n\r\n", 1)
        length = next(int(line.split(b":", 1)[1]) for line in head.split(b"\r\n")
                      if line.lower().startswith(b"content-length:"))
        while len(content) < length:
            content += await self._advance(self.tls.read)
        return int(head.split()[1]), json.loads(content)


def test_paired_relay_boots_offline_and_survives_lan_changes(tmp_path, monkeypatch):
    async def exercise():
        lan = [None]
        monkeypatch.setattr(phone_door, "lan_address", lambda: lan[0])
        settings = PhoneSettings(port=phone_port, relay_port=relay_port, relay_url="wss://scratch.invalid/v1")
        first = PhoneDoor(tmp_path, settings=settings, name="Scratch Fire")
        try:
            await first.start(["::1"])
            code = client.parse(first.ticket()["url"])
            status, paired = await asyncio.to_thread(client.pair, code, device_id="scratch-phone")
            assert status == 200
        finally:
            await first.aclose()

        # Old installs may have recorded an address that this Mac no longer owns.
        first.door_path.write_text(json.dumps({"hosts": ["192.0.2.123"]}))
        changes = []
        second = PhoneDoor(tmp_path, settings=settings, name="Scratch Fire",
                           changed=lambda: changes.append((tuple(second.hosts), bool(second.devices))))
        fields = {**code, "relay": f"ws://127.0.0.1:{relay_port}/v1"}
        token = paired["token"]

        async def session(**overrides):
            return await asyncio.to_thread(relay_request, {**fields, **overrides}, io.BytesIO(), None,
                                           "GET", "/phone/session", token=token)

        try:
            await second.boot()
            assert second.on, second.error
            assert _listening(phone_port) and _listening(relay_port)
            assert not _listening(phone_port, "::1")
            assert second.fp == code["fp"]
            expected = (200, {"ok": True, "device_id": "scratch-phone", "name": "Scratch Fire", "fp": code["fp"],
                              "port": phone_port, "lan": [], "relay": settings.relay_url})
            assert await session() == expected
            with pytest.raises(client.PinMismatch):
                await session(fp="wrong-pin")
            stale = f"[::1]:{phone_port}"
            origin = f"https://{stale}"
            misdirected = (421, {"ok": False, "code": "misdirected"})
            async with connect(fields["relay"], proxy=None) as carrier:
                tls = RelayTLS(carrier, code["fp"])
                await tls.handshake()
                assert await tls.request(stale, token=token, origin=origin) == expected
                assert await tls.request(stale, origin=origin) == (401, {"ok": False, "code": "unauthorized"})
                assert await tls.request(stale, token="gone", origin=origin) == (401, {"ok": False, "code": "revoked"})
                assert await tls.request(stale, token=token, origin=f"https://127.0.0.1:{phone_port}") == misdirected
                assert await tls.request(f"8.8.8.8:{phone_port}", token=token) == misdirected
                assert await tls.request(f"[::1]:{relay_port}", token=token) == misdirected
                ticket = client.parse(second.ticket()["url"])
                assert ticket["h"] == "127.0.0.1"
                assert await tls.request(stale, ticket=ticket["t"]) == misdirected
                assert (await tls.request(f"127.0.0.1:{phone_port}", ticket=ticket["t"]))[0] == 200

                # Simulate discovery only. The listener and TLS connections are real.
                lan[0] = "::1"
                await _until(lambda: "::1" in second.status()["hosts"])
                headers = {"Authorization": f"Bearer {token}"}
                request = lambda host: asyncio.to_thread(client.request, code, "GET", "/phone/session",
                                                         headers={**headers, "Host": host})
                assert (await request(stale))[0] == 200
                # The listener takes the phone's label too: any numeric local address at the door's port, with a token.
                assert (await request(f"192.0.2.123:{phone_port}"))[0] == 200
                assert (await request(f"192.0.2.123:{relay_port}"))[0] == 421
                assert await tls.request(stale, token=token, origin=origin) == expected
                assert (await session(h="192.0.2.123"))[0] == 200

                lan[0] = None
                await _until(lambda: not _listening(phone_port, "::1"))
                assert await tls.request(stale, token=token, origin=origin) == expected
                assert (("::1",), True) in changes and changes[-1] == ((), True)

                await second.aclose()
                with pytest.raises(ConnectionClosed):
                    await carrier.recv()
        finally:
            await second.aclose()
        assert not _listening(phone_port) and not _listening(relay_port)

    phone_port, relay_port = _ports()
    asyncio.run(exercise())


def test_lan_only_retries_after_offline_boot_and_removes_the_listener(tmp_path, monkeypatch):
    async def exercise():
        lan = [None]
        monkeypatch.setattr(phone_door, "lan_address", lambda: lan[0])
        monkeypatch.setattr(phone_door, "LAN_REFRESH_S", 0.05)
        door = PhoneDoor(tmp_path, settings=PhoneSettings(at_boot=True, port=phone_port, relay_port=relay_port),
                         name="Scratch Fire")
        try:
            await door.boot()
            assert door.error["code"] == "no_lan"
            assert not _listening(phone_port) and not _listening(relay_port)
            lan[0] = "::1"
            await _until(lambda: door.on)
            assert _listening(phone_port, "::1") and not _listening(phone_port) and not _listening(relay_port)
            assert "relay" not in client.parse(door.ticket()["url"])
            lan[0] = None
            await _until(lambda: not _listening(phone_port, "::1"))
        finally:
            await door.aclose()
        lan[0] = "::1"
        await asyncio.sleep(0.15)
        assert not _listening(phone_port, "::1")

    phone_port, relay_port = _ports()
    asyncio.run(exercise())


def test_explicit_disable_and_reserved_ports_keep_the_carrier_closed(tmp_path, monkeypatch):
    monkeypatch.setattr(phone_door, "lan_address", lambda: None)

    async def exercise():
        settings = PhoneSettings(enabled=False, at_boot=True, hosts=["127.0.0.1"], port=phone_port,
                                 relay_port=relay_port, relay_url="wss://scratch.invalid/v1")
        door = PhoneDoor(tmp_path, settings=settings, name="Scratch Fire")
        try:
            await door.boot()
            with pytest.raises(PhoneDoorError) as disabled:
                await door.start()
            assert disabled.value.code == "disabled"
            assert not _listening(phone_port) and not _listening(relay_port)
            settings.enabled = True
            with socket.socket() as blocker:
                blocker.bind(("127.0.0.1", phone_port))
                blocker.listen()
                with pytest.raises(PhoneDoorError) as refused:
                    await door.start()
                assert refused.value.code == "port_taken"
                assert not door.on and not _listening(relay_port)
            settings.hosts = []
            with socket.socket() as blocker:
                blocker.bind(("127.0.0.1", relay_port))
                blocker.listen()
                with pytest.raises(PhoneDoorError) as refused:
                    await door.start()
                assert refused.value.code == "relay_listen"
                assert not door.on and not _listening(phone_port)
            with pytest.raises(PhoneDoorError) as wildcard:
                await door.start(["::ffff:0.0.0.0"])
            assert wildcard.value.code == "bad_host"
            assert not _listening(phone_port) and not _listening(relay_port)
        finally:
            await door.aclose()

    phone_port, relay_port = _ports()
    asyncio.run(exercise())


def test_a_busy_carrier_port_preserves_lan_and_recovers_in_the_same_engine(tmp_path, stacks, monkeypatch):
    monkeypatch.setattr(phone_door, "LAN_REFRESH_S", 0.1)
    run = Running(tmp_path)
    run.phone.settings.hosts = ["::1"]
    run.phone.settings.at_boot = True
    run.phone.settings.relay_url = "wss://scratch.invalid/v1"
    with socket.socket() as blocker:
        blocker.bind(("127.0.0.1", 0))
        blocker.listen()
        carrier_port = blocker.getsockname()[1]
        run.phone.settings.relay_port = carrier_port
        with run:
            state = run.loopback("GET", "/api/phone")[1]
            assert state["on"] and state["hosts"] == ["::1"], state
            assert state["error"]["code"] == "relay_listen"
            code = run.code()
            status, paired = client.pair(code, device_id="scratch-phone")
            assert status == 200
            token = paired["token"]
            assert client.request(code, "GET", "/phone/session", headers={"Authorization": f"Bearer {token}"})[0] == 200

            blocker.close()
            deadline = time.monotonic() + 5
            while run.loopback("GET", "/api/phone")[1]["error"] and time.monotonic() < deadline:
                time.sleep(0.025)
            fields = {**code, "relay": f"ws://127.0.0.1:{carrier_port}/v1"}
            assert relay_request(fields, io.BytesIO(), None, "GET", "/phone/session", token=token)[0] == 200
    assert not _listening(run.phone_port) and not _listening(run.phone_port, "::1") and not _listening(carrier_port)



def test_offline_interface_scan_backs_off_and_default_route_recovers_immediately(tmp_path, monkeypatch):
    now = [0.0]
    default = [None]
    available = ["192.0.2.123"]
    scans = []

    def interfaces(lan_only=False):
        scans.append(now[0])
        return available[:]

    monkeypatch.setattr(phone_door.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(phone_door, "lan_address", lambda: default[0])
    monkeypatch.setattr(phone_door, "_interface_addresses", interfaces)
    door = PhoneDoor(tmp_path, name="Scratch Fire")
    door._saved_lan = ["192.0.2.123"]
    assert door._desired_lan() == ["192.0.2.123"]

    available.clear()
    for elapsed in (2, 4, 14.9):
        now[0] = elapsed
        assert door._desired_lan() == ["192.0.2.123"]
    assert scans == [0]

    now[0] = 15
    assert door._desired_lan() == []
    assert scans == [0, 15]

    now[0] = 16
    default[0] = "192.0.2.124"
    assert door._desired_lan() == ["192.0.2.124"]
    assert scans == [0, 15]


# ── the door listens on this machine's own Wi-Fi and Ethernet, never a VPN ─────
# Recorded `ifconfig -a` listings, shaped like macOS's own (hardware addresses and most options left out).

_MAC_BASE = """lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384
\toptions=1203<RXCSUM,TXCSUM,TXSTATUS,SW_TIMESTAMP>
\tinet 127.0.0.1 netmask 0xff000000
\tinet6 ::1 prefixlen 128
\tinet6 fe80::1%lo0 prefixlen 64 scopeid 0x1
gif0: flags=8010<POINTOPOINT,MULTICAST> mtu 1280
stf0: flags=0<> mtu 1280
anpi0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\tinet6 fe80::4c1:2ff:fe03:405%anpi0 prefixlen 64 scopeid 0x4
\tstatus: active
"""
_MAC_WIFI = """en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\toptions=6460<TSO4,TSO6,CHANNEL_IO,PARTIAL_CSUM,ZEROINVERT_CSUM>
\tinet6 fe80::1c2b:3a4d:5e6f:7081%en0 prefixlen 64 secured scopeid 0xf
\tinet6 2001:db8:1::1c2b prefixlen 64 autoconf secured
\tinet 192.168.1.99 netmask 0xffffff00 broadcast 192.168.1.255
\tnd6 options=201<PERFORMNUD,DAD>
\tmedia: autoselect
\tstatus: active
"""
_MAC_TAIL = """awdl0: flags=8843<UP,BROADCAST,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\tinet6 fe80::a0b1:c2ff:fed3:e4f5%awdl0 prefixlen 64 scopeid 0x10
\tstatus: active
llw0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\tinet6 fe80::a0b1:c2ff:fed3:e4f6%llw0 prefixlen 64 scopeid 0x11
utun0: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1380
\tinet6 fe80::1111:2222:3333:4444%utun0 prefixlen 64 scopeid 0x12
bridge100: flags=8a63<UP,BROADCAST,SMART,RUNNING,ALLMULTI,SIMPLEX,MULTICAST> mtu 1500
\tinet 192.168.64.1 netmask 0xffffff00 broadcast 192.168.64.255
\tmember: vmenet0 flags=20003<LEARNING,DISCOVER,VIRTIO>
\tstatus: active
vmenet0: flags=8963<UP,BROADCAST,SMART,RUNNING,PROMISC,SIMPLEX,MULTICAST> mtu 1500
\tstatus: active
"""
_MAC_FULL_TUNNEL = """utun4: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1420
\tinet 10.64.0.2 --> 10.64.0.2 netmask 0xffffffff
\tinet6 fd7a:115c:a1e0::2 prefixlen 128
"""
_MAC_ETHERNET = """en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\tinet6 fe80::aaaa:bbbb:cccc:dddd%en0 prefixlen 64 secured scopeid 0x6
\tinet 192.168.1.20 netmask 0xffffff00 broadcast 192.168.1.255
\tmedia: autoselect (1000baseT <full-duplex>)
\tstatus: active
en1: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\tinet6 fe80::1c2b:3a4d:5e6f:7081%en1 prefixlen 64 secured scopeid 0xf
\tinet 192.168.1.99 netmask 0xffffff00 broadcast 192.168.1.255
\tstatus: active
"""
_MAC_WIFI_OFF = """en0: flags=8822<BROADCAST,SMART,SIMPLEX,MULTICAST> mtu 1500
\tstatus: inactive
"""

WIFI_ONLY = _MAC_BASE + _MAC_WIFI + _MAC_TAIL
WIFI_AND_VPN = _MAC_BASE + _MAC_WIFI + _MAC_TAIL + _MAC_FULL_TUNNEL
ETHERNET_AND_WIFI = _MAC_BASE + _MAC_ETHERNET + _MAC_TAIL
OFFLINE = _MAC_BASE + _MAC_WIFI_OFF + _MAC_TAIL
VPN_WITHOUT_LAN = _MAC_BASE + _MAC_WIFI_OFF + _MAC_TAIL + _MAC_FULL_TUNNEL

LINUX = """lo: flags=73<UP,LOOPBACK,RUNNING>  mtu 65536
        inet 127.0.0.1  netmask 255.0.0.0
eth0: flags=4163<UP,BROADCAST,RUNNING,MULTICAST>  mtu 1500
        inet 192.168.1.30  netmask 255.255.255.0  broadcast 192.168.1.255
wg0: flags=209<UP,POINTOPOINT,RUNNING,NOARP>  mtu 1420
        inet 10.8.0.2  netmask 255.255.255.0  destination 10.8.0.2
tailscale0: flags=4305<UP,POINTOPOINT,RUNNING,NOARP,MULTICAST>  mtu 1280
        inet 100.101.102.103  netmask 255.255.255.255  destination 100.101.102.103
docker0: flags=4099<UP,BROADCAST,MULTICAST>  mtu 1500
        inet 172.17.0.1  netmask 255.255.0.0  broadcast 172.17.255.255
"""


def _choose(default, listing, system="Darwin"):
    return phone_door.choose_lan(default, phone_door._parse_ifconfig(listing), system)


def test_the_listing_names_each_address_by_its_up_interface():
    found = phone_door._parse_ifconfig(WIFI_AND_VPN)
    assert ("en0", "192.168.1.99") in found and ("utun4", "10.64.0.2") in found
    assert ("bridge100", "192.168.64.1") in found and ("lo0", "127.0.0.1") in found
    assert not any(name in ("gif0", "stf0", "vmenet0") for name, _ in found)  # down, or no address
    assert not any(name == "en0" for name, _ in phone_door._parse_ifconfig(OFFLINE))  # Wi-Fi off: en0 is down


def test_wifi_only_listens_on_the_wifi_address():
    assert _choose("192.168.1.99", WIFI_ONLY) == "192.168.1.99"


def test_a_full_tunnel_vpn_holding_the_default_route_leaves_the_door_on_wifi():
    assert _choose("10.64.0.2", WIFI_AND_VPN) == "192.168.1.99"
    assert _choose("100.101.102.103", WIFI_AND_VPN) == "192.168.1.99"  # a VPN with a shared (CGNAT) address
    assert _choose("fd7a:115c:a1e0::2", WIFI_AND_VPN) == "192.168.1.99"
    assert _choose("10.64.0.2", VPN_WITHOUT_LAN) is None  # the VPN is all there is: no door, never the tunnel


def test_ethernet_and_wifi_follow_the_default_route_and_fall_back_in_order():
    assert _choose("192.168.1.20", ETHERNET_AND_WIFI) == "192.168.1.20"
    assert _choose("192.168.1.99", ETHERNET_AND_WIFI) == "192.168.1.99"
    assert _choose("10.64.0.2", ETHERNET_AND_WIFI + _MAC_FULL_TUNNEL) == "192.168.1.20"


def test_offline_has_no_lan_address():
    assert _choose(None, OFFLINE) is None
    assert _choose(None, WIFI_ONLY) is None  # no default route: as before, the saved address decides
    assert _choose("192.168.1.99", OFFLINE) is None  # the route's address is on no up Wi-Fi or Ethernet


def test_virtual_networks_are_never_chosen():
    vm_first = _MAC_BASE + _MAC_TAIL + _MAC_FULL_TUNNEL + _MAC_WIFI  # a VM bridge listed before Wi-Fi
    assert _choose("10.64.0.2", vm_first) == "192.168.1.99"
    assert _choose("192.168.64.1", vm_first) == "192.168.1.99"
    for name in ("utun4", "ipsec0", "ppp0", "gif0", "stf0", "awdl0", "llw0", "anpi0", "bridge100", "vmenet0", "lo0"):
        assert not phone_door.lan_interface(name, "Darwin"), name
    for name in ("en0", "en1", "en7"):
        assert phone_door.lan_interface(name, "Darwin"), name


def test_linux_skips_its_tunnels():
    assert _choose("10.8.0.2", LINUX, "Linux") == "192.168.1.30"
    assert _choose("100.101.102.103", LINUX, "Linux") == "192.168.1.30"
    assert _choose("192.168.1.30", LINUX, "Linux") == "192.168.1.30"
    for name in ("tun0", "tap0", "wg0", "tailscale0", "zt5u4y6", "ppp0", "lo"):
        assert not phone_door.lan_interface(name, "Linux"), name
    assert phone_door.lan_interface("eth0", "Linux") and phone_door.lan_interface("wlp3s0", "Linux")


def test_without_enumeration_the_default_route_decides_as_before():
    assert phone_door.choose_lan("192.168.1.99", None, "Darwin") == "192.168.1.99"
    assert phone_door.choose_lan("100.101.102.103", None, "Darwin") is None


def test_windows_keeps_the_default_route(monkeypatch):
    monkeypatch.setattr(phone_door, "_chosen", None)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(phone_door, "_default_address", lambda: "10.64.0.2")
    monkeypatch.setattr(phone_door, "_interfaces", lambda: pytest.fail("Windows reads no interface list"))
    assert phone_door.lan_address() == "10.64.0.2"


def test_the_choice_reads_interfaces_only_when_the_route_changes(monkeypatch):
    now, default, listing, scans = [0.0], ["192.168.1.99"], [WIFI_ONLY], []

    def interfaces():
        scans.append(now[0])
        return phone_door._parse_ifconfig(listing[0])

    monkeypatch.setattr(phone_door, "_chosen", None)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(phone_door.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(phone_door, "_default_address", lambda: default[0])
    monkeypatch.setattr(phone_door, "_interfaces", interfaces)

    assert phone_door.lan_address() == "192.168.1.99" and scans == [0]
    for tick in range(1, 40):  # on Wi-Fi: the cheap route check only, never another interface read
        now[0] = tick * phone_door.LAN_REFRESH_S
        assert phone_door.lan_address() == "192.168.1.99"
    assert scans == [0]

    now[0], default[0], listing[0] = 100, "10.64.0.2", WIFI_AND_VPN  # a full-tunnel VPN comes up
    assert phone_door.lan_address() == "192.168.1.99" and scans == [0, 100]
    for at in (102, 104, 114.9):
        now[0] = at
        assert phone_door.lan_address() == "192.168.1.99"
    assert scans == [0, 100]
    now[0] = 115  # under a VPN the Wi-Fi address can move: read again, every 15 s
    assert phone_door.lan_address() == "192.168.1.99" and scans == [0, 100, 115]

    now[0], default[0], listing[0] = 116, None, OFFLINE  # offline: no read at all
    assert phone_door.lan_address() is None and scans == [0, 100, 115]
    now[0], default[0], listing[0] = 118, "192.168.1.99", WIFI_ONLY  # back: read once
    assert phone_door.lan_address() == "192.168.1.99" and scans == [0, 100, 115, 118]


def test_the_door_follows_wifi_under_a_vpn_but_a_set_address_wins(tmp_path, monkeypatch):
    monkeypatch.setattr(phone_door, "_chosen", None)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(phone_door, "_default_address", lambda: "10.64.0.2")
    monkeypatch.setattr(phone_door, "_interfaces", lambda: phone_door._parse_ifconfig(WIFI_AND_VPN))
    door = PhoneDoor(tmp_path, name="Scratch Fire")
    assert door._desired_lan() == ["192.168.1.99"]
    door._requested_hosts = ["10.64.0.2"]  # FIRE_PHONE_HOST names the tunnel's address: the user's choice
    assert door._desired_lan() == ["10.64.0.2"]

    # Offline at boot with an address saved while a VPN held the route: never back onto the tunnel.
    monkeypatch.setattr(phone_door, "_default_address", lambda: None)
    door = PhoneDoor(tmp_path, name="Scratch Fire")
    door._saved_lan = ["10.64.0.2"]
    assert door._desired_lan() == []
    door = PhoneDoor(tmp_path, name="Scratch Fire")
    door._saved_lan = ["192.168.1.99"]
    assert door._desired_lan() == ["192.168.1.99"]


# ── Bonjour: the door is advertised on its Wi-Fi or Ethernet interface, and nothing else ─────────────────────────


class FakeDNSSD:
    """The system's DNS-SD as the door sees it: registrations by handle, and a log of what came and went."""

    def __init__(self):
        self.live, self.log, self.fail, self._next = {}, [], False, 0

    def register(self, name, service, port, txt, interface):
        if self.fail:
            raise phone_bonjour.DNSSDError("DNSServiceRegister failed (-65563)")
        self._next += 1
        self.live[self._next] = (name, service, port, txt, interface)
        self.log.append(("add", interface))
        return self._next

    def deallocate(self, handle):
        self.log.append(("remove", self.live.pop(handle)[4]))


def _txt(record):
    out = []
    while record:
        out.append(record[1:1 + record[0]].decode())
        record = record[1 + record[0]:]
    return out


def test_the_advertisement_carries_a_key_hash_and_prefix_only():
    fp = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde"
    assert phone_bonjour.instance_name(fp) == "fire-905edb3f"  # sha256 of the QR's fp text, first 8 hex
    assert phone_bonjour.instance_name(fp) == "fire-" + hashlib.sha256(fp.encode()).hexdigest()[:8]
    assert _txt(phone_bonjour.txt_record(fp)) == ["v=1", "fp=AbCdEfGhIjKlMnOp"]
    assert phone_bonjour.SERVICE == "_firephone._tcp"


def test_only_wifi_and_ethernet_listener_interfaces_are_advertised():
    index = {"en0": 15, "en1": 16, "utun4": 21, "bridge100": 22, "lo0": 1}.__getitem__
    wifi_and_vpn = phone_door._parse_ifconfig(WIFI_AND_VPN)
    mapped = lambda hosts, listing=wifi_and_vpn: phone_door.advertised_interfaces(hosts, listing, index, "Darwin")
    assert mapped(["192.168.1.99"]) == [("192.168.1.99", 15)]
    # A set address on the VPN listens there (the user's choice), but is never advertised; nor is a VM bridge.
    assert mapped(["192.168.1.99", "10.64.0.2"]) == [("192.168.1.99", 15)]
    assert mapped(["10.64.0.2"]) == [] and mapped(["192.168.64.1"]) == []
    assert mapped(["192.168.1.20", "192.168.1.99"], phone_door._parse_ifconfig(ETHERNET_AND_WIFI)) == [
        ("192.168.1.20", 15), ("192.168.1.99", 16)]
    assert phone_door.advertised_interfaces(["192.168.1.99"], [], index) == []  # no interface list: nothing

    def unread():
        raise AssertionError("loopback needs no interface list")

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(phone_door, "_interfaces", unread)
        assert phone_door.advertised_interfaces(["127.0.0.1", "::1"]) == []
        assert phone_door.advertised_interfaces([]) == []


def test_the_advertisement_follows_the_door(tmp_path, monkeypatch):
    """Registered when a LAN listener comes up, again when its address moves, withdrawn when it goes and on stop."""

    async def exercise():
        lan = [None]
        monkeypatch.setattr(phone_door, "lan_address", lambda: lan[0])
        monkeypatch.setattr(phone_door, "LAN_REFRESH_S", 0.05)
        # The loopback listeners stand in for Wi-Fi addresses on interfaces 4 and 5.
        monkeypatch.setattr(phone_door, "advertised_interfaces",
                            lambda hosts: [(h, {"127.0.0.1": 4, "::1": 5}[h]) for h in hosts])
        dnssd = FakeDNSSD()
        door = PhoneDoor(tmp_path, settings=PhoneSettings(port=phone_port, relay_port=relay_port),
                         name="Scratch Fire")
        door.advertiser = phone_bonjour.Advertiser(dnssd)
        try:
            with pytest.raises(PhoneDoorError):
                await door.start()  # no Wi-Fi: the door can't go on, and nothing is advertised
            assert dnssd.log == [] and not door.on
            lan[0] = "127.0.0.1"
            await door.start()
            [(name, service, port, txt, interface)] = dnssd.live.values()
            assert (name, service, port, interface) == (
                "fire-" + hashlib.sha256(door.fp.encode()).hexdigest()[:8], "_firephone._tcp", phone_port, 4)
            assert _txt(txt) == ["v=1", f"fp={door.fp[:16]}"]
            assert b"Scratch" not in txt and b"127.0.0.1" not in txt and str(phone_port).encode() not in txt

            lan[0] = "::1"  # the address moved: withdrawn and registered on the new interface
            await _until(lambda: [entry[4] for entry in dnssd.live.values()] == [5])
            assert dnssd.log == [("add", 4), ("remove", 4), ("add", 5)]
            lan[0] = None  # no LAN listener remains
            await _until(lambda: not dnssd.live)
            assert not door.on and dnssd.log[-1] == ("remove", 5)
            lan[0] = "127.0.0.1"
            await _until(lambda: dnssd.live)
            await door.stop()
            assert not dnssd.live and dnssd.log[-1] == ("remove", 4)
            await asyncio.sleep(0.2)
            assert not dnssd.live  # off stays off
            await door.start()
            assert dnssd.live
        finally:
            await door.aclose()
        assert not dnssd.live and not _listening(phone_port)
        assert dnssd.log == [("add", 4), ("remove", 4), ("add", 5), ("remove", 5), ("add", 4), ("remove", 4),
                             ("add", 4), ("remove", 4)]

    phone_port, relay_port = _ports()
    asyncio.run(exercise())


def test_a_failed_advertisement_never_stops_the_door(tmp_path, monkeypatch, caplog):
    async def exercise():
        lan = ["127.0.0.1"]
        monkeypatch.setattr(phone_door, "lan_address", lambda: lan[0])
        monkeypatch.setattr(phone_door, "LAN_REFRESH_S", 0.02)
        monkeypatch.setattr(phone_door, "advertised_interfaces", lambda hosts: [(h, 4) for h in hosts])
        dnssd = FakeDNSSD()
        dnssd.fail = True
        door = PhoneDoor(tmp_path, settings=PhoneSettings(port=phone_port, relay_port=relay_port),
                         name="Scratch Fire")
        door.advertiser = phone_bonjour.Advertiser(dnssd)
        try:
            with caplog.at_level(logging.WARNING, logger="fire_engine.phone_bonjour"):
                await door.start()
                assert door.on and door.error is None and _listening(phone_port)
                await asyncio.sleep(0.2)  # the door's refreshes retry; the failure is logged once
                assert len([r for r in caplog.records if "could not advertise" in r.message]) == 1
                dnssd.fail = False
                await _until(lambda: dnssd.live)
        finally:
            await door.aclose()
        assert not dnssd.live

    phone_port, relay_port = _ports()
    asyncio.run(exercise())


def test_engine_shutdown_withdraws_the_advertisement(tmp_path, stacks, monkeypatch):
    monkeypatch.setattr(phone_door, "advertised_interfaces", lambda hosts: [(h, 4) for h in hosts])
    dnssd = FakeDNSSD()
    with Running(tmp_path) as run:
        run.phone.advertiser = phone_bonjour.Advertiser(dnssd)
        assert not dnssd.live  # the door is off until "Pair a phone"
        run.code()
        assert [entry[4] for entry in dnssd.live.values()] == [4]
    assert not dnssd.live and dnssd.log == [("add", 4), ("remove", 4)]


def test_linux_advertises_through_avahi_while_its_connection_is_open(monkeypatch):
    from types import ModuleType

    MessageType = SimpleNamespace(ERROR="error", METHOD_RETURN="return")
    calls, buses = [], []

    class Bus:
        def __init__(self, bus_type):
            self.open = False
            buses.append(self)

        async def connect(self):
            self.open = True
            return self

        async def call(self, message):
            calls.append((message.member, message.body))
            if refused:
                return SimpleNamespace(message_type=MessageType.ERROR, error_name="ServiceUnknown")
            return SimpleNamespace(message_type=MessageType.METHOD_RETURN, body=["/Client/EntryGroup1"])

        def disconnect(self):
            self.open = False

    for name, held in {"dbus_next": {"BusType": SimpleNamespace(SYSTEM="system"), "MessageType": MessageType,
                                     "Message": SimpleNamespace},
                       "dbus_next.aio": {"MessageBus": Bus}, "dbus_next.errors": {"DBusError": ValueError}}.items():
        module = ModuleType(name)  # the package is on Linux alone
        vars(module).update(held)
        monkeypatch.setitem(sys.modules, name, module)
    monkeypatch.setattr(sys, "platform", "linux")
    refused, fp = False, "AbCdEfGhIjKlMnOpQrSt"

    async def exercise():
        nonlocal refused
        advertiser = phone_bonjour.Advertiser()
        await advertiser.follow(fp, 8851, [("192.168.1.30", 2)])
        assert advertiser.advertised and buses[0].open
        assert [member for member, _ in calls] == ["EntryGroupNew", "AddService", "Commit"]
        assert calls[1] == (
            "AddService", [2, -1, 0, phone_bonjour.instance_name(fp), "_firephone._tcp", "", "", 8851,
                           [b"v=1", b"fp=AbCdEfGhIjKlMnOp"]])
        await advertiser.withdraw()
        assert not buses[0].open
        refused = True  # no Avahi here
        await advertiser.follow(fp, 8851, [("192.168.1.30", 2)])
        assert advertiser.advertised is None and not buses[1].open

    asyncio.run(exercise())
