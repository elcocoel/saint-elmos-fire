"""What an app needs on the machine first, brought as its maker's installer brings it itself, or as the system's maker does.

Pi's installer adds Node.js, and on Windows Git Bash, only after a question in a terminal, and Fire runs it without one.
The app's cell in ``platform_data.json`` lists them (``needs``): the program that tells whether it is here, where its maker
publishes it, and the folder the app's own installer keeps it in, for this person only. What is there already stays as it
is: a program of the person's own that will do is used, and one that is too old is left alone.

An app may also need a part of the system its maker leaves to the person (Goose: Microsoft's C++ runtime, without which
Windows ends it at once). Those stand once in ``installers.needs`` and a cell names them. Fire runs that part's own
installer, signed by its maker, and Windows asks the person before it changes anything.
"""
from __future__ import annotations

import contextlib
import functools
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path

from fire_engine import desktop_platform as desktop
from fire_engine import platform_data
from fire_engine.cli_launch import launch
from fire_engine.connections import find_programs, program_env
from fire_engine.release_app import UNVERIFIED, fetched, latest

#: No file named here is near this; a download that goes on past it is stopped.
MOST_BYTES = 300_000_000
#: How long one of them may take to unpack itself, on a slow disk with a virus scanner reading along.
UNPACK_S = 600
#: How long Windows may hold a new folder while its virus scanner reads it.
SCANNED_S = 120


class NotAdded(RuntimeError):
    """A part of the system that isn't there after its installer: the person said no (``refused``), or it stopped."""

    def __init__(self, need, details, refused=False):
        super().__init__(f"{need['name']} didn’t install.")
        self.name, self.details, self.refused = need["name"], details, refused


def parts(cell) -> list[dict]:
    """What a cell's app needs, each with all that is known of it."""
    shared = platform_data.data()["installers"]["needs"]
    return [shared[need] if isinstance(need, str) else need for need in cell.get("needs", ())]


def asks(needs) -> bool:
    """Whether Windows asks the person something while these are brought."""
    return any("libraries" in need for need in needs)


@functools.lru_cache(maxsize=32)
def _version(program, _size, _changed):
    """What a program says to ``--version``, as numbers (asked once, until its file changes)."""
    with contextlib.suppress(OSError, ValueError, subprocess.TimeoutExpired):
        argv, env = launch([program, "--version"], {**os.environ, **program_env(program)})
        said = subprocess.run(argv, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=12)
        return [int(n) for n in re.findall(r"\d+", desktop.tool_text(said.stdout))[:3]]
    return []


def _numbers(version: str) -> list[int]:
    return [int(n) for n in version.split(".")]


def folder(need) -> Path:
    """Where the app's own installer keeps it."""
    if "home" in need:
        return Path(need["home"]).expanduser() / need["folder"]
    return desktop.user_programs() / need["folder"] / "current"


def programs(need) -> Path:
    """The folder of its programs."""
    return folder(need) / (need.get("in") or desktop.for_system(mac="bin", windows="", linux="bin"))


def _paths(need):
    """The PATH each copy on this machine is on, the person's own first."""
    for found in find_programs(need["program"]):
        yield found, program_env(found).get("PATH") or os.environ.get("PATH", "")
    if own := shutil.which(need["program"], path=str(programs(need))):
        yield own, os.pathsep.join([str(programs(need)), os.environ.get("PATH", "")])


def _setting(need):
    return Path(need["home"]).expanduser() / "settings.json"


def _chosen(need):
    """The program the app's own settings name (Pi's ``shellPath``): "" for none."""
    with contextlib.suppress(OSError, ValueError):
        held = json.loads(_setting(need).read_text(encoding="utf-8-sig"))
        return str(held.get(need["setting"]) or "") if isinstance(held, dict) else ""
    return ""


def here(need) -> dict | None:
    """The environment that has it, or None: it isn't on this machine, or not one that will do."""
    if "libraries" in need:
        return {} if desktop.in_the_system(need["libraries"]) else None
    if "setting" in need:
        if chosen := _chosen(need):
            return {} if Path(chosen).is_file() else None
        known = [Path(os.path.expandvars(place)) for place in need.get("places", ())]
        return {} if any(place.is_file() for place in known) or find_programs(need["program"]) else None
    for program, path in _paths(need):
        with contextlib.suppress(OSError):
            now = os.stat(program)
            if (_version(program, now.st_size, now.st_mtime_ns) >= _numbers(need["version"])
                    and all(shutil.which(name, path=path) for name in need.get("with", ()))):
                return {"PATH": path}
    return None


def missing(cell) -> list[dict]:
    """What the app or its installer needs and this machine doesn't have."""
    return [need for need in parts(cell) if here(need) is None]


def lacking(cell) -> list[dict]:
    """The parts of the system without which an app that is on this machine doesn't start."""
    return [need for need in missing(cell) if "libraries" in need]


def _too_old(need, path) -> bool:
    """Whether the program ``path`` finds first is older than the app takes, or there is none."""
    found = shutil.which(need["program"], path=path)
    if found is None:
        return True
    with contextlib.suppress(OSError):
        now = os.stat(found)
        return _version(found, now.st_size, now.st_mtime_ns) < _numbers(need["version"])
    return True


def versioned(cell) -> bool:
    """Whether the app needs a program of a certain age."""
    return any("version" in need for need in parts(cell))


def outdated(cell, path: str) -> list[dict]:
    """What the app's program doesn't get, or gets too old, from the PATH it runs with. Not proof that it needs it: an app
    can bring its own, so this is asked once its program didn't start."""
    return [need for need in parts(cell) if "version" in need and _too_old(need, path)]


