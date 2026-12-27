"""What Pi's installer needs first comes by itself, as that installer brings it: Node.js, and Git Bash on Windows."""
import contextlib
import hashlib
import io
import json
import os
import sys
import tarfile
import zipfile
from pathlib import Path

import pytest

from fire_engine.boxes.said import WrongFile
from fire_engine import connection_setup, needed, release_app
from fire_engine import connections as lib
from fire_engine import desktop_platform as desktop
from fire_engine import platform_data

SAYS = "#!/bin/sh\necho {}\n"


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A person with no program of their own, and the system's folders empty."""
    (tmp_path / "bin").mkdir()
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("PATH", str(tmp_path / "bin"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "Local"))
    monkeypatch.delenv("XDG_DATA_HOME", raising=False)
    monkeypatch.setattr(lib, "PLACES", [])
    monkeypatch.setattr(lib, "_search_path", lambda name: os.environ["PATH"])
    monkeypatch.setattr(desktop, "machine_arch", lambda: "arm64")
    needed._version.cache_clear()
    lib.rescan()
    return tmp_path


def program(folder, name, words=""):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / name).write_text(SAYS.format(words))
    (folder / name).chmod(0o755)


def needs(platform):
    return platform_data.data()["installers"]["apps"]["pi"]["platforms"][platform]


def node(system, version="v22.24.0", ends="tar.xz"):
    """Node.js as its maker packs it: one folder, npm as a link into its library."""
    name, held = f"node-{version}-{system}-arm64", io.BytesIO()
    if ends == "zip":
        with zipfile.ZipFile(held, "w") as archive:
            archive.writestr(f"{name}/node.exe", SAYS.format(version))
            archive.writestr(f"{name}/npm.cmd", "")
        return f"{name}.zip", held.getvalue()
    with tarfile.open(fileobj=held, mode="w:xz") as archive:
        for path, body in (("bin/node", SAYS.format(version)), ("lib/node_modules/npm/bin/npm-cli.js", SAYS.format("npm"))):
            item = tarfile.TarInfo(f"{name}/{path}")
            item.size, item.mode = len(body), 0o755
            archive.addfile(item, io.BytesIO(body.encode()))
        link = tarfile.TarInfo(f"{name}/bin/npm")
        link.type, link.linkname = tarfile.SYMTYPE, "../lib/node_modules/npm/bin/npm-cli.js"
        archive.addfile(link)
    return f"{name}.tar.xz", held.getvalue()


def published(monkeypatch, name, body, checksum=None):
    asked = []
    sums = f"{'0' * 64}  node-v22.24.0-aix-ppc64.tar.gz\n{checksum or hashlib.sha256(body).hexdigest()}  {name}\n"

    def urlopen(request, timeout, context):
        address = request if isinstance(request, str) else request.full_url
        asked.append(address)
        return contextlib.closing(io.BytesIO(sums.encode() if address.endswith("SHASUMS256.txt") else body))
    monkeypatch.setattr(release_app.urllib.request, "urlopen", urlopen)
    return asked


@pytest.mark.parametrize("platform, system", [("mac-arm64", "darwin"), ("linux-arm64", "linux")])
def test_node_comes_where_pis_own_installer_and_launcher_look(home, monkeypatch, platform, system):
    monkeypatch.setattr(sys, "platform", system)
    asked = published(monkeypatch, *node(system))
    env = needed.ready(needs(platform))
    kept = home / ".local/share/pi-node"
    assert env["PATH"].split(os.pathsep) == [str(kept / "current/bin"), str(home / "bin")]
    assert (kept / "current").is_symlink() and (kept / "current").resolve().name == f"node-v22.24.0-{system}-arm64"
    assert sorted(path.name for path in kept.iterdir()) == ["current", f"node-v22.24.0-{system}-arm64"]  # nothing half done stays
    assert asked == [f"https://nodejs.org/dist/latest-v22.x/{name}" for name in ("SHASUMS256.txt", f"node-v22.24.0-{system}-arm64.tar.xz")]
    # A second press, or another app that needs it, fetches nothing.
    assert needed.ready(needs(platform)) == env and len(asked) == 2


@pytest.mark.parametrize("version", ["v18.19.1", "v22.9.0"])
def test_a_node_of_their_own_that_is_too_old_stays_as_it_is(home, monkeypatch, version):
    monkeypatch.setattr(sys, "platform", "linux")
    program(home / "bin", "node", version)
    program(home / "bin", "npm")
    published(monkeypatch, *node("linux"))
    env = needed.ready(needs("linux-arm64"))
    assert env["PATH"].startswith(str(home / ".local/share/pi-node"))
    assert (home / "bin/node").read_text() == SAYS.format(version) and os.environ["PATH"] == str(home / "bin")


@pytest.mark.parametrize("version", ["v22.19.0", "v24.11.0"])
def test_a_node_that_will_do_is_used_and_nothing_is_fetched(home, monkeypatch, version):
    monkeypatch.setattr(sys, "platform", "linux")
    program(home / "bin", "node", version)
    program(home / "bin", "npm")
    asked = published(monkeypatch, *node("linux"))
    assert needed.missing(needs("linux-arm64")) == []
    assert needed.ready(needs("linux-arm64"))["PATH"].startswith(str(home / "bin")) and not asked


