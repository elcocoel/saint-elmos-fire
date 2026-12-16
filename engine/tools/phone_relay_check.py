"""Exercise a fresh QR through its WSS route. Keep the QR file private; it grants a device.

Usage: python engine/tools/phone_relay_check.py QR_FILE CAPTURE [--outer-ca TEST_CA]
The capture contains the binary WebSocket messages seen at outer TLS termination.
The QR, inner request bodies, and issued token are never printed.
"""
import argparse
import http.client
import io
import json
import secrets
import ssl
import struct
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from websockets.sync.client import connect

from phone_pair_check import PinMismatch, cert_spki
from fire_engine.phone_cert import fingerprint


def request(fields, capture, context, method, path, payload=None, token=None):
    incoming, outgoing = ssl.MemoryBIO(), ssl.MemoryBIO()
    tls_context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    tls_context.minimum_version = ssl.TLSVersion.TLSv1_3
    tls_context.check_hostname = False
    tls_context.verify_mode = ssl.CERT_NONE  # authenticate the QR SPKI before writing any HTTP
    host = fields["h"]
    authority = f"[{host}]" if ":" in host else host
    stream = tls_context.wrap_bio(incoming, outgoing, server_hostname=host)
    with connect(fields["relay"], ssl=context, proxy=None, compression=None, max_size=65536) as carrier:
        def flush():
            while outgoing.pending:
                record = outgoing.read(65536)
                capture.write(b">" + struct.pack(">I", len(record)) + record)
                carrier.send(record)

        def advance(operation):
            while True:
                try:
                    value = operation()
                    flush()
                    return value
                except ssl.SSLWantReadError:
                    flush()
                    frame = carrier.recv(timeout=10)
                    if not isinstance(frame, bytes):
                        raise ValueError("Expected a binary carrier message")
                    capture.write(b"<" + struct.pack(">I", len(frame)) + frame)
                    incoming.write(frame)

        advance(stream.do_handshake)
        if fingerprint(cert_spki(stream.getpeercert(binary_form=True))) != fields["fp"]:
            raise PinMismatch("QR pin mismatch")
        body = json.dumps(payload).encode() if payload else b""
        headers = [f"{method} {path} HTTP/1.1", f"Host: {authority}:{fields['p']}", "Connection: close",
                   f"Content-Length: {len(body)}", "Content-Type: application/json"]
        if token:
            headers.append("Authorization: Bearer " + token)
        advance(lambda: stream.write(("\r\n".join(headers) + "\r\n\r\n").encode() + body))
        data = bytearray()
        def read_response():
            chunk = advance(stream.read)
            if not chunk:
                raise EOFError("Incomplete TLS response")
            return chunk

        while b"\r\n\r\n" not in data:
            data.extend(read_response())
        head, content = bytes(data).split(b"\r\n\r\n", 1)
        response_headers = http.client.parse_headers(io.BytesIO(head.split(b"\r\n", 1)[1] + b"\r\n\r\n"))
        length = int(response_headers["Content-Length"])
        while len(content) < length:
            content += read_response()
        return int(head.split()[1]), json.loads(content)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("qr_file", type=Path)
    parser.add_argument("capture", type=Path)
    parser.add_argument("--outer-ca")
    args = parser.parse_args()
    fields = {k: v[0] for k, v in parse_qs(urlsplit(args.qr_file.read_text().strip()).query).items()}
    context = ssl.create_default_context(cafile=args.outer_ca)
    marker = "relay-proof-" + secrets.token_hex(12)
    with args.capture.open("xb") as capture:
        try:
            request({**fields, "fp": "wrong-key"}, capture, context, "GET", "/phone/session")
        except PinMismatch:
            pass
        else:
            raise AssertionError("An incorrect QR pin was accepted")
        status, pair = request(fields, capture, context, "POST", "/phone/pair",
                               {"ticket": fields["t"], "device": {"id": marker, "name": marker}})
        assert status == 200 and pair["ok"], f"Pair failed with HTTP {status}"
        status, duplicate = request(fields, capture, context, "POST", "/phone/pair",
                                    {"ticket": fields["t"], "device": {"id": marker, "name": marker}})
        assert status == 403 and duplicate.get("code") == "ticket_used", "Spent ticket was accepted"
        status, session = request(fields, capture, context, "GET", "/phone/session", token=pair["token"])
        assert status == 200 and session["device_id"] == marker, f"Session failed with HTTP {status}"
    recorded = args.capture.read_bytes()
    for value in [marker, fields["t"], pair["token"], "/phone/pair", "/phone/session", "Authorization: Bearer"]:
        assert value.encode() not in recorded, "Plaintext marker present in the carrier"
    print(f"Wrong pin rejected, pinned TLS 1.3, pair 200, spent ticket rejected, session 200, {len(recorded)} carrier bytes, zero plaintext markers.")


if __name__ == "__main__":
    main()
