"""Get Orca reads the release's own list of its files, never GitHub's API: the API answers one internet address 60 times
an hour, so behind an office network or a VPN "Get" ended in "The installer didn't finish." for up to an hour."""
import base64
import hashlib
import io
import urllib.error

import pytest

from fire_engine.boxes.said import Dropped, WrongFile
from fire_engine import connection_setup as setup

BODY = b"an installer" * 1000
RELEASES = "https://github.com/stablyai/orca/releases"


@pytest.fixture(params=["mac-arm64", "win-x64", "linux-x64", "linux-arm64"])
def github(request, tmp_path, monkeypatch):
    names = {"mac-arm64": ("latest-mac.yml", "orca-macos-arm64.dmg"), "win-x64": ("latest.yml", "orca-windows-setup.exe"),
             "linux-x64": ("latest-linux.yml", "orca-linux.AppImage"),
             "linux-arm64": ("latest-linux-arm64.yml", "orca-linux-arm64.AppImage")}
    index, name = names[request.param]
    monkeypatch.setattr(setup.platform_data, "platform_key", lambda: request.param)
    monkeypatch.setattr(setup.desktop, "machine_key", lambda *_: request.param)
    monkeypatch.setattr(setup.shutil, "which", lambda _: None)
    monkeypatch.setattr(setup.desktop, "app_data", lambda app: tmp_path / app)
    sha = base64.b64encode(hashlib.sha512(BODY).digest()).decode()
    pages = {f"{RELEASES}/latest/download/{index}": f"version: 1.4.323\nfiles:\n  - url: other.zip\n    sha512: x\n"
             f"    size: 1\n  - url: {name}\n    sha512: {sha}\n    size: {len(BODY)}\n".encode(),
             f"{RELEASES}/download/v1.4.323/{name}": BODY}

    def urlopen(url, timeout=None, context=None):
        if url not in pages:
            raise urllib.error.HTTPError(url, 403, "rate limit exceeded", {}, None)
        return io.BytesIO(pages[url])
    monkeypatch.setattr(setup.urllib.request, "urlopen", urlopen)
    return pages, name, tmp_path / "Fire" / "installers"


def test_orca_is_fetched_when_githubs_api_refuses(github):
    _, name, folder = github
    assert setup._fetch_orca() == folder / name
    assert (folder / name).read_bytes() == BODY


def test_a_changed_or_longer_installer_is_never_kept(github):
    pages, name, folder = github
    for body in (b"x" * len(BODY), BODY + b"more"):
        pages[f"{RELEASES}/download/v1.4.323/{name}"] = body
        with pytest.raises((Dropped, WrongFile)):
            setup._fetch_orca()
        assert list(folder.iterdir()) == []
