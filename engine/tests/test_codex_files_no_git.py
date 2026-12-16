"""Codex's file bridge when Git is not installed (Windows PC without Git): the same empty reply as a folder that is not a repo."""

from __future__ import annotations

import asyncio
import importlib
import os
import shutil
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

CODEX_DIR = Path(__file__).resolve().parents[1] / "connections" / "codex"
CODEX_MODULES = ("base", "native", "files")


@pytest.fixture
def files(monkeypatch):
    """The Codex bridge's files module, imported with its folder on sys.path only for this test.

    monkeypatch restores sys.path and sys.modules afterwards, so no generic `files`, `base` or `native` stays cached."""
    for name in CODEX_MODULES:
        monkeypatch.delitem(sys.modules, name, raising=False)
    monkeypatch.syspath_prepend(str(CODEX_DIR))
    module = importlib.import_module("files")
    yield module
    for name in CODEX_MODULES:
        sys.modules.pop(name, None)


def bridge_files(files):
    f = files.Files.__new__(files.Files)
    f.chat = lambda params: params["chat"]
    f._path = lambda params: Path(params["uri_path"])
    return f


def run(coro):
    return asyncio.run(coro)


def no_git(monkeypatch, files):
    real = asyncio.create_subprocess_exec

    async def spawn(exe, *a, **k):
        if Path(str(exe)).name.startswith("git"):
            raise FileNotFoundError(exe)
        return await real(exe, *a, **k)

    monkeypatch.setattr(files.asyncio, "create_subprocess_exec", spawn)


def test_missing_git_gives_empty_status_and_diff(monkeypatch, files, tmp_path):
    no_git(monkeypatch, files)
    f = bridge_files(files)
    p = {"chat": SimpleNamespace(folder=tmp_path)}
    assert run(f.git_status(None, p)) == {"branch": None, "files": []}
    assert run(f.git_diff(None, p)) == {"diff": "", "truncated": False}
    assert run(f.git(p["chat"], "branch", "--show-current")) == (127, "")


def test_other_spawn_errors_still_raise(monkeypatch, files, tmp_path):
    async def spawn(*a, **k):
        raise PermissionError("blocked")

    monkeypatch.setattr(files.asyncio, "create_subprocess_exec", spawn)
    with pytest.raises(PermissionError):
        run(bridge_files(files).git_status(None, {"chat": SimpleNamespace(folder=tmp_path)}))


@pytest.mark.skipif(shutil.which("git") is None, reason="needs git")
def test_tiny_repo_status_and_diff_still_work(monkeypatch, files, tmp_path):
    # Isolated Git config: never the user's signing, hooks, templates or identity.
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.setenv("GIT_CONFIG_SYSTEM", os.devnull)
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    hooks = tmp_path / "no-hooks"
    hooks.mkdir()
    repo = tmp_path / "repo"
    repo.mkdir()

    def g(*a):
        subprocess.run(
            ["git", "-C", str(repo), "-c", "core.hooksPath=" + str(hooks), "-c", "commit.gpgsign=false",
             "-c", "user.name=t", "-c", "user.email=t@t", *a],
            check=True, capture_output=True,
        )

    g("init", "-q", "-b", "main")
    (repo / "a.txt").write_text("one\n")
    g("add", "a.txt")
    g("commit", "-q", "-m", "init")
    (repo / "a.txt").write_text("two\n")
    f = bridge_files(files)
    p = {"chat": SimpleNamespace(folder=repo)}
    st = run(f.git_status(None, p))
    assert st["branch"] == "main" and [x["status"] for x in st["files"]] == [" M"]
    assert "+two" in run(f.git_diff(None, p))["diff"]
