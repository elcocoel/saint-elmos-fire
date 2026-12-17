"""The launch screen's eight prints follow the theme, in Chromium and WebKit: its accent and, where clear, its background."""
import shutil
import subprocess
from pathlib import Path

import pytest


def test_splash_art():
    if shutil.which("node") is None:
        pytest.skip("needs Node")
    subprocess.run(["node", str(Path(__file__).with_name("splash_art_e2e.mjs"))], check=True, timeout=240)
