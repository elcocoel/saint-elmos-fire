"""The phone door's Bonjour advertisement (fire_engine/phone_door.py): where a paired phone finds this machine on the
same Wi-Fi after its address moved.

While the door has a Wi-Fi or Ethernet listener, the door's port is advertised as ``_firephone._tcp`` on the
interface(s) holding those listener addresses, never on every interface. The instance is
``fire-<first 8 hex of sha256(fp)>`` (``fp`` is the base64url text in the pairing QR) and the TXT is ``v=1`` and
``fp=<first 16 characters of fp>``: no machine name, no user name, no address. An advertisement is an address only;
the phone checks the pinned key before it sends anything.

macOS registers through the system's own DNS-SD (``DNSServiceRegister`` in libSystem), in this process: if the
process dies, mDNSResponder drops the registration with its connection. No callback is passed (dns_sd.h allows NULL),
so a name conflict is renamed by the system. Other systems don't advertise; the relay and the session's ``lan`` hint
still find the machine there.
"""

from __future__ import annotations

import asyncio
import ctypes
import hashlib
import logging
import socket

from fire_engine.desktop_platform import for_system
from collections.abc import Iterable

logger = logging.getLogger(__name__)

SERVICE = "_firephone._tcp"
LOCAL_ONLY = 0xFFFFFFFF  # kDNSServiceInterfaceIndexLocalOnly: this machine only (scratch proofs)


def instance_name(fp: str) -> str:
    return "fire-" + hashlib.sha256(fp.encode("ascii")).hexdigest()[:8]


def txt_record(fp: str) -> bytes:
    """The TXT rdata: length-prefixed ``key=value`` strings."""
    out = b""
    for entry in (b"v=1", b"fp=" + fp[:16].encode("ascii")):
        out += bytes([len(entry)]) + entry
    return out


class DNSSDError(Exception):
    pass


class SystemDNSSD:
    """macOS DNS-SD through ctypes. Calls block on mDNSResponder's socket: run them off the event loop."""

    def __init__(self) -> None:
        lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
        self._register = lib.DNSServiceRegister
        self._register.restype = ctypes.c_int32
        self._register.argtypes = [
            ctypes.POINTER(ctypes.c_void_p),  # DNSServiceRef *sdRef
            ctypes.c_uint32,  # flags
            ctypes.c_uint32,  # interfaceIndex
            ctypes.c_char_p,  # name
            ctypes.c_char_p,  # regtype
            ctypes.c_char_p,  # domain (NULL: default)
            ctypes.c_char_p,  # host (NULL: this machine)
            ctypes.c_uint16,  # port, network byte order
            ctypes.c_uint16,  # txtLen
            ctypes.c_void_p,  # txtRecord
            ctypes.c_void_p,  # callBack (NULL)
            ctypes.c_void_p,  # context
        ]
        self._deallocate = lib.DNSServiceRefDeallocate
        self._deallocate.restype = None
        self._deallocate.argtypes = [ctypes.c_void_p]

    def register(self, name: str, service: str, port: int, txt: bytes, interface: int) -> int:
        ref = ctypes.c_void_p()
        buffer = ctypes.create_string_buffer(txt, len(txt))
        error = self._register(ctypes.byref(ref), 0, interface, name.encode("utf-8"), service.encode("ascii"),
                               None, None, socket.htons(port), len(txt), ctypes.cast(buffer, ctypes.c_void_p),
                               None, None)
        if error != 0 or not ref.value:
            raise DNSSDError(f"DNSServiceRegister failed ({error})")
        return ref.value

    def deallocate(self, handle: int) -> None:
        self._deallocate(handle)


def system_dnssd() -> SystemDNSSD | None:
    """This system's DNS-SD, or None where the door doesn't advertise (Windows, Linux)."""
    return for_system(mac=SystemDNSSD, windows=lambda: None, linux=lambda: None)()


_SYSTEM = object()


class Advertiser:
    """One door's advertisement: follows its port, key and listener interfaces; nothing when they're empty."""

    def __init__(self, dnssd=_SYSTEM) -> None:
        self._dnssd = dnssd
        self._handles: list[int] = []
        self._key: tuple | None = None  # what is registered now
        self._failed: tuple | None = None  # the last key that failed (logged once)
        self._skipped = False
        self._lock = asyncio.Lock()

    @property
    def advertised(self) -> tuple | None:
        return self._key

    def _system(self):
        if self._dnssd is _SYSTEM:
            try:
                self._dnssd = system_dnssd()
            except (OSError, AttributeError) as exc:
                logger.warning("phone: no Bonjour on this system (%s)", exc)
                self._dnssd = None
                self._skipped = True
            if self._dnssd is None and not self._skipped:
                self._skipped = True
                logger.info("phone: no Bonjour advertisement on this system; phones find it by the relay or its "
                            "last address")
        return self._dnssd

    async def follow(self, fp: str | None, port: int, listeners: Iterable[tuple[str, int]]) -> None:
        """Advertise ``port`` on the interfaces of ``listeners`` (``(address, interface index)``), or withdraw."""
        listeners = tuple(sorted(set(listeners)))
        key = (fp, port, listeners) if fp and listeners else None
        async with self._lock:
            if key == self._key:
                return
            await self._withdraw()
            if key is None:
                self._failed = None
                return
            dnssd = self._system()
            if dnssd is None:
                return
            name, txt = instance_name(fp), txt_record(fp)
            interfaces = list(dict.fromkeys(index for _, index in listeners))
            try:
                for index in interfaces:
                    self._handles.append(
                        await asyncio.to_thread(dnssd.register, name, SERVICE, port, txt, index))
            except (OSError, DNSSDError) as exc:
                await self._withdraw()
                if key != self._failed:
                    self._failed = key
                    logger.warning("phone: could not advertise on Bonjour (%s)", exc)
                return
            self._key, self._failed = key, None
            logger.info("phone: advertising %s.%s on port %d (interface %s)", name, SERVICE, port,
                        ", ".join(str(index) for index in interfaces))

    async def withdraw(self) -> None:
        async with self._lock:
            await self._withdraw()

    async def _withdraw(self) -> None:
        handles, self._handles = self._handles, []
        was = self._key
        self._key = None
        for handle in handles:
            try:
                await asyncio.to_thread(self._dnssd.deallocate, handle)
            except OSError as exc:
                logger.warning("phone: could not withdraw the Bonjour advertisement (%s)", exc)
        if was is not None:
            logger.info("phone: Bonjour advertisement withdrawn")


__all__ = ["LOCAL_ONLY", "SERVICE", "Advertiser", "DNSSDError", "SystemDNSSD", "instance_name", "system_dnssd",
           "txt_record"]
