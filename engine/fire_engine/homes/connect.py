"""The guide's folder (Fire contract): assembled from the package, served at ``/connect/`` on every door and
installed in ``<Fire folder>/connect/`` at start.

Nothing is stored twice in the repo. The folder is put together from:

- ``packages/saint-elmo-contract/connect/*`` (``START.md``, ``GUIDE.md``, ``llms.txt``, ``templates/``, ``examples/``);
- the package's ``contract.json``, ``schema/``, ``world/``, ``ahp-1.1.0/`` and ``check.mjs``;
- the package's ``examples/*.json`` as ``examples/frames/``;
- ``engine/saint_elmo_kit/`` as ``kit-py/saint_elmo_kit/`` (the Python skeleton imports it);
- ``COMMANDS.md``, written from the world's command catalog (fire_engine/world_relay.py): every command by name, and
  whether an agent may run it, the user confirms it, or it is the user's own.

Text files are filled in on the way out: ``{{address}}`` becomes the door's own ``http://127.0.0.1:<port>``, and when
the Fire folder isn't the default ``~/.fire`` (a test engine's scratch folder), every ``~/.fire`` in the
words becomes that folder, so an agent on a test engine never writes in the real one. The installed copy is owner-only
(folders 0700, files 0600) and replaced as a whole at every start.
"""

from __future__ import annotations

import json
import os
import shutil
from dataclasses import dataclass
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
PACKAGE = REPO / "packages" / "saint-elmo-contract"
KIT = REPO / "engine" / "saint_elmo_kit"
DEFAULT_ROOT = Path.home() / ".fire"

#: Filled in on the way out (served and installed): the words an agent reads.
TEXT_SUFFIXES = {".md", ".txt", ".json", ".py", ".ts"}
#: Written, not copied: published path -> what writes it.
GENERATED = ("COMMANDS.md",)
SKIP_NAMES = {"__pycache__", "node_modules", ".venv", ".DS_Store"}

CONTENT_TYPES = {
    ".md": "text/plain; charset=utf-8",  # shown in a browser, read by an agent
    ".txt": "text/plain; charset=utf-8",
    ".json": "application/json",
    ".mjs": "text/javascript; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".ts": "text/plain; charset=utf-8",
    ".py": "text/plain; charset=utf-8",
}


def _walk(base: Path, prefix: str, files: dict[str, Path]) -> None:
    for path in sorted(base.rglob("*")):
        rel = path.relative_to(base)
        if any(part in SKIP_NAMES for part in rel.parts) or not path.is_file():
            continue
        files[f"{prefix}{rel.as_posix()}"] = path


@dataclass
class ConnectFolder:
    """The assembled folder: published path -> source file."""

    files: dict[str, Path]
    root: Path  # the Fire folder whose paths the words name
    words: Path = PACKAGE / "connect"  # the files filled in on the way out

    @classmethod
    def assemble(cls, root: Path, *, package: Path = PACKAGE, kit: Path = KIT) -> "ConnectFolder":
        files: dict[str, Path] = {}
        _walk(package / "connect", "", files)
        for name in ("contract.json", "check.mjs"):
            files[name] = package / name
        _walk(package / "schema", "schema/", files)
        _walk(package / "ahp-1.1.0", "ahp-1.1.0/", files)
        for example in sorted((package / "examples").glob("*.json")):
            files[f"examples/frames/{example.name}"] = example
        _walk(package / "world", "world/", files)
        _walk(kit, "kit-py/saint_elmo_kit/", files)
        return cls(files=files, root=Path(root), words=package / "connect")

    def listing(self, prefix: str = "") -> bytes:
        """Every published path under ``prefix``, one per line: ``files.txt`` (all of them) and a folder's own URL."""
        return "".join(f"{rel}\n" for rel in self.index() if rel.startswith(prefix)).encode()

    def is_folder(self, rel: str) -> bool:
        prefix = rel.rstrip("/") + "/"
        return bool(rel) and any(f.startswith(prefix) for f in self.files)

    def render(self, rel: str, address: str) -> bytes:
        """One file's bytes, with the address and (on a test engine) the folder filled in."""
        if rel == "files.txt":
            return self.listing()
        if rel == "COMMANDS.md":
            from fire_engine import world_relay

            return world_relay.commands_page().encode("utf-8")
        source = self.files[rel]
        data = source.read_bytes()
        if source.suffix not in TEXT_SUFFIXES or (self.words not in source.parents):
            return data
        text = data.decode("utf-8").replace("{{address}}", address)
        # Inside a JSON string a Windows path's backslashes must be escaped; other files name the folder as it is.
        home = str(self.root)
        if source.suffix == ".json":
            home = json.dumps(home, ensure_ascii=False)[1:-1]
        # The examples' placeholder home becomes this user's folder, so a copied path is right as it stands.
        text = text.replace("/Users/someone/.fire", home)
        if self.root.resolve() != DEFAULT_ROOT.resolve():
            text = text.replace("~/.fire", home)
        return text.encode("utf-8")

    def install(self, address: str, programs: dict[str, str] | None = None) -> Path:
        """Write the whole folder to ``<root>/connect/``, owner-only, replacing what was there. ``programs``: scripts
        that run from there (file name -> text: Fire's ``setup`` command, setup_command.py), never served."""
        root = Path(self.root)
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        target = root / "connect"
        fresh = root / ".connect-new"
        old = root / ".connect-old"
        for stale in (fresh, old):
            if stale.exists():
                shutil.rmtree(stale)
        fresh.mkdir(mode=0o700)
        for rel in self.index():
            dest = fresh / rel
            dest.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "wb") as handle:
                handle.write(self.render(rel, address))
        for name, text in (programs or {}).items():
            (fresh / name).write_bytes(text.encode("utf-8"))
            os.chmod(fresh / name, 0o700)
        for folder in [fresh, *(p for p in fresh.rglob("*") if p.is_dir())]:
            os.chmod(folder, 0o700)
        if target.exists():
            target.rename(old)
        fresh.rename(target)
        if old.exists():
            shutil.rmtree(old)
        return target

    def index(self) -> list[str]:
        return sorted([*self.files, "files.txt", *GENERATED])


def content_type(rel: str) -> str:
    return CONTENT_TYPES.get(Path(rel).suffix, "application/octet-stream")


__all__ = ["ConnectFolder", "DEFAULT_ROOT", "GENERATED", "PACKAGE", "content_type"]
