"""A Mac without Apple's developer tools: Fire never runs Apple's git stub, which opens their install window."""

import re
from pathlib import Path

import pytest

from fire_engine import desktop_platform as platform

ENGINE = Path(__file__).resolve().parents[1]


@pytest.fixture
def mac(monkeypatch):
    monkeypatch.setattr(platform.sys, "platform", "darwin")
    monkeypatch.setattr(platform, "_developer_tools_seen", False)

    def machine(*, git, developer_tools):
        monkeypatch.setattr(platform.shutil, "which", lambda name, path=None: git)
        asked = []
        monkeypatch.setattr(platform.subprocess, "run", lambda argv, **_: asked.append(argv) or type(
            "Done", (), {"returncode": 0 if developer_tools else 2})())
        return asked
    return machine


def test_apples_stub_counts_as_no_git(mac):
    mac(git="/usr/bin/git", developer_tools=False)
    with pytest.raises(FileNotFoundError):
        platform.git_program()


def test_git_works_as_soon_as_the_tools_are_there(mac):
    mac(git="/usr/bin/git", developer_tools=False)
    with pytest.raises(FileNotFoundError):
        platform.git_program()
    asked = mac(git="/usr/bin/git", developer_tools=True)
    assert [platform.git_program(), platform.git_program()] == ["git", "git"]
    assert asked == [["/usr/bin/xcode-select", "-p"]]


def test_another_git_needs_no_developer_tools(mac):
    assert mac(git="/opt/homebrew/bin/git", developer_tools=False) == []
    assert platform.git_program() == "git"


def test_every_git_fire_runs_asks_first():
    """A new caller must take its git from ``git_program()``, never by name."""
    by_name = re.compile(r"""\w\(\s*\[?\s*["'](?:/usr/bin/)?git["'],|= \["git",""")
    found = [str(path.relative_to(ENGINE)) for folder in ("fire_engine", "connections", "voice", "tools", "saint_elmo_kit")
             for path in (ENGINE / folder).rglob("*.py")
             if path.name != "desktop_platform.py" and by_name.search(path.read_text(encoding="utf-8"))]
    assert found == []
