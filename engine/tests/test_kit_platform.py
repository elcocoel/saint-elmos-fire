"""The kit's own platform layer (saint_elmo_kit/kit_platform.py): owner-only files, pids, sockets, process groups."""
import ast
from datetime import datetime, timezone
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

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
    assert kit_platform.unix_sockets() and kit_platform.own_leaders() == (os.getpgrp(),)
    monkeypatch.setattr(os, "name", "nt")
    assert not kit_platform.unix_sockets() and kit_platform.own_leaders() == (os.getpid(), os.getppid())
    from fire_engine import desktop_platform
    assert desktop_platform.unix_sockets() is False  # the engine asks the kit


def _live(pid, written: float, **more) -> dict:
    at = datetime.fromtimestamp(written, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {"pid": pid, "startedAt": at, "url": "ws://127.0.0.1:1", "token": "t", **more}


@pytest.fixture
def program():
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    yield other.pid
    other.kill()
    other.wait()


@pytest.mark.skipif(sys.platform.startswith("linux"), reason="Linux tells none")
def test_a_programs_start_is_read_from_the_system(program):
    assert abs(kit_platform.pid_started(program) - time.time()) < 5
    assert kit_platform.pid_started(999_999) is None and kit_platform.pid_started("not a pid") is None
    if sys.platform == "darwin":  # as ps says it, also for a program that is not the user's: the system's first one
        said = subprocess.run(["ps", "-o", "lstart=", "-p", "1"], capture_output=True, text=True, env={"LC_ALL": "C", "TZ": "UTC"})
        first = datetime.strptime(" ".join(said.stdout.split()), "%a %b %d %H:%M:%S %Y").replace(tzinfo=timezone.utc)
        assert abs(kit_platform.pid_started(1) - first.timestamp()) <= 1


def test_a_live_files_number_that_another_program_has_now_is_left_over(tmp_path, monkeypatch, program):
    monkeypatch.setattr(kit_platform, "pid_started", lambda pid: 1_000_000.0)
    assert not registry.writer_alive(_live(program, 1_000_000 - 60))
    homes = registry.ensure_private_dir(tmp_path / "homes")
    registry.write_private_json(registry.live_path(homes, "fx"), _live(program, 1_000_000 - 60))
    assert registry.clear_stale_live(homes, "fx") and not registry.live_path(homes, "fx").exists()


def test_a_bridge_that_runs_is_never_left_over(tmp_path, monkeypatch, program):
    """Its file is written after it started, in whole seconds; and where either time can't be read, its number decides."""
    homes = registry.ensure_private_dir(tmp_path / "homes")
    registry.write_live(homes, "me", url="ws://127.0.0.1:1", token="t")
    assert registry.writer_alive(registry.read_json(registry.live_path(homes, "me")))  # with the system's own times
    assert registry.writer_alive(_live(program, time.time()))
    registry.write_private_json(registry.live_path(homes, "fx"), _live(program, time.time()))
    assert not registry.clear_stale_live(homes, "fx") and registry.live_path(homes, "fx").exists()
    monkeypatch.setattr(kit_platform, "pid_started", lambda pid: 1_000_000.9)
    for written in (1_000_000, 1_000_001, 1_000_000 + 30 * 86_400):  # the same second, the next, a month on
        assert registry.writer_alive(_live(program, written))
    for said in (None, 5, "", "yesterday", "1970-01-01T00:00:00"):  # none, or one that names no time zone
        assert registry.writer_alive(_live(program, 0, startedAt=said))
    unsaid = _live(program, 0)
    del unsaid["startedAt"]
    assert registry.writer_alive(unsaid)
    monkeypatch.setattr(kit_platform, "pid_started", lambda pid: None)
    assert registry.writer_alive(_live(program, 0))
