"""The phone door's Bonjour advertisement (fire_engine/phone_door.py): where a paired phone finds this machine on the
same Wi-Fi after its address moved.

While the door has a Wi-Fi or Ethernet listener, the door's port is advertised as ``_firephone._tcp`` on the
interface(s) holding those listener addresses, never on every interface. The instance is
``fire-<first 8 hex of sha256(fp)>`` (``fp`` is the base64url text in the pairing QR) and the TXT is ``v=1`` and
``fp=<first 16 characters of fp>``: no machine name, no user name, no address. An advertisement is an address only;
the phone checks the pinned key before it sends anything.

macOS registers through the system's own DNS-SD (``DNSServiceRegister`` in libSystem), in this process: if the
process dies, mDNSResponder drops the registration with its connection. No callback is passed (dns_sd.h allows NULL),
so a name conflict is renamed by the system. Windows registers through its own (``DnsServiceRegister`` in dnsapi), and
Linux through Avahi, the mDNS service its desktops come with, which drops the registration with our connection to it.
Where none answers, the relay and the session's ``lan`` hint still find the machine.
"""

from __future__ import annotations

import asyncio
import ctypes
import hashlib
import inspect
import logging
import socket
import threading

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


class _ServiceRequest(ctypes.Structure):
    """DNS_SERVICE_REGISTER_REQUEST (windns.h)."""
    _fields_ = [("Version", ctypes.c_ulong), ("InterfaceIndex", ctypes.c_ulong), ("pServiceInstance", ctypes.c_void_p),
                ("pRegisterCompletionCallback", ctypes.c_void_p), ("pQueryContext", ctypes.c_void_p),
                ("hCredentials", ctypes.c_void_p), ("unicastEnabled", ctypes.c_int)]


class WindowsDNSSD:
    """Windows' own DNS-SD through ctypes. Each call waits for the system's answer: run them off the event loop."""

    VERSION, PENDING, ANSWER_S = 1, 9506, 10.0  # DNS_QUERY_REQUEST_VERSION1, DNS_REQUEST_PENDING

    def __init__(self) -> None:
        self._lib = lib = ctypes.WinDLL("dnsapi")
        lib.DnsServiceConstructInstance.restype = ctypes.c_void_p
        lib.DnsServiceConstructInstance.argtypes = [
            ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_void_p,  # service, host, IPv4, IPv6
            ctypes.c_ushort, ctypes.c_ushort, ctypes.c_ushort, ctypes.c_ulong,  # port, priority, weight, how many keys
            ctypes.POINTER(ctypes.c_wchar_p), ctypes.POINTER(ctypes.c_wchar_p)]
        lib.DnsServiceFreeInstance.restype = None
        lib.DnsServiceFreeInstance.argtypes = [ctypes.c_void_p]
        for call in (lib.DnsServiceRegister, lib.DnsServiceDeRegister):
            call.restype = ctypes.c_ulong
            call.argtypes = [ctypes.POINTER(_ServiceRequest), ctypes.c_void_p]

    def register(self, name: str, service: str, port: int, txt: bytes, interface: int):
        pairs = []
        while txt:
            pairs.append(txt[1:1 + txt[0]].decode("ascii").split("=", 1))
            txt = txt[1 + txt[0]:]
        words = ctypes.c_wchar_p * len(pairs)
        instance = self._lib.DnsServiceConstructInstance(
            f"{name}.{service}.local", f"{socket.gethostname()}.local", None, None, port, 0, 0, len(pairs),
            words(*(key for key, _ in pairs)), words(*(value for _, value in pairs)))
        if not instance:
            raise DNSSDError("DnsServiceConstructInstance failed")
        answered, said = threading.Event(), []

        @ctypes.WINFUNCTYPE(None, ctypes.c_ulong, ctypes.c_void_p, ctypes.c_void_p)
        def answer(status, _context, copy):
            said.append(status)
            if copy:
                self._lib.DnsServiceFreeInstance(copy)
            answered.set()

        request = _ServiceRequest(self.VERSION, interface, instance, ctypes.cast(answer, ctypes.c_void_p), None, None, 0)
        # The system calls back into these for as long as the registration lives
        handle = (request, answer, answered, said)
        self._ask(self._lib.DnsServiceRegister, handle)
        return handle

    def deallocate(self, handle) -> None:
        self._ask(self._lib.DnsServiceDeRegister, handle)
        self._lib.DnsServiceFreeInstance(handle[0].pServiceInstance)

    def _ask(self, call, handle) -> None:
        request, _, answered, said = handle
        answered.clear()
        said.clear()
        status = call(ctypes.byref(request), None)
        if status == self.PENDING:
            status = said[0] if answered.wait(self.ANSWER_S) else "no answer"
        if status:
            raise DNSSDError(f"{call.__name__} failed ({status})")