def ahead(cell, path: str) -> str:
    """``path`` with one that will do in front, where the first one on it is too old and this machine has a newer one:
    the person's own, or the one that was brought (Pi's own launcher does the same)."""
    for need in outdated(cell, path):
        if env := here(need):
            path = os.pathsep.join([os.path.dirname(shutil.which(need["program"], path=env["PATH"])), path])
    return path


def _published(need):
    """The file for this machine's chip and its checksum, from the maker's own list of them."""
    pattern = need["files"].get(desktop.machine_arch() or "")
    if pattern is None:
        raise RuntimeError("This app has no installer here.")
    if "repo" in need:
        return latest(need["repo"], pattern)
    request = urllib.request.Request(need["from"] + need["sums"], headers={"User-Agent": "Fire"})
    with urllib.request.urlopen(request, timeout=12, context=desktop.download_tls_context()) as response:
        listed = response.read(1_000_000).decode()
    found = re.search(rf"^([0-9a-f]{{64}})\s+({pattern})$", listed, re.M)
    if not found:
        raise RuntimeError(UNVERIFIED)
    return {"name": found[2], "browser_download_url": need["from"] + found[2], "size": MOST_BYTES, "digest": f"sha256:{found[1]}"}


def _unpack(archive: Path, name: str, into: Path):
    """The archive's files in ``into``. It was checked against its maker's checksum."""
    if name.endswith(".7z.exe"):
        desktop.unpack_itself(archive, into, UNPACK_S)
        return into
    if name.endswith(".zip"):
        with zipfile.ZipFile(archive) as held:
            held.extractall(into)
    else:
        with tarfile.open(archive) as held:
            held.extractall(into, filter="tar")
    return next(into.iterdir())  # its one folder, named after the version


def _link(made: Path, target: Path):
    """``target`` names the newest of the folders beside it, as the app's own installer leaves them."""
    kept = target.with_name(made.name)
    shutil.rmtree(kept, ignore_errors=True)
    os.replace(made, kept)
    link = target.with_name(f".{target.name}")
    link.unlink(missing_ok=True)
    link.symlink_to(kept)
    os.replace(link, target)


def _put(made: Path, target: Path):
    """``made`` in the place of ``target``, whose old copy goes only once the new one is there."""
    old = target.with_name(target.name + ".old")
    shutil.rmtree(old, ignore_errors=True)
    if os.path.lexists(target):
        desktop.replace(target, old, wait=SCANNED_S)
    try:
        desktop.replace(made, target, wait=SCANNED_S)
    except OSError:
        if os.path.lexists(old):
            desktop.replace(old, target, wait=SCANNED_S)
        raise
    shutil.rmtree(old, ignore_errors=True)


def _add(need):
    """A part of the system, by its own maker's installer. Windows asks the person first."""
    asset = {"browser_download_url": need["from"], "size": MOST_BYTES, "signed": lambda file: desktop.signed_by(file, need["maker"])}
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as scratch, fetched(asset, Path(scratch)) as program:
        program = program.rename(program.with_name(need["from"].rsplit("/", 1)[-1]))
        code = desktop.run_as_administrator(program, need["run"], UNPACK_S)
    if code is None:
        raise NotAdded(need, "Windows asked, and the answer was no", refused=True)
    if here(need) is None:
        raise NotAdded(need, f"its installer ended with {code}")


def _bring(need):
    if "libraries" in need:
        return _add(need)
    target = folder(need)
    target.parent.mkdir(parents=True, exist_ok=True)
    asset = _published(need)
    # Beside its place, so that it is there whole or not at all.
    with (tempfile.TemporaryDirectory(dir=target.parent, prefix=".", ignore_cleanup_errors=True) as scratch,
          fetched(asset, Path(scratch)) as archive):
        if asset["name"].endswith(".exe"):
            archive = archive.rename(archive.with_suffix(".exe"))
        into = Path(scratch) / "new"
        into.mkdir()
        desktop.for_system(mac=_link, windows=_put, linux=_link)(_unpack(archive, asset["name"], into), target)
    if "setting" in need:
        _choose(need)
    else:
        desktop.add_to_user_path(programs(need))


def _choose(need):
    """The app's own settings name the program Fire brought; every other setting stays."""
    path = _setting(need)
    held = {}
    if path.is_file():
        held = json.loads(path.read_text(encoding="utf-8-sig") or "{}")
        if not isinstance(held, dict):
            raise RuntimeError(f"{path} can’t be read.")
    held[need["setting"]] = str(programs(need) / need["program"])
    partial = path.with_name(path.name + ".fire")
    partial.write_text(json.dumps(held, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(partial, path)


def ready(cell) -> dict:
    """The environment an app's installer runs in, with everything it needs: what isn't here is brought first."""
    return bring(parts(cell))


def bring(needs) -> dict:
    """``ready`` for these alone."""
    env = {}
    for need in needs:
        found = here(need)
        if found is None:
            _bring(need)
            if (found := here(need)) is None:
                raise RuntimeError(f"{need['program']} was brought, but doesn’t run.")
        env |= found
    return env


def beside(cell, path: str) -> dict:
    """The environment with what was brought behind ``path``: for an app's own update, which calls its tools by name."""
    own = [str(programs(need)) for need in parts(cell) if "folder" in need and "setting" not in need and programs(need).is_dir()]
    return {"PATH": os.pathsep.join([path, *own])} if own else {}
