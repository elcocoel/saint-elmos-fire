"""The phone door's own certificate (fire_engine/phone_door.py): a P-256 key made once per install, and a self-signed
leaf for the LAN address(es) the door listens on. No CA: the phone pins the leaf's public key (the QR carries its
SHA-256), so the key, not the certificate, is what must stay stable. A new address or a near expiry signs a new leaf
with the same key; the fingerprint never changes while ``key.pem`` is kept.

Pure Python on purpose: the window's locked libraries have no X.509 maker, and this runs once per leaf. OpenSSL
(through ``ssl``) does all the TLS; this file only writes the PEM files it loads.
"""

from __future__ import annotations

import base64
import datetime as _dt
import hashlib
import hmac
import ipaddress
import os
import secrets
from pathlib import Path

# ── P-256 (SEC 2 / FIPS 186-4) ───────────────────────────────────────────────
_P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
_A = _P - 3
_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
_G = (0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296,
      0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5)


def _add(p1, p2):
    if p1 is None:
        return p2
    if p2 is None:
        return p1
    (x1, y1), (x2, y2) = p1, p2
    if x1 == x2 and (y1 + y2) % _P == 0:
        return None
    if p1 == p2:
        lam = (3 * x1 * x1 + _A) * pow(2 * y1, -1, _P) % _P
    else:
        lam = (y2 - y1) * pow(x2 - x1, -1, _P) % _P
    x3 = (lam * lam - x1 - x2) % _P
    return x3, (lam * (x1 - x3) - y1) % _P


def _mul(k: int, point=_G):
    result = None
    for bit in bin(k)[2:]:
        result = _add(result, result)
        if bit == "1":
            result = _add(result, point)
    return result


def _on_curve(point) -> bool:
    x, y = point
    return (y * y - (x * x * x + _A * x + _B)) % _P == 0


def _sign(d: int, message: bytes) -> tuple[int, int]:
    """ECDSA over SHA-256 with an RFC 6979 nonce (deterministic: no reliance on a fresh random k)."""
    h = hashlib.sha256(message).digest()
    z = int.from_bytes(h, "big") % _N
    x = d.to_bytes(32, "big")
    hz = z.to_bytes(32, "big")
    v, k_ = b"\x01" * 32, b"\x00" * 32
    k_ = hmac.new(k_, v + b"\x00" + x + hz, hashlib.sha256).digest()
    v = hmac.new(k_, v, hashlib.sha256).digest()
    k_ = hmac.new(k_, v + b"\x01" + x + hz, hashlib.sha256).digest()
    v = hmac.new(k_, v, hashlib.sha256).digest()
    while True:
        v = hmac.new(k_, v, hashlib.sha256).digest()
        k = int.from_bytes(v, "big")
        if 1 <= k < _N:
            r = _mul(k)[0] % _N
            s = pow(k, -1, _N) * (z + r * d) % _N
            if r and s:
                return r, s
        k_ = hmac.new(k_, v + b"\x00", hashlib.sha256).digest()
        v = hmac.new(k_, v, hashlib.sha256).digest()


def _verify(point, message: bytes, r: int, s: int) -> bool:
    z = int.from_bytes(hashlib.sha256(message).digest(), "big") % _N
    w = pow(s, -1, _N)
    q = _add(_mul(z * w % _N), _mul(r * w % _N, point))
    return q is not None and q[0] % _N == r


# ── DER ─────────────────────────────────────────────────────────────────────


def _len(n: int) -> bytes:
    if n < 0x80:
        return bytes([n])
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(raw)]) + raw


def _tlv(tag: int, body: bytes) -> bytes:
    return bytes([tag]) + _len(len(body)) + body


def _seq(*parts: bytes) -> bytes:
    return _tlv(0x30, b"".join(parts))


