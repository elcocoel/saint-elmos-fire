"""Selected text is seen, in every theme (selection_e2e.mjs says what it checks), on the no-Orca fixture engine."""
import os
import subprocess
from pathlib import Path

from test_no_orca import engine, BASE  # noqa: F401 - the fixture engine


def test_selection_is_seen(engine):
    script = Path(__file__).with_name('selection_e2e.mjs')
    shots = os.environ.get('FIRE_SELECTION_SHOTS')
    result = subprocess.run(['node', '--max-old-space-size=512', str(script), BASE, *([shots] if shots else [])],
                            capture_output=True, text=True, timeout=600)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, 'selection checks failed (see output above)'
