"""The launch screen's three dots while Fire waits, in Chromium and WebKit, wide and narrow, light and dark."""
import shutil
import subprocess
from pathlib import Path

import pytest


def test_splash_dots():
    if shutil.which("node") is None:
        pytest.skip("needs Node")
    subprocess.run(["node", str(Path(__file__).with_name("splash_dots_e2e.mjs"))], check=True, timeout=240)
