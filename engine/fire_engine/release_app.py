"""An app's program from its maker's own GitHub release, checked against the checksum GitHub gives for that file.

``_fetch_orca`` (``connection_setup.py``) downloads Orca's desktop installer the same way (``fetched``). An app whose maker's install script
doesn't check what it downloads (Goose) has a ``release`` cell in ``platform_data.json`` instead of a ``script`` one:
Fire takes the same file from the same release, checks it, and puts the program where the maker's script puts it.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import shutil
import tarfile
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

from fire_engine.boxes.said import Dropped, InTheWay, WrongFile
from fire_engine.desktop_platform import download_tls_context

#: The makers' scripts put a program here for this user, on every system.
FOLDER = ".local/bin"
#: How long an installer or its download may take. The programs are up to 590 MB, and at 10 Mbit/s that is eight minutes.
INSTALL_S = 1800
UNVERIFIED = "The installer could not be verified."


def latest(repo: str, pattern: str) -> dict:
    """The file of the newest release whose name matches, with its checksum; refused without one."""
    request = urllib.request.Request(f"https://api.github.com/repos/{repo}/releases/latest", headers={"User-Agent": "Fire"})
    with urllib.request.urlopen(request, timeout=12, context=download_tls_context()) as response:
        release = json.loads(response.read(2_000_000))
    asset = next((a for a in release["assets"] if re.fullmatch(pattern, a["name"])), None)
    if not asset or not re.fullmatch("sha256:[0-9a-f]{64}", asset.get("digest") or ""):
        raise RuntimeError(UNVERIFIED)
    if not asset["browser_download_url"].startswith(f"https://github.com/{repo}/releases/download/"):
        raise RuntimeError("Unexpected installer location.")
    return asset


@contextlib.contextmanager
def fetched(asset: dict, folder: Path):
    """The file, downloaded into ``folder`` and checked; what the caller leaves of it is removed. ``signed``, for a file its
    maker gives no checksum for: the check of its signature."""
    kind, _, checksum = asset.get("digest", "sha256:").partition(":")
    digest = hashlib.new(kind)
    deadline = time.monotonic() + INSTALL_S
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as output:
        partial = Path(output.name)
    try:
        with (urllib.request.urlopen(asset["browser_download_url"], timeout=15, context=download_tls_context()) as response,
              partial.open("wb") as output):
            while chunk := response.read(1024 * 1024):
                if output.tell() + len(chunk) > asset["size"] or time.monotonic() > deadline:
                    raise Dropped("The installer download stopped.")
                digest.update(chunk)
                output.write(chunk)
        if not (asset["signed"](partial) if "signed" in asset else digest.hexdigest() == checksum):
            raise WrongFile(UNVERIFIED)
        yield partial
    finally:
        partial.unlink(missing_ok=True)


@contextlib.contextmanager
def _program(archive: Path, name: str, program: str):
    """The one program in the archive, as a stream: nothing else in it is unpacked, and no path in it is followed."""
    try:
        with zipfile.ZipFile(archive) if name.endswith(".zip") else tarfile.open(archive) as held:
            if isinstance(held, zipfile.ZipFile):
                found = [item for item in held.infolist() if not item.is_dir() and item.filename.split("/")[-1] == program]
                read = held.open
            else:
                found = [item for item in held if item.isfile() and item.name.split("/")[-1] == program]
                read = held.extractfile
            if len(found) != 1:
                raise RuntimeError("The download has no program in it.")
            with read(found[0]) as source:
                yield source
    except (tarfile.TarError, zipfile.BadZipFile, EOFError) as exc:
        raise WrongFile("The download can’t be opened.") from exc


def free(cell: dict, home: Path | None = None) -> Path:
    """Where the program ``cell`` names goes, with nothing there yet."""
    target = (home or Path.home()) / FOLDER / cell["program"]
    if os.path.lexists(target):  # another program of that name (pressly's goose): the app itself is only fetched when it isn't here
        raise InTheWay(f"Another program is already at {target}.")
    return target


def install(cell: dict, home: Path | None = None) -> Path:
    """Fetch, check and place the program ``cell`` names (``repo``, ``asset``, ``program``)."""
    target = free(cell, home)
    folder = target.parent
    folder.mkdir(parents=True, exist_ok=True)
    asset = latest(cell["repo"], cell["asset"])
    with tempfile.TemporaryDirectory() as scratch, fetched(asset, Path(scratch)) as archive, \
            _program(archive, asset["name"], cell["program"]) as source:
        with tempfile.NamedTemporaryFile(dir=folder, prefix=f".{cell['program']}-", delete=False) as output:
            partial = Path(output.name)
            try:
                shutil.copyfileobj(source, output, 1024 * 1024)
            except BaseException:
                output.close()
                partial.unlink(missing_ok=True)
                raise
        try:
            partial.chmod(0o755)
            os.replace(partial, target)
        finally:
            partial.unlink(missing_ok=True)
    return target
