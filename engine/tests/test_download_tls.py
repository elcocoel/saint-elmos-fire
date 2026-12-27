"""Fire's TLS trust on a fresh Windows: the voice downloads, Get in setup, and every other address outside this machine.

A fresh Windows store holds about 16 roots; Windows adds the rest only when its own TLS (CryptoAPI) first meets them.
Python reads only what is already there, so on a new machine huggingface.co (Amazon Root CA 1 / Starfield Services
Root G2) and raw.githubusercontent.com (ISRG Root X1) failed with CERTIFICATE_VERIFY_FAILED. On Windows the downloads
trust certifi's roots as well as the store's (a proxy's own root in the store still works); elsewhere nothing changes.
"""
import asyncio
import http.client
import ssl
import sys
from contextlib import suppress

import pytest

from connections.hermes import catalogue
from connections.nod.native import NodClient
from fire_engine import (connected_updates, connection_setup, desktop_uv, models_on_machine, needed,
                         notify_away, release_app, support_feedback, update_routes)
from fire_engine.boxes import download

ROOTS = {"ISRG Root X1", "Amazon Root CA 1", "Starfield Services Root Certificate Authority - G2"}


def _names(context):
    return {value for cert in context.get_ca_certs() for rdn in cert["subject"] for key, value in rdn
            if key == "commonName"}


@pytest.fixture
def opened(monkeypatch):
    """The context open_https hands its connection, with the system store standing for a fresh one (empty)."""
    monkeypatch.setattr(ssl.SSLContext, "load_default_certs", lambda self, purpose=None: None)
    seen = {}

    class Connection:
        def __init__(self, host, port, *, timeout, context):
            seen["context"] = context

        def request(self, *args, **kwargs):
            raise ConnectionError("no network in tests")

    monkeypatch.setattr(http.client, "HTTPSConnection", Connection)

    def run():
        with pytest.raises(ConnectionError):
            download.open_https("https://huggingface.co/x", {})
        return seen["context"]
    return run


def test_windows_downloads_trust_the_voice_hosts_roots_on_a_fresh_store(monkeypatch, opened):
    monkeypatch.setattr(sys, "platform", "win32")
    context = opened()
    assert ROOTS <= _names(context)
    assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname


def test_windows_downloads_still_read_the_system_store(monkeypatch, opened):
    calls = []
    monkeypatch.setattr(ssl.SSLContext, "load_default_certs", lambda self, purpose=None: calls.append(purpose))
    monkeypatch.setattr(sys, "platform", "win32")
    opened()
    assert calls, "the Windows store (a proxy's root, say) must still be trusted"


@pytest.mark.parametrize("system", ["darwin", "linux"])
def test_mac_and_linux_keep_the_default_context(monkeypatch, opened, system):
    monkeypatch.setattr(sys, "platform", system)
    assert _names(opened()) == set()  # only the (here empty) system store: no certifi added


# ── every other address outside this machine ──
# Setup's Get failed for Claude Code, Codex and Cursor on a new Windows: only the voice downloads had the roots.

def _get(app):
    return lambda folder: asyncio.run(connection_setup.vendor_install(app))


def _take(asset, folder):
    with release_app.fetched(asset, folder):
        pass


FETCHES = {
    "Get Claude Code": _get("claude-code"),
    "Get Codex": _get("codex"),
    "Get Cursor": _get("cursor"),
    "the Node.js Pi needs": lambda folder: needed._published(connection_setup._app_cell("pi")["needs"][0]),
    "Get Orca": lambda folder: connection_setup._fetch_orca(),
    "goose's newest release": lambda folder: release_app.latest("aaif-goose/goose", "x"),
    "goose's file": lambda folder: _take({"browser_download_url": "https://github.com/x/goose.zip", "size": 1, "digest": "sha256:0"}, folder),
    "Cursor's newest version": lambda folder: connected_updates.release_endpoint.__wrapped__("script", ("https://cursor.com/install", "x"), 0),
    "app versions": lambda folder: connected_updates.release_endpoint.__wrapped__("npm", "@openai/codex", 0),
    "Fire's own update": lambda folder: update_routes.fetch("https://github.com/x/releases/latest/download/manifest.json"),
    "uv": lambda folder: desktop_uv.fetch("win-x64", folder),
    "alerts to Telegram": lambda folder: notify_away.Away(folder)._post({"token": "1:x", "chat": "1"}, "hello"),
    "feedback": lambda folder: support_feedback.send_feedback("https://feedback.example/v1", {}),
    "a model server elsewhere": lambda folder: models_on_machine._http("https://models.example/api/ps"),
    "Hermes' catalogue": lambda folder: catalogue.download("skills"),
    "a Nod server elsewhere": lambda folder: NodClient("https://nod.example", "token")._request("GET", "/", None),
}


@pytest.fixture
def asked(monkeypatch, tmp_path):
    """The contexts a fetch opens its connections with; no connection is made and the system store is empty."""
    monkeypatch.setattr(ssl.SSLContext, "load_default_certs", lambda self, purpose=None: None)
    for name in ("https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("FIRE_TELEGRAM_API", raising=False)
    # The app rows of Windows on every machine that runs this; the TLS code reads sys.platform.
    monkeypatch.setattr(connection_setup.platform_data, "platform_key", lambda *_: "win-x64")
    monkeypatch.setattr(connection_setup.desktop, "machine_key", lambda *_: "win-x64")
    monkeypatch.setattr(connection_setup.shutil, "which", lambda *_, **__: None)
    monkeypatch.setattr(connection_setup.desktop, "app_data", lambda app: tmp_path / app)
    seen = []

    def connect(self):
        seen.append(self._context)
        raise ConnectionError("no network in tests")
    monkeypatch.setattr(http.client.HTTPSConnection, "connect", connect)

    def run(fetch):
        with suppress(OSError):  # URLError is one; a fetch that answers None or a reason ends by itself
            fetch(tmp_path)
        assert len(seen) == 1, "the fetch asked no address"
        return seen[0]
    return run


@pytest.mark.parametrize("fetch", FETCHES.values(), ids=FETCHES)
def test_windows_trusts_the_missing_roots_wherever_fire_asks(monkeypatch, asked, fetch):
    monkeypatch.setattr(sys, "platform", "win32")
    context = asked(fetch)
    assert ROOTS <= _names(context)
    assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname


@pytest.mark.parametrize("system", ["darwin", "linux"])
@pytest.mark.parametrize("fetch", FETCHES.values(), ids=FETCHES)
def test_mac_and_linux_keep_the_system_store_wherever_fire_asks(monkeypatch, asked, fetch, system):
    monkeypatch.setattr(sys, "platform", system)
    context = asked(fetch)
    assert _names(context) == set()
    assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname
