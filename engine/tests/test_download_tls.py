"""The voice downloads' TLS trust on a fresh Windows.

A fresh Windows store holds about 16 roots; Windows adds the rest only when its own TLS (CryptoAPI) first meets them.
Python reads only what is already there, so on a new machine huggingface.co (Amazon Root CA 1 / Starfield Services
Root G2) and raw.githubusercontent.com (ISRG Root X1) failed with CERTIFICATE_VERIFY_FAILED. On Windows the downloads
trust certifi's roots as well as the store's (a proxy's own root in the store still works); elsewhere nothing changes.
"""
import http.client
import ssl
import sys

import pytest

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
