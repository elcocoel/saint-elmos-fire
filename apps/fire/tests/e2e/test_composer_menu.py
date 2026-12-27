"""The list over the message box while the user types: "/" commands and "@" files, one drawing for every app (no agent, no tokens)."""
import os
import subprocess
from pathlib import Path

import pytest

from test_no_orca import engine, BASE  # noqa: F401 - the fixture engine


@pytest.mark.parametrize("browser", ["chromium", "webkit"])
def test_composer_menu(engine, browser):
    shots = os.environ.get("COMPOSER_MENU_SHOTS", "")
    result = subprocess.run(["node", str(Path(__file__).with_name("composer_menu_e2e.mjs")), BASE, *([f"{shots}/{browser}"] if shots else [])],
                            capture_output=True, text=True, timeout=400, env={**os.environ, "COMPOSER_MENU_BROWSER": browser})
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "composer menu checks failed (see output above)"
