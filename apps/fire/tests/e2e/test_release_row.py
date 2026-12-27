"""Settings' version row and the rail's update link, for each kind of app, online and off, in Chromium."""
import subprocess
from pathlib import Path

from test_no_orca import BASE, engine


def test_release_row(engine):
    subprocess.run(["node", str(Path(__file__).with_name("release_row_e2e.mjs")), BASE], check=True, timeout=300)
