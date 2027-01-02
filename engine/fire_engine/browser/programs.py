"""Chromium and the agents' helper, in Fire's own folder, each checked against its maker's checksum (``programs.json``).
Nothing is installed in the system, and no browser of the person's is touched.

They come by themselves (``comes_along.py``), and at full speed once somebody waits. What has come stays in a ``.part``
beside their place, so the next try goes on from there."""
from __future__ import annotations

import contextlib
import errno
import hashlib
import json
import os
import shutil
import stat
import tarfile
import tempfile
import threading
import zipfile
from functools import lru_cache
from pathlib import Path

from fire_engine import desktop_platform as desktop
from fire_engine.boxes.download import CHUNK, Abort, Aborted, IntegrityError, download_file_with_retry, open_gently, open_https

NAMES = ("chromium", "helper")
#: A program unpacked, by the size of its archive.
UNPACKED = 2
#: What a fetch nobody waits for leaves free on the disk.
SPARE = 2_000_000_000
_ONE_AT_A_TIME = threading.Lock()


@lru_cache(maxsize=1)
def data() -> dict:
    return json.loads(Path(__file__).with_name("programs.json").read_text(encoding="utf-8"))


class Programs:
    def __init__(self, folder: Path) -> None:
        self.folder = Path(folder)
        self._asking = threading.Lock()
        self._under_way: dict[Abort, bool] = {}  # each fetch, and whether nobody waits for it
        self._waits = 0

    def _place(self, name: str) -> Path:
        return self.folder / f"{name}-{data()['versions'][name]}"

    def path(self, name: str) -> Path:
        return self._place(name) / data()["platforms"][desktop.platform_key()][name]["program"]

    def here(self, name: str) -> bool:
        return self.path(name).is_file()

    def part(self, name: str) -> Path:
        return self.folder / f"{name}-{data()['versions'][name]}.part"

    def all_here(self) -> bool:
        return all(map(self.here, NAMES))

    def _come(self, name: str) -> int:
        size = _cell(name)["size"]
        with contextlib.suppress(OSError):
            return size if self.here(name) else min(size, self.part(name).stat().st_size)
        return 0

    def percent(self) -> int:
        """How much of both is here. 100 is there: one that has come but isn't unpacked is 99."""
        if self.all_here():
            return 100
        return min(99, 100 * sum(map(self._come, NAMES)) // sum(_cell(name)["size"] for name in NAMES))

    def bring(self, *, gently: bool = False) -> None:
        """Fetch what isn't here yet (blocking: minutes on a slow line). ``gently``: nobody waits for it, so it takes what
        the line has to spare, and ends (``Aborted``) as soon as somebody does, who goes on where it was."""
        abort = Abort()
        with self._asking:
            if not gently:
                self._waits += 1
                self._let_go(gentle=True)
            elif self._waits:
                raise Aborted("somebody waits")
            self._under_way[abort] = gently
        try:
            with _ONE_AT_A_TIME:
                self.folder.mkdir(parents=True, exist_ok=True)
                missing = [name for name in NAMES if not self.here(name)]
                need = sum(_cell(name)["size"] * (1 + UNPACKED) - self._come(name) for name in missing)
                if missing and shutil.disk_usage(self.folder).free < need + (SPARE if gently else 0):
                    raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC))
                for name in missing:
                    self._fetch(name, abort, open_gently if gently else open_https)
        finally:
            with self._asking:
                self._waits -= not gently
                del self._under_way[abort]

    def _let_go(self, *, gentle: bool) -> None:
        for abort, gently in self._under_way.items():
            if gently or not gentle:
                abort.trigger()

    def rest(self) -> None:
        """The fetch nobody waits for ends; what has come stays."""
        with self._asking:
            self._let_go(gentle=True)

    def stop(self) -> None:
        """Fire closes: every fetch ends, and the next start goes on."""
        with self._asking:
            self._let_go(gentle=False)

    def _fetch(self, name: str, abort: Abort, opener) -> None:
        cell, part, target = _cell(name), self.part(name), self._place(name)
        download_file_with_retry(cell["from"], part, cell["size"], opener=opener, abort=abort)
        _check(part, cell, abort)
        # Beside its place, so that it is there whole or not at all.
        with tempfile.TemporaryDirectory(dir=self.folder, prefix=".", ignore_cleanup_errors=True) as scratch:
            into = Path(scratch) / "new"
            into.mkdir()
            (_unzip if cell["from"].endswith(".zip") else _untar)(part, into)
            made = into / Path(cell["program"]).parts[0]
            if len(found := list(into.iterdir())) == 1 and not made.exists():
                into = found[0]  # the archive's one folder
            if not (into / cell["program"]).is_file():
                raise RuntimeError("The download has no program in it.")
            desktop.make_executable(into / cell["program"])
            shutil.rmtree(target, ignore_errors=True)
            desktop.replace(into, target, wait=120)
        part.unlink(missing_ok=True)

    def earlier(self) -> list[Path]:
        """What is here of other versions than the ones this Fire names."""
        mine = {place for name in NAMES for place in (self._place(name), self.part(name))}
        return [place for name in NAMES for begins in ("", ".") for place in self.folder.glob(f"{begins}{name}-*") if place not in mine]

    def clear(self) -> None:
        """The other versions go. One that Windows still holds stays whole: a folder in use can't get another name."""
        for place in self.earlier():
            with contextlib.suppress(OSError):
                if not place.is_dir():
                    place.unlink()
                    continue
                gone = place.with_name("." + place.name.lstrip("."))
                if gone != place:
                    shutil.rmtree(gone, ignore_errors=True)
                    place.rename(gone)
                shutil.rmtree(gone, ignore_errors=True)


def _cell(name: str) -> dict:
    return data()["platforms"][desktop.platform_key()][name]


def _check(part: Path, cell: dict, abort: Abort) -> None:
    kind, _, checksum = cell["digest"].partition(":")
    digest = hashlib.new(kind)
    with part.open("rb") as held:
        while chunk := held.read(CHUNK):
            if abort.aborted:
                raise Aborted("Aborted")
            digest.update(chunk)
    if digest.hexdigest() != checksum:
        part.unlink(missing_ok=True)
        raise IntegrityError("The browser's download isn't the file its maker named", url=cell["from"])


def _untar(archive: Path, into: Path) -> None:
    """npm's package: only its program, by its own name."""
    with tarfile.open(archive) as held:
        for item in held:
            if item.isfile() and item.name.startswith("package/bin/") and (source := held.extractfile(item)):
                with (into / Path(item.name).name).open("wb") as out:
                    shutil.copyfileobj(source, out)


def _unzip(archive: Path, into: Path) -> None:
    """With the links and run marks a Mac app needs (``ZipFile.extractall`` drops both)."""
    root = into.resolve()
    with zipfile.ZipFile(archive) as held:
        links = []
        for item in held.infolist():
            mode = item.external_attr >> 16
            if stat.S_ISLNK(mode):
                links.append((item, held.read(item).decode()))
                continue
            made = Path(held.extract(item, into))
            if mode and not item.is_dir():
                made.chmod(stat.S_IMODE(mode) | stat.S_IRUSR | stat.S_IWUSR)
        for item, goes_to in links:
            place = into / item.filename
            if not (place.parent / goes_to).resolve().is_relative_to(root):
                raise RuntimeError("The download can’t be opened.")
            place.parent.mkdir(parents=True, exist_ok=True)
            os.symlink(goes_to, place)
