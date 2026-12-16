"""Pane dividers, Orca's way: in a 2x2 grid each divider moves only the two sides of its own split (no-Orca fixture home)."""
import os
import subprocess
from pathlib import Path

from test_no_orca import engine, BASE  # noqa: F401 - the fixture engine


def test_pane_dividers(engine):
    script = Path(__file__).with_name('pane_dividers_e2e.mjs')
    frames = os.environ.get('PANE_DIVIDERS_FRAMES', '')
    result = subprocess.run(['node', '--max-old-space-size=512', str(script), BASE, *([frames] if frames else [])],
                            capture_output=True, text=True, timeout=240)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, 'pane divider checks failed (see output above)'