def _int(n: int) -> bytes:
    raw = n.to_bytes(max(1, (n.bit_length() + 8) // 8), "big")  # a leading 0 keeps it positive
    return _tlv(0x02, raw)


def _oid(dotted: str) -> bytes:
    nums = [int(p) for p in dotted.split(".")]
    out = bytearray([40 * nums[0] + nums[1]])
    for n in nums[2:]:
        chunk = [n & 0x7F]
        n >>= 7
        while n:
            chunk.append(0x80 | (n & 0x7F))
            n >>= 7
        out += bytes(reversed(chunk))
    return _tlv(0x06, bytes(out))


def _bits(raw: bytes, unused: int = 0) -> bytes:
    return _tlv(0x03, bytes([unused]) + raw)


def _utf8(text: str) -> bytes:
    return _tlv(0x0C, text.encode("utf-8"))


def _time(when: _dt.datetime) -> bytes:
    return _tlv(0x17, when.strftime("%y%m%d%H%M%SZ").encode("ascii"))  # UTCTime: fine until 2049


_EC_PUBLIC_KEY, _PRIME256V1, _ECDSA_SHA256 = "1.2.840.10045.2.1", "1.2.840.10045.3.1.7", "1.2.840.10045.4.3.2"


def _point_bytes(point) -> bytes:
    return b"\x04" + point[0].to_bytes(32, "big") + point[1].to_bytes(32, "big")


def spki_der(point) -> bytes:
    """The SubjectPublicKeyInfo of a P-256 public key: what the phone pins."""
    return _seq(_seq(_oid(_EC_PUBLIC_KEY), _oid(_PRIME256V1)), _bits(_point_bytes(point)))


def fingerprint(spki: bytes) -> str:
    """SHA-256 of the SubjectPublicKeyInfo DER, base64url without padding (43 characters)."""
    return base64.urlsafe_b64encode(hashlib.sha256(spki).digest()).rstrip(b"=").decode("ascii")


def _read_der(data: bytes, at: int) -> tuple[int, int, int]:
    """(tag, body start, body end) of the DER element at ``at``."""
    tag, first = data[at], data[at + 1]
    at += 2
    if first < 0x80:
        return tag, at, at + first
    count = first & 0x7F
    length = int.from_bytes(data[at:at + count], "big")
    return tag, at + count, at + count + length


def cert_spki(cert_der: bytes) -> bytes:
    """The SubjectPublicKeyInfo inside an X.509 certificate (the 7th field of tbsCertificate, after [0] version)."""
    _, body, _ = _read_der(cert_der, 0)
    _, at, end = _read_der(cert_der, body)  # tbsCertificate
    fields = []
    while at < end:
        tag, start, stop = _read_der(cert_der, at)
        fields.append((tag, at, stop))
        at = stop
    if fields and fields[0][0] == 0xA0:
        fields = fields[1:]
    _, start, stop = fields[5]  # serial, signature, issuer, validity, subject, subjectPublicKeyInfo
    return cert_der[start:stop]


# ── files ───────────────────────────────────────────────────────────────────


def _pem(label: str, der: bytes) -> str:
    b64 = base64.b64encode(der).decode("ascii")
    return f"-----BEGIN {label}-----\n" + "\n".join(b64[i:i + 64] for i in range(0, len(b64), 64)) + f"\n-----END {label}-----\n"


def _unpem(text: str) -> bytes:
    lines = [ln for ln in text.strip().splitlines() if not ln.startswith("-----")]
    return base64.b64decode("".join(lines))


def write_private(path: Path, text: str) -> None:
    """Write ``text`` to ``path`` with 0600 from the start (never readable by others, even for a moment)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as handle:
        handle.write(text)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _load_key(path: Path) -> int | None:
    """The private scalar from our own SEC 1 ``EC PRIVATE KEY`` file, or None when it is missing or not ours."""
    try:
        der = _unpem(path.read_text())
        _, body, _ = _read_der(der, 0)
        _, vs, ve = _read_der(der, body)
        tag, ks, ke = _read_der(der, ve)
        d = int.from_bytes(der[ks:ke], "big")
        return d if tag == 0x04 and 0 < d < _N else None
    except (OSError, ValueError, IndexError):
        return None


def _key_pem(d: int, point) -> str:
    der = _seq(_int(1), _tlv(0x04, d.to_bytes(32, "big")), _tlv(0xA0, _oid(_PRIME256V1)),
               _tlv(0xA1, _bits(_point_bytes(point))))
    return _pem("EC PRIVATE KEY", der)


def _leaf(d: int, point, hosts: list[str], name: str, now: _dt.datetime) -> bytes:
    sans = b"".join(_tlv(0x87, ipaddress.ip_address(h).packed) for h in hosts)
    dn = _seq(_tlv(0x31, _seq(_oid("2.5.4.3"), _utf8(name))))
    extensions = _tlv(0xA3, _seq(
        _seq(_oid("2.5.29.19"), _tlv(0x01, b"\xff"), _tlv(0x04, _seq())),  # basicConstraints, critical: not a CA
        _seq(_oid("2.5.29.15"), _tlv(0x01, b"\xff"), _tlv(0x04, _bits(b"\x80", 7))),  # keyUsage: digitalSignature
        _seq(_oid("2.5.29.37"), _tlv(0x04, _seq(_oid("1.3.6.1.5.5.7.3.1")))),  # extKeyUsage: serverAuth
        _seq(_oid("2.5.29.17"), _tlv(0x04, _seq(sans))),  # subjectAltName: the door's IP address(es)
    ))
    tbs = _seq(
        _tlv(0xA0, _int(2)), _int(secrets.randbits(127) | 1), _seq(_oid(_ECDSA_SHA256)), dn,
        _seq(_time(now - _dt.timedelta(days=1)), _time(now + _dt.timedelta(days=LEAF_DAYS))), dn,
        spki_der(point), extensions,
    )
    r, s = _sign(d, tbs)
    return _seq(tbs, _seq(_oid(_ECDSA_SHA256)), _bits(_seq(_int(r), _int(s))))


LEAF_DAYS = 397  # within Apple's limit for a TLS leaf; renewed with the same key long before it ends
RENEW_BEFORE_DAYS = 30


class DoorCert:
    """``<folder>/key.pem`` (the install's key, 0600) and ``<folder>/cert.pem`` (the current leaf)."""

    def __init__(self, folder: Path) -> None:
        self.folder = Path(folder)
        self.key_path = self.folder / "key.pem"
        self.cert_path = self.folder / "cert.pem"
        self.hosts_path = self.folder / "cert-hosts"

    def ensure(self, hosts: list[str], *, name: str = "Fire phone door") -> str:
        """Make sure the key exists and the leaf covers ``hosts`` and is not near its end; return the fingerprint."""
        d = _load_key(self.key_path)
        if d is None:
            d = secrets.randbelow(_N - 1) + 1
            point = _mul(d)
            write_private(self.key_path, _key_pem(d, point))
        point = _mul(d)
        assert _on_curve(point)
        wanted = ",".join(sorted(hosts))
        now = _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0)
        if not self._current(point, wanted, now):
            write_private(self.cert_path, _pem("CERTIFICATE", _leaf(d, point, sorted(hosts), name, now)))
            write_private(self.hosts_path, wanted + "\n" + (now + _dt.timedelta(days=LEAF_DAYS)).isoformat() + "\n")
        return fingerprint(spki_der(point))

    def _current(self, point, wanted: str, now: _dt.datetime) -> bool:
        try:
            cert = _unpem(self.cert_path.read_text())
            hosts, until = self.hosts_path.read_text().split("\n")[:2]
            ends = _dt.datetime.fromisoformat(until)
        except (OSError, ValueError):
            return False
        return (hosts == wanted and cert_spki(cert) == spki_der(point)
                and ends - now > _dt.timedelta(days=RENEW_BEFORE_DAYS))

    def fingerprint(self) -> str | None:
        d = _load_key(self.key_path)
        return fingerprint(spki_der(_mul(d))) if d is not None else None


__all__ = ["DoorCert", "cert_spki", "fingerprint", "spki_der", "write_private"]
