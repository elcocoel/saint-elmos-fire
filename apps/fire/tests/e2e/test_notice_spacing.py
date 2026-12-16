"""Boxed transcript rows against the archived Fire build, on an isolated fixture home."""
import os
import subprocess
from pathlib import Path

from test_e2e import BASE as ORCA_BASE, server
from test_no_orca import BASE, engine


def test_notice_spacing(engine):
    driver = Path(__file__).with_name("notice_spacing_e2e.mjs")
    archive = Path(os.environ.get("FIRE_NOTICE_REFERENCE",
                                 Path(__file__).resolve().parents[4] / ".gate/fire-live/b9c60ca"))
    subprocess.run(["node", "--max-old-space-size=768", str(driver), BASE, str(archive)],
                   check=True, timeout=720)


def test_convert_offer_placement(server):
    driver = Path(__file__).with_name("notice_spacing_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=768", str(driver), ORCA_BASE, "--heic"],
                   check=True, timeout=80)
