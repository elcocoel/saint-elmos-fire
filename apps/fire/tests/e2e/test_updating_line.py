"""While Fire restarts or reloads into an update, the window says so in one line, in Chromium and WebKit."""
import subprocess
from pathlib import Path

from test_no_orca import BASE, engine


def test_updating_line(engine):
    subprocess.run(["node", str(Path(__file__).with_name("updating_line_e2e.mjs")), BASE], check=True, timeout=240)