class AvahiDNSSD:
    """Linux: Avahi on the system bus. A registration is one connection to the bus, and goes with it."""

    ANSWER_S = 10.0

    async def register(self, name: str, service: str, port: int, txt: bytes, interface: int):
        from dbus_next import BusType
        from dbus_next.aio import MessageBus
        from dbus_next.errors import DBusError

        entries = []
        while txt:
            entries.append(txt[1:1 + txt[0]])
            txt = txt[1 + txt[0]:]
        try:
            async with asyncio.timeout(self.ANSWER_S):
                bus = await MessageBus(bus_type=BusType.SYSTEM).connect()
                try:
                    [group] = await self._call(bus, "/", "Server", "EntryGroupNew")
                    # any protocol, no flags, this machine's own domain and host name
                    await self._call(bus, group, "EntryGroup", "AddService", "iiussssqaay",
                                     [interface, -1, 0, name, service, "", "", port, entries])
                    await self._call(bus, group, "EntryGroup", "Commit")
                except BaseException:
                    bus.disconnect()
                    raise
        except (DBusError, TimeoutError) as exc:
            raise DNSSDError(f"Avahi: {exc or 'no answer'}") from exc
        return bus

    @staticmethod
    async def _call(bus, path: str, interface: str, member: str, signature: str = "", body=()) -> list:
        from dbus_next import Message, MessageType

        answer = await bus.call(Message(destination="org.freedesktop.Avahi", path=path, member=member,
                                        interface=f"org.freedesktop.Avahi.{interface}", signature=signature,
                                        body=list(body)))
        if answer.message_type == MessageType.ERROR:
            raise DNSSDError(f"Avahi: {answer.error_name}")
        return answer.body

    async def deallocate(self, bus) -> None:
        bus.disconnect()


def system_dnssd() -> SystemDNSSD | WindowsDNSSD | AvahiDNSSD:
    """This system's DNS-SD."""
    return for_system(mac=SystemDNSSD, windows=WindowsDNSSD, linux=AvahiDNSSD)()


async def _asked(call, *args):
    return await (call(*args) if inspect.iscoroutinefunction(call) else asyncio.to_thread(call, *args))


_SYSTEM = object()


class Advertiser:
    """One door's advertisement: follows its port, key and listener interfaces; nothing when they're empty."""

    def __init__(self, dnssd=_SYSTEM) -> None:
        self._dnssd = dnssd
        self._handles: list = []  # as this system's DNS-SD gives them
        self._key: tuple | None = None  # what is registered now
        self._failed: tuple | None = None  # the last key that failed (logged once)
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
                        await _asked(dnssd.register, name, SERVICE, port, txt, index))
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
                await _asked(self._dnssd.deallocate, handle)
            except (OSError, DNSSDError) as exc:
                logger.warning("phone: could not withdraw the Bonjour advertisement (%s)", exc)
        if was is not None:
            logger.info("phone: Bonjour advertisement withdrawn")


__all__ = ["LOCAL_ONLY", "SERVICE", "Advertiser", "AvahiDNSSD", "DNSSDError", "SystemDNSSD", "WindowsDNSSD", "instance_name", "system_dnssd",
           "txt_record"]
