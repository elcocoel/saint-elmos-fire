"""The report about Fire, whole: an agent opens it filled in, the person reads all of it, and presses Send; the
inbox is a stand-in on this machine (https, its own certificate) that keeps what reached it. Runs report_e2e.mjs, headless."""
import http.server
import json
import os
import shutil
import ssl
import subprocess
import threading
from pathlib import Path

import pytest

from report_worlds import worlds
from test_no_orca import BASE, run_engine


class Inbox(http.server.BaseHTTPRequestHandler):
    got: list = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        Inbox.got.append({"method": self.command, "body": body})
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):  # what arrived, for the browser script
        data = json.dumps(Inbox.got).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    if shutil.which("openssl") is None:
        pytest.skip("needs openssl (the stand-in inbox's certificate)")
    folder = tmp_path_factory.mktemp("inbox")
    cert, key = folder / "cert.pem", folder / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1",
                    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True)
    Inbox.got = []
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Inbox)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    inbox = f"https://127.0.0.1:{server.server_address[1]}/v1/reports"
    before = dict(os.environ)
    os.environ.update(FIRE_FEEDBACK_URL=inbox, SSL_CERT_FILE=str(cert))
    try:
        # test_no_orca.run_engine builds the engine's environment with tools/engine_env.py's engine_env (fenced)
        for engine in run_engine(tmp_path_factory, ["-m", "fire_engine", "--no-warm"]):
            yield {**engine, "inbox": inbox}
    finally:
        os.environ.clear()
        os.environ.update(before)
        server.shutdown()


def test_the_report(world, tmp_path):
    drawn = tmp_path / "worlds.json"
    drawn.write_text(json.dumps(worlds()), encoding="utf-8")
    subprocess.run(["node", str(Path(__file__).with_name("report_e2e.mjs")), BASE, world["inbox"], str(drawn)], check=True, timeout=300,
                   env={**os.environ, "NODE_TLS_REJECT_UNAUTHORIZED": "0"})