def test_a_node_without_npm_will_not_do(home, monkeypatch):
    """Debian's nodejs comes without npm, and Pi's installer stops there as well."""
    monkeypatch.setattr(sys, "platform", "linux")
    program(home / "bin", "node", "v24.11.0")
    assert [need["program"] for need in needed.missing(needs("linux-arm64"))] == ["node"]


def test_a_file_that_is_not_the_makers_is_not_unpacked(home, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    published(monkeypatch, *node("linux"), checksum="1" * 64)
    with pytest.raises(WrongFile, match="could not be verified"):
        needed.ready(needs("linux-arm64"))
    assert list((home / ".local/share/pi-node").iterdir()) == []


def test_windows_gets_node_behind_everything_on_their_path(home, monkeypatch):
    listed = []
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(desktop, "add_to_user_path", listed.append)
    for module in (desktop, release_app):  # test_download_tls.py has it
        monkeypatch.setattr(module, "download_tls_context", lambda: None)
    monkeypatch.setattr(needed, "here", lambda need: {} if (needed.folder(need) / "node.exe").is_file() else None)
    published(monkeypatch, *node("win", ends="zip"))
    old = home / "Local/pi-node/current"
    program(old.with_name("other"), "keep")
    needed.ready({"needs": needs("win-x64")["needs"][:1]})
    assert (old / "node.exe").is_file() and (old / "npm.cmd").is_file()
    assert sorted(path.name for path in old.parent.iterdir()) == ["current", "other"] and listed == [old]


def test_windows_gets_git_bash_and_pis_settings_name_it(home, monkeypatch):
    shell = needs("win-x64")["needs"][1]
    monkeypatch.setattr(needed, "find_programs", lambda name: [])
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(needed, "latest", lambda repo, pattern: {"name": "PortableGit-2.56.1-arm64.7z.exe", "size": 9, "digest": "",
                                                                 "browser_download_url": f"https://github.com/{repo}/{pattern}"})

    @contextlib.contextmanager
    def fetched(asset, folder):
        (folder / "download").write_bytes(b"MZ")
        yield folder / "download"

    def unpack_itself(archive, folder, timeout):
        assert archive.name.endswith(".exe") and archive.read_bytes() == b"MZ"  # Windows starts nothing without it
        (folder / "bin").mkdir()
        (folder / "bin/bash.exe").write_bytes(b"MZ")
    monkeypatch.setattr(needed, "fetched", fetched)
    monkeypatch.setattr(desktop, "unpack_itself", unpack_itself)
    settings = home / ".pi/agent/settings.json"
    settings.parent.mkdir(parents=True)
    settings.write_text('\ufeff{"theme": "dark"}', encoding="utf-8")  # PowerShell writes the mark
    assert needed.missing({"needs": [shell]}) == [shell]
    assert needed.ready({"needs": [shell]}) == {}
    bash = home / ".pi/agent/win-git-bash/bin/bash.exe"
    assert bash.is_file() and json.loads(settings.read_text(encoding="utf-8")) == {"theme": "dark", "shellPath": str(bash)}
    # A shell the person chose for Pi, or Git where its maker installs it, will do.
    assert needed.missing({"needs": [shell]}) == []
    settings.write_text("{}")
    monkeypatch.setenv("ProgramFiles", str(home / "Programs"))
    program(home / "Programs/Git/bin", "bash.exe")
    assert needed.missing({"needs": [{**shell, "places": ["$ProgramFiles/Git/bin/bash.exe"]}]}) == []


def test_a_scanner_that_still_reads_the_new_folder_is_waited_for(home, monkeypatch):
    """Seen on Windows 11: the move of Git Bash's 9,000 new files was refused for a moment."""
    made, target, tries, move = home / "new", home / "current", [], os.replace
    program(made, "bash.exe")

    def busy(source, to):
        tries.append(source)
        if len(tries) < 4:
            exc = PermissionError(13, "Access is denied")
            exc.winerror = 5
            raise exc
        move(source, to)
    monkeypatch.setattr(desktop, "REPLACE_WAIT_S", 0)
    monkeypatch.setattr(desktop.os, "replace", busy)
    needed._put(made, target)
    assert (target / "bash.exe").is_file() and not made.exists() and len(tries) == 4


def test_setup_says_what_comes_along_and_counts_it(home, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    cell = needs("linux-arm64")
    assert connection_setup.takes(cell) == {"bytes": (cell["mb"] + cell["needs"][0]["mb"]) * 1_000_000, "with": ["Node.js"]}
    program(home / "bin", "node", "v24.11.0")
    program(home / "bin", "npm")
    assert connection_setup.takes(cell) == {"bytes": cell["mb"] * 1_000_000}


def test_pis_own_update_finds_the_npm_that_came_along(home, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    cell = needs("linux-arm64")
    assert needed.beside(cell, "/usr/bin") == {}
    program(home / ".local/share/pi-node/current/bin", "npm")
    assert needed.beside(cell, "/usr/bin") == {"PATH": os.pathsep.join(["/usr/bin", str(home / ".local/share/pi-node/current/bin")])}
