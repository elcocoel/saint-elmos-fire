"""A chat's working sign on its tab and pane, and the tab's name edited in place (no-Orca fixture home)."""
import subprocess
from pathlib import Path

from test_no_orca import engine, BASE  # noqa: F401 - the fixture engine


def test_tabs_and_panes(engine):
    script = Path(__file__).with_name('tabs_panes_e2e.mjs')
    result = subprocess.run(['node', '--max-old-space-size=512', str(script), BASE],
                            capture_output=True, text=True, timeout=240)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, 'tabs and panes checks failed (see output above)'
