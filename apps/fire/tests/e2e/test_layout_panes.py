"""Every pane is the user's and the agent's, in Fire's page (no-Orca fixture home, no tokens): no new sash at rest; a
split sash where both sides take a size, dragged, keyed, kept over a reload, reset by a double-click; an agent moves,
sizes and closes blocks and undo puts them back; the person arranges from the Appearance menu (layout_panes_e2e.mjs)."""
import os
import subprocess
from pathlib import Path

from test_no_orca import engine, BASE  # noqa: F401 - the fixture engine

ROOT = Path(__file__).resolve().parents[4]


def test_layout_panes(engine):
    script = Path(__file__).with_name('layout_panes_e2e.mjs')
    shots = os.environ.get('LAYOUT_PANES_SHOTS', str(ROOT / '.gate' / 'panes' / 'fire'))
    result = subprocess.run(['node', '--max-old-space-size=512', str(script), BASE, '--shots', shots],
                            capture_output=True, text=True, timeout=240)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, 'layout pane checks failed (see output above)'
