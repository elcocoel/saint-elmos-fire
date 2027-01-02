"""A pull request counts as opened by a command only when nobody can doubt it."""
from __future__ import annotations

import pytest

from saint_elmo_kit.opened_pull_requests import OPENED, opened, opened_meta

URL = "https://github.com/harbour/boats/pull/12"
ROW = {"name": "boats#12", "url": URL}


@pytest.mark.parametrize("command", [
    "gh pr create --fill",
    "git push && GH_TOKEN=x gh pr create --title 'Sails'",
    "/bin/zsh -lc 'gh pr create --fill'",
    '"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command \'gh pr create --fill\'',
    "gh pr create --body \"$(cat <<'EOF'\ngh pr list\nEOF\n)\"",
])
def test_the_pull_request_a_command_opened(command):
    assert opened(command, f"Creating pull request\n{URL}\n") == [ROW]
    assert opened(command, f"Creating pull request\r\n{URL}\r\n") == [ROW]  # Windows
    assert opened_meta(command, URL) == {OPENED: [ROW]}


@pytest.mark.parametrize("command, printed", [
    ("echo 'gh pr create'", URL),                          # only said, not run
    ("gh pr view 12", URL),
    ("gh pr create --fill; gh pr list", URL),              # it also lists others
    ("gh pr create --body 'After #12'", URL),              # one it names itself
    ("gh pr create --fill", f"{URL}\n{URL[:-2]}13"),       # more than it opened
    ("gh pr create --fill", f"See {URL} for more"),
    ("gh pr create --fill", "https://github.com/harbour/boats"),
    (None, None),
])
def test_any_doubt_shows_none(command, printed):
    assert opened(command, printed) == [] and opened_meta(command, printed) == {}
