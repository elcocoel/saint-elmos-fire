"""The kit's own platform layer (saint_elmo_kit/kit_platform.py): owner-only files, pids, sockets, process groups."""
import ast
import os
from pathlib import Path
import tempfile

import pytest

from saint_elmo_kit import kit_platform, registry

KIT = Path(__file__).resolve().parents[1] / "saint_elmo_kit"


def test_the_kit_still_imports_nothing_of_fire():
    for path in KIT.glob("*.py"):
        for node in ast.walk(ast.parse(path.read_text())):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else \
                [node.module or ""] if isinstance(node, ast.ImportFrom) else []
            assert not any(n.split(".")[0] == "fire_engine" for n in names), path.name


@pytest.mark.skipif(os.name == "nt", reason="POSIX modes")
def test_owner_only_folders_and_files(tmp_path):
    folder = registry.ensure_private_dir(tmp_path / "homes")
    assert folder.stat().st_mode & 0o777 == 0o700 and registry.private_problems(folder, folder=True) == []
    registry.write_private_json(folder / "a.json", {"a": 1})
    assert (folder / "a.json").stat().st_mode & 0o777 == 0o600
    (folder / "a.json").chmod(0o644)
    assert registry.private_problems(folder / "a.json", folder=False) == [
        f"{folder / 'a.json'} is 0o644; it must be 0o600 (no access for others)"]
    assert registry.private_problems(folder / "missing", folder=False) == [f"{folder / 'missing'} is missing"]


def test_pids_sockets_and_groups(monkeypatch):
    assert kit_platform.pid_alive(os.getpid()) and registry.pid_alive(os.getpid())
    assert not kit_platform.pid_alive("not a pid")
    monkeypatch.setattr(os, "name", "posix")
    assert kit_platform.unix_sockets() and kit_platform.process_groups()
    monkeypatch.setattr(os, "name", "nt")
    assert not kit_platform.unix_sockets() and not kit_platform.process_groups()
    from fire_engine import desktop_platform
    assert desktop_platform.unix_sockets() is False  # the engine asks the kit
