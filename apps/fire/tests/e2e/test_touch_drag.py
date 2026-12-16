"""Touch and drag (the iPad): edges a finger can hit, transcripts that hold still while a tab is carried, and
the carried tab's ghost as Orca's in Fire's tokens (no-Orca fixture home)."""
import os
import subprocess
from pathlib import Path

from test_no_orca import engine, BASE  # noqa: F401 - the fixture engine


def test_touch_drag(engine):
    script = Path(__file__).with_name('touch_drag_e2e.mjs')
    frames = os.environ.get('TOUCH_DRAG_FRAMES', '')
    result = subprocess.run(['node', '--max-old-space-size=512', str(script), BASE, *([frames] if frames else [])],
                            capture_output=True, text=True, timeout=300)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, 'touch and drag checks failed (see output above)'
